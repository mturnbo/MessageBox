# MessageBox

A full-stack messaging application with two interchangeable API backends, two frontend implementations, and a shared MySQL database.

## Repository Structure

```
MessageBox/
├── .github/
│   ├── workflows/             # CI per app, CodeQL and dependency review
│   └── dependabot.yml
├── apps/
│   ├── api-go/                # Go API (in progress: config, database and models only)
│   ├── api-node/              # Express.js REST API (Node 22+)
│   ├── api-python/            # FastAPI REST API (Python 3.13+)
│   ├── frontend-angular/      # Angular 21 frontend
│   ├── frontend-react/        # React 19 + Vite frontend
│   └── ecosystem.config.js    # PM2 process config
├── .pre-commit-config.yaml    # Pre-commit hooks
└── AGENTS.md                  # Project guidelines for coding agents
```

Both APIs implement the same endpoints against the same MySQL schema and are interchangeable as backends. The Node API runs on **port 3000** by default; the Python API runs on **port 3000** in production (8000 in dev).

## Getting Started

### Database

Both APIs require a MySQL database. Configure the connection via environment variables (see each API's README for the full list).

### Running with PM2

```bash
npm install -g pm2
pm2 start apps/ecosystem.config.js
```

### Running individually

See each app's README:

- [Node API](apps/api-node/README.md)
- [Python API](apps/api-python/README.md)

## API Overview

Both APIs expose identical endpoints:

| Group    | Base Path    | Description                              |
|----------|-------------|------------------------------------------|
| Auth     | `/v1/auth`     | Login, returns JWT token                 |
| Users    | `/v1/users`    | Create, read, update, delete users       |
| Messages | `/v1/messages` | Send, receive, reply, thread, soft-delete|
| Health   | `/v1/health`   | Database connectivity check              |

Authentication uses JWT Bearer tokens. All routes except `POST /v1/auth` and `GET /v1/health` require an `Authorization: Bearer <token>` header.

### Error responses

Errors use the envelope `{ "error": { "message": "...", "details": [...] } }`, where `details` is optional. Both APIs use the same status codes:

| Status | Meaning |
|--------|---------|
| `400`  | Invalid request: missing or malformed fields, failed validation, malformed JSON |
| `401`  | Missing, invalid or expired token, or wrong login credentials |
| `403`  | Authenticated, but acting on another user's resource |
| `404`  | Resource not found, including messages the caller isn't a party to |
| `409`  | Conflict: username or email already taken, or `clientMessageId` reused with a different payload |
| `429`  | Rate limit exceeded |
| `500`  | Unexpected server error |
| `503`  | Database unreachable (health check) |

## Database Schema

```
users            — user accounts
messages         — direct messages between users
threads          — conversation thread roots
thread_messages  — message-to-thread membership
```
