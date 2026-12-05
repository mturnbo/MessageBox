import { describe, expect, it } from '@jest/globals';
import Message from '#models/message.model.js';

const clientMessageIdOf = (senderId, clientMessageId) => (
  Message.build({ senderId, recipientId: 2, clientMessageId }).toJSON().clientMessageId
);

describe('Message clientMessageId', () => {
  it('removes the sender prefix from a stored key', () => {
    expect(clientMessageIdOf(1, '1:my-key')).toBe('my-key');
  });

  it('keeps colons inside the client key', () => {
    expect(clientMessageIdOf(1, '1:a:b')).toBe('a:b');
  });

  it("leaves a key with another sender's prefix unchanged", () => {
    expect(clientMessageIdOf(1, '2:my-key')).toBe('2:my-key');
  });

  it('leaves auto-generated and legacy unscoped keys unchanged', () => {
    expect(clientMessageIdOf(1, 'auto:abc:123')).toBe('auto:abc:123');
    expect(clientMessageIdOf(1, 'legacy-key')).toBe('legacy-key');
  });

  it('returns null when there is no key', () => {
    expect(clientMessageIdOf(1, null)).toBeNull();
  });

  it('hides the key once the sender is deleted', () => {
    expect(clientMessageIdOf(null, '1:my-key')).toBeNull();
  });

  it('allows a null sender and recipient for deleted users', () => {
    const message = Message.build({ senderId: null, recipientId: null });
    expect(message.senderId).toBeNull();
    expect(message.recipientId).toBeNull();
  });

  it('stores the scoped value in the database column', () => {
    const message = Message.build({ senderId: 1, recipientId: 2, clientMessageId: '1:my-key' });
    expect(message.getDataValue('clientMessageId')).toBe('1:my-key');
  });
});
