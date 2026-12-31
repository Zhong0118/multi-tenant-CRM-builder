import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { AuthModule } from '../auth/auth.module';
import { MembershipsModule } from '../memberships/memberships.module';
import { ObjectsModule } from '../objects/objects.module';
import { RecordsModule } from '../records/records.module';
import {
  AutomationAdminController,
  AutomationRuntimeController,
  RecordTransfersController,
} from './automations.controller';
import { RecordTransfersService } from './record-transfers.service';
import { AutomationsService } from './automations.service';
@Module({
  imports: [
    AuditModule,
    AuthModule,
    MembershipsModule,
    ObjectsModule,
    RecordsModule,
  ],
  controllers: [
    AutomationAdminController,
    AutomationRuntimeController,
    RecordTransfersController,
  ],
  providers: [AutomationsService, RecordTransfersService],
})
export class AutomationsModule {}
