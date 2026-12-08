import {beforeEach, describe, expect, it, jest} from "@jest/globals";
import sinon from 'sinon';
import UserController from '#controllers/user.controller';
import Message from '#models/message.model.js';
import sequelize from '#config/database.js';
import User from '#models/user.model';
import UserService from '#services/user.service.js';
import { Op, UniqueConstraintError } from 'sequelize';
import { QUERIES } from '#config/constants.js';

describe('UserController', () => {
  let req, res, sandbox;

  beforeEach(() => {
    sandbox = sinon.createSandbox();
    req = {
      body: {},
      params: {},
      user: { id: 1, username: 'user1' }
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

  describe('getAllUsers', () => {
    const defaultAttributes = ['id', 'username', 'email', 'firstName', 'lastName', 'deviceAddress', 'dateCreated', 'lastLogin'];

    it('should return all users with default pagination when no params provided', async () => {
      const mockUsers = [
        { id: 1, username: 'user1', email: 'user1@test.com', firstName: 'John', lastName: 'Doe' },
        { id: 2, username: 'user2', email: 'user2@test.com', firstName: 'Jane', lastName: 'Smith' }
      ];

      req.params = {};
      sandbox.stub(User, 'findAll').resolves(mockUsers);

      await UserController.getAllUsers(req, res);

      sandbox.assert.calledWith(User.findAll, {
        offset: 0,
        limit: 10,
        attributes: defaultAttributes
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([
        mockUsers[0],
        { id: 2, username: 'user2', firstName: 'Jane', lastName: 'Smith' }
      ]);
    });

    it('should return users with custom limit and page', async () => {
      const mockUsers = [
        { id: 11, username: 'user11', email: 'user11@test.com' }
      ];

      req.params = { limit: '5', page: '3' };
      sandbox.stub(User, 'findAll').resolves(mockUsers);

      await UserController.getAllUsers(req, res);

      sandbox.assert.calledWith(User.findAll, {
        offset: 10, // (page 3 - 1) * limit 5 = 10
        limit: 5,
        attributes: defaultAttributes,
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([
        { id: 11, username: 'user11', firstName: undefined, lastName: undefined }
      ]);
    });

    it('should return full details for the caller and only a summary for other users', async () => {
      const mockUsers = [
        {
          id: 1, username: 'user1', email: 'user1@test.com', firstName: 'John', lastName: 'Doe',
          deviceAddress: '10.0.0.1', dateCreated: '2026-01-01', lastLogin: '2026-11-01'
        },
        {
          id: 2, username: 'user2', email: 'user2@test.com', firstName: 'Jane', lastName: 'Smith',
          deviceAddress: '10.0.0.2', dateCreated: '2026-01-02', lastLogin: '2026-11-02'
        }
      ];
      sandbox.stub(User, 'findAll').resolves(mockUsers);

      await UserController.getAllUsers(req, res);

      const [self, other] = res.json.mock.calls[0][0];
      expect(self).toEqual(mockUsers[0]);
      expect(other).toEqual({ id: 2, username: 'user2', firstName: 'Jane', lastName: 'Smith' });
    });

    it('should handle page 1 correctly with custom limit', async () => {
      const mockUsers = [
        { id: 1, username: 'user1', email: 'user1@test.com' }
      ];

      req.params = { limit: '20', page: '1' };
      sandbox.stub(User, 'findAll').resolves(mockUsers);

      await UserController.getAllUsers(req, res);

      sandbox.assert.calledWith(User.findAll, {
        offset: 0, // (page 1 - 1) * limit 20 = 0
        limit: 20,
        attributes: defaultAttributes,
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockUsers);
    });

    it('should use default limit when limit param is invalid', async () => {
      const mockUsers = [];
      req.params = { limit: 'invalid', page: '2' };
      sandbox.stub(User, 'findAll').resolves(mockUsers);

      await UserController.getAllUsers(req, res);

      sandbox.assert.calledWith(User.findAll, {
        offset: 10,
        limit: 10,
        attributes: defaultAttributes,
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockUsers);
    });

    it('should use default page (1) when page param is invalid', async () => {
      const mockUsers = [];
      req.params = { limit: '15', page: 'invalid' };
      sandbox.stub(User, 'findAll').resolves(mockUsers);

      await UserController.getAllUsers(req, res);

      sandbox.assert.calledWith(User.findAll, {
        offset: 0,
        limit: 15,
        attributes: defaultAttributes,
      });
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockUsers);
    });

    it('should handle both invalid limit and page params', async () => {
      const mockUsers = [];
      req.params = { limit: 'abc', page: 'xyz' };
      sandbox.stub(User, 'findAll').resolves(mockUsers);

      await UserController.getAllUsers(req, res);

      sandbox.assert.calledWith(User.findAll, {
        offset: 0,
        limit: 10,
        attributes: defaultAttributes,
      });
      expect(res.status).toHaveBeenCalledWith(200);
    });

    it('should return empty array when no users found', async () => {
      req.params = {};
      sandbox.stub(User, 'findAll').resolves([]);

      await UserController.getAllUsers(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith([]);
    });

    it('should handle database errors', async () => {
      const dbError = new Error('Database connection failed');
      req.params = {};
      sandbox.stub(User, 'findAll').rejects(dbError);

      await UserController.getAllUsers(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Internal Server Error' } });
    });

    it('should handle negative page numbers by treating as NaN', async () => {
      const mockUsers = [];
      req.params = { limit: '10', page: '-1' };
      sandbox.stub(User, 'findAll').resolves(mockUsers);

      await UserController.getAllUsers(req, res);

      // parseInt('-1') = -1, offset would be (-1 - 1) * 10 = -20
      sandbox.assert.calledWith(User.findAll, {
        offset: 0,
        limit: 10,
        attributes: defaultAttributes,
      });
    });

    it('should handle zero page number', async () => {
      const mockUsers = [];
      req.params = { limit: '10', page: '0' };
      sandbox.stub(User, 'findAll').resolves(mockUsers);

      await UserController.getAllUsers(req, res);

      // (0 - 1) * 10 = -10
      sandbox.assert.calledWith(User.findAll, {
        offset: 0,
        limit: 10,
        attributes: defaultAttributes,
      });
    });
  });

  describe('getUserById', () => {
    const defaultAttributes = ['id', 'username', 'email', 'firstName', 'lastName', 'deviceAddress', 'dateCreated', 'lastLogin'];
    const mockUser = {
      id: 1,
      username: 'testuser',
      email: 'test@test.com',
      firstName: 'Test',
      lastName: 'User'
    };

    it('should return a user by id', async () => {
      req.params.id = '1';

      sandbox.stub(User, 'findOne').resolves(mockUser);

      await UserController.getUser(req, res);

      sandbox.assert.calledWith(User.findOne, {
        where: {
          [Op.or]: [
            { id: '1' },
            { username: '1' },
            { email: '1' },
          ]
        },
        attributes: defaultAttributes
      });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockUser);
    });

    it('should return a user by username', async () => {
      req.params.id = 'testuser';

      sandbox.stub(User, 'findOne').resolves(mockUser);

      await UserController.getUser(req, res);

      sandbox.assert.calledWith(User.findOne, {
        where: {
          [Op.or]: [
            { id: 'testuser' },
            { username: 'testuser' },
            { email: 'testuser' },
          ]
        },
        attributes: defaultAttributes
      });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockUser);
    });

    it('should return a user by email', async () => {
      req.params.id = 'test@test.com';

      sandbox.stub(User, 'findOne').resolves(mockUser);

      await UserController.getUser(req, res);

      sandbox.assert.calledWith(User.findOne, {
        where: {
          [Op.or]: [
            { id: 'test@test.com' },
            { username: 'test@test.com' },
            { email: 'test@test.com' },
          ]
        },
        attributes: defaultAttributes
      });

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockUser);
    });

    it('should return only a summary when looking up another user', async () => {
      req.params.id = 'otheruser';
      sandbox.stub(User, 'findOne').resolves({
        id: 2,
        username: 'otheruser',
        email: 'other@test.com',
        firstName: 'Other',
        lastName: 'User',
        deviceAddress: '10.0.0.2',
        dateCreated: '2026-01-02',
        lastLogin: '2026-11-02'
      });

      await UserController.getUser(req, res);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith({ id: 2, username: 'otheruser', firstName: 'Other', lastName: 'User' });
    });

    it('should return only a summary when another user is looked up by email', async () => {
      req.params.id = 'other@test.com';
      sandbox.stub(User, 'findOne').resolves({ id: 2, username: 'otheruser', email: 'other@test.com', firstName: 'Other', lastName: 'User' });

      await UserController.getUser(req, res);

      expect(res.json.mock.calls[0][0]).not.toHaveProperty('email');
    });

    it('should return 404 when user not found', async () => {
      req.params.id = 'nobody';
      sandbox.stub(User, 'findOne').resolves(null);

      await UserController.getUser(req, res);

      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'User not found' } });
    });
  });

  describe('createUser', () => {
    it('should create a new user successfully with all fields', async () => {
      const mockUserData = {
        username: 'testuser',
        firstName: 'Test',
        lastName: 'User',
        email: 'testuser@email.com',
        password: 'S3curePassword!',
        deviceAddress: '72.45.45.99',
      };
      const mockCreatedUser = { id: 1, ...mockUserData };

      req.body = mockUserData;
      sandbox.stub(UserService, 'isEmailOrUsernameTaken').resolves(false);
      sandbox.stub(User, 'create').resolves(mockCreatedUser);

      await UserController.createUser(req, res);

      sandbox.assert.calledWith(User.create, {
        username: 'testuser',
        firstName: 'Test',
        lastName: 'User',
        email: 'testuser@email.com',
        password: 'S3curePassword!',
        deviceAddress: '72.45.45.99',
      });
      expect(res.status).toHaveBeenCalledWith(201);
      expect(res.json).toHaveBeenCalledWith(mockCreatedUser);
    });

    it('should return 409 and not attempt to create the user when email or username is taken', async () => {
      req.body = {
        username: 'testuser',
        email: 'testuser@email.com',
      };
      sandbox.stub(UserService, 'isEmailOrUsernameTaken').resolves(true);
      const createStub = sandbox.stub(User, 'create').resolves({});

      await UserController.createUser(req, res);

      expect(createStub.called).toBe(false);
      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.status).toHaveBeenCalledTimes(1);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Email or username already taken' } });
    });

    it('should return 409 when a concurrent request takes the username or email before the insert', async () => {
      req.body = { username: 'testuser', email: 'testuser@email.com', password: 'S3curePassword!' };
      sandbox.stub(UserService, 'isEmailOrUsernameTaken').resolves(false);
      sandbox.stub(User, 'create').rejects(new UniqueConstraintError({}));

      await UserController.createUser(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Email or username already taken' } });
    });

    it('should return 400 with details when a field fails model validation', async () => {
      req.body = { username: 'testuser', email: 'not-an-email', password: 'S3curePassword!' };
      sandbox.stub(UserService, 'isEmailOrUsernameTaken').resolves(false);
      // Run the model's real validators without touching the database
      sandbox.stub(User, 'create').callsFake((fields) => User.build(fields).validate());

      await UserController.createUser(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      const body = res.json.mock.calls[0][0];
      expect(body.error.message).toBe('User not created');
      expect(body.error.details).toEqual(expect.arrayContaining([expect.stringContaining('email')]));
    });

    it('should still return 500 for other create errors', async () => {
      req.body = { username: 'testuser', email: 'testuser@email.com', password: 'S3curePassword!' };
      sandbox.stub(UserService, 'isEmailOrUsernameTaken').resolves(false);
      sandbox.stub(User, 'create').rejects(new Error('connection lost'));

      await UserController.createUser(req, res);

      expect(res.status).toHaveBeenCalledWith(500);
    });
  })

  describe('updateUser', () => {
    it('should update user successfully', async () => {
      const mockUser = User.build( {
        id: 1,
        firstName: 'Test',
        lastName: 'User',
        email: 'testuser@email.com',
        deviceAddress: '72.45.45.99',
      });

      const saveStub = sinon.stub(mockUser, 'save').resolves(mockUser);

      const updateData = {
        lastName: 'Newlast',
        email: 'new.email@email.com',
        deviceAddress: '123.45.67.89',
      };

      req.body = {
        id: 1,
        userUpdate: updateData,
      };
      sandbox.stub(User, 'findOne').resolves(mockUser);

      await UserController.updateUser(req, res);

      sinon.assert.calledOnce(saveStub);
      expect(mockUser.lastName).toBe(updateData.lastName);
      expect(mockUser.email).toBe(updateData.email);
      expect(mockUser.deviceAddress).toBe(updateData.deviceAddress);

      saveStub.restore();
    });

    it('should return 409 when the new username or email belongs to another user', async () => {
      const mockUser = User.build({ id: 1, username: 'user1', email: 'user1@email.com' });
      sandbox.stub(mockUser, 'save').rejects(new UniqueConstraintError({}));
      sandbox.stub(User, 'findByPk').resolves(mockUser);
      req.body = { id: 1, userUpdate: { username: 'taken' } };

      await UserController.updateUser(req, res);

      expect(res.status).toHaveBeenCalledWith(409);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'Email or username already taken' } });
    });

    it('should still return 400 for validation errors', async () => {
      const mockUser = User.build({ id: 1, username: 'user1', email: 'user1@email.com' });
      sandbox.stub(mockUser, 'save').callThrough();
      sandbox.stub(User, 'findByPk').resolves(mockUser);
      req.body = { id: 1, userUpdate: { email: 'not-an-email' } };

      await UserController.updateUser(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
    });

    it.each([
      ['missing', undefined],
      ['null', null],
      ['a string', 'Newlast'],
      ['a number', 5],
      ['an array', ['lastName']],
    ])('should return 400 without a lookup when userUpdate is %s', async (_label, userUpdate) => {
      const findByPk = sandbox.stub(User, 'findByPk');
      req.body = { id: 1, userUpdate };

      await UserController.updateUser(req, res);

      expect(res.status).toHaveBeenCalledWith(400);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'userUpdate must be an object' } });
      sinon.assert.notCalled(findByPk);
    });

    it('should accept an empty userUpdate and save no changes', async () => {
      const mockUser = User.build({ id: 1, username: 'user1', email: 'user1@email.com' });
      const save = sandbox.stub(mockUser, 'save').resolves(mockUser);
      sandbox.stub(User, 'findByPk').resolves(mockUser);
      req.body = { id: 1, userUpdate: {} };

      await UserController.updateUser(req, res);

      sinon.assert.calledOnce(save);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(mockUser.username).toBe('user1');
    });
  });

  describe('deleteUser', () => {
    it('should clear the user from their messages and delete them in one transaction', async () => {
      const transaction = { id: 'tx' };
      const mockUser = User.build({ id: 1, username: 'user1', email: 'user1@email.com' });
      const destroy = sandbox.stub(mockUser, 'destroy').resolves();
      sandbox.stub(User, 'findByPk').resolves(mockUser);
      sandbox.stub(sequelize, 'transaction').callsFake(async (work) => work(transaction));
      const update = sandbox.stub(Message, 'update').resolves([1]);
      req.params = { id: '1' };

      await UserController.deleteUser(req, res);

      sinon.assert.calledTwice(update);
      sinon.assert.calledWith(update.firstCall, { senderId: null }, { where: { senderId: 1 }, transaction });
      sinon.assert.calledWith(update.secondCall, { recipientId: null }, { where: { recipientId: 1 }, transaction });
      sinon.assert.calledWith(destroy, { transaction });
      sinon.assert.callOrder(update, destroy);
      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(mockUser);
    });

    it('should return 404 without a transaction when the user does not exist', async () => {
      sandbox.stub(User, 'findByPk').resolves(null);
      const transaction = sandbox.stub(sequelize, 'transaction');
      req.params = { id: '1' };

      await UserController.deleteUser(req, res);

      sinon.assert.notCalled(transaction);
      expect(res.status).toHaveBeenCalledWith(404);
      expect(res.json).toHaveBeenCalledWith({ error: { message: 'User not found' } });
    });

    it('should return 500 when clearing messages fails', async () => {
      const mockUser = User.build({ id: 1, username: 'user1', email: 'user1@email.com' });
      const destroy = sandbox.stub(mockUser, 'destroy').resolves();
      sandbox.stub(User, 'findByPk').resolves(mockUser);
      sandbox.stub(sequelize, 'transaction').callsFake(async (work) => work({}));
      sandbox.stub(Message, 'update').rejects(new Error('Database error'));
      req.params = { id: '1' };

      await UserController.deleteUser(req, res);

      sinon.assert.notCalled(destroy);
      expect(res.status).toHaveBeenCalledWith(500);
    });
  });
});
