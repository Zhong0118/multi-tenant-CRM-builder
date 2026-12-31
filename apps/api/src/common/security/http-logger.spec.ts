import express from 'express';
import request from 'supertest';
import { createHttpLogger, HTTP_LOG_REDACT_PATHS } from './http-logger';
import { RequestIdMiddleware } from './request-id.middleware';

describe('HTTP logger redaction', () => {
  it('keeps account secrets, query strings and referrers out of HTTP logs', async () => {
    let log = '';
    const app = express();
    app.use(
      createHttpLogger({
        write(chunk) {
          log += chunk;
        },
      }),
    );
    app.use((_req, res) => res.sendStatus(200));
    const secret = 'email-privacy-sentinel';
    await request(app)
      .post('/api/v1/me/email/verify?code=' + secret)
      .send({ email: secret, code: secret })
      .expect(200);
    await request(app)
      .get('/api/v1/health?code=' + secret)
      .set('Referer', 'https://crm.example.test/?code=' + secret)
      .expect(200);
    expect(log).toContain('/api/v1/health');
    expect(log).not.toContain('/me/email');
    expect(log).not.toContain(secret);
  });

  it('retains callback status and correlation without logging caller-controlled secrets', async () => {
    const app = express();
    const ids = new RequestIdMiddleware();
    let log = '';
    app.use((req, res, next) => ids.use(req, res, next));
    app.use(
      createHttpLogger({
        write(chunk) {
          log += chunk;
        },
      }),
    );
    app.use((_req, res) => res.sendStatus(400));
    const secret = 'callback-privacy-sentinel';
    const response = await request(app)
      .post('/api/v1/telephony/hooks?token=' + secret)
      .set('Authorization', 'Bearer ' + secret)
      .set('X-Request-Id', secret)
      .set('X-Supplier', secret)
      .send({ bindId: secret })
      .expect(400);
    const id = response.get('X-Request-Id');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
    expect(log).toContain(id);
    expect(log).toContain('/api/v1/telephony/hooks');
    expect(log).toContain('"statusCode":400');
    expect(log).not.toContain(secret);
  });

  it('redacts session-bearing request and response headers', () => {
    expect(HTTP_LOG_REDACT_PATHS).toEqual(
      expect.arrayContaining(['req.headers.cookie', 'res.headers.set-cookie']),
    );
  });
});
