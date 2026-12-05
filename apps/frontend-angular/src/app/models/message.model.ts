export interface Message {
  id: number;
  senderId: number;
  recipientId: number;
  subject?: string;
  body?: string;
  sentAt: string;
  senderAddress?: string;
  readAt?: string;
  readerAddress?: string;
  deletedBySender?: string;
  deletedByRecipient?: string;
  // returned by the inbox and sent endpoints
  senderName?: string;
  recipientName?: string;
}

export interface CreateMessageRequest {
  clientMessageId: string;
  senderId: number;
  recipientId: number;
  subject?: string;
  body?: string;
  senderAddress?: string;
}

export interface ReplyRequest {
  clientMessageId: string;
  replyToId: number;
  senderId: number;
  recipientId: number;
  subject?: string;
  body?: string;
}

export interface ReadMessageRequest {
  id: number;
  readerAddress?: string;
}

export interface DeleteMessageRequest {
  id: number;
  deletedBy: number;
}

export interface SentPage {
  messages: Message[];
  total: number;
  page: number;
  limit: number;
}

export interface InboxPage extends SentPage {
  /** Unread messages in the whole inbox, not just this page. */
  unreadTotal: number;
}
