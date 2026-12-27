// Both the HTTP app and the standalone import worker read this at startup.
export function inRecoveryMode(): boolean {
  const value = process.env.CRM_RECOVERY_MODE;
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('CRM_RECOVERY_MODE must be true or false');
}
