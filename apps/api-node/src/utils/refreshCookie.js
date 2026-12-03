// The refresh token lives only in an httpOnly cookie, so page scripts can never read it
import jwt from 'jsonwebtoken';

export const REFRESH_COOKIE = 'mb_refresh_token';

const cookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'strict',
  path: '/v1/auth/refresh',
};

export const setRefreshCookie = (res, refreshToken) => {
  const { exp } = jwt.decode(refreshToken);
  res.cookie(REFRESH_COOKIE, refreshToken, { ...cookieOptions, expires: new Date(exp * 1000) });
};

export const clearRefreshCookie = (res) => {
  res.clearCookie(REFRESH_COOKIE, cookieOptions);
};
