import { Inject, Injectable } from '@nestjs/common';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Prisma } from '@crm/database';
import { ApiException } from '../../../common/errors/api.exception';
import type { TenantContext } from '../../../common/tenancy/tenant-context';
import { inRecoveryMode } from '../../../config/recovery-mode';
import { DatabaseContextRunner } from '../../../infrastructure/database/context-runner';
import {
  RATE_LIMITER,
  type CallRateLimiter,
} from '../../../infrastructure/rate-limit/rate-limiter';
import {
  reportScope,
  callPeriods,
  durationFilter,
  teamRoster,
  selectedReports,
  groupFilter,
  teamCallReport,
  summarizeCalls,
  lastMissedCalls,
} from './telephony-reports';
import { AuthService } from '../../auth/auth.service';
import { AuditService } from '../../audit/audit.service';
import { PublishedObjectService } from '../../objects/published-object.service';
import {
  RecordsService,
  RECORDS_REPOSITORY,
  type RecordResponse,
} from '../../records/records.service';
import type { RecordsRepository } from '../../records/records.repository';
import {
  createRecordActivityCommand,
  requireVisibleRecord,
  projectRecord,
} from '../../records/record-command';
import { recordOwnerFilter } from '../../objects/record-read-scope';
import { recordFieldAccess } from '../../objects/effective-access';
import { isPoolPreview } from '../../records/record-visibility';
import {
  matchPhoneRecords,
  readPhoneTarget,
  requireConfigured,
  requireManual,
} from './telephony-targets';
import { csvCell } from '../../records/record-export';
import {
  lockMembers,
  lockRecordActivityTarget,
} from '../../records/record-ownership-locks';
import {
  allowance,
  readUsage,
  TelephonyLine,
  type LineMode,
  type LineRow,
  type Usage,
} from './telephony-line';
import {
  YunshengError,
  YunshengProvider,
  normalizePhone,
  recordingUrl,
} from './telephony-provider';
import { parseSupplierTime } from './telephony-hook';
import { seatUsable, TelephonySeats, type Seat } from './telephony-seats';
import type {
  SyncCallNoteDto,
  CallProtectionDto,
  CallCountsQueryDto,
  CreateTelephonyCallDto,
  SeatPhoneCodeDto,
  ChangeSeatPhoneDto,
  MyTelephonySeatDto,
  ManualTelephonyCallDto,
  TelephonyMatchesDto,
  LinkTelephonyCallDto,
  TelephonyNoteDto,
  TelephonyBindingResponseDto,
  TelephonyCallQueryDto,
  CallRankingQueryDto,
  CallPeriodQueryDto,
  TeamCallQueryDto,
  TelephonySummaryDto,
  TelephonyCallResponseDto,
  TelephonyHookDto,
  TelephonyPhoneFieldsDto,
  TelephonyReason,
  TelephonyRuntimeFieldDto,
  TelephonyRuntimeQueryDto,
  TelephonySettingsResponseDto,
  UpdateTelephonyBindingDto,
  UpdateTelephonySettingsDto,
} from './telephony.dto';

type TelephonyCall = Prisma.TelephonyCallGetPayload<Record<string, never>>;
type TelephonySettings = Prisma.TelephonySettingsGetPayload<
  Record<string, never>
>;
type TelephonyBinding = Prisma.TelephonyMemberBindingGetPayload<
  Record<string, never>
>;

const OPEN = ['REQUESTED', 'ACCEPTED', 'UNKNOWN'];
const OUTCOMES = ['CONNECTED', 'NOT_CONNECTED'];
/** An open call may be closed by hand only after the supplier had time to answer. */
const CLOSE_AFTER_MS = 60_000;
export const TELEPHONY_SYSTEM_USER = '00000000-0000-0000-0000-000000000000';
const REASON_TEXT: Record<TelephonyReason, string> = {
  NOT_ENABLED: '公司未开通电话外呼',
  PLATFORM_NOT_READY: '通话线路暂不可用，请联系管理员',
  MINUTES_EXHAUSTED: '本月通话分钟已用完，请联系管理员',
  MEMBER_NOT_CONFIGURED: '外呼坐席尚未就绪，请联系管理员',
};

function accountRef(appKey: string) {
  return createHash('sha256').update(appKey).digest('hex');
}

function verifiedNumber(binding: TelephonyBinding | null, line: LineRow) {
  return line.mode === 'YUNSHENG' &&
    binding &&
    binding.seatId === binding.phone &&
    binding.callbackAccountRef === accountRef(line.appKey)
    ? binding.callbackNumber
    : null;
}

function admin(context: TenantContext) {
  if (context.role !== 'TENANT_ADMIN')
    throw new ApiException('WORKSPACE_FORBIDDEN', 403);
}
function fieldsOf(
  settings: TelephonySettings | null,
): TelephonyPhoneFieldsDto[] {
  return (settings?.phoneFields ?? []) as unknown as TelephonyPhoneFieldsDto[];
}
function unavailable(reason: TelephonyReason): never {
  throw new ApiException('VALIDATION_FAILED', 503, {
    message: `电话外呼不可用：${REASON_TEXT[reason]}`,
    fieldErrors: { telephony: [reason] },
  });
}
function notEnabled(): never {
  throw new ApiException('WORKSPACE_FORBIDDEN', 403, {
    message: '公司未开通电话外呼，请联系平台管理员。',
    fieldErrors: { telephony: ['NOT_ENABLED'] },
  });
}
function maskPhone(phone?: string | null) {
  return phone && /^\d{11}$/.test(phone)
    ? phone.slice(0, 3) + '****' + phone.slice(-4)
    : '';
}

function seatsFull(seats: number): never {
  throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
    message: `坐席已满：套餐含 ${seats} 个坐席，已全部开出。如需更多坐席，请联系平台管理员。`,
    fieldErrors: { telephony: ['TELEPHONY_SEATS_FULL'] },
  });
}
function duration(seconds: number | null) {
  if (!seconds) return '';
  const minutes = Math.floor(seconds / 60);
  return `，通话 ${minutes ? `${minutes} 分 ` : ''}${seconds % 60} 秒`;
}

@Injectable()
export class TelephonyService {
  constructor(
    private readonly runner: DatabaseContextRunner,
    private readonly objects: PublishedObjectService,
    private readonly records: RecordsService,
    private readonly audit: AuditService,
    private readonly auth: AuthService,
    private readonly provider: YunshengProvider,
    private readonly line: TelephonyLine,
    private readonly seats: TelephonySeats,
    @Inject(RATE_LIMITER) private readonly limiter: CallRateLimiter,
    @Inject(RECORDS_REPOSITORY) private readonly repository: RecordsRepository,
  ) {}

  private async lock(tx: Prisma.TransactionClient, key: string) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }
  private async publicSettings(
    tx: Prisma.TransactionClient,
    tenantId: string,
  ): Promise<TelephonySettingsResponseDto> {
    const settings = await tx.telephonySettings.findUnique({
      where: { tenantId },
    });
    const usage = await readUsage(tx, tenantId);
    const line = await this.line.read(tx);
    return {
      mode: line.mode,
      version: settings?.version ?? 0,
      phoneFields: fieldsOf(settings),
      plan: usage.planId
        ? {
            name: usage.planName ?? '',
            seats: usage.seats,
            monthlyMinutes: usage.monthlyMinutes,
          }
        : null,
      usage: {
        month: usage.month,
        usedMinutes: usage.usedMinutes,
        extraMinutes: usage.extraMinutes,
        allowance: allowance(usage),
        seatsEnabled: usage.seatsEnabled,
      },
      lineReady: this.line.problems(line).length === 0,
      phoneVerification: this.phoneVerification(line),
    };
  }
  private phoneVerification(line: LineRow) {
    const delivery = this.auth.seatDelivery;
    // A development code must never authorize provisioning on a real line.
    return line.mode === 'YUNSHENG' && delivery !== 'SMS' ? null : delivery;
  }

  private seatView(
    binding: TelephonyBinding | null,
    line: LineRow,
  ): MyTelephonySeatDto {
    const callbackNumber = verifiedNumber(binding, line);
    const seatExists = binding && seatUsable(binding.seatId, line.mode);
    return {
      enabled: !!binding?.enabled,
      version: binding?.version ?? 0,
      allowPhoneChange: !!(binding?.enabled && binding.allowPhoneChange),
      callbackNumber,
      phoneVerification: this.phoneVerification(line),
      status: binding?.seatError
        ? 'FAILED'
        : seatExists && (line.mode === 'MOCK' || callbackNumber)
          ? 'READY'
          : binding?.enabled && seatExists
            ? 'PENDING'
            : 'NONE',
    };
  }

  private bindingView(
    member: { id: string; displayName: string; status: string },
    binding: TelephonyBinding | null,
    line: LineRow,
  ): TelephonyBindingResponseDto {
    const seat = this.seatView(binding, line);
    return {
      memberId: member.id,
      displayName: member.displayName,
      status: member.status,
      version: binding?.version ?? 0,
      enabled: binding?.enabled ?? false,
      allowManual: binding?.allowManual ?? false,
      phone: binding?.phone ?? '',
      allowPhoneChange: seat.allowPhoneChange,
      callbackNumber: seat.callbackNumber,
      seatStatus: seat.status,
      seatError: binding?.seatError ?? null,
    };
  }

  settings(context: TenantContext) {
    admin(context);
    return this.runner.withTenant(context, (tx) =>
      this.publicSettings(tx, context.tenantId),
    );
  }

  async updateSettings(
    context: TenantContext,
    input: UpdateTelephonySettingsDto,
  ) {
    admin(context);
    if (
      new Set(input.phoneFields.map((entry) => entry.objectCode)).size !==
      input.phoneFields.length
    )
      throw new ApiException('VALIDATION_FAILED', 400);
    for (const entry of input.phoneFields) {
      const { schema } = await this.objects.resolveRuntimeSchema(
        context,
        entry.objectCode,
      );
      if (
        entry.fieldKeys.some(
          (key) =>
            !schema.fields.some(
              (field) =>
                field.fieldKey === key &&
                ['PHONE', 'TEXT'].includes(field.type),
            ),
        )
      )
        throw new ApiException('FIELD_INVALID', 400);
    }
    return this.runner.withTenant(context, async (tx) => {
      await this.lock(tx, `${context.tenantId}:telephony-settings`);
      if (!(await readUsage(tx, context.tenantId)).planId) notEnabled();
      const current = await tx.telephonySettings.findUnique({
        where: { tenantId: context.tenantId },
      });
      if ((current?.version ?? 0) !== input.version)
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409);
      const data = {
        version: input.version + 1,
        phoneFields: input.phoneFields
          .filter((entry) => entry.fieldKeys.length)
          .map(({ objectCode, fieldKeys }) => ({
            objectCode,
            fieldKeys,
          })) as unknown as Prisma.InputJsonValue,
      };
      const saved = await tx.telephonySettings.upsert({
        where: { tenantId: context.tenantId },
        create: { tenantId: context.tenantId, ...data },
        update: data,
      });
      await this.audit.append(tx, {
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'telephony.settings_updated',
        resourceType: 'telephony_settings',
        resourceId: context.tenantId,
        requestId: randomUUID(),
        after: { version: saved.version },
      });
      return this.publicSettings(tx, context.tenantId);
    });
  }

  members(context: TenantContext, groupId?: string) {
    admin(context);
    return this.runner.withTenant(context, async (tx) => {
      const [members, bindings] = await Promise.all([
        tx.tenantMember.findMany({
          where: {
            tenantId: context.tenantId,
            ...(groupId ? groupFilter(groupId) : {}),
          },
          include: { user: { select: { displayName: true } } },
          orderBy: { createdAt: 'asc' },
        }),
        tx.telephonyMemberBinding.findMany({
          where: { tenantId: context.tenantId },
        }),
      ]);
      const line = await this.line.read(tx);
      return {
        members: members.map((member) =>
          this.bindingView(
            {
              id: member.id,
              displayName: member.displayName ?? member.user.displayName,
              status: member.status,
            },
            bindings.find((entry) => entry.memberId === member.id) ?? null,
            line,
          ),
        ),
      };
    });
  }

  private phoneChangeScope(
    context: TenantContext,
    binding: TelephonyBinding | null,
    line: LineRow,
    usage: Usage,
    input: SeatPhoneCodeDto,
  ) {
    if (!usage.planId) notEnabled();
    if (!binding?.enabled || !binding.allowPhoneChange)
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403, {
        message: '请联系公司管理员开启自助换号。',
      });
    if (binding.version !== input.version || input.mode !== line.mode)
      throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
        message: '坐席或线路已更新，请重新核对。',
      });
    if (binding.phone === normalizePhone(input.phone))
      throw new ApiException('FIELD_INVALID', 400, {
        message: '请输入与当前接听手机不同的新号码。',
      });
    if (!this.phoneVerification(line))
      throw new ApiException('VALIDATION_FAILED', 503, {
        message: '坐席换号短信尚未配置，请联系管理员。',
      });
    if (this.line.problems(line).length) unavailable('PLATFORM_NOT_READY');
    return accountRef(
      JSON.stringify([
        context.tenantId,
        context.memberId,
        context.userId,
        binding.version,
        line.mode,
        line.appKey,
      ]),
    );
  }

  async requestSeatCode(
    context: TenantContext,
    input: SeatPhoneCodeDto,
    ip: string,
  ) {
    const scope = await this.runner.withTenant(context, async (tx) => {
      await lockMembers(tx, context);
      return this.phoneChangeScope(
        context,
        await this.binding(tx, context),
        await this.line.read(tx),
        await readUsage(tx, context.tenantId),
        input,
      );
    });
    return this.auth.requestSeatCode(input.phone, scope, context.userId, ip);
  }

  async verifiedPhones(context: TenantContext) {
    return this.runner.withTenant(context, async (tx) => {
      const binding = await this.binding(tx, context);
      const line = await this.line.read(tx);
      if (
        !binding?.enabled ||
        !binding.allowPhoneChange ||
        line.mode !== 'YUNSHENG'
      )
        return [];
      const rows = await tx.telephonyVerifiedPhone.findMany({
        where: {
          tenantId: context.tenantId,
          memberId: context.memberId,
          accountRef: accountRef(line.appKey),
          phone: { not: binding.phone },
        },
        select: { phone: true },
        orderBy: { verifiedAt: 'desc' },
      });
      return rows.map((row) => row.phone);
    });
  }

  async changeSeatPhone(context: TenantContext, input: ChangeSeatPhoneDto) {
    const lease =
      'telephony-change:' + context.tenantId + ':' + context.memberId;
    const owner = randomUUID();
    if (!(await this.limiter.acquire(lease, owner, 90)))
      throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
        message: '换号正在处理中，请稍后查看坐席状态。',
      });
    try {
      return await this.saveMember(
        context,
        context.memberId,
        { enabled: true, phone: input.phone, version: input.version },
        input,
      );
    } finally {
      await this.limiter.release(lease, owner);
    }
  }

  updateMember(
    context: TenantContext,
    memberId: string,
    input: UpdateTelephonyBindingDto,
  ) {
    admin(context);
    return this.saveMember(context, memberId, input);
  }

  /**
   * Turns calling on or off for a member. Turning it on makes sure the member
   * has a supplier seat: check, then call the supplier outside any
   * transaction, then save under the company lock with a fresh seat count.
   */
  private async saveMember(
    context: TenantContext,
    memberId: string,
    input: UpdateTelephonyBindingDto,
    selfChange?: ChangeSeatPhoneDto,
  ) {
    const phone = input.phone ? normalizePhone(input.phone) : '';
    if (input.enabled && !phone)
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '开启外呼前请填写接听手机。',
      });
    const where = {
      tenantId_memberId: { tenantId: context.tenantId, memberId },
    };
    const target = input.enabled ? memberId : undefined;
    const before = await this.runner.withTenant(context, async (tx) => {
      await lockMembers(tx, context, target);
      const member = await tx.tenantMember.findFirst({
        where: { tenantId: context.tenantId, id: memberId },
        include: { user: { select: { displayName: true } } },
      });
      if (!member) throw new ApiException('OWNER_INVALID', 400);
      const current = await tx.telephonyMemberBinding.findUnique({ where });
      if ((current?.version ?? 0) !== input.version)
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409);
      const usage = await readUsage(tx, context.tenantId);
      if (input.enabled) {
        if (!usage.planId) notEnabled();
        if (!current?.enabled && usage.seatsEnabled >= usage.seats)
          seatsFull(usage.seats);
      }
      const line = await this.line.read(tx);
      const scope = selfChange
        ? this.phoneChangeScope(context, current, line, usage, selfChange)
        : null;
      return { member, current, line, scope };
    });
    // The first seat has no binding version to invalidate. A suspension and
    // return during supplier I/O must invalidate that in-flight grant too.
    const lockForSave = async (tx: Prisma.TransactionClient) => {
      await this.lock(tx, `${context.tenantId}:telephony`);
      await lockMembers(tx, context, target);
      if (
        input.enabled &&
        !(await tx.tenantMember.count({
          where: {
            tenantId: context.tenantId,
            id: memberId,
            sessionsValidAfter: before.member.sessionsValidAfter,
          },
        }))
      )
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409);
    };
    if (selfChange && before.scope)
      await this.auth.consumeSeatCode(phone, before.scope, selfChange.code);
    const displayName =
      before.member.displayName ?? before.member.user.displayName;
    // Changing a local permission must not call the seat provisioning API.
    const permissionOnly =
      before.current?.enabled &&
      input.enabled &&
      before.current.phone === phone &&
      ((input.allowManual !== undefined &&
        before.current.allowManual !== input.allowManual) ||
        (input.allowPhoneChange !== undefined &&
          before.current.allowPhoneChange !== input.allowPhoneChange));
    let seat: Seat | null = null;
    if (input.enabled && !permissionOnly) {
      if (this.line.problems(before.line).length)
        unavailable('PLATFORM_NOT_READY');
      try {
        seat = await this.provisionSeat(
          context,
          before.line,
          before.current,
          displayName,
          phone,
        );
      } catch (error) {
        if (!(error instanceof YunshengError)) throw error;
        if (selfChange)
          throw new ApiException('VALIDATION_FAILED', 400, {
            message:
              '新号码未完成线路绑定，原接听手机保持不变。请联系公司管理员核对线路后重新验证。',
            fieldErrors: { seat: ['TELEPHONY_SEAT_FAILED'] },
          });
        const seatError = error.reason.slice(0, 200);
        await this.runner.withTenant(context, async (tx) => {
          await lockForSave(tx);
          const latest = await tx.telephonyMemberBinding.findUnique({ where });
          const line = await this.line.read(tx);
          if (
            (latest?.version ?? 0) !== input.version ||
            line.mode !== before.line.mode ||
            line.appKey !== before.line.appKey
          )
            throw new ApiException('CONFIG_VERSION_CONFLICT', 409);
          await tx.telephonyMemberBinding.upsert({
            where,
            create: { tenantId: context.tenantId, memberId, seatError },
            update: {
              seatError,
              ...(latest?.phone === phone
                ? { callbackNumber: null, callbackAccountRef: null }
                : {}),
            },
          });
        });
        throw new ApiException('VALIDATION_FAILED', 400, {
          message: `云升：${seatError}`,
          fieldErrors: { seat: ['TELEPHONY_SEAT_FAILED'] },
        });
      }
    }
    const saved = await this.runner.withTenant(context, async (tx) => {
      await lockForSave(tx);
      const current = await tx.telephonyMemberBinding.findUnique({ where });
      if ((current?.version ?? 0) !== input.version)
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409);
      const line = await this.line.read(tx);
      if (
        seat &&
        (line.mode !== before.line.mode || line.appKey !== before.line.appKey)
      )
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
          message: '平台线路已变化，请重新确认坐席。',
        });
      const usage = await readUsage(tx, context.tenantId);
      if (selfChange)
        this.phoneChangeScope(context, current, line, usage, selfChange);
      // Someone may have taken the last seat while the supplier was working;
      // keep the seat it made, but leave calling off.
      const full =
        input.enabled &&
        !current?.enabled &&
        (!usage.planId || usage.seatsEnabled >= usage.seats);
      const data = {
        version: input.version + 1,
        enabled: input.enabled && !full,
        allowPhoneChange:
          input.enabled &&
          !full &&
          (input.allowPhoneChange ?? current?.allowPhoneChange ?? false),
        allowManual:
          input.enabled &&
          !full &&
          (input.allowManual ?? current?.allowManual ?? false),
        phone,
        seatError: permissionOnly ? current?.seatError : null,
        ...(seat
          ? {
              seatId: seat.seatId,
              callbackNumber: seat.callbackNumber,
              callbackAccountRef: seat.callbackNumber
                ? accountRef(line.appKey)
                : null,
              seatCreatedAt:
                current?.seatId === seat.seatId && current.seatCreatedAt
                  ? current.seatCreatedAt
                  : new Date(),
            }
          : {}),
      };
      const binding = await tx.telephonyMemberBinding.upsert({
        where,
        create: { tenantId: context.tenantId, memberId, ...data },
        update: data,
      });
      if (!full && seat?.callbackNumber && verifiedNumber(binding, line)) {
        const key = {
          tenantId: context.tenantId,
          memberId,
          accountRef: accountRef(line.appKey),
          phone,
        };
        await tx.telephonyVerifiedPhone.upsert({
          where: { tenantId_memberId_accountRef_phone: key },
          create: key,
          update: { verifiedAt: new Date() },
        });
      }
      await this.audit.append(tx, {
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: selfChange
          ? 'telephony.seat_phone_changed'
          : 'telephony.member_updated',
        resourceType: 'telephony_member',
        resourceId: memberId,
        requestId: randomUUID(),
        after: {
          enabled: binding.enabled,
          allowManual: binding.allowManual,
          allowPhoneChange: binding.allowPhoneChange,
          version: binding.version,
          ...(selfChange
            ? { phoneSuffix: phone.slice(-4) }
            : { seatId: binding.seatId || null }),
        },
      });
      return { binding, full, usage, line };
    });
    if (saved.full) {
      if (!saved.usage.planId) notEnabled();
      seatsFull(saved.usage.seats);
    }
    return this.bindingView(
      { id: memberId, displayName, status: before.member.status },
      saved.binding,
      saved.line,
    );
  }

  private async provisionSeat(
    context: TenantContext,
    line: LineRow,
    current: TelephonyBinding | null,
    name: string,
    phone: string,
  ) {
    if (line.mode === 'MOCK')
      return this.seats.ensure(line, current, { name }, phone);
    // The same supplier user may be enabled from different CRM companies. Serialize
    // changes to its assignment without holding a DB transaction over the network.
    const key =
      'telephony-seat:' + accountRef(JSON.stringify([line.appKey, phone]));
    const owner = randomUUID();
    if (!(await this.limiter.acquire(key, owner, 90)))
      throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
        message: '该接听手机正在开通，请稍后重试。',
      });
    try {
      let seat: Seat;
      try {
        seat = await this.seats.ensure(
          line,
          current?.callbackAccountRef === accountRef(line.appKey)
            ? current
            : null,
          { name },
          phone,
        );
      } catch (error) {
        if (error instanceof YunshengError && error.userProvisioned)
          await this.noteProvision(context, phone);
        throw error;
      }
      await this.noteProvision(context, phone);
      return seat;
    } finally {
      await this.limiter.release(key, owner);
    }
  }

  private noteProvision(context: TenantContext, phone: string) {
    return this.runner.withTenant(context, async (tx) => {
      await lockMembers(tx, context);
      const [result] = await tx.$queryRaw<
        { ok: boolean }[]
      >`SELECT telephony_note_provision(${context.memberId}::uuid,${phone}) AS ok`;
      if (!result.ok) throw new ApiException('CONFIG_VERSION_CONFLICT', 409);
    });
  }

  /** The first unmet condition, in the order the specification lists them. */
  private reason(
    usage: Usage,
    line: LineRow,
    binding: TelephonyBinding | null,
  ): TelephonyReason | null {
    if (!usage.planId) return 'NOT_ENABLED';
    if (this.line.problems(line).length) return 'PLATFORM_NOT_READY';
    if (usage.usedMinutes >= allowance(usage)) return 'MINUTES_EXHAUSTED';
    if (
      !binding?.enabled ||
      !binding.phone ||
      !seatUsable(binding.seatId, line.mode) ||
      (line.mode === 'YUNSHENG' && !verifiedNumber(binding, line))
    )
      return 'MEMBER_NOT_CONFIGURED';
    return null;
  }

  async runtime(context: TenantContext, query: TelephonyRuntimeQueryDto) {
    if (query.recordId && !query.objectCode)
      throw new ApiException('VALIDATION_FAILED', 400);
    const { settings, binding, open, usage, line, history, roster } =
      await this.runner.withTenant(context, async (tx) => ({
        settings: await tx.telephonySettings.findUnique({
          where: { tenantId: context.tenantId },
        }),
        binding: await tx.telephonyMemberBinding.findUnique({
          where: {
            tenantId_memberId: {
              tenantId: context.tenantId,
              memberId: context.memberId,
            },
          },
        }),
        open: query.recordId
          ? await tx.telephonyCall.findMany({
              where: {
                tenantId: context.tenantId,
                actorMemberId: context.memberId,
                recordId: query.recordId,
                status: { in: OPEN },
              },
              select: { id: true, calleePhone: true },
            })
          : [],
        usage: await readUsage(tx, context.tenantId),
        line: await this.line.read(tx),
        roster: query.objectCode ? [] : await teamRoster(tx, context),
        history: await tx.telephonyCall.findFirst({
          where: { tenantId: context.tenantId },
          select: { id: true },
        }),
      }));
    let fields: TelephonyRuntimeFieldDto[] = [];
    if (query.objectCode && usage.planId) {
      const { visibleSchema } = await this.objects.resolveRuntimeSchema(
        context,
        query.objectCode,
      );
      const record = query.recordId
        ? await this.records.detail(context, query.objectCode, query.recordId)
        : null;
      const configured =
        fieldsOf(settings).find(
          (entry) => entry.objectCode === query.objectCode,
        )?.fieldKeys ?? [];
      const openByNumber = new Map(
        open.map((call) => [call.calleePhone, call.id]),
      );
      fields = visibleSchema.fields
        .filter(
          (field) =>
            configured.includes(field.fieldKey) &&
            ['PHONE', 'TEXT'].includes(field.type) &&
            (record
              ? Object.hasOwn(record.values, field.fieldKey)
              : field.access !== 'HIDDEN' ||
                (visibleSchema.groupFieldAccess?.[field.fieldKey] ??
                  'HIDDEN') !== 'HIDDEN'),
        )
        .map(({ fieldKey, label }) => {
          const value = record?.values[fieldKey];
          const openCallId =
            typeof value === 'string'
              ? openByNumber.get(value.replace(/^\+86/, ''))
              : undefined;
          return { fieldKey, label, ...(openCallId && { openCallId }) };
        });
    }
    const reason = this.reason(usage, line, binding);
    const openIds = new Set(
      fields.flatMap((field) => (field.openCallId ? [field.openCallId] : [])),
    );
    return {
      enabled: Boolean(usage.planId),
      hasHistory: Boolean(history),
      hasDirectReports: roster.length > 0,
      teamGroups: Array.from(
        new Map(
          roster.flatMap((m) => [
            [m.groupId, m.groupName] as const,
            ...(m.parentId && m.parentName
              ? [[m.parentId, m.parentName] as const]
              : []),
          ]),
        ),
        ([id, name]) => ({ id, name }),
      ),
      seat: binding && usage.planId ? this.seatView(binding, line) : null,
      allowManual: Boolean(
        usage.planId && binding?.enabled && binding.allowManual,
      ),
      mode: line.mode,
      available: reason === null,
      reason,
      callerPhone: binding?.phone || null,
      liveEnabled: this.line.liveEnabled(),
      openCallId: openIds.size === 1 ? [...openIds][0] : null,
      fields,
    };
  }

  async callCounts(
    context: TenantContext,
    { objectCode, recordIds }: CallCountsQueryDto,
  ) {
    const initial = await this.objects.resolveRuntimeSchema(
      context,
      objectCode,
    );
    const { tenantId, memberId } = context;
    return this.repository.withTenantTransaction(
      context,
      async ({ tx, store }) => {
        const { schema, access } = await store.resolveCurrentObject(initial);
        if (!access.canRead || access.readScope === 'NONE' || !recordIds.length)
          return [];
        const settings = await tx.telephonySettings.findUnique({
          where: { tenantId },
        });
        const configured = fieldsOf(settings).find(
          (entry) => entry.objectCode === objectCode,
        )?.fieldKeys;
        const keys = schema.fields
          .filter(
            (field) =>
              configured?.includes(field.fieldKey) &&
              ['PHONE', 'TEXT'].includes(field.type),
          )
          .map((field) => field.fieldKey);
        if (!keys.length) return [];
        const objectId = schema.object.id;
        const records = await tx.record.findMany({
          where: {
            tenantId,
            objectId,
            id: { in: recordIds },
            deletedAt: null,
            ownerMemberId: recordOwnerFilter(access, memberId),
            ...(context.role !== 'TENANT_ADMIN' && { inPublicPool: false }),
          },
          select: {
            id: true,
            ownerMemberId: true,
            inPublicPool: true,
            data: true,
          },
        });
        // GROUP permissions can differ per row, even for identical numbers.
        const visible = new Map<string, Set<string>>();
        for (const row of records) {
          const fields = recordFieldAccess(access, row);
          const data = row.data as Record<string, unknown>;
          const allowed = keys.filter((key) => {
            const value = data[key];
            return (
              (fields[key] ?? 'HIDDEN') !== 'HIDDEN' &&
              typeof value === 'string' &&
              /^(\+86)?1[3-9]\d{9}$/.test(value)
            );
          });
          if (allowed.length) visible.set(row.id, new Set(allowed));
        }
        if (!visible.size) return [];
        const { mode } = await this.line.read(tx);
        const groups = await tx.telephonyCall.groupBy({
          by: ['recordId', 'fieldKey'],
          where: {
            tenantId,
            objectId,
            mode,
            recordId: { in: [...visible.keys()] },
            fieldKey: { in: keys },
          },
          _count: { _all: true },
        });
        return groups.flatMap(({ recordId, fieldKey, _count }) =>
          recordId && fieldKey && visible.get(recordId)?.has(fieldKey)
            ? [{ recordId, fieldKey, count: _count._all }]
            : [],
        );
      },
    );
  }

  async matches(context: TenantContext, value: string) {
    const phone = normalizePhone(value);
    const fields = await this.runner.withTenant(context, async (tx) => {
      requireManual(await this.binding(tx, context));
      if (!(await readUsage(tx, context.tenantId)).planId) notEnabled();
      return fieldsOf(
        await tx.telephonySettings.findUnique({
          where: { tenantId: context.tenantId },
        }),
      );
    });
    const matches: TelephonyMatchesDto = { items: [], createTargets: [] };
    for (const entry of fields) {
      if (!entry.fieldKeys.length) continue;
      try {
        const initial = await this.objects.resolveRuntimeSchema(
          context,
          entry.objectCode,
        );
        const result = await this.repository.withTenant(context, (store) =>
          matchPhoneRecords(
            store,
            initial,
            context,
            entry,
            phone,
            10 - matches.items.length,
          ),
        );
        matches.items.push(...result.items);
        matches.createTargets.push(...result.createTargets);
      } catch (error) {
        // Configured objects may have been archived or become inaccessible.
        if (!(
          error instanceof ApiException &&
          [403, 404].includes(error.getStatus())
        ))
          throw error;
      }
    }
    return matches;
  }

  private binding(tx: Prisma.TransactionClient, context: TenantContext) {
    return tx.telephonyMemberBinding.findUnique({
      where: {
        tenantId_memberId: {
          tenantId: context.tenantId,
          memberId: context.memberId,
        },
      },
    });
  }

  async createCall(
    context: TenantContext,
    input: CreateTelephonyCallDto | ManualTelephonyCallDto,
  ) {
    const target = 'objectCode' in input ? input : null;
    const manual = target === null;
    const initial = target
      ? await this.objects.resolveRuntimeSchema(context, target.objectCode)
      : null;
    const result = await this.repository.withTenantTransaction(
      context,
      async ({ tx, store }) => {
        await this.lock(
          tx,
          `${context.tenantId}:telephony-call:${context.memberId}`,
        );
        await lockMembers(tx, context);
        const destination =
          target && initial
            ? await readPhoneTarget(
                store,
                initial,
                context,
                target,
                target.followUpId ? 'UPDATE' : 'READ',
              )
            : null;
        const existing = await tx.telephonyCall.findUnique({
          where: {
            tenantId_actorMemberId_requestId: {
              tenantId: context.tenantId,
              actorMemberId: context.memberId,
              requestId: input.requestId,
            },
          },
        });
        if (existing) {
          if (
            existing.manual !== manual ||
            (target
              ? existing.recordId !== target.recordId ||
                existing.objectCode !== target.objectCode ||
                existing.fieldKey !== target.fieldKey
              : existing.calleePhone !==
                  normalizePhone(input.confirmation.calleePhone) ||
                existing.callerPhone !==
                  normalizePhone(input.confirmation.callerPhone) ||
                existing.mode !== input.confirmation.mode)
          )
            throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
              message: '幂等键已用于其他拨号请求。',
            });
          return {
            call: existing,
            fresh: false,
            line: null,
            bindingVersion: null,
          };
        }
        const [settings, binding] = await Promise.all([
          tx.telephonySettings.findUnique({
            where: { tenantId: context.tenantId },
          }),
          this.binding(tx, context),
        ]);
        if (target?.followUpId) {
          // Same lock order as a follow-up update: member, record, task.
          const [task] = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT id FROM record_follow_ups
            WHERE tenant_id = ${context.tenantId}::uuid AND id = ${target.followUpId}::uuid
              AND record_id = ${target.recordId}::uuid AND assignee_member_id = ${context.memberId}::uuid
              AND version = ${target.followUpVersion} AND status = 'OPEN'
            FOR UPDATE`;
          if (!task)
            throw new ApiException('RECORD_VERSION_CONFLICT', 409, {
              message: '这条跟进待办已发生变化，请刷新待办或跳过本条。',
            });
        }
        if (!target) requireManual(binding);
        const usage = await readUsage(tx, context.tenantId);
        const line = await this.line.read(tx);
        const reason = this.reason(usage, line, binding);
        if (!binding || !binding.phone)
          unavailable(reason ?? 'MEMBER_NOT_CONFIGURED');
        if (target) requireConfigured(fieldsOf(settings), target);
        // A replay above returns its durable target. Only a missing request must
        // still match the tuple explicitly reviewed by the client.
        const callerPhone = normalizePhone(binding.phone);
        const confirmedPhone = normalizePhone(input.confirmation.calleePhone);
        const calleePhone = destination
          ? normalizePhone(destination.value)
          : confirmedPhone;
        if (
          input.confirmation.mode !== line.mode ||
          normalizePhone(input.confirmation.callerPhone) !== callerPhone ||
          confirmedPhone !== calleePhone
        )
          throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
            message: '拨打信息已变化，请重新核对后确认。',
            fieldErrors: { confirmation: ['TELEPHONY_CONFIRMATION_CHANGED'] },
          });
        if (reason) unavailable(reason);
        const blocking = await tx.telephonyCall.findFirst({
          where: {
            tenantId: context.tenantId,
            actorMemberId: context.memberId,
            ...(target
              ? { OR: [{ recordId: target.recordId }, { recordId: null }] }
              : {}),
            calleePhone,
            status: { in: OPEN },
          },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          select: { id: true },
        });
        if (blocking)
          throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
            message: '这个号码还有一通未结束的电话，请在通话记录中查看。',
            fieldErrors: {
              call: ['TELEPHONY_CALL_OPEN'],
              openCallId: [blocking.id],
            },
          });
        const call = await tx.telephonyCall.create({
          data: {
            tenantId: context.tenantId,
            actorMemberId: context.memberId,
            requestId: input.requestId,
            manual,
            objectId: destination?.objectId,
            objectCode: target?.objectCode,
            recordId: target?.recordId,
            fieldKey: target?.fieldKey,
            mode: line.mode,
            ...(line.mode === 'YUNSHENG' && {
              providerAccountRef: accountRef(line.appKey),
              reconcileAfter: new Date(Date.now() + 5 * 60_000),
            }),
            callerPhone,
            calleePhone,
            seatId: binding.seatId,
          },
        });
        await this.audit.append(tx, {
          tenantId: context.tenantId,
          actorType: 'USER',
          actorId: context.userId,
          action: 'telephony.call_requested',
          resourceType: 'telephony_call',
          resourceId: call.id,
          requestId: input.requestId,
          after: {
            mode: call.mode,
            manual: call.manual,
            ...(target?.followUpId && {
              followUpId: target.followUpId,
              followUpVersion: target.followUpVersion,
            }),
          },
        });
        return { call, fresh: true, line, bindingVersion: binding.version };
      },
    );
    let call = result.call;
    if (result.fresh) {
      if (call.mode === 'MOCK') {
        call = await this.runner.withTenant(context, (tx) =>
          this.merge(tx, call, {
            status: 'CONNECTED',
            durationSeconds: 30,
            beganAt: new Date(),
            endedAt: new Date(),
            recordingUrl: null,
          }),
        );
      } else {
        // The request is durable before this single, non-transactional network call.
        const account = this.line.account(result.line!);
        const outcome = await this.provider.dial(account, {
          caller: call.callerPhone,
          callee: call.calleePhone,
          callId: call.id,
        });
        call = await this.runner.withTenant(context, async (tx) => {
          const current = await this.lockCall(tx, context.tenantId, call.id);
          // A callback may have already bound and concluded this exact call.
          if (current.providerBindId) return current;
          if (
            outcome.status === 'FAILED' &&
            outcome.failureReason?.includes('未绑定中间号') &&
            result.bindingVersion !== null
          ) {
            // A late refusal must not invalidate a seat that an administrator repaired during the call.
            await tx.telephonyMemberBinding.updateMany({
              where: {
                tenantId: context.tenantId,
                memberId: context.memberId,
                phone: call.callerPhone,
                callbackAccountRef: accountRef(account.appKey),
                version: result.bindingVersion,
              },
              data: {
                callbackNumber: null,
                callbackAccountRef: null,
                seatError: null,
                version: { increment: 1 },
              },
            });
          }
          // A manual close may have ended the call meanwhile; keep that status
          // but still attach the supplier ID so a late outcome can find it.
          const status =
            current.status === 'REQUESTED' ? outcome.status : current.status;
          const collision = outcome.providerBindId
            ? await this.bindTaken(tx, outcome.providerBindId)
            : false;
          return tx.telephonyCall.update({
            where: { id: call.id },
            data: collision
              ? { status: status === 'ACCEPTED' ? 'UNKNOWN' : status }
              : {
                  ...outcome,
                  status,
                  ...(status === 'FAILED' && { reconcileAfter: null }),
                },
          });
        });
      }
    }
    return this.project(context, call);
  }

  async linkCall(
    context: TenantContext,
    callId: string,
    input: LinkTelephonyCallDto,
  ) {
    const initial = await this.objects.resolveRuntimeSchema(
      context,
      input.objectCode,
    );
    const call = await this.repository.withTenantTransaction(
      context,
      async ({ tx, store }) => {
        await lockMembers(tx, context);
        const current = await this.lockCall(tx, context.tenantId, callId);
        if (!current.manual || current.actorMemberId !== context.memberId)
          throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
        if (current.recordId) {
          if (
            current.recordId === input.recordId &&
            current.objectCode === input.objectCode &&
            current.fieldKey === input.fieldKey
          )
            return current;
          throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
            message: '这通电话已关联其他记录。',
          });
        }
        requireManual(await this.binding(tx, context));
        if (!(await readUsage(tx, context.tenantId)).planId) notEnabled();
        requireConfigured(
          fieldsOf(
            await tx.telephonySettings.findUnique({
              where: { tenantId: context.tenantId },
            }),
          ),
          input,
        );
        const target = await readPhoneTarget(store, initial, context, input);
        if (normalizePhone(target.value) !== current.calleePhone)
          throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
            message: '记录中的号码与话单不一致，请重新匹配。',
          });
        const saved = await tx.telephonyCall.update({
          where: { id: callId },
          data: {
            objectId: target.objectId,
            objectCode: target.objectCode,
            recordId: target.recordId,
            fieldKey: target.fieldKey,
            activityId:
              current.mode === 'YUNSHENG' && OUTCOMES.includes(current.status)
                ? randomUUID()
                : null,
          },
        });
        // If the callback is still pending, merge() will insert the activity instead.
        if (saved.activityId) await this.insertActivity(tx, saved);
        await this.audit.append(tx, {
          tenantId: context.tenantId,
          actorType: 'USER',
          actorId: context.userId,
          action: 'telephony.call_linked',
          resourceType: 'telephony_call',
          resourceId: callId,
          requestId: randomUUID(),
          after: { recordId: target.recordId, fieldKey: target.fieldKey },
        });
        return saved;
      },
    );
    return this.project(context, call);
  }

  async syncNote(
    context: TenantContext,
    callId: string,
    input: SyncCallNoteDto,
  ) {
    const view = await this.callDetail(context, callId);
    if (!view.canAnnotate || !view.objectCode || !view.recordId)
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    const initial = await this.objects.resolveRuntimeSchema(
      context,
      view.objectCode,
    );
    const recordId = view.recordId;
    return this.repository.withTenantTransaction(
      context,
      async ({ tx, store }) => {
        // Lock actor and owner in domain order. The actor lock also serializes
        // edits to the note, so a callback can keep its own call-row lock.
        await lockRecordActivityTarget(tx, context, initial, recordId);
        const resolved = await store.resolveCurrentObject(initial);
        const record = await requireVisibleRecord(
          store,
          resolved,
          context,
          recordId,
          'UPDATE',
        );
        const call = await tx.telephonyCall.findFirst({
          where: {
            id: callId,
            tenantId: context.tenantId,
            actorMemberId: context.memberId,
            recordId,
            objectId: resolved.schema.object.id,
          },
          select: { note: true, fieldKey: true },
        });
        if (
          !call ||
          !call.fieldKey ||
          !Object.hasOwn(projectRecord(record, resolved).values, call.fieldKey)
        )
          throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
        if (
          !resolved.poolEnabled ||
          !resolved.poolLifecycleEnabled ||
          record.poolStage !== 'FOLLOWING' ||
          !record.ownershipExpiresAt ||
          record.version !== input.version ||
          call.note !== input.note
        )
          throw new ApiException('RECORD_VERSION_CONFLICT', 409, {
            message: '纪要或保护状态已变化，请刷新后重新确认。',
          });
        await createRecordActivityCommand({
          store,
          resolved,
          context,
          recordId,
          input: { activityType: 'NOTE', content: call.note },
          meta: { requestId: randomUUID() },
          clock: () => new Date(),
          idGenerator: randomUUID,
        });
        return { accepted: true };
      },
    );
  }

  async updateNote(
    context: TenantContext,
    callId: string,
    input: TelephonyNoteDto,
  ) {
    const view = await this.callDetail(context, callId);
    if (!view.canAnnotate)
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    const initial = view.objectCode
      ? await this.objects.resolveRuntimeSchema(context, view.objectCode)
      : null;
    const call = await this.repository.withTenantTransaction(
      context,
      async ({ tx, store }) => {
        await lockMembers(tx, context);
        const current = await this.lockCall(tx, context.tenantId, callId);
        if (current.actorMemberId !== context.memberId)
          throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
        if (current.recordId !== view.recordId)
          throw new ApiException('CONFIG_VERSION_CONFLICT', 409);
        if (initial && view.recordId && view.fieldKey && view.objectCode)
          await readPhoneTarget(store, initial, context, {
            recordId: view.recordId,
            fieldKey: view.fieldKey,
            objectCode: view.objectCode,
          });
        const note = input.note.trim() || null;
        if (current.note === note) return current;
        if ((current.note ?? '') !== input.previousNote)
          throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
            message: '纪要已更新，请重新打开话单核对。',
          });
        const saved = await tx.telephonyCall.update({
          where: { id: callId },
          data: { note },
        });
        await this.audit.append(tx, {
          tenantId: context.tenantId,
          actorType: 'USER',
          actorId: context.userId,
          action: 'telephony.call_note_updated',
          resourceType: 'telephony_call',
          resourceId: callId,
          requestId: randomUUID(),
          after: { hasNote: !!note },
        });
        return saved;
      },
    );
    return this.project(context, call);
  }

  /**
   * Ends an open call by hand when no outcome will arrive (an ambiguous
   * submission or a missing callback). It never dials again; a late supplier
   * outcome still replaces ENDED.
   */
  private async manageableCall(
    tx: Prisma.TransactionClient,
    context: TenantContext,
    callId: string,
  ) {
    await lockMembers(tx, context);
    const call = await this.lockCall(tx, context.tenantId, callId);
    if (
      context.role !== 'TENANT_ADMIN' &&
      call.actorMemberId !== context.memberId
    )
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    return call;
  }

  async reconcileCall(context: TenantContext, callId: string) {
    return this.project(context, await this.reconcile(context, callId, false));
  }

  async reconcileScheduledCall(tenantId: string, callId: string) {
    await this.reconcile(this.hookContext(tenantId), callId, true);
  }

  private async reconcile(
    context: TenantContext,
    callId: string,
    automatic: boolean,
  ) {
    // Both sides of the network request must still authorize the same call and
    // supplier account. Never hold a transaction while awaiting the supplier.
    const prepare = async (tx: Prisma.TransactionClient) => {
      if (
        automatic &&
        !(await tx.tenant.findFirst({
          where: { id: context.tenantId, status: 'ACTIVE' },
          select: { id: true },
        }))
      )
        throw new ApiException('WORKSPACE_FORBIDDEN', 403);
      const call = automatic
        ? await this.lockCall(tx, context.tenantId, callId)
        : await this.manageableCall(tx, context, callId);
      if (OUTCOMES.includes(call.status)) return { call, account: null };
      if (
        call.mode !== 'YUNSHENG' ||
        (!OPEN.includes(call.status) && call.status !== 'ENDED') ||
        !call.providerBindId
      )
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
          message: '缺少可核对的线路话单编号，暂时无法补查。',
        });
      if (Date.now() - call.createdAt.getTime() < CLOSE_AFTER_MS)
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
          message: '线路可能还在接通，请 1 分钟后再补查。',
        });
      const line = await this.line.read(tx);
      if (
        inRecoveryMode() ||
        line.mode !== 'YUNSHENG' ||
        this.line.problems(line).length
      )
        throw new ApiException('VALIDATION_FAILED', 503, {
          message: '真实线路暂不可用，请稍后补查。',
        });
      if (call.providerAccountRef !== accountRef(line.appKey))
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
          message: '无法确认拨打时的线路账号，请联系管理员核对话单。',
        });
      return { call, account: this.line.account(line) };
    };
    const { call, account } = await this.runner.withTenant(context, prepare);
    if (!account) return call;
    await this.limiter.consume({
      key: `telephony-reconcile:${context.tenantId}:${callId}`,
      limit: 1,
      windowSeconds: 15,
    });
    const detail = await this.provider
      .callDetail(account, call)
      .catch(() => undefined);
    return this.runner.withTenant(context, async (tx) => {
      const { call: current, account: active } = await prepare(tx);
      // The push won the race. It already recorded the outcome under this lock.
      if (!active) return current;
      if (detail === undefined)
        throw new ApiException('VALIDATION_FAILED', 503, {
          message: '暂时无法获取线路话单，请稍后重试。',
        });
      if (
        !detail ||
        current.providerBindId !== call.providerBindId ||
        current.providerAccountRef !== call.providerAccountRef ||
        current.callerPhone !== call.callerPhone ||
        current.calleePhone !== call.calleePhone
      ) {
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
          message: '暂未查到唯一匹配的已挂断话单，请稍后再试。',
          fieldErrors: { call: ['TELEPHONY_DETAIL_PENDING'] },
        });
      }
      const saved = await this.merge(tx, current, {
        status: detail.duration > 0 ? 'CONNECTED' : 'NOT_CONNECTED',
        durationSeconds: detail.duration,
        beganAt: detail.beganAt,
        endedAt: detail.endedAt,
        recordingUrl: detail.recordingUrl,
      });
      await this.audit.append(tx, {
        tenantId: context.tenantId,
        actorType: automatic ? 'SYSTEM' : 'USER',
        actorId: automatic ? undefined : context.userId,
        action: 'telephony.call_reconciled',
        resourceType: 'telephony_call',
        resourceId: callId,
        requestId: randomUUID(),
        before: { status: current.status },
        after: { status: saved.status },
      });
      return saved;
    });
  }

  async closeCall(context: TenantContext, callId: string) {
    const call = await this.runner.withTenant(context, async (tx) => {
      const current = await this.manageableCall(tx, context, callId);
      if (!OPEN.includes(current.status)) return current;
      if (Date.now() - current.createdAt.getTime() < CLOSE_AFTER_MS)
        throw new ApiException('CONFIG_VERSION_CONFLICT', 409, {
          message: '线路可能还在接通，请 1 分钟后再结束。',
          fieldErrors: { call: ['TELEPHONY_CLOSE_TOO_EARLY'] },
        });
      const saved = await tx.telephonyCall.update({
        where: { id: callId },
        data: { status: 'ENDED', endedAt: current.endedAt ?? new Date() },
      });
      await this.audit.append(tx, {
        tenantId: context.tenantId,
        actorType: 'USER',
        actorId: context.userId,
        action: 'telephony.call_closed',
        resourceType: 'telephony_call',
        resourceId: callId,
        requestId: randomUUID(),
        before: { status: current.status },
        after: { status: saved.status },
      });
      return saved;
    });
    return this.project(context, call);
  }

  async summary(
    context: TenantContext,
    query: CallRankingQueryDto,
  ): Promise<TelephonySummaryDto> {
    return this.runner.withTenant(
      context,
      async (tx) => (await summarizeCalls(tx, context, query)).overview,
      { isolationLevel: 'RepeatableRead' },
    );
  }

  periods(context: TenantContext, query: CallPeriodQueryDto) {
    return this.runner.withTenant(
      context,
      (tx) => callPeriods(tx, context, query),
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async exportCalls(context: TenantContext, query: TelephonyCallQueryDto) {
    admin(context);
    const { items } = await this.listCalls(context, {
      ...query,
      page: 1,
      limit: 5001,
    });
    await this.runner.withTenant(context, async (tx) => {
      await lockMembers(tx, context);
      await this.audit.append(tx, {
        tenantId: context.tenantId,
        actorId: context.userId,
        actorType: 'USER',
        requestId: randomUUID(),
        action: 'telephony.calls_exported',
        resourceType: 'telephony_call',
        after: { count: items.length, mode: query.mode ?? 'ALL' },
      });
    });
    const rows = items.map((call) =>
      [
        call.createdAt,
        call.actorName,
        call.mode,
        call.recordTitle,
        call.calleePhone,
        call.status,
        call.durationSeconds,
        call.note,
      ]
        .map((value) => csvCell(String(value ?? '')))
        .join(','),
    );
    return [
      '\uFEFF呼叫时间（UTC）,成员,线路,客户,被叫号码,结果,时长（秒）,纪要',
      ...rows,
    ].join('\r\n');
  }

  teamSeats(context: TenantContext, groupId?: string) {
    return this.runner.withTenant(
      context,
      async (tx) => {
        const reports = await selectedReports(tx, context, { groupId });
        const bindings = await tx.telephonyMemberBinding.findMany({
          where: {
            tenantId: context.tenantId,
            memberId: { in: reports.map((m) => m.id) },
          },
        });
        const byId = new Map(bindings.map((b) => [b.memberId, b]));
        const line = await this.line.read(tx);
        return reports.map(({ id, displayName, groupName }) => {
          const binding = byId.get(id);
          const seat = this.seatView(binding ?? null, line);
          return {
            memberId: id,
            displayName,
            groupName,
            enabled: seat.enabled,
            seatStatus: seat.status,
            maskedPhone: maskPhone(binding?.phone),
          };
        });
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  async team(context: TenantContext, query: TeamCallQueryDto) {
    const { report, reviews } = await this.runner.withTenant(
      context,
      (tx) => teamCallReport(tx, context, query),
      { isolationLevel: 'RepeatableRead' },
    );
    const cache = new Map<string, Promise<RecordResponse | null>>();
    for (const [index, call] of reviews.entries()) {
      if (!call) continue;
      const record = await this.readRecord(context, call, cache);
      if (
        !record ||
        isPoolPreview(context, record) ||
        !call.fieldKey ||
        !Object.hasOwn(record.values, call.fieldKey)
      )
        continue;
      Object.assign(report.items[index], {
        recordId: call.recordId,
        objectCode: call.objectCode,
        recordTitle: record.title,
        calleePhone: call.calleePhone,
        note: call.note ?? undefined,
        recordingUrl: call.recordingUrl ?? undefined,
      });
    }
    return report;
  }

  async listCalls(context: TenantContext, query: TelephonyCallQueryDto) {
    if (query.recordId && !query.objectCode)
      throw new ApiException('VALIDATION_FAILED', 400);
    if (query.mine) query = { ...query, memberId: context.memberId };
    const historyRecord = query.recordId
      ? await this.records.detail(context, query.objectCode!, query.recordId)
      : null;
    if (historyRecord && isPoolPreview(context, historyRecord))
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    const reviews = new Map<string, Date | null>();
    const result = await this.runner.withTenant(context, async (tx) => {
      if (query.status === 'LAST_MISSED')
        return lastMissedCalls(tx, context, query);
      if (query.recordId && context.role === 'EMPLOYEE') {
        for (const member of await teamRoster(tx, context))
          if (member.id !== context.memberId)
            reviews.set(member.id, member.reviewSince);
      }
      const where: Prisma.TelephonyCallWhereInput = {
        ...(await reportScope(tx, context, query, !!query.recordId)),
        durationSeconds: durationFilter(query),
        ...(query.objectCode ? { objectCode: query.objectCode } : {}),
        ...(query.recordId
          ? {
              recordId: query.recordId,
              fieldKey: { in: Object.keys(historyRecord!.values) },
            }
          : {}),
        ...(query.status ? { status: query.status } : {}),
      };
      // Apply the recording window before pagination. Other CRM history keeps
      // its independent record/field access, without coworker notes or audio.
      if (reviews.size) {
        const eligible = await tx.$queryRaw<{ id: string }[]>`
          SELECT c.id FROM telephony_calls c
          JOIN jsonb_to_recordset(${JSON.stringify(Array.from(reviews, ([id, since]) => ({ id, since })))}::jsonb)
            AS r(id uuid,since timestamptz) ON c.actor_member_id=r.id AND c.created_at>r.since
          WHERE c.tenant_id=${context.tenantId}::uuid AND c.record_id=${query.recordId}::uuid`;
        where.OR = [
          { actorMemberId: { notIn: [...reviews.keys()] } },
          { id: { in: eligible.map((c) => c.id) } },
        ];
      }
      return {
        calls: await tx.telephonyCall.findMany({
          where,
          skip: (query.page - 1) * query.limit,
          take: query.limit,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        }),
        total: await tx.telephonyCall.count({ where }),
      };
    });
    if (
      result.calls.length > 5000 ||
      (query.limit > 5000 && result.total > 5000)
    )
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '一次最多导出 5000 条通话，请缩小筛选范围。',
      });
    const cache = new Map<string, Promise<RecordResponse | null>>();
    const names = await this.actorNames(
      context,
      result.calls.map((call) => call.actorMemberId),
    );
    // Bound concurrent record permission reads even for a full export.
    const projected: TelephonyCallResponseDto[] = [];
    for (let i = 0; i < result.calls.length; i += 20) {
      projected.push(
        ...(await Promise.all(
          result.calls
            .slice(i, i + 20)
            .map((call) =>
              this.project(
                context,
                call,
                cache,
                names,
                reviews.get(call.actorMemberId),
              ),
            ),
        )),
      );
    }
    // Record history may contain other actors' calls only while the selected phone field remains readable.
    const items = query.recordId
      ? projected.filter((call) => call.recordId !== null)
      : projected;
    return {
      items,
      page: query.page,
      limit: query.limit,
      total: result.total,
    };
  }

  async callDetail(context: TenantContext, callId: string) {
    const call = await this.runner.withTenant(context, (tx) =>
      tx.telephonyCall.findFirst({
        where: { tenantId: context.tenantId, id: callId },
      }),
    );
    if (!call) throw new ApiException('RECORD_NOT_FOUND', 404);
    const reviewSince =
      context.role === 'EMPLOYEE' && call.actorMemberId !== context.memberId
        ? await this.runner.withTenant(
            context,
            async (tx) =>
              (await teamRoster(tx, context)).find(
                (m) => m.id === call.actorMemberId,
              )?.reviewSince,
          )
        : undefined;
    const projected = await this.project(
      context,
      call,
      undefined,
      undefined,
      reviewSince,
    );
    if (
      context.role !== 'TENANT_ADMIN' &&
      call.actorMemberId !== context.memberId &&
      (!reviewSince ||
        call.createdAt <= reviewSince ||
        projected.recordId === null)
    )
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    return projected;
  }

  private readRecord(
    context: TenantContext,
    call: Pick<TelephonyCall, 'objectCode' | 'recordId'>,
    cache?: Map<string, Promise<RecordResponse | null>>,
  ) {
    if (!call.objectCode || !call.recordId) return null;
    const key = `${call.objectCode}:${call.recordId}`;
    const cached = cache?.get(key);
    if (cached) return cached;
    const read = this.records
      .detail(context, call.objectCode, call.recordId)
      .catch((error: unknown) => {
        // Lost access hides the record; only real failures surface.
        if (error instanceof ApiException && error.getStatus() < 500)
          return null;
        throw error;
      });
    cache?.set(key, read);
    return read;
  }

  private async actorNames(context: TenantContext, memberIds: string[]) {
    const ids = [...new Set(memberIds)];
    if (!ids.length) return new Map<string, string>();
    const members = await this.runner.withTenant(context, (tx) =>
      tx.tenantMember.findMany({
        where: { tenantId: context.tenantId, id: { in: ids } },
        select: {
          id: true,
          displayName: true,
          user: { select: { displayName: true } },
        },
      }),
    );
    return new Map(
      members.map((member) => [
        member.id,
        member.displayName ?? member.user.displayName,
      ]),
    );
  }

  private async project(
    context: TenantContext,
    call: TelephonyCall,
    cache?: Map<string, Promise<RecordResponse | null>>,
    names?: Map<string, string>,
    reviewSince?: Date | null,
  ): Promise<TelephonyCallResponseDto> {
    const [record, actorNames] = await Promise.all([
      this.readRecord(context, call, cache),
      names ?? this.actorNames(context, [call.actorMemberId]),
    ]);
    const ownOrAdmin =
      call.actorMemberId === context.memberId ||
      context.role === 'TENANT_ADMIN';
    const review =
      ownOrAdmin || Boolean(reviewSince && call.createdAt > reviewSince);
    const visible = Boolean(
      call.recordId === null
        ? call.actorMemberId === context.memberId ||
            context.role === 'TENANT_ADMIN'
        : record &&
            !isPoolPreview(context, record) &&
            call.fieldKey &&
            Object.hasOwn(record.values, call.fieldKey),
    );
    // Only a single call in the journal needs the current protection action.
    let protection: CallProtectionDto | undefined;
    if (
      !cache &&
      visible &&
      call.actorMemberId === context.memberId &&
      call.objectCode &&
      record?.ownershipExpiresAt &&
      (record.poolStage === 'PENDING_CONTACT' ||
        record.poolStage === 'FOLLOWING') &&
      (context.role === 'TENANT_ADMIN' ||
        record.ownerMemberId === context.memberId)
    ) {
      const { access, poolEnabled, poolLifecycleEnabled } =
        await this.objects.resolveRuntimeSchema(context, call.objectCode);
      if (
        poolEnabled &&
        poolLifecycleEnabled &&
        access.canUpdate &&
        access.updateScope !== 'NONE'
      )
        protection = {
          stage: record.poolStage,
          expiresAt: record.ownershipExpiresAt,
          version: record.version,
        };
    }
    return {
      ...(protection && { protection }),
      id: call.id,
      manual: call.manual,
      unlinked: call.recordId === null,
      canAnnotate: visible && call.actorMemberId === context.memberId,
      canManageCall: ownOrAdmin,
      note: visible && review ? call.note : null,
      requestId: call.requestId,
      actorMemberId: call.actorMemberId,
      actorName: actorNames.get(call.actorMemberId) ?? '',
      mode: call.mode as LineMode,
      status: call.status,
      callerPhone: ownOrAdmin ? call.callerPhone : maskPhone(call.callerPhone),
      calleePhone: visible ? call.calleePhone : null,
      objectCode: visible ? call.objectCode : null,
      recordId: visible ? call.recordId : null,
      recordTitle: visible ? (record?.title ?? null) : null,
      fieldKey: visible ? call.fieldKey : null,
      recordingUrl: visible && review ? call.recordingUrl : null,
      failureReason: ownOrAdmin ? call.failureReason : null,
      durationSeconds: call.durationSeconds,
      beganAt: call.beganAt?.toISOString() ?? null,
      endedAt: call.endedAt?.toISOString() ?? null,
      createdAt: call.createdAt.toISOString(),
    };
  }

  /** Bearer header, or the `token` query parameter of the URL given to the supplier. */
  async authenticateHook(
    authorization?: string,
    queryToken?: unknown,
  ): Promise<void> {
    const supplied = authorization?.startsWith('Bearer ')
      ? authorization.slice(7)
      : typeof queryToken === 'string'
        ? queryToken
        : '';
    if (!supplied) throw new ApiException('AUTH_REQUIRED', 401);
    const line = await this.runner.withUser(TELEPHONY_SYSTEM_USER, (tx) =>
      this.line.read(tx),
    );
    if (!line.callbackTokenEncrypted)
      throw new ApiException('AUTH_REQUIRED', 401);
    let expected: Buffer;
    try {
      expected = Buffer.from(
        this.line.vault.open('callbackToken', line.callbackTokenEncrypted),
      );
    } catch {
      throw new ApiException('AUTH_REQUIRED', 401);
    }
    const given = Buffer.from(supplied);
    if (expected.length !== given.length || !timingSafeEqual(expected, given))
      throw new ApiException('AUTH_REQUIRED', 401);
  }

  private hookContext(tenantId: string): TenantContext {
    // Hooks and scheduled checks enter only the tenant selected by the database.
    return {
      tenantId,
      tenantCode: '',
      userId: TELEPHONY_SYSTEM_USER,
      memberId: TELEPHONY_SYSTEM_USER,
      role: 'EMPLOYEE',
    };
  }

  private async lockCall(
    tx: Prisma.TransactionClient,
    tenantId: string,
    callId: string,
  ) {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM telephony_calls WHERE tenant_id = ${tenantId}::uuid AND id = ${callId}::uuid FOR UPDATE`;
    if (!rows.length) throw new ApiException('RECORD_NOT_FOUND', 404);
    return tx.telephonyCall.findUniqueOrThrow({ where: { id: callId } });
  }

  /** Called after locking the call row, in both the dial and callback paths. */
  private async bindTaken(tx: Prisma.TransactionClient, bindId: string) {
    await this.lock(tx, `telephony-bind:${bindId}`);
    const [owner] = await tx.$queryRaw<Array<{ taken: boolean }>>`
      SELECT telephony_route_bind(${bindId}) IS NOT NULL AS taken`;
    return owner.taken;
  }

  /**
   * 话单推送: one push per call with the outcome, its times and, when the line
   * records, the recording address. A repeated push changes nothing.
   */
  async hook(input: TelephonyHookDto) {
    if (!input.bindId && !input.notifyData)
      throw new ApiException('VALIDATION_FAILED', 400, {
        fieldErrors: { bindId: ['MISSING_BINDING'] },
      });
    const caller = normalizePhone(input.telA);
    const callee = normalizePhone(input.telB);
    const beganAt = parseSupplierTime(input.startTime);
    const endedAt = parseSupplierTime(input.endTime, 'endTime');
    if (beganAt && endedAt && endedAt < beganAt)
      throw new ApiException('VALIDATION_FAILED', 400, {
        fieldErrors: { endTime: ['END_BEFORE_START'] },
      });
    const [target] = await this.runner.withUser(
      TELEPHONY_SYSTEM_USER,
      (tx) =>
        tx.$queryRaw<Array<{ tenant_id: string; call_id: string }>>`
        SELECT tenant_id, call_id FROM telephony_hook_target(${input.bindId ?? null}::text, ${input.notifyData || null}::uuid)`,
    );
    if (!target) throw new ApiException('RECORD_NOT_FOUND', 404);
    return this.runner.withTenant(
      this.hookContext(target.tenant_id),
      async (tx) => {
        const call = await this.lockCall(tx, target.tenant_id, target.call_id);
        if (
          call.mode !== 'YUNSHENG' ||
          call.callerPhone !== caller ||
          call.calleePhone !== callee
        )
          throw new ApiException('WORKSPACE_FORBIDDEN', 403);
        // A callback without a binding may only complete an already-bound
        // call identified by the echoed UUID and both original phone numbers.
        const bindId = input.bindId ?? call.providerBindId;
        if (!bindId)
          throw new ApiException('VALIDATION_FAILED', 400, {
            fieldErrors: { bindId: ['MISSING_BINDING'] },
          });
        if (call.providerBindId !== bindId) {
          if (
            call.providerBindId ||
            !input.notifyData ||
            !['REQUESTED', 'UNKNOWN', 'ENDED'].includes(call.status) ||
            (await this.bindTaken(tx, bindId))
          )
            throw new ApiException('WORKSPACE_FORBIDDEN', 403);
        }
        await this.merge(tx, call, {
          // The push has no answered flag: any talk time means it was answered.
          status: input.duration > 0 ? 'CONNECTED' : 'NOT_CONNECTED',
          providerBindId: bindId,
          recordingUrl: recordingUrl(input.preRecordUrl),
          durationSeconds: input.duration,
          beganAt,
          endedAt,
        });
        return { code: 200, message: 'success' };
      },
    );
  }

  private async merge(
    tx: Prisma.TransactionClient,
    call: TelephonyCall,
    result: {
      status: string;
      providerBindId?: string;
      recordingUrl: string | null;
      durationSeconds: number | null;
      beganAt: Date | null;
      endedAt: Date | null;
    },
  ): Promise<TelephonyCall> {
    const final = OUTCOMES.includes(call.status);
    const status = final ? call.status : result.status;
    const createsOutcome = OUTCOMES.includes(status) && !final;
    const activityId =
      call.recordId &&
      call.mode === 'YUNSHENG' &&
      createsOutcome &&
      !call.activityId
        ? randomUUID()
        : call.activityId;
    const durationSeconds = !final
      ? (result.durationSeconds ?? call.durationSeconds)
      : call.durationSeconds;
    const saved = await tx.telephonyCall.update({
      where: { id: call.id },
      data: {
        status,
        providerBindId: result.providerBindId,
        ...(createsOutcome && { reconcileAfter: null }),
        activityId,
        ...(result.recordingUrl ? { recordingUrl: result.recordingUrl } : {}),
        ...(!final
          ? {
              durationSeconds,
              beganAt: result.beganAt ?? call.beganAt,
              endedAt: result.endedAt ?? call.endedAt,
            }
          : {}),
      },
    });
    if (activityId && !call.activityId) await this.insertActivity(tx, saved);
    return saved;
  }

  private async insertActivity(
    tx: Prisma.TransactionClient,
    call: TelephonyCall,
  ) {
    const { activityId, status, durationSeconds } = call;
    if (activityId && call.recordId) {
      // FK is deferred; the activity trigger recognizes this linked integration outcome and does not renew the pool.
      await tx.recordActivity.create({
        data: {
          id: activityId,
          tenantId: call.tenantId,
          recordId: call.recordId,
          actorMemberId: call.actorMemberId,
          // A later link must not shift this call into another day's activity count.
          createdAt: call.createdAt,
          activityType: 'CALL',
          content:
            status === 'CONNECTED'
              ? `电话外呼：已接通${duration(durationSeconds)}`
              : '电话外呼：未接通',
          resultKey: status === 'CONNECTED' ? 'CONNECTED' : 'NOT_REACHED',
          metadata: { telephonyCallId: call.id },
        },
      });
    }
  }
}
