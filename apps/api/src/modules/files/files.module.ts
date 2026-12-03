import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AuthModule } from '../auth/auth.module';
import { MembershipsModule } from '../memberships/memberships.module';
import { AuditModule } from '../audit/audit.module';
import { FilesService } from './files.service';
import { FilesController } from './files.controller';
@Module({
  imports: [AttachmentsModule, AuthModule, MembershipsModule, AuditModule],
  controllers: [FilesController],
  providers: [FilesService],
})
export class FilesModule {}
