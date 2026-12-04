import { Router } from 'express';
import sequelize from '#config/database.js';
import logger from '#config/logger.js';

const router = Router();

/**
 * @swagger
 * /health:
 *   get:
 *     summary: Health check
 *     description: Pings the database and reports whether it is reachable.
 *     tags: [Health]
 *     responses:
 *       200:
 *         description: Service is up
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: UP
 *                 database:
 *                   type: string
 *                   example: Connected
 *       503:
 *         description: Service is down
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 status:
 *                   type: string
 *                   example: DOWN
 *                 database:
 *                   type: string
 *                   example: Disconnected
 */
router.get('/', async (req, res, next) => {
  try {
    await sequelize.authenticate();

    // The endpoint is unauthenticated, so pool internals are not exposed
    res.status(200).json({
      status: 'UP',
      database: 'Connected',
    });
  } catch (error) {
    // The endpoint is unauthenticated, so connection details (host, port, user) stay in the log
    (req.log ?? logger).error({ err: error }, 'Health check database ping failed');
    res.status(503).json({
      status: 'DOWN',
      database: 'Disconnected',
    });
  }
});

export default router;
