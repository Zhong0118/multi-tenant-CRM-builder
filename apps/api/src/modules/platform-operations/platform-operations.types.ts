export interface PageResult<T> {
  items: T[];
  page: number;
  limit: number;
  total: number;
}

export interface PlatformAuditQuery {
  page: number;
  limit: number;
  tenantId?: string;
  action?: string;
  resourceType?: string;
  actorType?: 'USER' | 'SYSTEM' | 'INTEGRATION';
  /** Calendar days, inclusive, in Beijing time (the platform's default zone). */
  from?: string;
  to?: string;
}

export interface PlatformAuditFacets {
  actions: Array<{ value: string; count: number }>;
  resourceTypes: Array<{ value: string; count: number }>;
}

export interface PlatformAuditItem {
  id: string;
  tenantId: string | null;
  tenantName: string | null;
  actorType: 'USER' | 'SYSTEM' | 'INTEGRATION';
  actorId: string | null;
  actorName: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  before: unknown;
  after: unknown;
  reason: string | null;
  requestId: string;
  ip: string | null;
  createdAt: Date;
}

export interface PlatformOperationItem {
  id: string;
  kind: 'TEMPLATE_APPLICATION';
  status: 'SUCCEEDED';
  templateId: string;
  templateName: string;
  templateVersionNo: number;
  tenantId: string;
  tenantName: string;
  tenantCode: string;
  appliedByUserId: string;
  appliedByName: string;
  objectCount: number;
  appliedAt: Date;
}

export interface RuntimeStatus {
  environment: string;
  apiResponse: { count: number; p95Ms: number | null };
  mail: { ready: boolean; issues: string[] };
  services: Array<{
    key: 'database' | 'redis' | 'sms' | 'mail' | 'webOrigin' | 'importWorker';
    label: string;
    status:
      'READY' | 'DEVELOPMENT' | 'ACTION_REQUIRED' | 'UNAVAILABLE' | 'PAUSED';
    detail: string;
  }>;
  policies: {
    sessionTtlDays: 30;
    sessionHistoryRetentionDays: 90;
    verificationTtlMinutes: 10;
    verificationRetentionDays: 30;
  };
}
