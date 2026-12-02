import { randomUUID } from 'crypto';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Reuse the caller's X-Request-Id only if it is a UUID (as the Python API does), so arbitrary text never reaches logs or responses
export const resolveRequestId = (headerValue) => (
  typeof headerValue === 'string' && UUID_PATTERN.test(headerValue) ? headerValue : randomUUID()
);
