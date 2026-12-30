import { KnowledgeRetrievalService } from './knowledge-retrieval.service';
import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { AuthModule } from '../auth/auth.module';
import { MembershipsModule } from '../memberships/memberships.module';
import { AuditModule } from '../audit/audit.module';
import { FilesService } from './files.service';
import { FilesController } from './files.controller';
import { AiGovernanceAdminModule } from '../ai/governance/admin.module';
import { AiLedgerService } from '../ai/governance/ai-ledger.service';
import { KnowledgeRerankService } from '../ai/governance/knowledge-rerank.service';
import { KnowledgeEmbeddingService } from '../ai/governance/knowledge-embedding.service';
import { FileSemanticService } from './file-semantic.service';
import { SemanticAccessService } from './semantic-access';
@Module({
  imports: [
    AttachmentsModule,
    AuthModule,
    MembershipsModule,
    AuditModule,
    AiGovernanceAdminModule,
  ],
  controllers: [FilesController],
  exports: [
    FilesService,
    FileSemanticService,
    KnowledgeRetrievalService,
    KnowledgeRerankService,
  ],
  providers: [
    FilesService,
    KnowledgeRetrievalService,
    AiLedgerService,
    KnowledgeEmbeddingService,
    KnowledgeRerankService,
    SemanticAccessService,
    FileSemanticService,
  ],
})
export class FilesModule {}
