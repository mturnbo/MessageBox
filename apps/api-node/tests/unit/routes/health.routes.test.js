import { afterEach, describe, expect, it } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import sinon from 'sinon';
import sequelize from '#config/database.js';
import logger from '#config/logger.js';
import healthRouter from '#routes/health.routes.js';

function buildApp() {
  const app = express();
  app.use('/v1/health', healthRouter);
  return app;
}

describe('GET /v1/health', () => {
  afterEach(() => {
    sinon.restore();
  });

  it('returns 200 with pool stats when the database is reachable', async () => {
    sinon.stub(sequelize, 'authenticate').resolves();
    sinon.stub(sequelize.connectionManager, 'pool').value({ size: 2, available: 1, waiting: 0 });

    const res = await request(buildApp()).get('/v1/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'UP',
      database: 'Connected',
      pool: { size: 2, available: 1, waiting: 0 },
    });
  });

  it('returns 503 without the database error message when the database is unreachable', async () => {
    const error = new Error("Access denied for user 'dbuser'@'10.0.0.5' (using password: YES)");
    sinon.stub(sequelize, 'authenticate').rejects(error);
    const logError = sinon.stub(logger, 'error');

    const res = await request(buildApp()).get('/v1/health');

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ status: 'DOWN', database: 'Disconnected' });
    expect(JSON.stringify(res.body)).not.toContain('dbuser');
    sinon.assert.calledWith(logError, { err: error }, 'Health check database ping failed');
  });
});
