import { beforeEach, jest } from "@jest/globals";
import sinon from 'sinon';
import { Op } from 'sequelize';
import MessageController from '#controllers/message.controller';
import Message from '#models/message.model';
import Thread from '#models/thread.model';
import ThreadMessage from '#models/thread-messages.model';
import User from '#models/user.model';
import sequelize from '#config/database.js';

describe('MessageController', () => {
  let req, res, sandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    req = {
      body: {},
      params: {},
      get: jest.fn().mockReturnValue(undefined)
    };
    res = {
      status: jest.fn().mockReturnThis(),
      json: jest.fn().mockReturnThis()
    };
  });

  afterEach(() => {
    sandbox.restore();
    jest.clearAllMocks();
  });

  describe('createMessage', () => {
    let findRecipient;

    beforeEach(() => {
      findRecipient = sandbox.stub(User, 'findByPk').resolves({ id: 2 });
    });

    it('should return 400 without creating when the recipient does not exist', async () => {
      findRecipient.resolves(null);
      const create = sandbox.stub(Message, 'create');
      req.body = { senderId: 1, recipientId: 999, body: 'Hi' };

      await MessageController.createMessage(req, res);

      sinon.assert.calledWith(findRecipient, 999);
      sinon.assert.notCalled(create);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Recipient not found' } });
    });

    it.each([
      ['missing', undefined],
      ['null', null],
      ['not a number', 'bob'],
    ])('should return 400 without creating when recipientId is %s', async (_label, recipientId) => {
      const create = sandbox.stub(Message, 'create');
      req.body = { senderId: 1, recipientId, body: 'Hi' };

      await MessageController.createMessage(req, res);

      sinon.assert.notCalled(create);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'recipientId is required' } });
    });

    it('should create a new message successfully', async () => {
      const mockMessageData = {
        senderId: 1,
        recipientId: 2,
        subject: 'Hello',
        body: 'Test body'
      };
      const mockCreatedMessage = {
        id: 1,
        ...mockMessageData,
        toJSON: jest.fn().mockReturnValue({ id: 1, clientMessageId: 'message-key-1', ...mockMessageData })
      };

      req.body = mockMessageData;
      req.get = jest.fn().mockReturnValue('message-key-1');
      sandbox.stub(Message, 'create').resolves(mockCreatedMessage);

      await MessageController.createMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        id: 1,
        senderId: 1,
        recipientId: 2,
        clientMessageId: 'message-key-1',
        subject: 'Hello',
        body: 'Test body',
        replyTo: null,
        threadId: null,
        idempotencyReplayed: false
      });
    });

    it('should only pass allow-listed fields to Message.create', async () => {
      req.body = {
        senderId: 1,
        recipientId: 2,
        subject: 'Hello',
        body: 'Test body',
        senderAddress: '10.0.0.1',
        id: 999,
        sentAt: '2020-01-01T00:00:00Z',
        readAt: '2020-01-01T00:00:00Z',
        readerAddress: '10.0.0.2',
        deletedBySender: '2020-01-01T00:00:00Z',
        deletedByRecipient: '2020-01-01T00:00:00Z'
      };
      req.get = jest.fn().mockReturnValue('message-key-5');
      const messageCreate = sandbox.stub(Message, 'create').resolves({ toJSON: () => ({ id: 1 }) });

      await MessageController.createMessage(req, res);

      sandbox.assert.calledOnceWithExactly(messageCreate, {
        senderId: 1,
        recipientId: 2,
        subject: 'Hello',
        body: 'Test body',
        senderAddress: '10.0.0.1',
        clientMessageId: '1:message-key-5'
      });
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('should scope an explicit key to the sender so users cannot collide', async () => {
      const messageCreate = sandbox.stub(Message, 'create').resolves({ toJSON: () => ({ id: 1 }) });

      for (const senderId of [1, 2]) {
        req.body = { senderId, recipientId: 3, body: 'Hi', clientMessageId: 'same-key' };
        await MessageController.createMessage(req, res);
      }

      expect(messageCreate.firstCall.args[0].clientMessageId).toBe('1:same-key');
      expect(messageCreate.secondCall.args[0].clientMessageId).toBe('2:same-key');
    });

    it('should look up a duplicate by the scoped key', async () => {
      req.body = { senderId: 1, recipientId: 2, body: 'Hi', clientMessageId: 'dup-key' };
      const duplicateError = new Error('duplicate');
      duplicateError.name = 'SequelizeUniqueConstraintError';
      sandbox.stub(Message, 'create').rejects(duplicateError);
      const findOne = sandbox.stub(Message, 'findOne').resolves(null);

      await MessageController.createMessage(req, res);

      sandbox.assert.calledOnceWithExactly(findOne, { where: { clientMessageId: '1:dup-key' } });
    });

    it('should leave an auto-generated key unscoped', async () => {
      req.body = { senderId: 1, recipientId: 2, body: 'Hi' };
      const messageCreate = sandbox.stub(Message, 'create').resolves({ toJSON: () => ({ id: 1 }) });

      await MessageController.createMessage(req, res);

      expect(messageCreate.firstCall.args[0].clientMessageId).toMatch(/^auto:[0-9a-f]{64}:\d+$/);
    });

    it('should accept a key of exactly 200 characters', async () => {
      req.body = { senderId: 1, recipientId: 2, body: 'Hi', clientMessageId: 'k'.repeat(200) };
      const messageCreate = sandbox.stub(Message, 'create').resolves({ toJSON: () => ({ id: 1 }) });

      await MessageController.createMessage(req, res);

      expect(messageCreate.firstCall.args[0].clientMessageId).toBe(`1:${'k'.repeat(200)}`);
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it.each([
      ['a body key over 200 characters', { clientMessageId: 'k'.repeat(201) }, undefined],
      ['a header key over 200 characters', {}, 'k'.repeat(201)],
      ['a non-string body key', { clientMessageId: 12345 }, undefined],
    ])('should reject %s with 400 without creating a message', async (_, extra, header) => {
      req.body = { senderId: 1, recipientId: 2, body: 'Hi', ...extra };
      req.get = jest.fn().mockReturnValue(header);
      const messageCreate = sandbox.stub(Message, 'create');

      await expect(MessageController.createMessage(req, res)).rejects.toMatchObject({
        statusCode: 400,
        message: 'clientMessageId must be a string of at most 200 characters',
      });
      expect(messageCreate.called).toBe(false);
    });

    it('should handle errors when creating message fails', async () => {
      req.body = {
        senderId: 1,
        recipientId: 2,
        body: 'Test'
      };
      req.get = jest.fn().mockReturnValue('message-key-2');
      sandbox.stub(Message, 'create').rejects(new Error('Database error'));

      await MessageController.createMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
    });

    it('should replay an existing message for a duplicate idempotency key', async () => {
      req.body = {
        senderId: 1,
        recipientId: 2,
        subject: 'Hello',
        body: 'Test body'
      };
      req.get = jest.fn().mockReturnValue('message-key-3');

      const duplicateError = new Error('duplicate');
      duplicateError.name = 'SequelizeUniqueConstraintError';

      sandbox.stub(Message, 'create').rejects(duplicateError);
      sandbox.stub(Message, 'findOne').resolves({
        id: 44,
        clientMessageId: 'message-key-3',
        senderId: 1,
        recipientId: 2,
        subject: 'Hello',
        body: 'Test body',
        toJSON: jest.fn().mockReturnValue({
          id: 44,
          clientMessageId: 'message-key-3',
          senderId: 1,
          recipientId: 2,
          subject: 'Hello',
          body: 'Test body'
        })
      });

      await MessageController.createMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        id: 44,
        senderId: 1,
        recipientId: 2,
        subject: 'Hello',
        body: 'Test body',
        clientMessageId: 'message-key-3',
        threadId: null,
        replyTo: null,
        idempotencyReplayed: true
      });
    });
  });

  describe('getMessageById', () => {
    it('should return a message when found', async () => {
      const mockMessage = { id: 1, subject: 'Test', body: 'Test body', senderId: 100, recipientId: 200 };
      req.params.id = '1';
      req.user = { id: 100 };

      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.getMessageById(req, res);

      sandbox.assert.calledWith(Message.findByPk, '1');
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockMessage);
    });

    it('should return 404 when message not found', async () => {
      req.params.id = '999';
      sandbox.stub(Message, 'findByPk').resolves(null);

      await MessageController.getMessageById(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found' } });
    });

    it('should return 404 when the authenticated user is neither the sender nor the recipient', async () => {
      const mockMessage = { id: 1, subject: 'Test', body: 'Test body', senderId: 100, recipientId: 200 };
      req.params.id = '1';
      req.user = { id: 300 };

      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.getMessageById(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found' } });
    });

    it('should handle errors when fetching message', async () => {
      req.params.id = '1';
      sandbox.stub(Message, 'findByPk').rejects(new Error('Database error'));

      await MessageController.getMessageById(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
    });
  });

  describe('replyToMessage', () => {
    let findRecipient;

    beforeEach(() => {
      req.user = { id: 2 };
      findRecipient = sandbox.stub(User, 'findByPk').resolves({ id: 1 });
    });

    it('should return 400 without creating when the recipient does not exist', async () => {
      findRecipient.resolves(null);
      req.body = { replyToId: 10, senderId: 2, recipientId: 999, body: 'reply' };
      sandbox.stub(sequelize, 'transaction').callsFake(async (callback) => callback({}));
      sandbox.stub(Message, 'findByPk').resolves({ id: 10, senderId: 1, recipientId: 2 });
      const create = sandbox.stub(Message, 'create');

      await MessageController.replyToMessage(req, res);

      sinon.assert.calledWith(findRecipient, 999);
      sinon.assert.notCalled(create);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Recipient not found' } });
    });

    it('should return 400 before the transaction when recipientId is null', async () => {
      req.body = { replyToId: 10, senderId: 2, recipientId: null, body: 'reply' };
      const transaction = sandbox.stub(sequelize, 'transaction');

      await MessageController.replyToMessage(req, res);

      sinon.assert.notCalled(transaction);
      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'recipientId is required' } });
    });

    it('should reject a key over 200 characters with 400 before the transaction', async () => {
      req.body = { replyToId: 10, senderId: 2, recipientId: 1, body: 'reply', clientMessageId: 'k'.repeat(201) };
      const transaction = sandbox.stub(sequelize, 'transaction');

      await expect(MessageController.replyToMessage(req, res)).rejects.toMatchObject({ statusCode: 400 });
      expect(transaction.called).toBe(false);
    });

    it('should create a reply and a new thread for a top-level message', async () => {
      const parentMessage = { id: 10, senderId: 1, recipientId: 2 };
      const replyRecord = {
        id: 11,
        senderId: 2,
        recipientId: 1,
        subject: 'Re: hello',
        body: 'reply body',
        toJSON: jest.fn().mockReturnValue({
          id: 11,
          clientMessageId: 'reply-key-1',
          senderId: 2,
          recipientId: 1,
          subject: 'Re: hello',
          body: 'reply body'
        })
      };
      const createdThread = { id: 22 };

      req.body = {
        replyToId: 10,
        senderId: 2,
        recipientId: 1,
        subject: 'Re: hello',
        body: 'reply body'
      };
      req.get = jest.fn().mockReturnValue('reply-key-1');

      sandbox.stub(sequelize, 'transaction').callsFake(async (callback) => callback({}));
      sandbox.stub(Message, 'findByPk').resolves(parentMessage);
      sandbox.stub(Thread, 'findOne').resolves(null);
      sandbox.stub(ThreadMessage, 'findOne').resolves(null);
      sandbox.stub(Thread, 'create').resolves(createdThread);
      sandbox.stub(Message, 'create').resolves(replyRecord);
      const threadMessageCreate = sandbox.stub(ThreadMessage, 'create').resolves({});

      await MessageController.replyToMessage(req, res);

      sandbox.assert.calledWith(Thread.create, { originMsg: 10 }, { transaction: {} });
      sandbox.assert.calledWith(
        threadMessageCreate,
        { threadId: 22, msgId: 11, replyTo: 10 },
        { transaction: {} }
      );
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        id: 11,
        clientMessageId: 'reply-key-1',
        senderId: 2,
        recipientId: 1,
        subject: 'Re: hello',
        body: 'reply body',
        threadId: 22,
        replyTo: 10,
        idempotencyReplayed: false
      });
    });

    it('should attach a reply to an existing thread', async () => {
      const parentMessage = { id: 14, senderId: 2, recipientId: 1 };
      const existingThread = { id: 30, originMsg: 10 };
      const replyRecord = {
        id: 15,
        toJSON: jest.fn().mockReturnValue({ id: 15, clientMessageId: 'reply-key-2', body: 'nested reply' })
      };

      req.body = {
        replyToId: 14,
        senderId: 2,
        recipientId: 1,
        body: 'nested reply'
      };
      req.get = jest.fn().mockReturnValue('reply-key-2');

      sandbox.stub(sequelize, 'transaction').callsFake(async (callback) => callback({}));
      sandbox.stub(Message, 'findByPk').onFirstCall().resolves(parentMessage);
      sandbox.stub(Thread, 'findOne').resolves(null);
      sandbox.stub(ThreadMessage, 'findOne').resolves({ threadId: 30, msgId: 14, replyTo: 10 });
      sandbox.stub(Thread, 'findByPk').resolves(existingThread);
      sandbox.stub(Thread, 'create').resolves({ id: 999 });
      sandbox.stub(Message, 'create').resolves(replyRecord);
      const threadMessageCreate = sandbox.stub(ThreadMessage, 'create').resolves({});

      await MessageController.replyToMessage(req, res);

      expect(Thread.create.called).toBe(false);
      sandbox.assert.calledWith(
        threadMessageCreate,
        { threadId: 30, msgId: 15, replyTo: 14 },
        { transaction: {} }
      );
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith({
        id: 15,
        clientMessageId: 'reply-key-2',
        body: 'nested reply',
        threadId: 30,
        replyTo: 14,
        idempotencyReplayed: false
      });
    });

    it('should return 404 when replying to a missing message', async () => {
      req.body = { replyToId: 999, senderId: 2, recipientId: 1, body: 'reply body' };
      req.get = jest.fn().mockReturnValue('reply-key-3');

      sandbox.stub(sequelize, 'transaction').callsFake(async (callback) => callback({}));
      sandbox.stub(Message, 'findByPk').resolves(null);

      await MessageController.replyToMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found' } });
    });

    it('should only pass allow-listed fields to Message.create for a reply', async () => {
      req.body = {
        replyToId: 10,
        senderId: 2,
        recipientId: 1,
        subject: 'Re: hello',
        body: 'reply body',
        id: 999,
        sentAt: '2020-01-01T00:00:00Z',
        readAt: '2020-01-01T00:00:00Z',
        deletedByRecipient: '2020-01-01T00:00:00Z'
      };
      req.get = jest.fn().mockReturnValue('reply-key-7');

      sandbox.stub(sequelize, 'transaction').callsFake(async (callback) => callback({}));
      sandbox.stub(Message, 'findByPk').resolves({ id: 10, senderId: 1, recipientId: 2 });
      sandbox.stub(Thread, 'findOne').resolves(null);
      sandbox.stub(ThreadMessage, 'findOne').resolves(null);
      sandbox.stub(Thread, 'create').resolves({ id: 22 });
      const messageCreate = sandbox.stub(Message, 'create').resolves({ id: 11, toJSON: () => ({ id: 11 }) });
      sandbox.stub(ThreadMessage, 'create').resolves({});

      await MessageController.replyToMessage(req, res);

      sandbox.assert.calledOnceWithExactly(
        messageCreate,
        {
          senderId: 2,
          recipientId: 1,
          subject: 'Re: hello',
          body: 'reply body',
          senderAddress: undefined,
          clientMessageId: '2:reply-key-7'
        },
        { transaction: {} }
      );
      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('should return 404 and create nothing when the user is not a party to the parent message', async () => {
      req.body = { replyToId: 10, senderId: 2, recipientId: 2, body: 'let me in' };
      req.get = jest.fn().mockReturnValue('reply-key-5');

      sandbox.stub(sequelize, 'transaction').callsFake(async (callback) => callback({}));
      sandbox.stub(Message, 'findByPk').resolves({ id: 10, senderId: 1, recipientId: 3 });
      const messageCreate = sandbox.stub(Message, 'create');
      const threadCreate = sandbox.stub(Thread, 'create');
      const threadMessageCreate = sandbox.stub(ThreadMessage, 'create');

      await MessageController.replyToMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found' } });
      expect(messageCreate.called).toBe(false);
      expect(threadCreate.called).toBe(false);
      expect(threadMessageCreate.called).toBe(false);
    });

    it('should allow replying to a self-addressed message', async () => {
      const replyRecord = {
        id: 12,
        toJSON: jest.fn().mockReturnValue({ id: 12, clientMessageId: 'reply-key-6', body: 'note to self' })
      };

      req.body = { replyToId: 10, senderId: 2, recipientId: 2, body: 'note to self' };
      req.get = jest.fn().mockReturnValue('reply-key-6');

      sandbox.stub(sequelize, 'transaction').callsFake(async (callback) => callback({}));
      sandbox.stub(Message, 'findByPk').resolves({ id: 10, senderId: 2, recipientId: 2 });
      sandbox.stub(Thread, 'findOne').resolves(null);
      sandbox.stub(ThreadMessage, 'findOne').resolves(null);
      sandbox.stub(Thread, 'create').resolves({ id: 40 });
      sandbox.stub(Message, 'create').resolves(replyRecord);
      sandbox.stub(ThreadMessage, 'create').resolves({});

      await MessageController.replyToMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(201);
    });

    it('should replay the original reply for a duplicate idempotency key', async () => {
      req.body = {
        replyToId: 10,
        senderId: 2,
        recipientId: 1,
        body: 'reply body'
      };
      req.get = jest.fn().mockReturnValue('reply-key-4');

      const duplicateError = new Error('duplicate');
      duplicateError.name = 'SequelizeUniqueConstraintError';

      sandbox.stub(sequelize, 'transaction').rejects(duplicateError);
      sandbox.stub(Message, 'findOne').resolves({
        id: 55,
        clientMessageId: 'reply-key-4',
        senderId: 2,
        recipientId: 1,
        body: 'reply body',
        toJSON: jest.fn().mockReturnValue({
          id: 55,
          clientMessageId: 'reply-key-4',
          senderId: 2,
          recipientId: 1,
          body: 'reply body'
        })
      });
      sandbox.stub(Thread, 'findOne').resolves(null);
      sandbox.stub(ThreadMessage, 'findOne')
        .onFirstCall().resolves({ threadId: 30, msgId: 55, replyTo: 10 })
        .onSecondCall().resolves({ threadId: 30, msgId: 55, replyTo: 10 });
      sandbox.stub(Thread, 'findByPk').resolves({ id: 30, originMsg: 10 });

      await MessageController.replyToMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        id: 55,
        clientMessageId: 'reply-key-4',
        senderId: 2,
        recipientId: 1,
        body: 'reply body',
        threadId: 30,
        replyTo: 10,
        idempotencyReplayed: true
      });
    });
  });

  describe('getThreadByMessageId', () => {
    it('should return a full thread for a message in a thread', async () => {
      req.params.id = '14';
      req.user = { id: 100 };

      const topMessage = {
        id: 10,
        body: 'hello',
        sentAt: '2024-01-01T10:00:00.000Z',
        toJSON: jest.fn().mockReturnValue({ id: 10, body: 'hello', sentAt: '2024-01-01T10:00:00.000Z' })
      };
      const replyMessage = {
        id: 14,
        body: 'reply',
        sentAt: '2024-01-01T10:05:00.000Z',
        senderId: 100,
        recipientId: 200,
        toJSON: jest.fn().mockReturnValue({ id: 14, body: 'reply', sentAt: '2024-01-01T10:05:00.000Z' })
      };

      sandbox.stub(Message, 'findByPk').onFirstCall().resolves(replyMessage);
      sandbox.stub(Thread, 'findOne').resolves(null);
      sandbox.stub(ThreadMessage, 'findOne').resolves({ threadId: 30, msgId: 14, replyTo: 10 });
      sandbox.stub(Thread, 'findByPk').resolves({ id: 30, originMsg: 10, dateCreated: '2024-01-01T10:00:00.000Z' });
      sandbox.stub(ThreadMessage, 'findAll').resolves([{ threadId: 30, msgId: 14, replyTo: 10 }]);
      sandbox.stub(Message, 'findAll').resolves([topMessage, replyMessage]);

      await MessageController.getThreadByMessageId(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        thread: {
          id: 30,
          originMsg: 10,
          dateCreated: '2024-01-01T10:00:00.000Z'
        },
        messages: [
          { id: 10, body: 'hello', sentAt: '2024-01-01T10:00:00.000Z', replyTo: null },
          { id: 14, body: 'reply', sentAt: '2024-01-01T10:05:00.000Z', replyTo: 10 }
        ]
      });
    });

    it('should return the single message with a null replyTo when no thread exists', async () => {
      req.params.id = '10';
      req.user = { id: 100 };
      const fields = { id: 10, body: 'hello', senderId: 100, recipientId: 200 };
      const message = { ...fields, toJSON: () => fields };

      sandbox.stub(Message, 'findByPk').resolves(message);
      sandbox.stub(Thread, 'findOne').resolves(null);
      sandbox.stub(ThreadMessage, 'findOne').resolves(null);

      await MessageController.getThreadByMessageId(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ thread: null, messages: [{ ...fields, replyTo: null }] });
    });

    it('should return 404 when the authenticated user is neither the sender nor the recipient', async () => {
      req.params.id = '10';
      req.user = { id: 999 };
      const message = { id: 10, body: 'hello', senderId: 100, recipientId: 200 };

      sandbox.stub(Message, 'findByPk').resolves(message);

      await MessageController.getThreadByMessageId(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found' } });
    });
  });

  describe('message lists with user names', () => {
    const row = (data) => ({ ...data, toJSON: () => ({ ...data }) });
    const users = [
      { id: 1, username: 'alice', firstName: 'Alice', lastName: 'Smith' },
      { id: 2, username: 'bobjones', firstName: '', lastName: '' },
      { id: 3, username: 'carol', firstName: 'Carol', lastName: null },
    ];
    let count;

    beforeEach(() => {
      count = sandbox.stub(Message, 'count').resolves(0);
    });

    it('should add senderName and recipientName to inbox messages using one users query', async () => {
      req.query = { recipientId: '2' };
      sandbox.stub(Message, 'findAndCountAll').resolves({
        count: 3,
        rows: [
          row({ id: 10, senderId: 1, recipientId: 2 }),
          row({ id: 11, senderId: 3, recipientId: 2 }),
          row({ id: 12, senderId: 1, recipientId: 2 }),
        ],
      });
      const findAll = sandbox.stub(User, 'findAll').resolves(users);

      await MessageController.getInbox(req, res);

      sandbox.assert.calledOnce(findAll);
      expect(findAll.firstCall.args[0].where.id.sort()).toEqual([1, 2, 3]);
      expect(findAll.firstCall.args[0].attributes).toEqual(['id', 'username', 'firstName', 'lastName']);
      expect(res.status).toHaveBeenCalledWith(200);
      const { messages, total } = res.json.mock.calls[0][0];
      expect(total).toBe(3);
      expect(messages.map((m) => [m.id, m.senderName, m.recipientName])).toEqual([
        [10, 'Alice Smith', 'bobjones'],
        [11, 'Carol', 'bobjones'],
        [12, 'Alice Smith', 'bobjones'],
      ]);
    });

    it('should add recipientName to sent messages', async () => {
      req.query = { senderId: '1' };
      sandbox.stub(Message, 'findAndCountAll').resolves({ count: 1, rows: [row({ id: 20, senderId: 1, recipientId: 3 })] });
      sandbox.stub(User, 'findAll').resolves(users);

      await MessageController.getSent(req, res);

      const [message] = res.json.mock.calls[0][0].messages;
      expect(message).toMatchObject({ id: 20, senderName: 'Alice Smith', recipientName: 'Carol' });
    });

    it('should return null names for users that no longer exist', async () => {
      req.query = { recipientId: '2' };
      sandbox.stub(Message, 'findAndCountAll').resolves({ count: 1, rows: [row({ id: 30, senderId: 99, recipientId: 2 })] });
      sandbox.stub(User, 'findAll').resolves([users[1]]);

      await MessageController.getInbox(req, res);

      const [message] = res.json.mock.calls[0][0].messages;
      expect(message.senderName).toBeNull();
      expect(message.recipientName).toBe('bobjones');
    });

    it('should not query users for an empty page', async () => {
      req.query = { recipientId: '2' };
      sandbox.stub(Message, 'findAndCountAll').resolves({ count: 0, rows: [] });
      const findAll = sandbox.stub(User, 'findAll');

      await MessageController.getInbox(req, res);

      expect(findAll.called).toBe(false);
      expect(res.json).toHaveBeenCalledWith({ messages: [], total: 0, unreadTotal: 0, page: 1, limit: 10 });
    });

    it('should return unreadTotal for the whole inbox, not just the current page', async () => {
      req.query = { recipientId: '2', page: '2', limit: '1' };
      sandbox.stub(Message, 'findAndCountAll').resolves({ count: 3, rows: [row({ id: 11, senderId: 1, recipientId: 2 })] });
      sandbox.stub(User, 'findAll').resolves(users);
      count.resolves(2);

      await MessageController.getInbox(req, res);

      const where = count.firstCall.args[0].where;
      expect(where.recipientId).toBe(2);
      expect(where.deletedByRecipient).toEqual({ [Op.is]: null });
      expect(where.readAt).toEqual({ [Op.is]: null });
      expect(res.json.mock.calls[0][0]).toMatchObject({ total: 3, unreadTotal: 2, page: 2, limit: 1 });
    });

    it('should not count unread messages for sent messages', async () => {
      req.query = { senderId: '1' };
      sandbox.stub(Message, 'findAndCountAll').resolves({ count: 0, rows: [] });

      await MessageController.getSent(req, res);

      sinon.assert.notCalled(count);
      expect(res.json.mock.calls[0][0]).not.toHaveProperty('unreadTotal');
    });
  });

  describe('readMessage', () => {
    beforeEach(() => {
      jest.useFakeTimers(); // Enable fake timers
      jest.setSystemTime(new Date('2024-01-01T12:00:00Z'));
    });

    afterEach(() => {
      jest.useRealTimers(); // Restore real timers after each test
    });

    it('should mark message as read successfully', async () => {
      const mockDate = '2024-01-01 12:00:00';
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 200,
        readAt: null,
        readerAddress: null,
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = { id: 1, readerAddress: '192.168.1.1' };
      req.user = { id: 200 };
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.readMessage(req, res);

      expect(mockMessage.readAt).toBe(mockDate);
      expect(mockMessage.readerAddress).toBe('192.168.1.1');
      expect(mockMessage.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ status: 'Message read successfully' });
    });

    it('should return 404 when message not found', async () => {
      req.body = { id: 999, readerAddress: '192.168.1.1' };
      sandbox.stub(Message, 'findByPk').resolves(null);

      await MessageController.readMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found' } });
    });

    it('should return 404 when the authenticated user is neither the sender nor the recipient', async () => {
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 200,
        readAt: null,
        readerAddress: null,
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = { id: 1, readerAddress: '192.168.1.1' };
      req.user = { id: 300 };
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.readMessage(req, res);

      expect(mockMessage.save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found' } });
    });

    it('should return 403 and not mark read when the authenticated user is the sender', async () => {
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 200,
        readAt: null,
        readerAddress: null,
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = { id: 1, readerAddress: '192.168.1.1' };
      req.user = { id: 100 };
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.readMessage(req, res);

      expect(mockMessage.readAt).toBeNull();
      expect(mockMessage.readerAddress).toBeNull();
      expect(mockMessage.save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(403);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Forbidden' } });
    });

    it('should mark a self-addressed message as read', async () => {
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 100,
        readAt: null,
        readerAddress: null,
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = { id: 1, readerAddress: '192.168.1.1' };
      req.user = { id: 100 };
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.readMessage(req, res);

      expect(mockMessage.readAt).toBe('2024-01-01 12:00:00');
      expect(mockMessage.save).toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('should keep the first read time and address when an already-read message is viewed again', async () => {
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 200,
        readAt: '2023-12-31 08:00:00',
        readerAddress: '10.0.0.1',
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = { id: 1, readerAddress: '192.168.1.1' };
      req.user = { id: 200 };
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.readMessage(req, res);

      expect(mockMessage.readAt).toBe('2023-12-31 08:00:00');
      expect(mockMessage.readerAddress).toBe('10.0.0.1');
      expect(mockMessage.save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ status: 'Message read successfully' });
    });

    it('should handle errors when reading message', async () => {
      req.body = { id: 1, readerAddress: '192.168.1.1' };
      sandbox.stub(Message, 'findByPk').rejects(new Error('Database error'));

      await MessageController.readMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
    });
  });

  describe('deleteMessage', () => {
    beforeEach(() => {
      jest.useFakeTimers(); // Enable fake timers
      jest.setSystemTime(new Date('2024-01-01T12:00:00Z'));
    });

    afterEach(() => {
      jest.useRealTimers(); // Restore real timers after each test
    });

    it('should delete message by sender successfully', async () => {
      const mockDate = '2024-01-01 12:00:00';
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 200,
        deletedBySender: null,
        deletedByRecipient: null,
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = {id: 1, deletedBy: 100};
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.deleteMessage(req, res);

      expect(mockMessage.deletedBySender).toBe(mockDate);
      expect(mockMessage.deletedByRecipient).toBeNull();
      expect(mockMessage.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        status: 'Message deleted successfully by sender'
      });
    });

    it('should delete message by recipient successfully', async () => {
      const mockDate = '2024-01-01 12:00:00';
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 200,
        deletedBySender: null,
        deletedByRecipient: null,
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = {id: 1, deletedBy: 200};
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.deleteMessage(req, res);

      expect(mockMessage.deletedByRecipient).toBe(mockDate);
      expect(mockMessage.deletedBySender).toBeNull();
      expect(mockMessage.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        status: 'Message deleted successfully by recipient'
      });
    });

    it('should accept deletedBy as a numeric string', async () => {
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 200,
        deletedBySender: null,
        deletedByRecipient: null,
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = {id: 1, deletedBy: '200'};
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.deleteMessage(req, res);

      expect(mockMessage.deletedByRecipient).toBe('2024-01-01 12:00:00');
      expect(mockMessage.deletedBySender).toBeNull();
      expect(mockMessage.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('should return 404 when message not found', async () => {
      req.body = {id: 999, deletedBy: 100};
      sandbox.stub(Message, 'findByPk').resolves(null);

      await MessageController.deleteMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found' } });
    });

    it('should return 404 when deletedBy is neither the sender nor the recipient', async () => {
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 200,
        deletedBySender: null,
        deletedByRecipient: null,
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = {id: 1, deletedBy: 300};
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.deleteMessage(req, res);

      expect(mockMessage.save).not.toHaveBeenCalled();
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found' } });
    });

    it('should delete a self-addressed message on both sides with a single save', async () => {
      const mockMessage = {
        id: 1,
        senderId: 100,
        recipientId: 100,
        deletedBySender: null,
        deletedByRecipient: null,
        save: jest.fn().mockResolvedValue(true)
      };

      req.body = {id: 1, deletedBy: 100};
      sandbox.stub(Message, 'findByPk').resolves(mockMessage);

      await MessageController.deleteMessage(req, res);

      expect(mockMessage.deletedBySender).toBe('2024-01-01 12:00:00');
      expect(mockMessage.deletedByRecipient).toBe('2024-01-01 12:00:00');
      expect(mockMessage.save).toHaveBeenCalledTimes(1);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({
        status: 'Message deleted successfully by recipient'
      });
    });

    it('should handle errors when deleting message', async () => {
      req.body = {id: 1, deletedBy: 100};
      sandbox.stub(Message, 'findByPk').rejects(new Error('Database error'));

      await MessageController.deleteMessage(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
    });
  });
});
