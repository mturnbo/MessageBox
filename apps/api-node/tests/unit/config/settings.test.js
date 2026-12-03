// The typed constants are read once at import, so each test imports a fresh copy of validateEnv.js
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

const VARS = [
  'SERVER_PORT', 'ORIGIN',
  'AUTH_RATE_LIMIT_WINDOW_MS', 'AUTH_RATE_LIMIT_MAX',
  'API_RATE_LIMIT_WINDOW_MS', 'API_RATE_LIMIT_MAX',
  'JWT_EXPIRATION_TIME', 'JWT_REFRESH_EXPIRATION_TIME',
];

const loadSettings = async (env) => {
  jest.resetModules();
  jest.unstable_mockModule('dotenv', () => ({ default: { config: () => ({}) } }));
  VARS.forEach((name) => delete process.env[name]);
  Object.assign(process.env, env);
  return import('#config/validateEnv.js');
};

describe('typed settings', () => {
  let originalEnv;

  beforeEach(() => {
    originalEnv = { ...process.env };
  });

  afterEach(() => {
    Object.keys(process.env).forEach((name) => delete process.env[name]);
    Object.assign(process.env, originalEnv);
  });

  it('parses numeric vars as numbers', async () => {
    const settings = await loadSettings({ SERVER_PORT: '8080', ORIGIN: '4200', API_RATE_LIMIT_MAX: '100' });
    expect(settings.SERVER_PORT).toBe(8080);
    expect(settings.ORIGIN).toBe(4200);
    expect(settings.API_RATE_LIMIT_MAX).toBe(100);
  });

  it('uses defaults when vars are unset', async () => {
    const settings = await loadSettings({});
    expect(settings.SERVER_PORT).toBe(3000);
    expect(settings.ORIGIN).toBeNull();
    expect(settings.AUTH_RATE_LIMIT_WINDOW_MS).toBe(900000);
    expect(settings.AUTH_RATE_LIMIT_MAX).toBe(10);
    expect(settings.API_RATE_LIMIT_WINDOW_MS).toBe(60000);
    expect(settings.API_RATE_LIMIT_MAX).toBe(60);
    expect(settings.JWT_EXPIRATION_TIME).toBeNull();
    expect(settings.JWT_REFRESH_EXPIRATION_TIME).toBe('7d');
  });

  it('falls back to the default for an invalid value instead of NaN', async () => {
    const settings = await loadSettings({ AUTH_RATE_LIMIT_MAX: 'ten' });
    expect(settings.AUTH_RATE_LIMIT_MAX).toBe(10);
  });

  it('reads a bare JWT lifetime as seconds, not milliseconds', async () => {
    const settings = await loadSettings({ JWT_EXPIRATION_TIME: '3600', JWT_REFRESH_EXPIRATION_TIME: '604800' });
    expect(settings.JWT_EXPIRATION_TIME).toBe(3600);
    expect(settings.JWT_REFRESH_EXPIRATION_TIME).toBe(604800);
  });

  it('keeps a JWT lifetime with a unit as a string', async () => {
    const settings = await loadSettings({ JWT_EXPIRATION_TIME: '1h' });
    expect(settings.JWT_EXPIRATION_TIME).toBe('1h');
  });
});
