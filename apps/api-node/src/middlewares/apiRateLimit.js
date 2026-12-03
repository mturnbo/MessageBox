import rateLimit from 'express-rate-limit';
import { errorBody } from '#utils/errorResponse.js';
import { API_RATE_LIMIT_MAX, API_RATE_LIMIT_WINDOW_MS } from '#config/validateEnv.js';

const apiRateLimiter = rateLimit({
  windowMs: API_RATE_LIMIT_WINDOW_MS,
  max: API_RATE_LIMIT_MAX,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: (req) => errorBody(req, 'Too many requests, please try again later.'),
});

export default apiRateLimiter;
