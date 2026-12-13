import { createHash } from 'node:crypto';
import { isUUID } from 'class-validator';
import { Inject, Injectable } from '@nestjs/common';

import { ApiException } from '../../common/errors/api.exception';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import {
  compileDashboardPublication,
  normalizeDashboardDraft,
  parseDashboardDraft,
  validateDashboardDraft,
} from './dashboard-definition';
import { DashboardEngine } from './dashboard-engine';
import {
  DEFAULT_DASHBOARD_CODE,
  DEFAULT_DASHBOARD_NAME,
  isDashboardVisibleTo,
  nextDashboardCode,
  slugDashboardCode,
} from './dashboard-identity';
import type {
  DashboardAudience,
  DashboardDefinitionRecord,
  DashboardListItem,
  DashboardPublicationRecord,
  DashboardStatus,
} from './dashboards.repository';
import type {
  DashboardCatalog,
  DashboardConfigurationIssue,
  DashboardDefinitionV2,
  DashboardPeriod,
  DashboardMetricRecords,
  DashboardRuntimeResult,
  PublishedDashboardDefinitionV2,
} from './dashboard.types';

export const DASHBOARDS_REPOSITORY = Symbol('DASHBOARDS_REPOSITORY');

export interface DashboardRepository {
  listDashboards(context: TenantContext): Promise<DashboardListItem[]>;
  getDefinition(
    context: TenantContext,
    dashboardCode: string,
  ): Promise<DashboardDefinitionRecord | null>;
  saveDraft(
    context: TenantContext,
    dashboardCode: string,
    expectedVersion: number,
    draft: DashboardDefinitionV2,
    audit: DashboardRequestMeta,
  ): Promise<DashboardDefinitionRecord | null>;
  publishDraft(
    context: TenantContext,
    dashboardCode: string,
    expectedVersion: number,
    compiled: PublishedDashboardDefinitionV2,
    actorMemberId: string,
    audit: DashboardRequestMeta,
  ): Promise<DashboardPublishOutcome>;
  getActivePublication(
    context: TenantContext,
    dashboardCode: string,
  ): Promise<DashboardPublicationRecord | null>;
  createDashboard(
    context: TenantContext,
    input: {
      code: string;
      name: string;
      audience: DashboardAudience;
      draft: DashboardDefinitionV2;
    },
    audit: DashboardRequestMeta,
  ): Promise<DashboardDefinitionRecord>;
  updateDashboard(
    context: TenantContext,
    dashboardCode: string,
    input: {
      name?: string;
      audience?: DashboardAudience;
      status?: DashboardStatus;
    },
    audit: DashboardRequestMeta,
  ): Promise<DashboardDefinitionRecord | null>;
  reorderDashboards(
    context: TenantContext,
    dashboardCodes: string[],
    audit: DashboardRequestMeta,
  ): Promise<DashboardListItem[]>;
  setDefaults(
    context: TenantContext,
    input: { adminDashboardCode?: string; employeeDashboardCode?: string },
    audit: DashboardRequestMeta,
  ): Promise<{
    adminDashboardCode: string | null;
    employeeDashboardCode: string | null;
  }>;
  getDefaults(context: TenantContext): Promise<{
    adminDashboardCode: string | null;
    employeeDashboardCode: string | null;
  }>;
  listPublishedObjects(context: TenantContext): Promise<DashboardCatalog>;
  getTenantTimezone(context: TenantContext): Promise<string | null>;
}

export type DashboardPublishOutcome =
  | { kind: 'PUBLISHED'; publication: DashboardPublicationRecord }
  | { kind: 'VERSION_CONFLICT' }
  | { kind: 'CATALOG_CHANGED' };

export interface DashboardRequestMeta {
  requestId: string;
  ip?: string;
}

export interface DashboardPublicationSummary {
  id: string;
  number: number;
  sourceDraftVersion: number;
  publishedAt: string;
}

export interface DashboardConfigurationEnvelope {
  timezone: string;
  dashboard: {
    id: string;
    code: string;
    name: string;
    status: DashboardStatus;
    audience: DashboardAudience;
    sortOrder: number;
  } | null;
  dashboards: DashboardListItem[];
  draft: DashboardDefinitionRecord | null;
  activePublication: DashboardPublicationSummary | null;
  candidates: DashboardCatalog;
  issues: DashboardConfigurationIssue[];
}

export type DashboardOverview =
  | ({
      state: 'UNCONFIGURED';
      role: TenantContext['role'];
      title: string;
      dashboardCode?: string;
      dashboards: DashboardListItem[];
      widgets: [];
    } & Pick<DashboardRuntimeResult, 'period'>)
  | ({
      state: 'READY';
      role: TenantContext['role'];
      dashboardCode: string;
      dashboards: DashboardListItem[];
      publication: DashboardPublicationSummary;
    } & DashboardRuntimeResult);

@Injectable()
export class DashboardsService {
  constructor(
    @Inject(DASHBOARDS_REPOSITORY)
    private readonly repository: DashboardRepository,
    private readonly engine: DashboardEngine,
  ) {}

  async list(context: TenantContext): Promise<DashboardListItem[]> {
    const dashboards = await this.repository.listDashboards(context);
    if (context.role === 'TENANT_ADMIN') return dashboards;
    return dashboards.filter(
      (dashboard) =>
        dashboard.status === 'ACTIVE' &&
        dashboard.hasPublishedVersion &&
        isDashboardVisibleTo(dashboard, context.role),
    );
  }

  async getConfiguration(
    context: TenantContext,
    dashboardCode = DEFAULT_DASHBOARD_CODE,
  ): Promise<DashboardConfigurationEnvelope> {
    assertAdministrator(context);
    const [timezone, dashboards, draft, activePublication, candidates] =
      await Promise.all([
        this.loadTenantTimezone(context),
        this.repository.listDashboards(context),
        this.repository.getDefinition(context, dashboardCode),
        this.repository.getActivePublication(context, dashboardCode),
        this.repository.listPublishedObjects(context),
      ]);
    return {
      timezone,
      dashboard: dashboards.find((item) => item.code === dashboardCode) ?? null,
      dashboards,
      draft,
      activePublication: activePublication
        ? publicationSummary(activePublication)
        : null,
      candidates,
      issues: draft
        ? validateDashboardDraft(draft.draftConfiguration, candidates)
        : [],
    };
  }

  async create(
    context: TenantContext,
    input: { name: string; audience?: DashboardAudience; copyFrom?: string },
    audit: DashboardRequestMeta = { requestId: 'req_unknown' },
  ): Promise<DashboardDefinitionRecord> {
    assertAdministrator(context);
    const name = input.name.trim();
    if (!name) {
      throw new ApiException('VALIDATION_FAILED', 400, {
        fieldErrors: { name: ['请填写工作台名称。'] },
      });
    }
    const existing = await this.repository.listDashboards(context);
    const taken = new Set(existing.map((dashboard) => dashboard.code));
    const code = nextDashboardCode(slugDashboardCode(name), taken);
    const source = input.copyFrom
      ? await this.repository.getDefinition(context, input.copyFrom)
      : null;
    if (input.copyFrom && !source) {
      throw new ApiException('DASHBOARD_NOT_FOUND', 404);
    }
    const draft = source
      ? structuredClone(source.draftConfiguration)
      : emptyDashboard(name);
    draft.title = name;
    try {
      return await this.repository.createDashboard(
        context,
        {
          code,
          name,
          audience: input.audience ?? 'ALL',
          draft,
        },
        audit,
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new ApiException('DASHBOARD_CODE_CONFLICT', 409);
      }
      throw error;
    }
  }

  async update(
    context: TenantContext,
    dashboardCode: string,
    input: {
      name?: string;
      audience?: DashboardAudience;
      status?: DashboardStatus;
    },
    audit: DashboardRequestMeta = { requestId: 'req_unknown' },
  ): Promise<DashboardDefinitionRecord> {
    assertAdministrator(context);
    const current = await this.requireDefinition(context, dashboardCode);
    const dashboards = await this.repository.listDashboards(context);
    const stillActive = dashboards.filter(
      (dashboard) =>
        dashboard.status === 'ACTIVE' && dashboard.code !== dashboardCode,
    );
    if (input.status === 'ARCHIVED') {
      if (
        (current.isDefaultAdmin || current.isDefaultEmployee) &&
        stillActive.length === 0
      ) {
        throw new ApiException('DASHBOARD_DEFAULT_REQUIRED', 409);
      }
    }
    const updated = await this.repository.updateDashboard(
      context,
      dashboardCode,
      {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        audience: input.audience,
        status: input.status,
      },
      audit,
    );
    if (!updated) throw new ApiException('DASHBOARD_NOT_FOUND', 404);
    if (
      input.status === 'ARCHIVED' &&
      (current.isDefaultAdmin || current.isDefaultEmployee)
    ) {
      const replacement = stillActive[0];
      if (replacement) {
        await this.repository.setDefaults(
          context,
          {
            ...(current.isDefaultAdmin
              ? { adminDashboardCode: replacement.code }
              : {}),
            ...(current.isDefaultEmployee
              ? { employeeDashboardCode: replacement.code }
              : {}),
          },
          audit,
        );
      }
    }
    return updated;
  }

  async reorder(
    context: TenantContext,
    input: { dashboardCodes: string[] },
    audit: DashboardRequestMeta = { requestId: 'req_unknown' },
  ): Promise<DashboardListItem[]> {
    assertAdministrator(context);
    const existing = await this.repository.listDashboards(context);
    const expected = new Set(existing.map((dashboard) => dashboard.code));
    const submitted = input.dashboardCodes;
    if (
      submitted.length !== expected.size ||
      new Set(submitted).size !== submitted.length ||
      submitted.some((code) => !expected.has(code))
    ) {
      throw new ApiException('VALIDATION_FAILED', 400, {
        fieldErrors: { dashboardCodes: ['请提交全部工作台的完整排序。'] },
      });
    }
    return this.repository.reorderDashboards(context, submitted, audit);
  }

  async setDefaults(
    context: TenantContext,
    input: { adminDashboardCode?: string; employeeDashboardCode?: string },
    audit: DashboardRequestMeta = { requestId: 'req_unknown' },
  ) {
    assertAdministrator(context);
    return this.repository.setDefaults(context, input, audit);
  }

  async saveDraft(
    context: TenantContext,
    dashboardCode: string,
    input: { expectedVersion: number; configuration: unknown },
    audit: DashboardRequestMeta = { requestId: 'req_unknown' },
  ): Promise<DashboardDefinitionRecord> {
    assertAdministrator(context);
    const draft = parseDraft(input.configuration);
    const saved = await this.repository.saveDraft(
      context,
      dashboardCode,
      input.expectedVersion,
      draft,
      audit,
    );
    if (!saved) {
      const current = await this.repository.getDefinition(
        context,
        dashboardCode,
      );
      throw versionConflict(current?.draftVersion);
    }
    return saved;
  }

  async preview(
    context: TenantContext,
    dashboardCode: string,
    input: {
      expectedVersion: number;
      period: { from: Date; to: Date };
    },
  ): Promise<DashboardRuntimeResult> {
    assertAdministrator(context);
    const [{ draft, catalog }, timezone] = await Promise.all([
      this.loadSavedDraft(context, dashboardCode, input.expectedVersion),
      this.loadTenantTimezone(context),
    ]);
    const publication = compileOrReject(draft, catalog);
    return this.engine.evaluate({
      publication,
      catalog,
      context,
      period: dashboardPeriod({ ...input.period, timezone }),
      preview: true,
    });
  }

  async publish(
    context: TenantContext,
    dashboardCode: string,
    input: { expectedVersion: number },
    audit: DashboardRequestMeta = { requestId: 'req_unknown' },
  ): Promise<DashboardPublicationSummary> {
    assertAdministrator(context);
    const { draft, catalog } = await this.loadSavedDraft(
      context,
      dashboardCode,
      input.expectedVersion,
    );
    const compiled = compileOrReject(draft, catalog);
    const outcome = await this.repository.publishDraft(
      context,
      dashboardCode,
      input.expectedVersion,
      compiled,
      context.memberId,
      audit,
    );
    if (outcome.kind === 'VERSION_CONFLICT') throw versionConflict();
    if (outcome.kind === 'CATALOG_CHANGED') {
      throw new ApiException('DASHBOARD_CATALOG_CHANGED', 409);
    }
    return publicationSummary(outcome.publication);
  }

  async getOverview(
    context: TenantContext,
    input: {
      from: Date;
      to: Date;
      dashboardCode?: string;
      compare?: 'previous';
    },
  ): Promise<DashboardOverview> {
    const [timezone, dashboards, defaults] = await Promise.all([
      this.loadTenantTimezone(context),
      this.repository.listDashboards(context),
      this.repository.getDefaults(context),
    ]);
    const period = dashboardPeriod({ ...input, timezone });
    const requested = input.dashboardCode;
    const fallback =
      context.role === 'TENANT_ADMIN'
        ? defaults.adminDashboardCode
        : defaults.employeeDashboardCode;
    const visible = dashboards.filter((dashboard) =>
      context.role === 'TENANT_ADMIN'
        ? dashboard.status === 'ACTIVE'
        : dashboard.status === 'ACTIVE' &&
          dashboard.hasPublishedVersion &&
          isDashboardVisibleTo(dashboard, context.role),
    );
    const selected =
      visible.find((dashboard) => dashboard.code === requested) ??
      visible.find((dashboard) => dashboard.code === fallback) ??
      visible[0];
    if (!selected) {
      return {
        state: 'UNCONFIGURED',
        role: context.role,
        title: DEFAULT_DASHBOARD_NAME,
        dashboards: visible,
        period,
        widgets: [],
      };
    }
    const publication = await this.repository.getActivePublication(
      context,
      selected.code,
    );
    if (!publication) {
      return {
        state: 'UNCONFIGURED',
        role: context.role,
        title: selected.name,
        dashboardCode: selected.code,
        dashboards: visible,
        period,
        widgets: [],
      };
    }
    // Only legacy definitions need a catalog to compile. Runtime access for
    // bound objects is still resolved from current permissions by the engine.
    const catalog =
      publication.configuration.kind === 'LEGACY'
        ? await this.repository.listPublishedObjects(context)
        : [];
    const result = await this.engine.evaluate({
      publication: publication.configuration,
      catalog,
      context,
      period,
      preview: false,
      compare: input.compare,
    });
    return {
      state: 'READY',
      role: context.role,
      dashboardCode: selected.code,
      dashboards: visible,
      publication: publicationSummary(publication),
      ...result,
    };
  }

  async getMetricRecords(
    context: TenantContext,
    input: {
      dashboardCode: string;
      widgetId: string;
      optionKey?: string;
      cursor?: string;
      publicationId: string;
      from: Date;
      to: Date;
    },
  ): Promise<DashboardMetricRecords> {
    // Never substitute a fallback dashboard on drill-down.
    const visible = await this.list(context);
    if (
      !visible.some(
        (item) =>
          item.code === input.dashboardCode &&
          item.status === 'ACTIVE' &&
          item.hasPublishedVersion,
      )
    ) {
      throw new ApiException('DASHBOARD_NOT_FOUND', 404);
    }
    const publication = await this.repository.getActivePublication(
      context,
      input.dashboardCode,
    );
    if (!publication || publication.id !== input.publicationId) {
      throw new ApiException('DASHBOARD_NOT_FOUND', 404);
    }
    const timezone = await this.loadTenantTimezone(context);
    const period = dashboardPeriod({
      from: input.from,
      to: input.to,
      timezone,
    });
    // Prevent accidentally reusing a position across queries. This is not a
    // permission grant: the engine resolves current access on every page.
    const scope = createHash('sha256')
      .update(
        JSON.stringify([
          context.tenantId,
          context.memberId,
          publication.id,
          input.widgetId,
          period,
          ...(input.optionKey === undefined ? [] : [input.optionKey]),
        ]),
      )
      .digest('base64url');
    const { items, next } = await this.engine.metricRecords(
      {
        context,
        optionKey: input.optionKey,
        publication: publication.configuration,
        catalog:
          publication.configuration.kind === 'LEGACY'
            ? await this.repository.listPublishedObjects(context)
            : [],
        period,
      },
      input.widgetId,
      input.cursor ? decodeMetricCursor(input.cursor, scope) : undefined,
    );
    return {
      items,
      hasMore: !!next,
      nextCursor: next
        ? Buffer.from(
            [scope, next.updatedAt.toISOString(), next.id].join('|'),
          ).toString('base64url')
        : null,
    };
  }

  /** Shared published rules, always sourced from the employee default dashboard. */
  async getWorkMetrics(
    context: TenantContext,
    period: DashboardPeriod,
    memberId?: string,
  ): Promise<DashboardRuntimeResult> {
    const [dashboards, defaults] = await Promise.all([
      this.repository.listDashboards(context),
      this.repository.getDefaults(context),
    ]);
    const eligible = dashboards.filter(
      (d) =>
        d.status === 'ACTIVE' &&
        d.hasPublishedVersion &&
        isDashboardVisibleTo(d, 'EMPLOYEE'),
    );
    const selected =
      eligible.find((d) => d.code === defaults.employeeDashboardCode) ??
      eligible[0];
    const publication =
      selected &&
      (await this.repository.getActivePublication(context, selected.code));
    if (!publication || publication.configuration.kind === 'LEGACY') {
      return { title: '业务数据', period, widgets: [] };
    }
    return this.engine.evaluate({
      publication: publication.configuration,
      catalog: [],
      context,
      period,
      workReport: { memberId },
    });
  }

  private async loadSavedDraft(
    context: TenantContext,
    dashboardCode: string,
    expectedVersion: number,
  ) {
    const [definition, catalog] = await Promise.all([
      this.repository.getDefinition(context, dashboardCode),
      this.repository.listPublishedObjects(context),
    ]);
    if (!definition || definition.draftVersion !== expectedVersion) {
      throw versionConflict(definition?.draftVersion);
    }
    return { draft: definition.draftConfiguration, catalog };
  }

  private async requireDefinition(
    context: TenantContext,
    dashboardCode: string,
  ) {
    const [definition, dashboards] = await Promise.all([
      this.repository.getDefinition(context, dashboardCode),
      this.repository.listDashboards(context),
    ]);
    if (!definition) throw new ApiException('DASHBOARD_NOT_FOUND', 404);
    const listed = dashboards.find((item) => item.code === dashboardCode);
    return {
      ...definition,
      isDefaultAdmin: listed?.isDefaultAdmin ?? false,
      isDefaultEmployee: listed?.isDefaultEmployee ?? false,
    };
  }

  private async loadTenantTimezone(context: TenantContext): Promise<string> {
    const timezone = await this.repository.getTenantTimezone(context);
    if (!isValidTimeZone(timezone)) {
      throw new ApiException('INTERNAL_ERROR', 500, {
        message: '租户时区配置无效，请联系平台管理员。',
      });
    }
    return timezone;
  }
}

function assertAdministrator(context: TenantContext): void {
  if (context.role !== 'TENANT_ADMIN') {
    throw new ApiException('WORKSPACE_FORBIDDEN', 403);
  }
}

function parseDraft(value: unknown): DashboardDefinitionV2 {
  try {
    return normalizeDashboardDraft(parseDashboardDraft(value));
  } catch {
    throw new ApiException('VALIDATION_FAILED', 400, {
      fieldErrors: { configuration: ['Invalid dashboard definition.'] },
    });
  }
}

function compileOrReject(
  draft: DashboardDefinitionV2,
  catalog: DashboardCatalog,
): PublishedDashboardDefinitionV2 {
  const issues = validateDashboardDraft(draft, catalog);
  if (issues.length > 0) {
    throw new ApiException('VALIDATION_FAILED', 400, {
      fieldErrors: issuesToFieldErrors(issues),
    });
  }
  return compileDashboardPublication(draft, catalog);
}

function issuesToFieldErrors(
  issues: DashboardConfigurationIssue[],
): Record<string, string[]> {
  return Object.fromEntries(
    issues.map((issue) => [issue.path, [issue.message]]),
  );
}

function emptyDashboard(title: string): DashboardDefinitionV2 {
  return { schemaVersion: 2, title, widgets: [] };
}

function isUniqueViolation(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: string }).code === 'P2002'
  );
}

function versionConflict(currentVersion?: number): ApiException {
  return new ApiException('DASHBOARD_DRAFT_VERSION_CONFLICT', 409, {
    fieldErrors:
      currentVersion === undefined
        ? {}
        : { currentVersion: [String(currentVersion)] },
  });
}

function decodeMetricCursor(cursor: string, scope: string) {
  const bytes = Buffer.from(cursor, 'base64url');
  const [key, at, id, extra] = bytes.toString().split('|');
  const updatedAt = new Date(at);
  if (
    bytes.toString('base64url') !== cursor ||
    key !== scope ||
    extra !== undefined ||
    !isUUID(id) ||
    !Number.isFinite(updatedAt.getTime()) ||
    updatedAt.toISOString() !== at
  ) {
    throw new ApiException('VALIDATION_FAILED', 400);
  }
  return { updatedAt, id };
}

function dashboardPeriod(input: {
  from: Date;
  to: Date;
  timezone: string;
}): DashboardPeriod {
  return {
    from: input.from.toISOString(),
    to: input.to.toISOString(),
    timezone: input.timezone,
  };
}

function isValidTimeZone(value: string | null): value is string {
  if (!value) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(0);
    return true;
  } catch {
    return false;
  }
}

function publicationSummary(
  publication: DashboardPublicationRecord,
): DashboardPublicationSummary {
  return {
    id: publication.id,
    number: publication.number,
    sourceDraftVersion: publication.sourceDraftVersion,
    publishedAt: publication.publishedAt,
  };
}
