import { describe, it, expect, beforeEach, vi } from 'vitest';
import * as authService from './authService.js';

const MOCK_LOGIN_RESPONSE = {
  username: 'testuser',
  token: 'access-token-abc',
};

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('login', () => {
  it('returns login response on success', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve(MOCK_LOGIN_RESPONSE),
    }));
    const result = await authService.login({ username: 'testuser', password: 'pass' });
    expect(result).toEqual(MOCK_LOGIN_RESPONSE);
    expect(fetch).toHaveBeenCalledWith('/v1/auth', expect.objectContaining({ method: 'POST', credentials: 'include' }));
  });

  it('throws with status on 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 401,
      json: () => Promise.resolve({ message: 'Invalid credentials' }),
    }));
    await expect(authService.login({ username: 'x', password: 'y' })).rejects.toMatchObject({
      status: 401,
      message: 'Invalid credentials',
    });
  });
});

describe('storeSession / loadStoredSession / clearSession', () => {
  it('stores and restores the session', () => {
    authService.storeSession(MOCK_LOGIN_RESPONSE);
    const restored = authService.loadStoredSession();
    expect(restored).toEqual({ username: 'testuser', token: 'access-token-abc' });
  });

  it('never stores a refresh token, even if an older API returns one', () => {
    authService.storeSession({ ...MOCK_LOGIN_RESPONSE, refreshToken: 'refresh-token-xyz' });
    const values = Object.keys(localStorage).map((key) => localStorage.getItem(key));
    expect(values.some((value) => value.includes('refresh-token-xyz'))).toBe(false);
  });

  it('drops a refresh token stored by an older build', () => {
    localStorage.setItem('mb_refresh_token', 'refresh-token-xyz');
    localStorage.setItem('mb_user', JSON.stringify({ ...MOCK_LOGIN_RESPONSE, refreshToken: 'refresh-token-xyz' }));

    expect(authService.loadStoredSession()).toEqual({ username: 'testuser', token: 'access-token-abc' });
    expect(localStorage.getItem('mb_refresh_token')).toBeNull();
    expect(localStorage.getItem('mb_user')).not.toContain('refresh-token-xyz');
  });

  it('returns null when nothing is stored', () => {
    expect(authService.loadStoredSession()).toBeNull();
  });

  it('clearSession removes all keys', () => {
    authService.storeSession(MOCK_LOGIN_RESPONSE);
    authService.clearSession();
    expect(localStorage.getItem('mb_token')).toBeNull();
    expect(localStorage.getItem('mb_user')).toBeNull();
    expect(localStorage.getItem('mb_refresh_token')).toBeNull();
    expect(authService.loadStoredSession()).toBeNull();
  });
});

describe('getToken', () => {
  it('returns the stored token', () => {
    authService.storeSession(MOCK_LOGIN_RESPONSE);
    expect(authService.getToken()).toBe('access-token-abc');
  });

  it('returns null when not logged in', () => {
    expect(authService.getToken()).toBeNull();
  });
});

describe('updateToken', () => {
  it('updates token in localStorage and in stored user', () => {
    authService.storeSession(MOCK_LOGIN_RESPONSE);
    authService.updateToken('new-token-999');
    expect(authService.getToken()).toBe('new-token-999');
    expect(authService.loadStoredSession().token).toBe('new-token-999');
  });
});

describe('refreshToken', () => {
  it('POSTs with credentials so the cookie is sent, and returns the new access token', async () => {
    authService.storeSession(MOCK_LOGIN_RESPONSE);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ token: 'new-access-token' }),
    }));
    const result = await authService.refreshToken();
    expect(result).toEqual({ token: 'new-access-token' });
    expect(fetch).toHaveBeenCalledWith('/v1/auth/refresh', { method: 'POST', credentials: 'include' });
  });

  it('throws when the API rejects the refresh', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false, status: 401 }));
    await expect(authService.refreshToken()).rejects.toThrow('Token refresh failed');
  });
});

describe('logout', () => {
  it('POSTs with credentials so the API can clear the cookie', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 204 }));
    await authService.logout();
    expect(fetch).toHaveBeenCalledWith('/v1/auth/logout', { method: 'POST', credentials: 'include' });
  });

  it('does not throw when the request fails', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    await expect(authService.logout()).resolves.toBeUndefined();
  });
});
