import type { DatabaseService } from '../infrastructure/database/database.service';
import { RecordPoolScheduler } from '../modules/records/record-pool-scheduler';
import { NotificationScheduler } from '../modules/notifications/notification-scheduler';
import { MailScheduler } from '../modules/mail/mail.module';
import type { MailService } from '../modules/mail/mail.service';

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('leaves pool ownership, reminders and the mail queue alone during recovery', async () => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    CRM_RECOVERY_MODE: 'true',
  });
  jest.useFakeTimers();
  const transaction = jest.fn();
  const database = { transaction } as unknown as DatabaseService;
  const sweep = jest.fn();
  const schedulers = [
    new RecordPoolScheduler(database),
    new NotificationScheduler(database),
    new MailScheduler({ sweep } as unknown as MailService),
  ];
  for (const scheduler of schedulers) scheduler.onModuleInit();
  await jest.advanceTimersByTimeAsync(120_000);
  for (const scheduler of schedulers) scheduler.onModuleDestroy();
  expect(transaction).not.toHaveBeenCalled();
  expect(sweep).not.toHaveBeenCalled();
});

it('refuses an ambiguous recovery setting before starting maintenance', () => {
  jest.replaceProperty(process, 'env', {
    ...process.env,
    CRM_RECOVERY_MODE: 'tru',
  });
  const pool = new RecordPoolScheduler({} as DatabaseService);
  expect(() => pool.onModuleInit()).toThrow('CRM_RECOVERY_MODE');
});
