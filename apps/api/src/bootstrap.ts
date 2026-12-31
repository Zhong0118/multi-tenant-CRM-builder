import { ValidationPipe, type INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { ExpressAdapter } from '@nestjs/platform-express';
import { TABLE_BUILDER_REQUEST_LIMIT } from './modules/ai/table-builder-payload';
import {
  DocumentBuilder,
  type OpenAPIObject,
  SwaggerModule,
} from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { Express, NextFunction, Request, Response } from 'express';
import helmet from 'helmet';

import { reviveTelephonyId } from './modules/integrations/telephony/telephony-hook';
import { tableBlueprintDefinition } from './modules/ai/table-builder.controller';
import { ApiResponseTimes } from './modules/platform-operations/runtime-signals';
import { AppModule } from './app.module';
import { ApiException } from './common/errors/api.exception';
import { ApiExceptionFilter } from './common/errors/api-exception.filter';
import { ApiErrorResponseDto } from './common/errors/api-error.dto';
import { validationFieldErrors } from './common/errors/validation-field-errors';
import { createHttpLogger } from './common/security/http-logger';
import { OriginGuard } from './common/security/origin.guard';
import { RequestIdMiddleware } from './common/security/request-id.middleware';
import { configureTrustedProxy } from './common/security/trusted-proxy';

export async function createApp(): Promise<INestApplication> {
  const app = await NestFactory.create(AppModule);
  const config = app.get(ConfigService);
  const requestId = app.get(RequestIdMiddleware);
  const nodeEnv = config.get<string>('NODE_ENV', 'development');
  const webOrigins = config
    .get<string>('WEB_ORIGIN', 'http://localhost:3000,http://127.0.0.1:3000')
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  configureTrustedProxy(
    app.getHttpAdapter().getInstance() as Express,
    config.get<string>('TRUSTED_PROXY_IP'),
  );
  app.setGlobalPrefix('api/v1');
  app.use((request: Request, response: Response, next: NextFunction) =>
    requestId.use(request, response, next),
  );
  app.use(app.get(ApiResponseTimes).observe);
  app.use(helmet());
  app.use(createHttpLogger());
  app.use(cookieParser());
  const hookParser = new ExpressAdapter();
  hookParser.useBodyParser('json', false, { reviver: reviveTelephonyId });
  app.use('/api/v1/telephony/hooks', hookParser.getInstance());
  const tableBuilderParser = new ExpressAdapter();
  tableBuilderParser.useBodyParser('json', false, {
    limit: TABLE_BUILDER_REQUEST_LIMIT,
  });
  app.use(
    '/api/v1/workspaces/:tenantCode/ai/table-builder',
    tableBuilderParser.getInstance(),
  );
  app.useGlobalPipes(
    new ValidationPipe({
      forbidNonWhitelisted: true,
      transform: true,
      whitelist: true,
      exceptionFactory: (errors) =>
        new ApiException('VALIDATION_FAILED', 400, {
          fieldErrors: validationFieldErrors(errors),
        }),
    }),
  );
  app.useGlobalGuards(app.get(OriginGuard));
  app.useGlobalFilters(app.get(ApiExceptionFilter));
  app.enableCors({ credentials: true, origin: webOrigins });
  app.enableShutdownHooks();

  if (nodeEnv !== 'production') {
    SwaggerModule.setup('api/docs', app, createOpenApiDocument(app));
  }

  await app.init();
  return app;
}

export function createOpenApiDocument(app: INestApplication): OpenAPIObject {
  const config = new DocumentBuilder()
    .setTitle('Multi-tenant CRM API')
    .setDescription('多租户 CRM 平台 REST API')
    .setVersion('1.0')
    .addCookieAuth('crm_session', { type: 'apiKey' }, 'crm_session')
    .build();
  const document = SwaggerModule.createDocument(app, config, {
    extraModels: [ApiErrorResponseDto],
  });
  document.components!.schemas!.TableBlueprint = tableBlueprintDefinition;
  return document;
}
