import type { INestApplication } from '@nestjs/common';
import type { App } from 'supertest/types';

import { assertIsolatedTestDatabase } from './isolated-database';

export async function createHttpTestApp(): Promise<INestApplication<App>> {
  const runtime = process.env.TEST_DATABASE_URL;
  assertIsolatedTestDatabase(runtime, process.env.TEST_DATABASE_ADMIN_URL);
  process.env.DATABASE_URL = runtime;
  // AppModule captures configuration on import. Load it only after the fixture
  // has selected its isolated database and providers (Jest and ts-node are CJS).
  const { createApp } = module.require(
    '../../src/bootstrap',
  ) as typeof import('../../src/bootstrap');
  const app = await createApp();
  // Supertest connects over IPv4. Hold one loopback listener for the fixture.
  await app.listen(0, '127.0.0.1');
  return app;
}
