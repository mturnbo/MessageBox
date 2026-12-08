import type { InboxPage, Message, SentPage } from './message.model';
import { DELETED_USER, userLabel } from './message.model';

describe('Message models', () => {
  describe('Message', () => {
    it('should have required fields', () => {
      const msg: Message = {
        id: 1,
        senderId: 10,
        recipientId: 20,
        sentAt: '2024-01-15T10:00:00Z',
      };
      expect(msg.id).toBe(1);
      expect(msg.senderId).toBe(10);
      expect(msg.recipientId).toBe(20);
      expect(msg.sentAt).toBe('2024-01-15T10:00:00Z');
    });

    it('should allow optional enriched fields senderName and recipientName', () => {
      const msg: Message = {
        id: 1,
        senderId: 10,
        recipientId: 20,
        sentAt: '2024-01-15T10:00:00Z',
        senderName: 'Alice',
        recipientName: 'Bob',
      };
      expect(msg.senderName).toBe('Alice');
      expect(msg.recipientName).toBe('Bob');
    });
  });

  describe('InboxPage', () => {
    it('should have messages, total, unreadTotal, page, and limit fields', () => {
      const page: InboxPage = {
        messages: [],
        total: 0,
        unreadTotal: 0,
        page: 1,
        limit: 10,
      };
      expect(page.messages).toEqual([]);
      expect(page.total).toBe(0);
      expect(page.unreadTotal).toBe(0);
      expect(page.page).toBe(1);
      expect(page.limit).toBe(10);
    });

    it('should hold an array of Message objects', () => {
      const msg: Message = {
        id: 5,
        senderId: 1,
        recipientId: 2,
        sentAt: '2024-03-01T09:00:00Z',
        subject: 'Hello',
      };
      const page: InboxPage = { messages: [msg], total: 1, unreadTotal: 1, page: 1, limit: 10 };
      expect(page.messages.length).toBe(1);
      expect(page.messages[0].subject).toBe('Hello');
    });
  });

  describe('SentPage', () => {
    it('should have the list fields without unreadTotal', () => {
      const sentPage: SentPage = {
        messages: [],
        total: 24,
        page: 2,
        limit: 10,
      };
      expect(sentPage.total).toBe(24);
      expect(sentPage.page).toBe(2);
      expect('unreadTotal' in sentPage).toBe(false);
    });

    it('should accept an InboxPage, since InboxPage extends it', () => {
      const inboxPage: InboxPage = { messages: [], total: 3, unreadTotal: 1, page: 1, limit: 10 };
      const asSentPage: SentPage = inboxPage;
      expect(asSentPage.total).toBe(3);
    });
  });

  describe('userLabel', () => {
    it('should prefer the name from the API', () => {
      expect(userLabel(10, 'Alice')).toBe('Alice');
    });

    it('should fall back to the user id when there is no name', () => {
      expect(userLabel(10)).toBe('User #10');
    });

    it('should label a deleted user', () => {
      expect(userLabel(null)).toBe(DELETED_USER);
      expect(userLabel(null, undefined)).toBe('Deleted user');
    });
  });
});
