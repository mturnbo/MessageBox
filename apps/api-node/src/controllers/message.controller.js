// Message Controller
import { createHash } from 'node:crypto';
import { Op } from 'sequelize';

import { QUERIES } from '#config/constants.js';
import sequelize from '#config/database.js';
import Message from '#models/message.model.js';
import Thread from '#models/thread.model.js';
import ThreadMessage from '#models/thread-messages.model.js';
import User from '#models/user.model.js';
import { errorBody, sendError } from '#utils/errorResponse.js';
import { BadRequestError } from '#utils/ApiErrors.js';
import { MAX_CLIENT_MESSAGE_ID_LENGTH, scopeClientMessageId } from '#utils/clientMessageId.js';

const formatTimestamp = () => new Date().toISOString().replace(/T/, ' ').replace(/\..+/g, '');
const AUTO_IDEMPOTENCY_WINDOW_MS = 30 * 1000;

const displayName = (user) => `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim() || user.username;

// Adds senderName and recipientName using one users query, so clients don't look up each user
const withUserNames = async (messages) => {
  const userIds = [...new Set(messages.flatMap((message) => [message.senderId, message.recipientId]))];
  const users = userIds.length
    ? await User.findAll({ where: { id: userIds }, attributes: ['id', 'username', 'firstName', 'lastName'] })
    : [];
  const names = new Map(users.map((user) => [user.id, displayName(user)]));
  return messages.map((message) => ({
    ...message.toJSON(),
    senderName: names.get(message.senderId) ?? null,
    recipientName: names.get(message.recipientId) ?? null,
  }));
};

const buildMessageRequestHash = (payload, replyToId = null) => createHash('sha256')
  .update(
    JSON.stringify({
      replyToId,
      senderId: payload.senderId,
      recipientId: payload.recipientId,
      subject: payload.subject ?? null,
      body: payload.body ?? null,
      senderAddress: payload.senderAddress ?? null,
    })
  )
  .digest('hex');

const buildMessageResponse = (message, threadId = null, replyTo = null, replayed = false) => {
  return {
    ...message.toJSON(),
    threadId,
    replyTo,
    idempotencyReplayed: replayed,
  };
};

// Without an explicit key, identical requests within the window share one auto key (the hash includes senderId)
const resolveClientMessageId = (req, payload, replyToId = null) => {
  const explicitKey = req.get('Idempotency-Key') || payload.clientMessageId;
  if (explicitKey) {
    if (typeof explicitKey !== 'string' || explicitKey.length > MAX_CLIENT_MESSAGE_ID_LENGTH) {
      throw new BadRequestError(
        `clientMessageId must be a string of at most ${MAX_CLIENT_MESSAGE_ID_LENGTH} characters`
      );
    }
    return scopeClientMessageId(payload.senderId, explicitKey);
  }

  const bucket = Math.floor(Date.now() / AUTO_IDEMPOTENCY_WINDOW_MS);
  return `auto:${buildMessageRequestHash(payload, replyToId)}:${bucket}`;
};

const isClientMessageIdConflict = (error) => {
  if (error?.name !== 'SequelizeUniqueConstraintError') {
    return false;
  }

  const fields = error.fields ? Object.keys(error.fields) : [];
  return fields.length === 0
    || fields.includes('client_message_id')
    || fields.includes('clientMessageId');
};

const findThreadForMessage = async (messageId, transaction) => {
  const originThread = await Thread.findOne({
    where: { originMsg: messageId },
    transaction,
  });

  if (originThread) {
    return originThread;
  }

  const threadMessage = await ThreadMessage.findOne({
    where: { msgId: messageId },
    transaction,
  });

  if (!threadMessage) {
    return null;
  }

  return Thread.findByPk(threadMessage.threadId, { transaction });
};

const getReplyMetadata = async (messageId) => {
  const thread = await findThreadForMessage(messageId);
  const threadMessage = await ThreadMessage.findOne({
    where: { msgId: messageId },
  });

  return {
    threadId: thread?.id ?? null,
    replyTo: threadMessage?.replyTo ?? null,
  };
};

// Only these client fields reach Message.create; ids, timestamps and read/delete state stay server-controlled
const buildMessageFields = (body, clientMessageId) => ({
  senderId: body.senderId,
  recipientId: body.recipientId,
  subject: body.subject,
  body: body.body,
  senderAddress: body.senderAddress,
  clientMessageId,
});

// recipient_id is nullable for deleted users, so the database no longer rejects a missing recipient
const hasRecipientId = (body) => Number.isInteger(parseInt(body.recipientId, 10));

const isSameMessageRequest = (message, payload, replyTo = null) => (
  message.senderId === payload.senderId
  && message.recipientId === payload.recipientId
  && (message.subject ?? null) === (payload.subject ?? null)
  && (message.body ?? null) === (payload.body ?? null)
  && (message.senderAddress ?? null) === (payload.senderAddress ?? null)
  && replyTo === (payload.replyToId ?? null)
);

const MessageController = {

  getSent: async (req, res) => {
    const senderId = parseInt(req.query.senderId);
    const limit = Math.min(parseInt(req.query.limit) || QUERIES.DEFAULT_LIMIT, QUERIES.MAX_LIMIT);
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const offset = (page - 1) * limit;

    if (!senderId || isNaN(senderId)) {
      return sendError(res, 400, 'senderId query param is required');
    }

    try {
      const { count, rows } = await Message.findAndCountAll({
        where: {
          senderId,
          deletedBySender: { [Op.is]: null },
        },
        order: [['sentAt', 'DESC']],
        limit,
        offset,
      });
      return res.status(200).json({ messages: await withUserNames(rows), total: count, page, limit });
    } catch (error) {
      return sendError(res, 500, 'Internal Server Error');
    }
  },

  getInbox: async (req, res) => {
    const recipientId = parseInt(req.query.recipientId);
    const limit = Math.min(parseInt(req.query.limit) || QUERIES.DEFAULT_LIMIT, QUERIES.MAX_LIMIT);
    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const offset = (page - 1) * limit;

    if (!recipientId || isNaN(recipientId)) {
      return sendError(res, 400, 'recipientId query param is required');
    }

    const where = { recipientId, deletedByRecipient: { [Op.is]: null } };
    try {
      // unreadTotal covers the whole inbox, not just this page, so clients can show an accurate badge
      const [{ count, rows }, unreadTotal] = await Promise.all([
        Message.findAndCountAll({ where, order: [['sentAt', 'DESC']], limit, offset }),
        Message.count({ where: { ...where, readAt: { [Op.is]: null } } }),
      ]);
      return res.status(200).json({ messages: await withUserNames(rows), total: count, unreadTotal, page, limit });
    } catch (error) {
      return sendError(res, 500, 'Internal Server Error');
    }
  },

  createMessage: async (req, res) => {
    if (!hasRecipientId(req.body)) {
      return sendError(res, 400, 'recipientId is required');
    }
    const clientMessageId = resolveClientMessageId(req, req.body);
    try {
      if (!(await User.findByPk(req.body.recipientId))) {
        return sendError(res, 400, 'Recipient not found');
      }
      const newMessage = await Message.create(buildMessageFields(req.body, clientMessageId));
      return res.status(201).json(buildMessageResponse(newMessage, null, null, false));
    } catch (error) {
      if (!isClientMessageIdConflict(error)) {
        return sendError(res, 500, 'Internal Server Error');
      }

      try {
        const existingMessage = await Message.findOne({
          where: { clientMessageId },
        });

        if (!existingMessage) {
          return sendError(res, 409, 'Message request already processed but response could not be reconstructed');
        }

        if (!isSameMessageRequest(existingMessage, req.body)) {
          return sendError(res, 409, 'clientMessageId reuse with different payload is not allowed');
        }

        return res.status(200).json(buildMessageResponse(existingMessage, null, null, true));
      } catch (lookupError) {
        return sendError(res, 500, 'Internal Server Error');
      }
    }
  },

  replyToMessage: async (req, res) => {
    const replyToId = parseInt(req.body.replyToId);

    if (!replyToId || isNaN(replyToId)) {
      return sendError(res, 400, 'replyToId is required');
    }
    if (!hasRecipientId(req.body)) {
      return sendError(res, 400, 'recipientId is required');
    }

    const clientMessageId = resolveClientMessageId(req, req.body, replyToId);

    try {
      const result = await sequelize.transaction(async (transaction) => {
        const parentMessage = await Message.findByPk(replyToId, { transaction });

        // 404 rather than 403 so non-participants can't probe which message ids exist
        const isParticipant = parentMessage
          && (req.user.id === parentMessage.senderId || req.user.id === parentMessage.recipientId);
        if (!isParticipant) {
          return { status: 404, payload: errorBody(req, 'Message not found') };
        }

        if (!(await User.findByPk(req.body.recipientId, { transaction }))) {
          return { status: 400, payload: errorBody(req, 'Recipient not found') };
        }

        let thread = await findThreadForMessage(replyToId, transaction);
        if (!thread) {
          thread = await Thread.create({ originMsg: replyToId }, { transaction });
        }

        const replyMessage = await Message.create(
          buildMessageFields(req.body, clientMessageId),
          { transaction }
        );

        await ThreadMessage.create(
          {
            threadId: thread.id,
            msgId: replyMessage.id,
            replyTo: replyToId,
          },
          { transaction }
        );

        return {
          status: 201,
          payload: buildMessageResponse(replyMessage, thread.id, replyToId, false),
        };
      });

      return res.status(result.status).json(result.payload);
    } catch (error) {
      if (!isClientMessageIdConflict(error)) {
        return sendError(res, 500, 'Internal Server Error');
      }

      try {
        const existingMessage = await Message.findOne({
          where: { clientMessageId },
        });

        if (!existingMessage) {
          return sendError(res, 409, 'Message request already processed but response could not be reconstructed');
        }

        const metadata = await getReplyMetadata(existingMessage.id);
        if (!isSameMessageRequest(existingMessage, req.body, metadata.replyTo)) {
          return sendError(res, 409, 'clientMessageId reuse with different payload is not allowed');
        }

        return res.status(200).json(
          buildMessageResponse(existingMessage, metadata.threadId, metadata.replyTo, true)
        );
      } catch (lookupError) {
        return sendError(res, 500, 'Internal Server Error');
      }
    }
  },

  getMessageById: async (req, res) => {
    const id = req.params.id;
    try {
      const message = await Message.findByPk(id);
      // 404 rather than 403 so non-participants can't probe which message ids exist
      if (!message || (req.user.id !== message.senderId && req.user.id !== message.recipientId)) {
        return sendError(res, 404, 'Message not found');
      }
      return res.status(200).json(message);
    } catch (error) {
      return sendError(res, 500, 'Internal Server Error');
    }
  },

  getThreadByMessageId: async (req, res) => {
    const messageId = parseInt(req.params.id);

    if (!messageId || isNaN(messageId)) {
      return sendError(res, 400, 'Valid message id is required');
    }

    try {
      const message = await Message.findByPk(messageId);

      // 404 rather than 403 so non-participants can't probe which message ids exist
      if (!message || (req.user.id !== message.senderId && req.user.id !== message.recipientId)) {
        return sendError(res, 404, 'Message not found');
      }

      const thread = await findThreadForMessage(messageId);
      if (!thread) {
        return res.status(200).json({ thread: null, messages: [{ ...message.toJSON(), replyTo: null }] });
      }

      const threadMessages = await ThreadMessage.findAll({
        where: { threadId: thread.id },
        order: [['msgId', 'ASC']],
      });

      const relatedMessageIds = [
        thread.originMsg,
        ...threadMessages.map((entry) => entry.msgId),
      ];

      const messages = await Message.findAll({
        where: { id: relatedMessageIds },
        order: [['sentAt', 'ASC']],
      });

      const replyIndex = new Map(
        threadMessages.map((entry) => [entry.msgId, entry.replyTo])
      );

      return res.status(200).json({
        thread: {
          id: thread.id,
          originMsg: thread.originMsg,
          dateCreated: thread.dateCreated,
        },
        messages: messages.map((entry) => ({
          ...entry.toJSON(),
          replyTo: replyIndex.get(entry.id) ?? null,
        })),
      });
    } catch (error) {
      return sendError(res, 500, 'Internal Server Error');
    }
  },

  readMessage: async (req, res) => {
    const id = req.body.id;
    try {
      const message = await Message.findByPk(id);
      // 404 rather than 403 so non-participants can't probe which message ids exist
      if (!message || (req.user.id !== message.senderId && req.user.id !== message.recipientId)) {
        return sendError(res, 404, 'Message not found');
      }
      // The sender already knows the message exists, but only the recipient can mark it read
      if (req.user.id !== message.recipientId) {
        return sendError(res, 403, 'Forbidden');
      }
      // Keep the first read time and address; later views don't overwrite them
      if (!message.readAt) {
        message.readAt = formatTimestamp();
        message.readerAddress = req.body.readerAddress;
        await message.save();
      }
      return res.status(200).json({ status: 'Message read successfully' });
    } catch (error) {
      return sendError(res, 500, 'Internal Server Error');
    }
  },

  deleteMessage: async (req, res) => {
    const id = req.body.id;
    try {
      const message = await Message.findByPk(id);
      if (message) {
        // requireOwnership accepts a numeric string, so compare as a number
        const deletedBy = parseInt(req.body.deletedBy, 10);
        // 404 rather than 403 so non-participants can't probe which message ids exist
        if (deletedBy !== message.senderId && deletedBy !== message.recipientId) {
          return sendError(res, 404, 'Message not found');
        }

        // A message sent to yourself is deleted on both sides, with one save
        const deleteDate = formatTimestamp();
        let statusMsg = '';
        if (deletedBy === message.senderId) {
          message.deletedBySender = deleteDate;
          statusMsg = 'Message deleted successfully by sender';
        }
        if (deletedBy === message.recipientId) {
          message.deletedByRecipient = deleteDate;
          statusMsg = 'Message deleted successfully by recipient';
        }
        await message.save();
        return res.status(200).json({ status: statusMsg });
      }
      return sendError(res, 404, 'Message not found');
    } catch (error) {
      return sendError(res, 500, 'Internal Server Error');
    }
  }
};

export default MessageController;
