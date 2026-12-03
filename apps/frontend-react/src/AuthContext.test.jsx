import { describe, it, expect, beforeEach, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { AuthProvider, useAuth } from './AuthContext.jsx';

const logoutCalls = () => fetch.mock.calls.filter(([url]) => url === '/v1/auth/logout');

function renderAuth() {
  return renderHook(() => useAuth(), { wrapper: AuthProvider });
}

beforeEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, status: 204 }));
});

describe('AuthProvider logout', () => {
  it('asks the API to clear the refresh cookie and clears the local session', () => {
    localStorage.setItem('mb_user', JSON.stringify({ username: 'alice', token: 'tok' }));
    localStorage.setItem('mb_token', 'tok');
    const { result } = renderAuth();

    act(() => result.current.logout());

    expect(logoutCalls()).toHaveLength(1);
    expect(result.current.isLoggedIn).toBe(false);
    expect(localStorage.getItem('mb_user')).toBeNull();
    expect(localStorage.getItem('mb_token')).toBeNull();
  });

  it('sends a single logout request when several failed requests log out', () => {
    localStorage.setItem('mb_user', JSON.stringify({ username: 'alice', token: 'tok' }));
    const { result } = renderAuth();

    act(() => {
      result.current.logout();
      result.current.logout();
    });

    expect(logoutCalls()).toHaveLength(1);
  });

  it('sends no logout request when nobody is logged in', () => {
    const { result } = renderAuth();

    act(() => result.current.logout());

    expect(logoutCalls()).toHaveLength(0);
  });
});
