import { Router } from 'express';
import AuthenticationController from '#controllers/auth.controller.js';
import RefreshController from '#controllers/refresh.controller.js';
import authRateLimiter from '#middlewares/authRateLimit.js';

const router = Router();

/**
 * @swagger
 * /auth:
 *   post:
 *     summary: Login
 *     description: Authenticate with username or email + password. Returns an access token and sets the refresh token in an httpOnly cookie.
 *     tags: [Auth]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/LoginRequest'
 *     responses:
 *       200:
 *         description: Login successful
 *         headers:
 *           Set-Cookie:
 *             description: httpOnly, Secure, SameSite=Strict refresh token cookie scoped to /v1/auth/refresh
 *             schema:
 *               type: string
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/LoginResponse'
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       429:
 *         description: Too many login attempts — rate limit exceeded
 */
router.post('/', authRateLimiter, AuthenticationController.authenticateUser);

/**
 * @swagger
 * /auth/refresh:
 *   post:
 *     summary: Refresh access token
 *     description: Exchange the refresh token cookie set at login for a new access token.
 *     tags: [Auth]
 *     responses:
 *       200:
 *         description: New access token issued
 *         content:
 *           application/json:
 *             schema:
 *               $ref: '#/components/schemas/RefreshResponse'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       429:
 *         description: Too many refresh attempts — rate limit exceeded
 */
router.post('/refresh', authRateLimiter, RefreshController.refreshToken);

/**
 * @swagger
 * /auth/logout:
 *   post:
 *     summary: Logout
 *     description: Clear the refresh token cookie.
 *     tags: [Auth]
 *     responses:
 *       204:
 *         description: Refresh token cookie cleared
 */
router.post('/logout', AuthenticationController.logout);

export default router;
