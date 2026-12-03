import rateLimit from 'express-rate-limit';
import { errorBody } from '#utils/errorResponse.js';
import { AUTH_RATE_LIMIT_MAX, AUTH_RATE_LIMIT_WINDOW_MS } from '#config/validateEnv.js';

const authRateLimiter = rateLimit({
  windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
  max: AUTH_RATE_LIMIT_MAX,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: (req) => errorBody(req, 'Too many login attempts, please try again later.'),
});

export default authRateLimiter;
