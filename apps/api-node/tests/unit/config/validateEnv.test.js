import { describe, it, expect, beforeEach, afterEach, jest } from "@jest/globals";
import { validateEnv, MIN_SIGNING_KEY_LENGTH } from '#config/validateEnv.js';
import logger from '#config/logger.js';

const ALL_REQUIRED = {
  DB_DATABASE: 'testdb',
  DB_USER: 'root',
  DB_PASSWORD: 'secret',
  DB_HOST: 'localhost',
  DB_TYPE: 'mysql',
  JWT_SECRET: 'a'.repeat(32),
  JWT_EXPIRATION_TIME: '1h',
};

describe('validateEnv', () => {
  let originalEnv;
  let exitSpy;

  beforeEach(() => {
    originalEnv = { ...process.env };
    exitSpy = jest.spyOn(process, 'exit').mockImplementation(() => {});
    Object.keys(process.env).forEach(k => delete process.env[k]);
  });

  afterEach(() => {
    Object.keys(process.env).forEach(k => delete process.env[k]);
    Object.assign(process.env, originalEnv);
    exitSpy.mockRestore();
  });

  it('does not exit when all required vars are set', () => {
    Object.assign(process.env, ALL_REQUIRED);
    validateEnv();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('exits with code 1 when a required var is missing', () => {
    const { JWT_SECRET: _, ...rest } = ALL_REQUIRED;
    Object.assign(process.env, rest);
    validateEnv();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('catches SERVER_JWT_SECRET when SERVER_JWT is true', () => {
    Object.assign(process.env, ALL_REQUIRED, { SERVER_JWT: 'true' });
    validateEnv();
    expect(exitSpy).toHaveBeenCalledWith(1);
  });

  it('does not exit for SERVER_JWT vars when SERVER_JWT is not true', () => {
    Object.assign(process.env, ALL_REQUIRED);
    validateEnv();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('exits with code 1 when JWT_SECRET is shorter than the minimum', () => {
    const errorSpy = jest.spyOn(logger, 'error');
    Object.assign(process.env, ALL_REQUIRED, { JWT_SECRET: 'a'.repeat(MIN_SIGNING_KEY_LENGTH - 1) });
    validateEnv();
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith('[CONFIG] JWT_SECRET must be at least 32 characters');
    errorSpy.mockRestore();
  });

  it('does not exit when JWT_SECRET is exactly the minimum length', () => {
    Object.assign(process.env, ALL_REQUIRED, { JWT_SECRET: 'a'.repeat(MIN_SIGNING_KEY_LENGTH) });
    validateEnv();
    expect(exitSpy).not.toHaveBeenCalled();
  });

  it('reports a missing JWT_SECRET without a length error', () => {
    const errorSpy = jest.spyOn(logger, 'error');
    const { JWT_SECRET: _, ...rest } = ALL_REQUIRED;
    Object.assign(process.env, rest);
    validateEnv();
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(errorSpy).toHaveBeenCalledWith('[CONFIG] Missing required env var: JWT_SECRET');
    expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining('at least'));
    errorSpy.mockRestore();
  });

  describe('numeric and duration vars', () => {
    const NUMERIC_VARS = [
      'SERVER_PORT', 'ORIGIN',
      'AUTH_RATE_LIMIT_WINDOW_MS', 'AUTH_RATE_LIMIT_MAX',
      'API_RATE_LIMIT_WINDOW_MS', 'API_RATE_LIMIT_MAX',
    ];
    const DURATION_VARS = ['JWT_EXPIRATION_TIME', 'JWT_REFRESH_EXPIRATION_TIME'];
    let errorSpy;

    beforeEach(() => {
      errorSpy = jest.spyOn(logger, 'error');
      Object.assign(process.env, ALL_REQUIRED);
    });

    afterEach(() => {
      errorSpy.mockRestore();
    });

    describe.each(NUMERIC_VARS)('%s', (name) => {
      it.each(['abc', '0', '-5', '1.5', '10s', '１０'])('exits for "%s"', (value) => {
        process.env[name] = value;
        validateEnv();
        expect(exitSpy).toHaveBeenCalledWith(1);
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`[CONFIG] ${name} must be`));
      });

      it('accepts a positive integer', () => {
        process.env[name] = '1';
        validateEnv();
        expect(exitSpy).not.toHaveBeenCalled();
      });
    });

    it.each(['SERVER_PORT', 'ORIGIN'])('exits when %s is above 65535', (name) => {
      process.env[name] = '65536';
      validateEnv();
      expect(errorSpy).toHaveBeenCalledWith(`[CONFIG] ${name} must be between 1 and 65535, got "65536"`);
    });

    it('accepts port 65535 and leaves unset optional vars alone', () => {
      process.env.SERVER_PORT = '65535';
      process.env.ORIGIN = '';
      validateEnv();
      expect(exitSpy).not.toHaveBeenCalled();
    });

    describe.each(DURATION_VARS)('%s', (name) => {
      it.each(['3600', '1h', '7d', '30m', '45s', '2w'])('accepts "%s"', (value) => {
        process.env[name] = value;
        validateEnv();
        expect(exitSpy).not.toHaveBeenCalled();
      });

      it.each(['abc', '0', '0h', '-1h', '1.5h', '7 days', '1ms', 'h'])('exits for "%s"', (value) => {
        process.env[name] = value;
        validateEnv();
        expect(exitSpy).toHaveBeenCalledWith(1);
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining(`[CONFIG] ${name} must be a number of seconds`));
      });
    });

    describe('CORS_ORIGINS', () => {
      it.each([
        'https://app.example.com',
        'http://localhost:4000',
        'https://app.example.com,https://admin.example.com:8443',
        ' https://app.example.com , ',
        '',
      ])('accepts "%s"', (value) => {
        process.env.CORS_ORIGINS = value;
        validateEnv();
        expect(exitSpy).not.toHaveBeenCalled();
      });

      it.each([
        '*',
        'app.example.com',
        'https://app.example.com/',
        'https://app.example.com/path',
        'ftp://app.example.com',
        'https://app.example.com:443:1',
        'https://user@app.example.com',
      ])('exits for "%s"', (value) => {
        process.env.CORS_ORIGINS = value;
        validateEnv();
        expect(exitSpy).toHaveBeenCalledWith(1);
        expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('[CONFIG] CORS_ORIGINS entries must be origins'));
      });

      it('names only the invalid entries', () => {
        process.env.CORS_ORIGINS = 'https://app.example.com,https://bad.example.com/,*';
        validateEnv();
        expect(errorSpy).toHaveBeenCalledWith(
          '[CONFIG] CORS_ORIGINS entries must be origins like https://app.example.com, got "https://bad.example.com/", "*"',
        );
      });
    });

    it('reports every invalid var at once', () => {
      process.env.SERVER_PORT = 'abc';
      process.env.API_RATE_LIMIT_MAX = '0';
      process.env.JWT_EXPIRATION_TIME = 'soon';
      validateEnv();
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('SERVER_PORT'));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('API_RATE_LIMIT_MAX'));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('JWT_EXPIRATION_TIME'));
    });
  });
});
