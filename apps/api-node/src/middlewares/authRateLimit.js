import rateLimit from 'express-rate-limit';
import { errorBody } from '#utils/errorResponse.js';

const authRateLimiter = rateLimit({
  windowMs: parseInt(process.env.AUTH_RATE_LIMIT_WINDOW_MS ?? '900000'),
  max: parseInt(process.env.AUTH_RATE_LIMIT_MAX ?? '10'),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: (req) => errorBody(req, 'Too many login attempts, please try again later.'),
});

export default authRateLimiter;
