# MessageBox API — Python (FastAPI)

FastAPI REST API for MessageBox. Uses SQLModel + SQLAlchemy with MySQL and JWT authentication.

## Requirements

- Python >= 3.13
- MySQL
- [uv](https://docs.astral.sh/uv/) for package management

## Setup

```bash
uv sync
cp .env.example .env   # then fill in your values
```

## Running

```bash
uv run uvicorn app.main:app --reload   # development (hot reload, port 8000)
uv run messagebox-api                  # production (port from PORT env var)
```

Development server: `http://127.0.0.1:8000`
Interactive API docs: `http://127.0.0.1:8000/docs`

## Testing

```bash
uv run pytest
uv run pytest -v           # verbose output
uv run pytest tests/ -v    # specific directory
```

## Environment Variables

| Variable               | Description                                        |
|------------------------|----------------------------------------------------|
| `MYSQL_HOST`           | Database host                                      |
| `MYSQL_PORT`           | Database port (default `3306`)                     |
| `MYSQL_USER`           | Database user                                      |
| `MYSQL_PASSWORD`       | Database password                                  |
| `MYSQL_DATABASE`       | Database name                                      |
| `MYSQL_CONNECT_TIMEOUT`| Connection timeout in ms (default `6000`)          |
| `JWT_SECRET`                   | Secret for signing JWT tokens (at least 32 characters)  |
| `JWT_ISSUER`                   | `iss` claim set and required on tokens (default `messagebox-api-python`) |
| `JWT_AUDIENCE`                 | `aud` claim set and required on tokens (default `messagebox`) |
| `JWT_EXPIRATION_TIME`          | Access token lifetime in seconds (default `86400`)      |
| `JWT_REFRESH_EXPIRATION_TIME`  | Refresh token lifetime in seconds (default `604800`)    |
| `PORT`                         | Port to listen on in production (default `8000`)        |
| `ORIGIN`                       | Allowed CORS origin port on `http://localhost` (e.g. `4000`) |
| `CORS_ORIGINS`                 | Comma-separated allowed CORS origins (e.g. `https://app.example.com,https://admin.example.com`) |
| `AUTH_RATE_LIMIT_WINDOW_MS`    | Login and refresh rate limit window in ms (default `900000`) |
| `AUTH_RATE_LIMIT_MAX`          | Login and refresh requests allowed per window (default `10`) |
| `API_RATE_LIMIT_WINDOW_MS`     | API rate limit window in ms (default `60000`)           |
| `API_RATE_LIMIT_MAX`           | API requests allowed per window (default `60`)          |
| `ENV`                          | `production` disables `/docs`, `/redoc` and `/openapi.json` |
| `RATE_LIMIT_STORAGE_URI`       | Rate limit counter storage (default `memory://`)        |

Numeric values are checked at startup, and an invalid one stops the server with a `[CONFIG]` error. Ports must be between 1 and 65535 and the other numbers, including the JWT lifetimes in seconds, must be positive integers. Each `CORS_ORIGINS` entry must be an exact origin (`http` or `https`, host and optional port, no path or trailing slash). `*` is not accepted because the refresh cookie needs credentialed requests. `http://localhost` is always allowed.

The default `memory://` storage keeps rate limit counters per process. When running more than one process (for example PM2 cluster mode with `instances` above 1), point `RATE_LIMIT_STORAGE_URI` at shared storage such as `redis://localhost:6379` so limits apply across all processes. Redis storage needs the `redis` package (`uv add redis`).

## Authentication

All routes except `POST /v1/auth` and `GET /v1/health` require a JWT Bearer token:

```
Authorization: Bearer <token>
```

Obtain a token via `POST /v1/auth`. The token payload contains `{ "sub": username }`.

---

## Endpoints

### Auth

#### `POST /v1/auth`

Login. Accepts username **or** email address in the `username` field.

**Request body:**
```json
{ "username": "alice", "password": "secret" }
```

**Response `200`:**
```json
{ "username": "alice", "token": "<jwt>", "token_type": "bearer" }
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

All user endpoints require authentication.

#### `GET /v1/users/`

Get all users.

| Query param | Default | Description                      |
|-------------|---------|----------------------------------|
| `offset`    | `0`     | Number of records to skip        |
| `limit`     | `100`   | Max results (hard cap: 100)      |

**Response `200`:** array of [user objects](#user-object)

#### `GET /v1/users/{limit}/{page}`

Get users with page-based pagination.

| Path param | Description              |
|------------|--------------------------|
| `limit`    | Results per page         |
| `page`     | Page number (1-indexed)  |

**Response `200`:** array of user objects

#### `GET /v1/users/{user_id}`

Get a single user by numeric ID, username, or email address.

**Response `200`:** user object
**Response `404`:** user not found

#### `POST /v1/users/register`

Create a new user.

**Request body (camelCase):**
```json
{
  "username": "alice",
  "email": "alice@example.com",
  "password": "correct-horse",
  "firstName": "Alice",
  "lastName": "Smith",
  "deviceAddress": "192.168.1.10"
}
```

`deviceAddress` is optional. `email` must be a valid email address. `password` must be at least 8 characters and at most 72 bytes UTF-8 encoded (the bcrypt limit).

Rate limited with the stricter auth limit (`AUTH_RATE_LIMIT_MAX` per `AUTH_RATE_LIMIT_WINDOW_MS`).

**Response `201`:** user object

**Response `400`:** invalid email or password

**Response `409`:** username or email already exists

#### `POST /v1/users/update`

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

`userUpdate` may contain any subset of: `username`, `email`, `password`, `firstName`, `lastName`, `deviceAddress`. `email` and `password` follow the same rules as registration.

**Response `200`:** user object

**Response `400`:** invalid email or password

**Response `409`:** username or email already exists

#### `DELETE /v1/users/delete/{id}`

Delete a user by numeric ID. Their messages stay with the other party, with `senderId` or `recipientId` set to `null`.

**Response `200`:** deleted user object

---

### Messages

All message endpoints require authentication.

#### `GET /v1/messages/inbox`

Get messages received by a user. Excludes soft-deleted messages.

| Query param   | Required | Default | Description             |
|---------------|----------|---------|-------------------------|
| `recipientId` | yes      | —       | Numeric user ID         |
| `limit`       | no       | `10`    | Results per page        |
| `page`        | no       | `1`     | Page number (1-indexed) |

**Response `200`:** [message list](#message-list-response)

#### `GET /v1/messages/sent`

Get messages sent by a user. Excludes soft-deleted messages.

| Query param | Required | Default | Description             |
|-------------|----------|---------|-------------------------|
| `senderId`  | yes      | —       | Numeric user ID         |
| `limit`     | no       | `10`    | Results per page        |
| `page`      | no       | `1`     | Page number (1-indexed) |

**Response `200`:** [message list](#message-list-response)

#### `GET /v1/messages/{id}`

Get a single message by ID.

**Response `200`:** message object
**Response `404`:** message not found

#### `GET /v1/messages/{id}/thread`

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

Create a new message. Supports idempotency via `clientMessageId` in the body or the `Idempotency-Key` request header.

**Request body (camelCase):**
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

**Response `201`:** [message post response](#message-post-response)
**Response `200`:** same message returned when request is an idempotency replay (`idempotencyReplayed: true`)
**Response `400`:** the recipient does not exist (`Recipient not found`)
**Response `409`:** same `clientMessageId` used with a different payload

#### `POST /v1/messages/reply`

Reply to an existing message. Creates or joins a thread.

**Request body (camelCase):**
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

**Response `201`:** [message post response](#message-post-response) with `threadId` populated
**Response `400`:** the recipient does not exist (`Recipient not found`)

#### `POST /v1/messages/read`

Mark a message as read.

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
{ "status": "ok" }
```

**Response `503`:** database unreachable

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
  "dateCreated": "2025-01-01T12:00:00",
  "lastLogin": "2025-06-01T09:30:00"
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
  "sentAt": "2025-06-01T10:00:00",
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
