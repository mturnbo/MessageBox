# MessageBox API — Node (Express)

Express 5 REST API for MessageBox. Uses Sequelize 6 with MySQL and JWT authentication.

## Requirements

- Node.js >= 22
- MySQL (or MariaDB / PostgreSQL / SQLite — see [Database](#database))

## Setup

```bash
npm install
cp .env.sample .env   # then fill in your values
npm run db:migrate
```

## Running

```bash
npm run dev    # development (nodemon, hot reload)
npm start      # production
```

Server starts at `http://localhost:3000`.

## Testing

```bash
npm test                # run all tests
npm run test:watch      # watch mode
npm run test:coverage   # with coverage report
```

## Environment Variables

| Variable              | Default   | Description                          |
|-----------------------|-----------|--------------------------------------|
| `SERVER_PORT`         | `3000`    | Port to listen on                    |
| `DB_TYPE`             | `mysql`   | Sequelize dialect                    |
| `DB_HOST`             | —         | Database host                        |
| `DB_USER`             | —         | Database user                        |
| `DB_PASSWORD`         | —         | Database password                    |
| `DB_DATABASE`         | —         | Database name                        |
| `DB_CONNECT_TIMEOUT`  | `6000`    | Connection timeout (ms)              |
| `JWT_SECRET`                  | —       | Secret for signing JWT tokens (min 32 chars)     |
| `JWT_EXPIRATION_TIME`         | —       | Access token lifetime (e.g. `1h`, `86400`)       |
| `JWT_REFRESH_EXPIRATION_TIME` | `7d`    | Refresh token lifetime (e.g. `7d`, `604800`)     |
| `ORIGIN`                      | —       | Allowed CORS origin port on `http://localhost` (e.g. `4000`) |
| `CORS_ORIGINS`                | —       | Comma-separated allowed CORS origins (e.g. `https://app.example.com,https://admin.example.com`) |
| `AUTH_RATE_LIMIT_WINDOW_MS`   | `900000` | Login and refresh rate limit window (ms)        |
| `AUTH_RATE_LIMIT_MAX`         | `10`    | Login and refresh requests allowed per window    |
| `API_RATE_LIMIT_WINDOW_MS`    | `60000` | API rate limit window (ms)                       |
| `API_RATE_LIMIT_MAX`          | `60`    | API requests allowed per window                  |

Numeric values are checked at startup, and an invalid one stops the server with a `[CONFIG]` error. Ports must be between 1 and 65535 and the other numbers must be positive integers. A JWT lifetime is a number of seconds, or a number followed by `s`, `m`, `h`, `d` or `w`. Each `CORS_ORIGINS` entry must be an exact origin (`http` or `https`, host and optional port, no path or trailing slash). `*` is not accepted because the refresh cookie needs credentialed requests. When neither `ORIGIN` nor `CORS_ORIGINS` is set, no cross-origin requests are allowed.

## Authentication

All routes except `POST /v1/auth` and `GET /v1/health` require a JWT Bearer token:

```
Authorization: Bearer <token>
```

Obtain a token via `POST /v1/auth`. The token payload contains `{ sub, pwd_fp }`, the same claims as the Python API: `sub` is the user id and `pwd_fp` is a fingerprint of the password hash. Tokens are signed with `iss` (`JWT_ISSUER`, default `messagebox-api-node`) and `aud` (`JWT_AUDIENCE`, default `messagebox`), and both are checked on every request. Changing the password or deleting the account invalidates existing access and refresh tokens.

---

## Endpoints

### Auth

#### `POST /v1/auth`

Login. Accepts username **or** email address.

**Request body:**
```json
{ "username": "alice", "password": "secret" }
```

**Response `200`:**
```json
{ "username": "alice", "token": "<jwt>" }
```

The refresh token is not in the body. It is set as the `mb_refresh_token` cookie with `HttpOnly`, `Secure`, `SameSite=Strict` and `Path=/v1/auth/refresh`, so page scripts cannot read it.

#### `POST /v1/auth/refresh`

Exchange the refresh token cookie for a new access token. No body is needed. Browsers on another origin must send the request with credentials. Returns `401` when the cookie is missing or invalid.

**Response `200`:**
```json
{ "token": "<jwt>" }
```

#### `POST /v1/auth/logout`

Clear the refresh token cookie. Returns `204`.

---

### Users

#### `GET /v1/users/`

Get all users. Default pagination: offset 0, limit 10.

**Response `200`:** array of user objects (see [User Object](#user-object))

#### `GET /v1/users/:limit/:page`

Get users with explicit pagination.

| Param   | Type | Description              |
|---------|------|--------------------------|
| `limit` | int  | Results per page         |
| `page`  | int  | Page number (1-indexed)  |

**Response `200`:** array of user objects

#### `GET /v1/users/:id`

Get a single user by numeric ID, username, or email address.

**Response `200`:** user object
**Response `404`:** user not found

#### `POST /v1/users/register`

Create a new user.

**Request body:**
```json
{
  "username": "alice",
  "email": "alice@example.com",
  "password": "secret",
  "firstName": "Alice",
  "lastName": "Smith",
  "deviceAddress": "192.168.1.10"
}
```

**Response `201`:** user object

**Response `400`:** a field fails validation (for example, an invalid email)

**Response `409`:** username or email already taken

#### `POST /v1/users/update/`

Update one or more fields on an existing user.

**Request body:**
```json
{
  "id": 1,
  "userUpdate": {
    "email": "newemail@example.com",
    "firstName": "Alicia"
  }
}
```

`userUpdate` may contain any subset of: `username`, `email`, `password`, `firstName`, `lastName`, `deviceAddress`. A missing or non-object `userUpdate` returns `400`.

**Response `200`:** `{ "status": "User updated", "user": { ...userObject } }`

**Response `409`:** username or email already taken

#### `DELETE /v1/users/delete/:id`

Delete a user by numeric ID. Their messages stay with the other party, with `senderId` or `recipientId` set to `null`.

**Response `200`:** deleted user object

---

### Messages

#### `GET /v1/messages/inbox`

Get messages received by a user.

| Query param   | Required | Default | Description             |
|---------------|----------|---------|-------------------------|
| `recipientId` | yes      | —       | Numeric user ID         |
| `limit`       | no       | `10`    | Results per page        |
| `page`        | no       | `1`     | Page number (1-indexed) |

**Response `200`:** [Message list](#message-list-response)

#### `GET /v1/messages/sent`

Get messages sent by a user.

| Query param | Required | Default | Description             |
|-------------|----------|---------|-------------------------|
| `senderId`  | yes      | —       | Numeric user ID         |
| `limit`     | no       | `10`    | Results per page        |
| `page`      | no       | `1`     | Page number (1-indexed) |

**Response `200`:** [Message list](#message-list-response)

#### `GET /v1/messages/:id`

Get a single message by ID.

**Response `200`:** message object
**Response `404`:** message not found

#### `GET /v1/messages/:id/thread`

Get the conversation thread for a message.

**Response `200`:**
```json
{
  "thread": { "id": 3, "originMsg": 1, "dateCreated": "..." },
  "messages": [ { ...message, "replyTo": null }, { ...message, "replyTo": 1 } ]
}
```

If the message has no thread, `thread` is `null` and `messages` contains only the original message, with `replyTo: null`.

#### `POST /v1/messages/post`

Create a new message. Supports idempotency via `clientMessageId` or the `Idempotency-Key` request header.

**Request body:**
```json
{
  "senderId": 1,
  "recipientId": 2,
  "subject": "Hello",
  "body": "Message content",
  "senderAddress": "192.168.1.10",
  "clientMessageId": "unique-client-key"
}
```

`subject`, `body`, `senderAddress`, and `clientMessageId` are optional.

Idempotency keys are scoped to the sender, so two users can use the same key. A key can be at most 200 characters.

**Response `201`:** [Message post response](#message-post-response)
**Response `200`:** same message returned when request is an idempotency replay
**Response `400`:** `clientMessageId` or `Idempotency-Key` is longer than 200 characters, or the recipient does not exist (`Recipient not found`)
**Response `409`:** same `clientMessageId` used with different payload

#### `POST /v1/messages/reply`

Reply to an existing message. Creates or joins a thread.

**Request body:**
```json
{
  "replyToId": 1,
  "senderId": 2,
  "recipientId": 1,
  "subject": "Re: Hello",
  "body": "Reply content",
  "senderAddress": "192.168.1.11",
  "clientMessageId": "unique-client-key"
}
```

**Response `201`:** [Message post response](#message-post-response) with `threadId` populated
**Response `400`:** the recipient does not exist (`Recipient not found`)

#### `POST /v1/messages/read`

Mark a message as read. Only the message's recipient can do this. The sender gets `403`, and anyone who is not a party to the message gets the same `404` as for a message that does not exist.

**Request body:**
```json
{ "id": 5, "readerAddress": "192.168.1.10" }
```

`readerAddress` is optional.

**Response `200`:** `{ "status": "Message read successfully" }`

#### `POST /v1/messages/delete`

Soft-delete a message for one party. The message is hidden from that user's inbox/sent but is not removed from the database.

**Request body:**
```json
{ "id": 5, "deletedBy": 2 }
```

**Response `200`:** `{ "status": "Message deleted successfully by [sender|recipient]" }`

---

### Health

#### `GET /v1/health`

Check API and database status. No authentication required.

**Response `200`:**
```json
{
  "status": "UP",
  "database": "Connected"
}
```

---

## Response Schemas

### User Object

```json
{
  "id": 1,
  "username": "alice",
  "email": "alice@example.com",
  "firstName": "Alice",
  "lastName": "Smith",
  "deviceAddress": "192.168.1.10",
  "dateCreated": "2025-01-01T12:00:00.000Z",
  "lastLogin": "2025-06-01T09:30:00.000Z"
}
```

### Message Object

```json
{
  "id": 5,
  "senderId": 1,
  "recipientId": 2,
  "subject": "Hello",
  "body": "Message content",
  "sentAt": "2025-06-01T10:00:00.000Z",
  "senderAddress": "192.168.1.10",
  "clientMessageId": "unique-client-key",
  "readAt": null,
  "readerAddress": null,
  "deletedBySender": null,
  "deletedByRecipient": null
}
```

### Message List Response

```json
{
  "messages": [ ...message objects ],
  "total": 42,
  "page": 1,
  "limit": 10
}
```

The inbox response also includes `unreadTotal`, the number of unread messages in the whole inbox (not just the current page).

### Message Post Response

Extends the message object with thread metadata:

```json
{
  ...message,
  "threadId": 3,
  "replyTo": null,
  "idempotencyReplayed": false
}
```

### Error Response

Every error uses the same envelope. `details` is only present on validation errors.

```json
{
  "error": {
    "message": "Message not found",
    "details": ["..."],
    "requestId": "0b6f2c8e-3d4a-4c1b-9e7f-2a5d8c9b1e30"
  }
}
```

`requestId` matches the `X-Request-Id` response header and the request id in the server logs. Clients can send their own UUID in an `X-Request-Id` request header (the Angular app does this for every call); any other value is replaced with a generated UUID.


---

## Database

The default dialect is `mysql`. To switch databases, set `DB_TYPE` to the appropriate Sequelize dialect and install the required package:

| Database   | `DB_TYPE`  | Package                    |
|------------|------------|----------------------------|
| MySQL      | `mysql`    | `npm install mysql2`       |
| MariaDB    | `mariadb`  | `npm install mariadb`      |
| PostgreSQL | `postgres` | `npm install pg pg-hstore` |
| SQLite     | `sqlite`   | `npm install sqlite3`      |
| SQL Server | `mssql`    | `npm install tedious`      |
