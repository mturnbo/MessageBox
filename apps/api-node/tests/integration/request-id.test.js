import { describe, expect, it } from '@jest/globals';
import express from 'express';
import pinoHttp from 'pino-http';
import pino from 'pino';
import request from 'supertest';
import { resolveRequestId } from '#utils/requestId.js';
import { notFound } from '#middlewares/notFound.js';
import { handleError } from '#middlewares/handleError.js';
import { sendError } from '#utils/errorResponse.js';

const CLIENT_ID = '0b6f2c8e-3d4a-4c1b-9e7f-2a5d8c9b1e30';

// Same request-id wiring as express.service.js, with a silent logger
function buildTestApp(addRoutes = () => {}) {
  const app = express();
  app.use(pinoHttp({
    logger: pino({ level: 'silent' }),
    genReqId: (req, res) => {
      const id = resolveRequestId(req.headers['x-request-id']);
      res.setHeader('X-Request-Id', id);
      return id;
    },
  }));
  app.get('/forbidden', (req, res) => sendError(res, 403, 'Forbidden'));
  app.get('/boom', () => {
    throw new Error('db exploded');
  });
  addRoutes(app);
  app.use(notFound);
  app.use(handleError);
  return app;
}

describe('request id in error responses', () => {
  it('echoes the client request id in the header and in a controller error', async () => {
    const res = await request(buildTestApp()).get('/forbidden').set('X-Request-Id', CLIENT_ID);

    expect(res.status).toBe(403);
    expect(res.headers['x-request-id']).toBe(CLIENT_ID);
    expect(res.body).toEqual({ error: { message: 'Forbidden', requestId: CLIENT_ID } });
  });

  it('includes the request id on 404 for unknown routes', async () => {
    const res = await request(buildTestApp()).get('/nope').set('X-Request-Id', CLIENT_ID);

    expect(res.status).toBe(404);
    expect(res.body.error.requestId).toBe(CLIENT_ID);
  });

  it('includes the request id on unhandled 500 errors', async () => {
    const res = await request(buildTestApp()).get('/boom').set('X-Request-Id', CLIENT_ID);

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { message: 'Internal Server Error', requestId: CLIENT_ID } });
  });

  it('generates an id when the client sends none, and the header and body match', async () => {
    const res = await request(buildTestApp()).get('/forbidden');

    expect(res.headers['x-request-id']).toBeDefined();
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });

  it('includes the request id when the rate limiter rejects a request', async () => {
    // The limiter reads its limit when the module loads, so set it before importing
    process.env.API_RATE_LIMIT_MAX = '1';
    const { default: apiRateLimiter } = await import('#middlewares/apiRateLimit.js');
    const app = buildTestApp((routes) => routes.get('/limited', apiRateLimiter, (req, res) => res.json({ ok: true })));

    await request(app).get('/limited');
    const res = await request(app).get('/limited').set('X-Request-Id', CLIENT_ID);

    expect(res.status).toBe(429);
    expect(res.body).toEqual({ error: { message: 'Too many requests, please try again later.', requestId: CLIENT_ID } });
  });

  it('replaces an invalid client id', async () => {
    const res = await request(buildTestApp()).get('/forbidden').set('X-Request-Id', 'not-a-uuid');

    expect(res.body.error.requestId).not.toBe('not-a-uuid');
    expect(res.body.error.requestId).toBe(res.headers['x-request-id']);
  });
});
