import { UnauthorizedError } from '#utils/ApiErrors.js';
import { REFRESH_COOKIE } from '#utils/refreshCookie.js';
import { findTokenUser, signAccessToken, verifyToken } from '#utils/token.js';

const RefreshController = {
  refreshToken: async (req, res, next) => {
    const refreshToken = req.cookies?.[REFRESH_COOKIE];
    if (!refreshToken) throw new UnauthorizedError();

    const payload = verifyToken(refreshToken);
    if (!payload || payload.type !== 'refresh') throw new UnauthorizedError();

    const user = await findTokenUser(payload);
    if (!user) throw new UnauthorizedError();

    res.json({ token: signAccessToken(user) });
  }
};

export default RefreshController;
