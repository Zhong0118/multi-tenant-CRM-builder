import { AutomationsModule } from './modules/automations/automations.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { FilesModule } from './modules/files/files.module';
import { AttachmentsModule } from './modules/attachments/attachments.module';
import { RecordRelationsModule } from './modules/record-relations/record-relations.module';
import { Module } from '@nestjs/common';
import { FollowUpsModule } from './modules/follow-ups/follow-ups.module';
import { WorkModule } from './modules/work/work.module';
import { ConfigModule } from '@nestjs/config';
import { join } from 'node:path';

import { validateRuntimeConfig } from './config/env.validation';

import { ApiExceptionFilter } from './common/errors/api-exception.filter';
import { OriginGuard } from './common/security/origin.guard';
import { RequestIdMiddleware } from './common/security/request-id.middleware';
import { DatabaseModule } from './infrastructure/database/database.module';
import { AuditModule } from './modules/audit/audit.module';
import { AuthModule } from './modules/auth/auth.module';
import { BusinessTemplatesModule } from './modules/business-templates/business-templates.module';
import { DashboardsModule } from './modules/dashboards/dashboards.module';
import { ImportsModule } from './modules/imports/imports.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { InvitationsModule } from './modules/invitations/invitations.module';
import { MembershipsModule } from './modules/memberships/memberships.module';
import { ObjectsModule } from './modules/objects/objects.module';
import { RecordsModule } from './modules/records/records.module';
import { TenantsModule } from './modules/tenants/tenants.module';
import { UsersModule } from './modules/users/users.module';
import { HealthModule } from './modules/health/health.module';
import { PlatformOperationsModule } from './modules/platform-operations/platform-operations.module';
import { WorkflowsModule } from './modules/workflows/workflows.module';
import { AiModule } from './modules/ai/ai.module';

@Module({
  imports: [
    FilesModule,
    AttachmentsModule,
    RecordRelationsModule,
    ConfigModule.forRoot({
      envFilePath: join(__dirname, '../../..', '.env'),
      isGlobal: true,
      validate: validateRuntimeConfig,
    }),
    DatabaseModule,
    AuditModule,
    AuthModule,
    BusinessTemplatesModule,
    DashboardsModule,
    ImportsModule,
    IntegrationsModule,
    InvitationsModule,
    MembershipsModule,
    ObjectsModule,
    RecordsModule,
    FollowUpsModule,
    WorkModule,
    NotificationsModule,
    AiModule,
    TenantsModule,
    UsersModule,
    HealthModule,
    PlatformOperationsModule,
    WorkflowsModule,
    AutomationsModule,
  ],
  providers: [ApiExceptionFilter, OriginGuard, RequestIdMiddleware],
})
export class AppModule {}
