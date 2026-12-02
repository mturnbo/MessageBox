import { describe, expect, it } from '@jest/globals';
import { resolveRequestId } from '#utils/requestId.js';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

describe('resolveRequestId', () => {
  it('reuses a UUID sent by the client', () => {
    const id = '0b6f2c8e-3d4a-4c1b-9e7f-2a5d8c9b1e30';
    expect(resolveRequestId(id)).toBe(id);
  });

  it('accepts an upper-case UUID', () => {
    const id = '0B6F2C8E-3D4A-4C1B-9E7F-2A5D8C9B1E30';
    expect(resolveRequestId(id)).toBe(id);
  });

  it('generates a new UUID when the header is missing', () => {
    expect(resolveRequestId(undefined)).toMatch(UUID_PATTERN);
  });

  it.each([
    ['empty', ''],
    ['free text', 'hello world'],
    ['too long', `${'0b6f2c8e-3d4a-4c1b-9e7f-2a5d8c9b1e30'}x`],
    ['log injection', '0b6f2c8e-3d4a-4c1b-9e7f-2a5d8c9b1e30\nforged log line'],
  ])('replaces an invalid header (%s) with a new UUID', (_label, value) => {
    const id = resolveRequestId(value);
    expect(id).not.toBe(value);
    expect(id).toMatch(UUID_PATTERN);
  });

  it('replaces a repeated header (array) with a new UUID', () => {
    expect(resolveRequestId(['a', 'b'])).toMatch(UUID_PATTERN);
  });
});
