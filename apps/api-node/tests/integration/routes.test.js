// End-to-end tests of the real app (routes, auth, ownership checks, controllers, error envelope) through supertest.
// Sequelize model methods are stubbed, and sequelize.query throws so an unstubbed call fails instead of reaching MySQL.
import { afterEach, beforeEach, describe, expect, it } from '@jest/globals';
import request from 'supertest';
import sinon from 'sinon';
import { createApp } from '../../src/services/express.service.js';
import sequelize from '#config/database.js';
import User from '#models/user.model.js';
import Message from '#models/message.model.js';
import Thread from '#models/thread.model.js';
import ThreadMessage from '#models/thread-messages.model.js';
import { signAccessToken, signRefreshToken } from '#utils/token.js';

const existing = { isNewRecord: false };

const buildUser = (id, username, firstName, lastName) => User.build({
  id,
  username,
  email: `${username}@example.com`,
  firstName,
  lastName,
  passwordHash: `hash-${username}`,
}, existing);

const alice = buildUser(1, 'alice', 'Alice', 'Smith');
const bob = buildUser(2, 'bob', 'Bob', 'Jones');
const carol = buildUser(3, 'carol', 'Carol', 'White');
const users = new Map([alice, bob, carol].map((user) => [user.id, user]));

const PARENT_ID = 10;

const authHeader = (user) => ({ Authorization: `Bearer ${signAccessToken(user)}` });

describe('API routes end to end', () => {
  let app;
  let sandbox;
  let parent;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    app = createApp();
    parent = Message.build({
      id: PARENT_ID,
      senderId: alice.id,
      recipientId: bob.id,
      subject: 'Hello',
      body: 'Private',
      sentAt: new Date('2026-01-01T00:00:00Z'),
    }, existing);

    sandbox.stub(sequelize, 'query').rejects(new Error('Unexpected database query in test'));
    sandbox.stub(User, 'findByPk').callsFake(async (id) => users.get(Number(id)) ?? null);
    sandbox.stub(Message, 'findByPk').callsFake(async (id) => (Number(id) === PARENT_ID ? parent : null));
    sandbox.stub(Thread, 'findOne').resolves(null);
    sandbox.stub(Thread, 'findByPk').resolves(null);
    sandbox.stub(ThreadMessage, 'findOne').resolves(null);
  });

  afterEach(() => {
    sandbox.restore();
  });

  describe('authentication', () => {
    it('rejects a request without a token with the error envelope', async () => {
      const res = await request(app).get(`/v1/messages/${PARENT_ID}`);

      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        error: { message: 'Access token required', requestId: res.headers['x-request-id'] },
      });
    });

    it('rejects a refresh token used as an access token', async () => {
      const res = await request(app)
        .get(`/v1/messages/${PARENT_ID}`)
        .set('Authorization', `Bearer ${signRefreshToken(alice)}`);

      expect(res.status).toBe(401);
    });

    it('rejects a token issued before the password changed', async () => {
      const token = signAccessToken(alice);
      const aliceAfterPasswordChange = buildUser(1, 'alice', 'Alice', 'Smith');
      aliceAfterPasswordChange.passwordHash = 'hash-after-password-change';
      User.findByPk.resolves(aliceAfterPasswordChange);

      const res = await request(app).get(`/v1/messages/${PARENT_ID}`).set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(401);
      expect(res.body.error.message).toBe('Authenticated user not found');
    });
  });

  describe('GET /v1/messages/:id', () => {
    it('returns the message to its sender', async () => {
      const res = await request(app).get(`/v1/messages/${PARENT_ID}`).set(authHeader(alice));

      expect(res.status).toBe(200);
      expect(res.body.body).toBe('Private');
    });

    it('answers a non-party with the same 404 as a missing message', async () => {
      const res = await request(app).get(`/v1/messages/${PARENT_ID}`).set(authHeader(carol));
      const missing = await request(app).get('/v1/messages/999').set(authHeader(carol));

      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Message not found');
      expect(res.text).not.toContain('Private');
      expect(missing.status).toBe(404);
      expect(missing.body.error.message).toBe(res.body.error.message);
    });
  });

  describe('GET /v1/messages/:id/thread', () => {
    it('returns the single message to its recipient when there is no thread', async () => {
      const res = await request(app).get(`/v1/messages/${PARENT_ID}/thread`).set(authHeader(bob));

      expect(res.status).toBe(200);
      expect(res.body.thread).toBeNull();
      expect(res.body.messages).toHaveLength(1);
      expect(res.body.messages[0]).toMatchObject({ id: PARENT_ID, replyTo: null });
    });

    it('answers a non-party with 404', async () => {
      const res = await request(app).get(`/v1/messages/${PARENT_ID}/thread`).set(authHeader(carol));

      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Message not found');
      expect(res.text).not.toContain('Private');
    });
  });

  describe('POST /v1/messages/reply (DEV-119)', () => {
    beforeEach(() => {
      sandbox.stub(sequelize, 'transaction').callsFake(async (work) => work({}));
      sandbox.stub(Thread, 'create').resolves(Thread.build({ id: 5, originMsg: PARENT_ID }, existing));
      sandbox.stub(Message, 'create').callsFake(async (fields) => Message.build({
        id: 11,
        ...fields,
        sentAt: new Date('2026-01-02T00:00:00Z'),
      }, existing));
      sandbox.stub(ThreadMessage, 'create').resolves({});
    });

    const reply = (sender, recipientId) => ({
      replyToId: PARENT_ID,
      senderId: sender.id,
      recipientId,
      body: 'reply',
    });

    it('lets the recipient reply and links the reply into a new thread', async () => {
      const res = await request(app).post('/v1/messages/reply').set(authHeader(bob)).send(reply(bob, alice.id));

      expect(res.status).toBe(201);
      expect(res.body).toMatchObject({ id: 11, senderId: bob.id, threadId: 5, replyTo: PARENT_ID });
      sinon.assert.calledOnceWithMatch(ThreadMessage.create, { threadId: 5, msgId: 11, replyTo: PARENT_ID });
    });

    it('returns 400 and writes nothing when replying to a user who does not exist', async () => {
      const res = await request(app).post('/v1/messages/reply').set(authHeader(bob)).send(reply(bob, 999));

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('Recipient not found');
      sinon.assert.notCalled(Message.create);
      sinon.assert.notCalled(Thread.create);
    });

    it('returns 404 and writes nothing when a non-party replies to the message', async () => {
      const res = await request(app).post('/v1/messages/reply').set(authHeader(carol)).send(reply(carol, alice.id));

      expect(res.status).toBe(404);
      expect(res.body.error).toMatchObject({ message: 'Message not found', requestId: res.headers['x-request-id'] });
      sinon.assert.notCalled(Thread.create);
      sinon.assert.notCalled(Message.create);
      sinon.assert.notCalled(ThreadMessage.create);
    });

    it('returns the same 404 for a message that does not exist', async () => {
      const res = await request(app)
        .post('/v1/messages/reply')
        .set(authHeader(carol))
        .send({ ...reply(carol, alice.id), replyToId: 999 });

      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Message not found');
    });

    it('forbids replying as another user', async () => {
      const res = await request(app).post('/v1/messages/reply').set(authHeader(carol)).send(reply(bob, alice.id));

      expect(res.status).toBe(403);
      sinon.assert.notCalled(Message.create);
    });

    it('does not let a non-party read the thread through their own reply', async () => {
      await request(app).post('/v1/messages/reply').set(authHeader(carol)).send(reply(carol, carol.id));

      const res = await request(app).get(`/v1/messages/${PARENT_ID}/thread`).set(authHeader(carol));

      expect(res.status).toBe(404);
      expect(res.text).not.toContain('Private');
    });
  });

  describe('message lists', () => {
    beforeEach(() => {
      sandbox.stub(Message, 'findAndCountAll').resolves({ count: 1, rows: [parent] });
      sandbox.stub(Message, 'count').resolves(1);
      sandbox.stub(User, 'findAll').resolves([alice, bob]);
    });

    it('returns the inbox with sender and recipient names to its owner', async () => {
      const res = await request(app).get(`/v1/messages/inbox?recipientId=${bob.id}`).set(authHeader(bob));

      expect(res.status).toBe(200);
      expect(res.body.total).toBe(1);
      expect(res.body.unreadTotal).toBe(1);
      expect(res.body.messages[0]).toMatchObject({ senderName: 'Alice Smith', recipientName: 'Bob Jones' });
    });

    it("forbids reading another user's inbox", async () => {
      const res = await request(app).get(`/v1/messages/inbox?recipientId=${bob.id}`).set(authHeader(alice));

      expect(res.status).toBe(403);
      sinon.assert.notCalled(Message.findAndCountAll);
    });

    it("forbids reading another user's sent messages", async () => {
      const res = await request(app).get(`/v1/messages/sent?senderId=${alice.id}`).set(authHeader(carol));

      expect(res.status).toBe(403);
      sinon.assert.notCalled(Message.findAndCountAll);
    });
  });

  describe('message writes', () => {
    it('returns 400 and writes nothing when posting to a user who does not exist', async () => {
      const create = sandbox.stub(Message, 'create');

      const res = await request(app)
        .post('/v1/messages/post')
        .set(authHeader(alice))
        .send({ senderId: alice.id, recipientId: 999, body: 'Hi' });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('Recipient not found');
      sinon.assert.notCalled(create);
    });

    it('forbids posting as another user', async () => {
      const create = sandbox.stub(Message, 'create');

      const res = await request(app)
        .post('/v1/messages/post')
        .set(authHeader(carol))
        .send({ senderId: alice.id, recipientId: bob.id, body: 'spoofed' });

      expect(res.status).toBe(403);
      sinon.assert.notCalled(create);
    });

    it('lets only the recipient mark a message read', async () => {
      const save = sandbox.stub(parent, 'save').resolves(parent);

      const asSender = await request(app).post('/v1/messages/read').set(authHeader(alice)).send({ id: PARENT_ID });
      const asRecipient = await request(app).post('/v1/messages/read').set(authHeader(bob)).send({ id: PARENT_ID });

      expect(asSender.status).toBe(403);
      expect(asRecipient.status).toBe(200);
      sinon.assert.calledOnce(save);
    });

    it('answers a non-party marking a message read with 404', async () => {
      const save = sandbox.stub(parent, 'save').resolves(parent);

      const res = await request(app).post('/v1/messages/read').set(authHeader(carol)).send({ id: PARENT_ID });

      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Message not found');
      sinon.assert.notCalled(save);
    });

    it('forbids deleting on behalf of another user', async () => {
      const save = sandbox.stub(parent, 'save').resolves(parent);

      const res = await request(app)
        .post('/v1/messages/delete')
        .set(authHeader(carol))
        .send({ id: PARENT_ID, deletedBy: bob.id });

      expect(res.status).toBe(403);
      sinon.assert.notCalled(save);
    });

    it('accepts deletedBy as a numeric string', async () => {
      const save = sandbox.stub(parent, 'save').resolves(parent);

      const res = await request(app)
        .post('/v1/messages/delete')
        .set(authHeader(bob))
        .send({ id: PARENT_ID, deletedBy: String(bob.id) });

      expect(res.status).toBe(200);
      sinon.assert.calledOnce(save);
    });

    it('answers a non-party deleting a message with 404', async () => {
      const save = sandbox.stub(parent, 'save').resolves(parent);

      const res = await request(app)
        .post('/v1/messages/delete')
        .set(authHeader(carol))
        .send({ id: PARENT_ID, deletedBy: carol.id });

      expect(res.status).toBe(404);
      expect(res.body.error.message).toBe('Message not found');
      sinon.assert.notCalled(save);
    });
  });

  describe('idempotency keys (DEV-125)', () => {
    const post = (sender, key) => request(app)
      .post('/v1/messages/post')
      .set(authHeader(sender))
      .set('Idempotency-Key', key)
      .send({ senderId: sender.id, recipientId: carol.id, body: 'Hi' });

    it('stores each sender\'s key separately and returns the key the client sent', async () => {
      const create = sandbox.stub(Message, 'create')
        .callsFake(async (fields) => Message.build({ id: 50, ...fields }, existing));

      const fromAlice = await post(alice, 'shared-key');
      const fromBob = await post(bob, 'shared-key');

      expect(fromAlice.status).toBe(201);
      expect(fromBob.status).toBe(201);
      expect(create.firstCall.args[0].clientMessageId).toBe('1:shared-key');
      expect(create.secondCall.args[0].clientMessageId).toBe('2:shared-key');
      expect(fromAlice.body.clientMessageId).toBe('shared-key');
      expect(fromBob.body.clientMessageId).toBe('shared-key');
    });

    it('rejects a key over 200 characters with 400 instead of a database error', async () => {
      const create = sandbox.stub(Message, 'create');

      const res = await post(alice, 'k'.repeat(201));

      expect(res.status).toBe(400);
      expect(res.body).toEqual({
        error: {
          message: 'clientMessageId must be a string of at most 200 characters',
          requestId: res.headers['x-request-id'],
        },
      });
      sinon.assert.notCalled(create);
    });
  });

  describe('users', () => {
    it('returns only a summary when looking up another user', async () => {
      sandbox.stub(User, 'findOne').resolves(bob);

      const res = await request(app).get(`/v1/users/${bob.id}`).set(authHeader(alice));

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ id: bob.id, username: 'bob', firstName: 'Bob', lastName: 'Jones' });
    });

    it('never returns a password hash for your own record', async () => {
      sandbox.stub(User, 'findOne').resolves(alice);

      const res = await request(app).get(`/v1/users/${alice.id}`).set(authHeader(alice));

      expect(res.status).toBe(200);
      expect(res.body.email).toBe('alice@example.com');
      expect(res.text).not.toContain('hash-alice');
    });

    it("forbids updating another user's account", async () => {
      const res = await request(app)
        .post('/v1/users/update')
        .set(authHeader(alice))
        .send({ id: bob.id, userUpdate: { firstName: 'Hijacked' } });

      expect(res.status).toBe(403);
      expect(bob.firstName).toBe('Bob');
    });

    it('returns 400 instead of 500 when userUpdate is missing', async () => {
      const res = await request(app)
        .post('/v1/users/update')
        .set(authHeader(alice))
        .send({ id: alice.id });

      expect(res.status).toBe(400);
      expect(res.body.error.message).toBe('userUpdate must be an object');
    });

    it("forbids deleting another user's account", async () => {
      const destroy = sandbox.stub(bob, 'destroy');

      const res = await request(app).delete(`/v1/users/delete/${bob.id}`).set(authHeader(alice));

      expect(res.status).toBe(403);
      sinon.assert.notCalled(destroy);
    });

    it('keeps messages for the other party when a user deletes their account', async () => {
      sandbox.stub(sequelize, 'transaction').callsFake(async (work) => work({}));
      const destroy = sandbox.stub(bob, 'destroy').resolves();
      const update = sandbox.stub(Message, 'update').resolves([1]);

      const res = await request(app).delete(`/v1/users/delete/${bob.id}`).set(authHeader(bob));

      expect(res.status).toBe(200);
      sinon.assert.calledWithMatch(update, { senderId: null }, { where: { senderId: bob.id } });
      sinon.assert.calledWithMatch(update, { recipientId: null }, { where: { recipientId: bob.id } });
      sinon.assert.calledOnce(destroy);
    });

    it('lists a message from a deleted user with a null sender', async () => {
      const orphan = Message.build({ id: 30, senderId: null, recipientId: bob.id, body: 'Hi', clientMessageId: '9:key' }, existing);
      sandbox.stub(Message, 'findAndCountAll').resolves({ rows: [orphan], count: 1 });
      sandbox.stub(Message, 'count').resolves(1);
      sandbox.stub(User, 'findAll').resolves([bob]);

      const res = await request(app).get(`/v1/messages/inbox?recipientId=${bob.id}`).set(authHeader(bob));

      expect(res.status).toBe(200);
      expect(res.body.messages[0]).toMatchObject({ senderId: null, senderName: null, clientMessageId: null });
    });
  });

  describe('health, index and unknown routes', () => {
    it('reports UP when the database answers', async () => {
      sandbox.stub(sequelize, 'authenticate').resolves();

      const res = await request(app).get('/v1/health');

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ status: 'UP', database: 'Connected' });
    });

    it('reports DOWN without connection details when the database is unreachable', async () => {
      sandbox.stub(sequelize, 'authenticate').rejects(new Error('connect ECONNREFUSED 10.0.0.5:3306'));

      const res = await request(app).get('/v1/health');

      expect(res.status).toBe(503);
      expect(res.body).toEqual({ status: 'DOWN', database: 'Disconnected' });
    });

    it('serves the index page', async () => {
      const res = await request(app).get('/');

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toMatch(/text\/html/);
      expect(res.text).toContain('<title>User Messaging API</title>');
    });

    it('returns the error envelope for an unknown route', async () => {
      const res = await request(app).get('/v1/nope');

      expect(res.status).toBe(404);
      expect(res.body).toEqual({
        error: { message: "Route doesn't exist!", requestId: res.headers['x-request-id'] },
      });
    });
  });

  describe('refresh token cookie (DEV-157)', () => {
    const refreshCookie = (res) => res.headers['set-cookie'].find((c) => c.startsWith('mb_refresh_token='));
    const cookieValue = (cookie) => cookie.split(';')[0].slice('mb_refresh_token='.length);

    const login = async () => {
      sandbox.stub(User, 'findOne').resolves(alice);
      sandbox.stub(alice, 'checkPassword').resolves(true);
      sandbox.stub(alice, 'save').resolves(alice);
      return request(app).post('/v1/auth').send({ username: 'alice', password: 'secret' });
    };

    it('sets the refresh token in an httpOnly, Secure, SameSite=Strict cookie and leaves it out of the body', async () => {
      const res = await login();

      expect(res.status).toBe(200);
      expect(Object.keys(res.body).sort()).toEqual(['token', 'username']);
      const cookie = refreshCookie(res);
      expect(cookie).toMatch(/; Path=\/v1\/auth\/refresh/);
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; Secure/);
      expect(cookie).toMatch(/; SameSite=Strict/);
      const expires = new Date(cookie.match(/Expires=([^;]+)/)[1]);
      expect(expires.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
    });

    it('issues a new access token from the login cookie', async () => {
      const loginRes = await login();
      const token = cookieValue(refreshCookie(loginRes));

      const res = await request(app).post('/v1/auth/refresh').set('Cookie', `mb_refresh_token=${token}`);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ token: expect.any(String) });
      const message = await request(app).get(`/v1/messages/${PARENT_ID}`).set('Authorization', `Bearer ${res.body.token}`);
      expect(message.status).toBe(200);
    });

    it('rejects a refresh without the cookie, even with a token in the body', async () => {
      const res = await request(app).post('/v1/auth/refresh').send({ refreshToken: signRefreshToken(alice) });

      expect(res.status).toBe(401);
      expect(res.body.error.message).toBeDefined();
    });

    it('rejects an access token in the refresh cookie', async () => {
      const res = await request(app).post('/v1/auth/refresh').set('Cookie', `mb_refresh_token=${signAccessToken(alice)}`);

      expect(res.status).toBe(401);
    });

    it('allows credentialed CORS requests from the frontend origin', async () => {
      const res = await request(app).post('/v1/auth/logout').set('Origin', `http://localhost:${process.env.ORIGIN}`);

      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });

    it('does not allow CORS requests from an unlisted origin', async () => {
      const res = await request(app).post('/v1/auth/logout').set('Origin', 'https://evil.example.com');

      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('clears the cookie on logout', async () => {
      const res = await request(app).post('/v1/auth/logout');

      expect(res.status).toBe(204);
      const cookie = refreshCookie(res);
      expect(cookie).toMatch(/^mb_refresh_token=;/);
      expect(cookie).toMatch(/; Path=\/v1\/auth\/refresh/);
      expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
    });
  });
});
