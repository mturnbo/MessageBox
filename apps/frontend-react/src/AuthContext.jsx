import React, { createContext, useContext, useEffect, useState } from 'react';
import * as authService from './services/authService.js';
import * as api from './services/api.js';

const AuthContext = createContext(null);

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() => authService.loadStoredSession());

  const isLoggedIn = user !== null;
  const token = user?.token ?? null;

  const login = async (credentials) => {
    const response = await authService.login(credentials);
    // Store token first so apiFetch can immediately use it for the user lookup
    const stored = authService.storeSession(response);
    setUser(stored);

    // Resolve the numeric userId in the background — required for inbox/sent queries
    api.apiFetch(`/v1/users/${response.username}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((userData) => {
        if (!userData?.id) return;
        authService.updateUserId(userData.id);
        setUser((prev) => (prev ? { ...prev, userId: userData.id } : null));
      })
      .catch(() => { /* userId remains null; non-critical */ });

    return stored;
  };

  // Every request that fails to refresh calls logout, but only the first sends the logout request
  const logout = () => {
    if (authService.loadStoredSession()) {
      authService.logout();
    }
    authService.clearSession();
    setUser(null);
  };

  const refreshAccessToken = async () => {
    const response = await authService.refreshToken();
    authService.updateToken(response.token);
    setUser((prev) => (prev ? { ...prev, token: response.token } : null));
    return response.token;
  };

  useEffect(() => {
    api.init({
      onTokenRefreshed: refreshAccessToken,
      onAuthFailure: logout,
    });
  }, []);

  return (
    <AuthContext.Provider value={{ user, isLoggedIn, token, login, logout, refreshAccessToken }}>
      {children}
    </AuthContext.Provider>
  );
};

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthContext);
