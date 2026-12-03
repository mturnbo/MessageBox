const TOKEN_KEY = 'mb_token';
const USER_KEY = 'mb_user';
// Older builds stored the refresh token here; it now lives only in an httpOnly cookie
const LEGACY_REFRESH_TOKEN_KEY = 'mb_refresh_token';

export async function login(credentials) {
  const res = await fetch('/v1/auth', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    credentials: 'include',
    body: JSON.stringify(credentials),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw Object.assign(new Error(err.message || 'Login failed'), { status: res.status });
  }
  return res.json();
}

// The browser sends the httpOnly refresh token cookie set at login
export async function refreshToken() {
  const res = await fetch('/v1/auth/refresh', {
    method: 'POST',
    credentials: 'include',
  });
  if (!res.ok) throw new Error('Token refresh failed');
  return res.json();
}

// Asks the API to clear the refresh token cookie; a failure does not block the local logout
export async function logout() {
  try {
    await fetch('/v1/auth/logout', { method: 'POST', credentials: 'include' });
  } catch {
    // the cookie expires on its own
  }
}

export function storeSession(loginResponse) {
  const user = {
    username: loginResponse.username,
    token: loginResponse.token,
  };
  localStorage.setItem(TOKEN_KEY, loginResponse.token);
  localStorage.setItem(USER_KEY, JSON.stringify(user));
  return user;
}

export function updateUserId(userId) {
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return;
  try {
    const user = JSON.parse(raw);
    localStorage.setItem(USER_KEY, JSON.stringify({ ...user, userId }));
  } catch {
    // ignore corrupt stored user
  }
}

export function updateToken(newToken) {
  localStorage.setItem(TOKEN_KEY, newToken);
  const raw = localStorage.getItem(USER_KEY);
  if (raw) {
    try {
      const user = JSON.parse(raw);
      localStorage.setItem(USER_KEY, JSON.stringify({ ...user, token: newToken }));
    } catch {
      // ignore corrupt stored user
    }
  }
}

export function loadStoredSession() {
  localStorage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
  const raw = localStorage.getItem(USER_KEY);
  if (!raw) return null;
  try {
    const user = JSON.parse(raw);
    if ('refreshToken' in user) {
      delete user.refreshToken;
      localStorage.setItem(USER_KEY, JSON.stringify(user));
    }
    return user;
  } catch {
    return null;
  }
}

export function clearSession() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  localStorage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
}

export function getToken() {
  return localStorage.getItem(TOKEN_KEY);
}
