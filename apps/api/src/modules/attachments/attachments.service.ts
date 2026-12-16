import type {
  AttachmentUploadQuery,
  AttachmentOrderDto,
} from './attachments.dto';
import { Injectable } from '@nestjs/common';
import type { TenantContext } from '../../common/tenancy/tenant-context';
import { ApiException } from '../../common/errors/api.exception';
import { PublishedObjectService } from '../objects/published-object.service';
import {
  AttachmentsRepository,
  type AttachmentMeta,
  type CopySource,
} from './attachments.repository';
import { attachmentFilename, validateAttachment } from './attachment-policy';
@Injectable()
export class AttachmentsService {
  constructor(
    private readonly repository: AttachmentsRepository,
    private readonly objects: PublishedObjectService,
  ) {}
  private async scope(
    c: TenantContext,
    code: string,
    recordId: string,
    write = false,
  ) {
    const { schema, access } = await this.objects.resolveRuntimeSchema(c, code);
    if (
      !access.canRead ||
      access.readScope === 'NONE' ||
      (write && (!access.canUpdate || access.updateScope === 'NONE'))
    )
      throw new ApiException('OBJECT_ACTION_FORBIDDEN', 403);
    return {
      objectId: schema.object.id,
      recordId,
    };
  }
  async list(c: TenantContext, code: string, r: string) {
    return this.repository.list(c, await this.scope(c, code, r));
  }
  async upload(
    c: TenantContext,
    code: string,
    r: string,
    file: { originalname: string; buffer: Buffer } | undefined,
    meta: AttachmentMeta,
    query: AttachmentUploadQuery = {},
  ) {
    const scope = await this.scope(c, code, r, true);
    if (!file)
      throw new ApiException('VALIDATION_FAILED', 400, {
        message: '请选择附件。',
      });
    const name = attachmentFilename(file.originalname);
    validateAttachment(name, file.buffer);
    return this.repository.create(c, scope, name, file.buffer, meta, query);
  }
  async classify(
    c: TenantContext,
    code: string,
    r: string,
    id: string,
    fieldId: string,
    meta: AttachmentMeta,
  ) {
    return this.repository.classify(
      c,
      await this.scope(c, code, r, true),
      id,
      fieldId,
      meta,
    );
  }
  async copyFromFile(
    c: TenantContext,
    target: { objectCode: string; recordId: string; fieldId: string },
    file: { filename: string; content: Buffer },
    source: CopySource,
    meta: AttachmentMeta,
  ) {
    validateAttachment(file.filename, file.content);
    const scope = await this.scope(c, target.objectCode, target.recordId, true);
    return this.repository.create(
      c,
      scope,
      file.filename,
      file.content,
      meta,
      { fieldId: target.fieldId },
      source,
    );
  }
  async order(
    c: TenantContext,
    code: string,
    r: string,
    body: AttachmentOrderDto,
    meta: AttachmentMeta,
  ) {
    return this.repository.order(
      c,
      await this.scope(c, code, r, true),
      body,
      meta,
    );
  }
  async thumbnail(c: TenantContext, code: string, r: string, id: string) {
    return this.repository.thumbnail(c, await this.scope(c, code, r), id);
  }
  async download(c: TenantContext, code: string, r: string, id: string) {
    return this.repository.download(c, await this.scope(c, code, r), id);
  }
  async remove(
    c: TenantContext,
    code: string,
    r: string,
    id: string,
    meta: AttachmentMeta,
  ) {
    return this.repository.remove(
      c,
      await this.scope(c, code, r, true),
      id,
      meta,
    );
  }
}
