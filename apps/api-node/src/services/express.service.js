import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import path from 'path';
import cookieParser from 'cookie-parser';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import swaggerSpec from '#config/swagger.js';
import logger from '#config/logger.js';
import { resolveRequestId } from '#utils/requestId.js';
import { ALLOWED_ORIGINS, SERVER_PORT } from '#config/validateEnv.js';

import indexRouter from '#routes/index.routes.js';
import authRouter from '#routes/auth.routes.js';
import usersRouter from '#routes/user.routes.js';
import messagesRouter from '#routes/message.routes.js';
import healthRouter from '#routes/health.routes.js';

import { notFound } from '#middlewares/notFound.js';
import { handleError } from '#middlewares/handleError.js';

const __dirname = path.resolve();

const corsOptions = {
  origin: ALLOWED_ORIGINS.length ? ALLOWED_ORIGINS : false,
  methods: 'GET,HEAD,PUT,PATCH,POST,DELETE',
  credentials: true,
  preflightContinue: true,
  optionsSuccessStatus: 204,
};

const httpLogger = pinoHttp({
  logger,
  genReqId: (req, res) => {
    const id = resolveRequestId(req.headers['x-request-id']);
    res.setHeader('X-Request-Id', id);
    return id;
  },
});

// Builds the configured app without listening, so tests can drive it with supertest
export const createApp = () => {
  const app = express();
  app.use(helmet());
  app.use(httpLogger);
  app.use(express.json());
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());
  app.use(express.static(path.join(__dirname, 'public')));

  // add CORS
  app.use(cors(corsOptions));

  // API docs
  app.use('/docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
  app.get('/docs/spec.json', (req, res) => res.json(swaggerSpec));

  // add routes
  app.use('/', indexRouter);
  app.use('/v1/auth', authRouter);
  app.use('/v1/users', usersRouter);
  app.use('/v1/messages', messagesRouter);
  app.use('/v1/health', healthRouter);

  // error handling middleware
  app.use(notFound);
  app.use(handleError);

  return app;
};

const expressService = {
  init: async () => {
    try {
      createApp().listen(SERVER_PORT);
      logger.info("[EXPRESS] Express initialized");
    } catch (error) {
      logger.error(error, "[EXPRESS] Error during express service initialization");
      throw error;
    }
  },
};

export default expressService;
