// Explicit idempotency keys are stored as "<senderId>:<key>", the same format as the Python API,
// so two users can use the same key without colliding.

// client_message_id is VARCHAR(255); leave room for the sender prefix
export const MAX_CLIENT_MESSAGE_ID_LENGTH = 200;

export const scopeClientMessageId = (senderId, key) => `${senderId}:${key}`;

export const unscopeClientMessageId = (senderId, storedKey) => {
  const prefix = `${senderId}:`;
  return storedKey?.startsWith(prefix) ? storedKey.slice(prefix.length) : storedKey;
};
