import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { handleError } from '#middlewares/handleError.js';
import { CustomError } from '#middlewares/customError.js';
import { BadRequestError, UnauthorizedError } from '#utils/ApiErrors.js';

function makeRes() {
  return {
    status: jest.fn().mockReturnThis(),
    json: jest.fn().mockReturnThis(),
  };
}

describe('handleError', () => {
  let req, res;

  beforeEach(() => {
    req = { log: { error: jest.fn() } };
    res = makeRes();
  });

  it('returns a generic 500 and logs the error for unexpected errors', () => {
    const error = new Error("ER_NO_SUCH_TABLE: Table 'messaging.users' doesn't exist");

    handleError(error, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
    expect(req.log.error).toHaveBeenCalledWith({ err: error }, 'Unhandled error');
  });

  it('returns a generic 500 for Sequelize errors', () => {
    const error = new Error('Validation error');
    error.name = 'SequelizeDatabaseError';
    error.sql = 'SELECT * FROM users WHERE id = 1';

    handleError(error, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
  });

  it('does not expose a 5xx error even when it is marked expose', () => {
    const error = Object.assign(new Error('upstream detail'), { status: 502, expose: true });

    handleError(error, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
  });

  it('does not expose a 4xx error that is not marked expose', () => {
    const error = Object.assign(new Error('internal detail'), { status: 400 });

    handleError(error, req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
  });

  it('keeps the status and message of ApiErrors', () => {
    handleError(new UnauthorizedError(), req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'Invalid credentials' } });
    expect(req.log.error).not.toHaveBeenCalled();
  });

  it('keeps the status and message of CustomErrors', () => {
    handleError(new CustomError('Gone', 410), req, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(410);
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'Gone' } });
  });

  it('falls back to the app logger when the request has no logger', () => {
    handleError(new Error('boom'), {}, res, jest.fn());

    expect(res.status).toHaveBeenCalledWith(500);
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
  });
});

describe('handleError in an express app', () => {
  function buildApp(handler) {
    const app = express();
    app.use(express.json());
    app.post('/test', handler);
    app.use(handleError);
    return app;
  }

  it('returns 400 for malformed JSON bodies', async () => {
    const app = buildApp((req, res) => res.json({ ok: true }));

    const res = await request(app)
      .post('/test')
      .set('Content-Type', 'application/json')
      .send('{"username": ');

    expect(res.status).toBe(400);
    expect(res.body.error.message).not.toMatch(/Internal Server Error/);
  });

  it('returns a generic 500 when an async handler throws', async () => {
    const app = buildApp(async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:3306');
    });

    const res = await request(app).post('/test').send({});

    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: { message: 'Internal Server Error' } });
  });

  it('passes ApiErrors thrown by async handlers through unchanged', async () => {
    const app = buildApp(async () => {
      throw new BadRequestError('username and password are required');
    });

    const res = await request(app).post('/test').send({});

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: { message: 'username and password are required' } });
  });
});
