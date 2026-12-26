export interface AuthenticatedUser {
  id: string;
  phone: string;
  isPlatformAdmin: boolean;
}

export interface TenantContext {
  /** Present on workspace requests, including those queued behind configuration changes. */
  sessionCreatedAt?: Date;
  userId: string;
  tenantId: string;
  tenantCode: string;
  memberId: string;
  role: 'TENANT_ADMIN' | 'EMPLOYEE';
}
