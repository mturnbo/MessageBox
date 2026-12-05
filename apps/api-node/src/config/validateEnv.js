import dotenv from 'dotenv';
import logger from './logger.js';

dotenv.config();

const REQUIRED = [
  'DB_DATABASE', 'DB_USER', 'DB_PASSWORD', 'DB_HOST', 'DB_TYPE',
  'JWT_SECRET', 'JWT_EXPIRATION_TIME',
];

// Same minimum as the Python API
export const MIN_SIGNING_KEY_LENGTH = 32;

export const JWT_SECRET = process.env.JWT_SECRET;
export const JWT_ISSUER = process.env.JWT_ISSUER || 'messagebox-api-node';
export const JWT_AUDIENCE = process.env.JWT_AUDIENCE || 'messagebox';

const MAX_PORT = 65535;

// Optional positive integer vars. A default of null means the var may be left unset.
const NUMERIC = {
  SERVER_PORT: { defaultValue: 3000, max: MAX_PORT },
  ORIGIN: { defaultValue: null, max: MAX_PORT },
  AUTH_RATE_LIMIT_WINDOW_MS: { defaultValue: 900000 },
  AUTH_RATE_LIMIT_MAX: { defaultValue: 10 },
  API_RATE_LIMIT_WINDOW_MS: { defaultValue: 60000 },
  API_RATE_LIMIT_MAX: { defaultValue: 60 },
};

// JWT lifetimes: a number of seconds, or a number with an s, m, h, d or w unit
const DURATIONS = {
  JWT_EXPIRATION_TIME: { defaultValue: null },
  JWT_REFRESH_EXPIRATION_TIME: { defaultValue: '7d' },
};
const DURATION_PATTERN = /^([0-9]+)([smhdw])?$/;

// An exact origin as browsers send it: scheme, host and optional port, no path or trailing slash
const ORIGIN_PATTERN = /^https?:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?$/;

const readVar = (name) => (process.env[name] ?? '').trim();

// Returns { value } or { error }; value is null when the var is unset or empty
const parsePositiveInt = (name, max) => {
  const raw = readVar(name);
  if (!raw) return { value: null };
  const value = Number(raw);
  if (!/^[0-9]+$/.test(raw) || value < 1 || (max && value > max)) {
    const limit = max ? `between 1 and ${max}` : 'a positive integer';
    return { error: `[CONFIG] ${name} must be ${limit}, got "${raw}"` };
  }
  return { value };
};

// A bare number is seconds; jsonwebtoken would read a numeric string as milliseconds, so it is converted
const parseDuration = (name) => {
  const raw = readVar(name);
  if (!raw) return { value: null };
  const match = raw.match(DURATION_PATTERN);
  if (!match || Number(match[1]) < 1) {
    return { error: `[CONFIG] ${name} must be a number of seconds or a number with s, m, h, d or w, got "${raw}"` };
  }
  return { value: match[2] ? raw : Number(raw) };
};

// CORS_ORIGINS is a comma-separated list of full origins, e.g. https://app.example.com,https://admin.example.com
const parseOrigins = () => {
  const entries = readVar('CORS_ORIGINS').split(',').map(entry => entry.trim()).filter(Boolean);
  const invalid = entries.filter(entry => !ORIGIN_PATTERN.test(entry));
  if (invalid.length) {
    return { error: `[CONFIG] CORS_ORIGINS entries must be origins like https://app.example.com, got "${invalid.join('", "')}"` };
  }
  return { value: entries };
};

// An invalid value falls back to the default here; validateEnv() reports it and stops startup
const numericSetting = (name) => parsePositiveInt(name, NUMERIC[name].max).value ?? NUMERIC[name].defaultValue;
const durationSetting = (name) => parseDuration(name).value ?? DURATIONS[name].defaultValue;

export const SERVER_PORT = numericSetting('SERVER_PORT');
export const ORIGIN = numericSetting('ORIGIN');
export const AUTH_RATE_LIMIT_WINDOW_MS = numericSetting('AUTH_RATE_LIMIT_WINDOW_MS');
export const AUTH_RATE_LIMIT_MAX = numericSetting('AUTH_RATE_LIMIT_MAX');
export const API_RATE_LIMIT_WINDOW_MS = numericSetting('API_RATE_LIMIT_WINDOW_MS');
export const API_RATE_LIMIT_MAX = numericSetting('API_RATE_LIMIT_MAX');
export const JWT_EXPIRATION_TIME = durationSetting('JWT_EXPIRATION_TIME');
export const JWT_REFRESH_EXPIRATION_TIME = durationSetting('JWT_REFRESH_EXPIRATION_TIME');
export const CORS_ORIGINS = parseOrigins().value ?? [];
// ORIGIN is a shortcut for a local frontend port; CORS_ORIGINS lists full origins for deployed frontends
export const ALLOWED_ORIGINS = ORIGIN ? [...CORS_ORIGINS, `http://localhost:${ORIGIN}`] : CORS_ORIGINS;

export function validateEnv() {
  const missing = REQUIRED.filter(v => !process.env[v]);
  if (process.env.SERVER_JWT === 'true') {
    ['SERVER_JWT_SECRET', 'SERVER_JWT_TIMEOUT']
      .filter(v => !process.env[v])
      .forEach(v => missing.push(v));
  }
  const errors = missing.map(v => `[CONFIG] Missing required env var: ${v}`);
  if (process.env.JWT_SECRET && process.env.JWT_SECRET.length < MIN_SIGNING_KEY_LENGTH) {
    errors.push(`[CONFIG] JWT_SECRET must be at least ${MIN_SIGNING_KEY_LENGTH} characters`);
  }
  Object.entries(NUMERIC).forEach(([name, { max }]) => {
    const { error } = parsePositiveInt(name, max);
    if (error) errors.push(error);
  });
  Object.keys(DURATIONS).forEach((name) => {
    const { error } = parseDuration(name);
    if (error) errors.push(error);
  });
  const { error: originsError } = parseOrigins();
  if (originsError) errors.push(originsError);
  if (errors.length) {
    errors.forEach(message => logger.error(message));
    logger.flush(() => process.exit(1));
  }
}
