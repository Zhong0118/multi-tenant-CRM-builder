import {
  ArgumentsHost,
  Catch,
  HttpException,
  Injectable,
  Logger,
  type ExceptionFilter,
} from '@nestjs/common';
import type { Request, Response } from 'express';

import {
  isModelAdminPath,
  isSensitiveAccountPath,
  isTelephonyHookPath,
} from '../security/http-logger';
import { API_ERROR_MESSAGES, type ApiErrorCode } from './api-error-code';
import { ApiException, type FieldErrors } from './api.exception';

export interface ApiErrorBody {
  code: ApiErrorCode;
  message: string;
  fieldErrors: FieldErrors;
  requestId: string;
  status: number;
  retryAfterSeconds?: number;
}

interface RequestWithId extends Request {
  requestId?: string;
}

@Catch()
@Injectable()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  toBody(
    exception: unknown,
    requestId: string,
    modelAdmin = false,
    sensitiveAccount = false,
    telephonyHook = false,
  ): ApiErrorBody {
    if (
      (modelAdmin || sensitiveAccount || telephonyHook) &&
      exception instanceof Error &&
      'type' in exception &&
      exception.type === 'entity.parse.failed'
    ) {
      exception = new ApiException('VALIDATION_FAILED', 400);
    }
    if (
      exception instanceof Error &&
      'type' in exception &&
      exception.type === 'entity.too.large' &&
      'status' in exception &&
      exception.status === 413
    ) {
      exception = new ApiException('VALIDATION_FAILED', 413, {
        message: '请求内容过大，请减少内容或分批提交。',
      });
    }

    if (exception instanceof ApiException) {
      return {
        code: exception.code,
        message: exception.message,
        fieldErrors: exception.fieldErrors,
        requestId,
        status: exception.getStatus(),
        ...(exception.retryAfterSeconds
          ? { retryAfterSeconds: exception.retryAfterSeconds }
          : {}),
      };
    }

    if (exception instanceof HttpException) {
      return {
        code: 'VALIDATION_FAILED',
        message: API_ERROR_MESSAGES.VALIDATION_FAILED,
        fieldErrors: {},
        requestId,
        status: exception.getStatus(),
      };
    }

    // An unexpected failure is a defect, not a domain outcome. The client only
    // ever sees the generic envelope, so the cause has to reach the server log
    // against its request id or it is unrecoverable in production.
    if (telephonyHook)
      this.logger.error(`Unexpected telephony callback failure: ${requestId}`);
    else if (sensitiveAccount)
      this.logger.error(`Account request failed: ${requestId}`);
    else if (modelAdmin)
      this.logger.error(`Model configuration request failed: ${requestId}`);
    else
      this.logger.error(
        `Unhandled failure for request ${requestId}: ${describe(exception)}`,
        exception instanceof Error ? exception.stack : undefined,
      );

    return {
      code: 'INTERNAL_ERROR',
      message: API_ERROR_MESSAGES.INTERNAL_ERROR,
      fieldErrors: {},
      requestId,
      status: 500,
    };
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const request = http.getRequest<RequestWithId>();
    const response = http.getResponse<Response>();
    const url = request.originalUrl ?? request.url;
    const hook = isTelephonyHookPath(url);
    const body = this.toBody(
      exception,
      request.requestId ?? 'req_unknown',
      isModelAdminPath(url),
      isSensitiveAccountPath(url),
      hook,
    );
    if (hook && body.status < 500) {
      // No supplier values, arbitrary property names, headers or validation text.
      const fields = [
        'bindId',
        'notifyData',
        'telA',
        'telB',
        'startTime',
        'endTime',
        'duration',
        'preRecordUrl',
      ].filter((key) => Object.hasOwn(body.fieldErrors, key));
      const binding = (request.body as { bindId?: unknown } | undefined)
        ?.bindId;
      this.logger.warn({
        event: 'telephony.hook_rejected',
        requestId: body.requestId,
        ...(fields.includes('bindId') && {
          binding: binding === null ? 'null' : typeof binding,
        }),
        status: body.status,
        reason: body.code,
        fields,
      });
    }

    if (body.retryAfterSeconds)
      response.setHeader('Retry-After', body.retryAfterSeconds);
    response.status(body.status).json(body);
  }
}

function describe(exception: unknown): string {
  if (exception instanceof Error) {
    return `${exception.name}: ${exception.message}`;
  }
  return typeof exception === 'string' ? exception : JSON.stringify(exception);
}
