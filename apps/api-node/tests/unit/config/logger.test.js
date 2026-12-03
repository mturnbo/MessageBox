import { describe, expect, it } from '@jest/globals';
import { Writable } from 'node:stream';
import pino from 'pino';
import { redactPaths } from '#config/logger.js';

const logLine = (obj) => {
  let output = '';
  const stream = new Writable({
    write(chunk, encoding, callback) {
      output += chunk;
      callback();
    },
  });
  pino({ redact: redactPaths }, stream).info(obj);
  return JSON.parse(output);
};

describe('logger redaction', () => {
  it('redacts the refresh token cookie on requests and responses', () => {
    const line = logLine({
      req: { headers: { cookie: 'mb_refresh_token=abc', host: 'localhost' } },
      res: { headers: { 'set-cookie': 'mb_refresh_token=abc; HttpOnly', 'content-type': 'application/json' } },
    });

    expect(line.req.headers.cookie).toBe('[Redacted]');
    expect(line.req.headers.host).toBe('localhost');
    expect(line.res.headers['set-cookie']).toBe('[Redacted]');
    expect(line.res.headers['content-type']).toBe('application/json');
  });
});
