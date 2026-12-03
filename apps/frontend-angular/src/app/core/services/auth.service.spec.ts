import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { Router } from '@angular/router';
import { vi } from 'vitest';
import { AuthService } from './auth.service';
import { AuthUser, LoginResponse } from '../../models/user.model';

const TOKEN_KEY = 'mb_token';
const USER_KEY = 'mb_user';
const REFRESH_TOKEN_KEY = 'mb_refresh_token';
const isLogout = (r: { url: string }) => r.url.endsWith('/v1/auth/logout');

function freshAuthService(): AuthService {
  TestBed.resetTestingModule();
  TestBed.configureTestingModule({
    providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
  });
  return TestBed.inject(AuthService);
}

describe('AuthService', () => {
  let service: AuthService;
  let httpMock: HttpTestingController;
  let router: Router;

  beforeEach(() => {
    localStorage.clear();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(),
        provideHttpClientTesting(),
        provideRouter([]),
      ],
    });
    service = TestBed.inject(AuthService);
    httpMock = TestBed.inject(HttpTestingController);
    router = TestBed.inject(Router);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  describe('login()', () => {
    it('should set currentUser signal and write to localStorage on success', () => {
      const mockResponse: LoginResponse = { username: 'alice', token: 'tok123' };

      service.login({ username: 'alice', password: 'pass' }).subscribe();

      const req = httpMock.expectOne((r) => r.url.endsWith('/auth'));
      expect(req.request.method).toBe('POST');
      expect(req.request.withCredentials).toBe(true);
      req.flush(mockResponse);

      expect(service.currentUser()).toEqual({ username: 'alice', token: 'tok123' });
      expect(service.isLoggedIn()).toBe(true);
      expect(service.token()).toBe('tok123');
      const stored: AuthUser = JSON.parse(localStorage.getItem(USER_KEY)!);
      expect(stored).toEqual({ username: 'alice', token: 'tok123' });
    });

    it('should store the access token only once and never store a refresh token', () => {
      service.login({ username: 'alice', password: 'pass' }).subscribe();
      // An older API still returns refreshToken in the body; it must not be stored
      httpMock
        .expectOne((r) => r.url.endsWith('/auth'))
        .flush({ username: 'alice', token: 'tok123', refreshToken: 'ref456' } as LoginResponse);

      expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
      expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
      const values = Object.keys(localStorage).map((key) => localStorage.getItem(key)!);
      expect(values.filter((value) => value.includes('tok123'))).toHaveLength(1);
      expect(values.filter((value) => value.includes('ref456'))).toHaveLength(0);
    });

    it('should propagate HTTP errors to the caller', () => {
      let errorStatus = 0;
      service.login({ username: 'alice', password: 'wrong' }).subscribe({
        error: (err) => (errorStatus = err.status),
      });

      const req = httpMock.expectOne((r) => r.url.endsWith('/auth'));
      req.flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });

      expect(errorStatus).toBe(401);
      expect(service.isLoggedIn()).toBe(false);
    });
  });

  describe('logout()', () => {
    it('should clear the currentUser signal and localStorage', () => {
      // Seed a logged-in state
      localStorage.setItem(TOKEN_KEY, 'tok123');
      localStorage.setItem(USER_KEY, JSON.stringify({ username: 'alice', token: 'tok123' }));

      // Re-create service so it picks up stored user
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          provideRouter([]),
        ],
      });
      const freshService = TestBed.inject(AuthService);
      expect(freshService.isLoggedIn()).toBe(true);

      freshService.logout();
      TestBed.inject(HttpTestingController).expectOne(isLogout).flush(null, { status: 204, statusText: 'No Content' });

      expect(freshService.isLoggedIn()).toBe(false);
      expect(freshService.currentUser()).toBeNull();
      expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
      expect(localStorage.getItem(USER_KEY)).toBeNull();
    });

    it('should ask the API to clear the refresh token cookie', () => {
      localStorage.setItem(USER_KEY, JSON.stringify({ username: 'alice', token: 'tok123' }));
      service = freshAuthService();
      httpMock = TestBed.inject(HttpTestingController);
      service.logout();

      const req = httpMock.expectOne(isLogout);
      expect(req.request.method).toBe('POST');
      expect(req.request.withCredentials).toBe(true);
      req.flush(null, { status: 204, statusText: 'No Content' });
    });

    it('should still clear local state when the logout request fails', () => {
      localStorage.setItem(USER_KEY, JSON.stringify({ username: 'alice', token: 'tok123' }));
      service = freshAuthService();
      httpMock = TestBed.inject(HttpTestingController);

      service.logout();
      httpMock.expectOne(isLogout).flush('Server Error', { status: 500, statusText: 'Server Error' });

      expect(service.isLoggedIn()).toBe(false);
      expect(localStorage.getItem(USER_KEY)).toBeNull();
    });

    it('should navigate to / on logout', () => {
      const navigateSpy = vi.spyOn(TestBed.inject(Router), 'navigate');
      service.logout();
      expect(navigateSpy).toHaveBeenCalledWith(['/']);
    });

    it('should send a single logout request when called again after logging out', () => {
      localStorage.setItem(USER_KEY, JSON.stringify({ username: 'alice', token: 'tok123' }));
      service = freshAuthService();
      httpMock = TestBed.inject(HttpTestingController);

      service.logout();
      service.logout();

      httpMock.expectOne(isLogout).flush(null, { status: 204, statusText: 'No Content' });
    });
  });

  describe('legacy token keys', () => {
    it('should remove old token keys and the stored refresh token on startup and keep the session', () => {
      localStorage.setItem(TOKEN_KEY, 'tok123');
      localStorage.setItem(REFRESH_TOKEN_KEY, 'ref456');
      localStorage.setItem(USER_KEY, JSON.stringify({ username: 'alice', token: 'tok123', refreshToken: 'ref456' }));

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      });
      const freshService = TestBed.inject(AuthService);

      expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
      expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
      expect(freshService.isLoggedIn()).toBe(true);
      expect(freshService.currentUser()).toEqual({ username: 'alice', token: 'tok123' });
      expect(localStorage.getItem(USER_KEY)).not.toContain('ref456');
    });
  });

  describe('session restoration', () => {
    it('should restore currentUser from localStorage on construction', () => {
      const stored: AuthUser = { username: 'bob', token: 'restored-tok' };
      localStorage.setItem(USER_KEY, JSON.stringify(stored));

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          provideHttpClient(),
          provideHttpClientTesting(),
          provideRouter([]),
        ],
      });
      const freshService = TestBed.inject(AuthService);

      expect(freshService.isLoggedIn()).toBe(true);
      expect(freshService.currentUser()?.username).toBe('bob');
      expect(freshService.token()).toBe('restored-tok');
    });

    it('should start with null user when localStorage is empty', () => {
      expect(service.isLoggedIn()).toBe(false);
      expect(service.currentUser()).toBeNull();
    });
  });

  describe('refreshAccessToken()', () => {
    it('should call /v1/auth/refresh and update stored token on success', () => {
      localStorage.setItem(USER_KEY, JSON.stringify({ username: 'alice', token: 'old-tok' }));

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      });
      const freshService = TestBed.inject(AuthService);
      const freshMock = TestBed.inject(HttpTestingController);

      freshService.refreshAccessToken().subscribe();

      const req = freshMock.expectOne((r) => r.url.endsWith('/v1/auth/refresh'));
      expect(req.request.method).toBe('POST');
      expect(req.request.body).toEqual({});
      expect(req.request.withCredentials).toBe(true);
      req.flush({ token: 'new-tok' });

      expect(freshService.token()).toBe('new-tok');
      expect(JSON.parse(localStorage.getItem(USER_KEY)!)).toEqual({ username: 'alice', token: 'new-tok' });
      expect(localStorage.getItem(TOKEN_KEY)).toBeNull();

      freshMock.verify();
    });

    it('should share one in-flight refresh between concurrent callers', () => {
      localStorage.setItem(USER_KEY, JSON.stringify({ username: 'alice', token: 'old-tok' }));

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      });
      const freshService = TestBed.inject(AuthService);
      const freshMock = TestBed.inject(HttpTestingController);
      const tokens: string[] = [];

      freshService.refreshAccessToken().subscribe((r) => tokens.push(r.token));
      freshService.refreshAccessToken().subscribe((r) => tokens.push(r.token));
      freshService.refreshAccessToken().subscribe((r) => tokens.push(r.token));

      freshMock.expectOne((r) => r.url.endsWith('/v1/auth/refresh')).flush({ token: 'new-tok' });

      expect(tokens).toEqual(['new-tok', 'new-tok', 'new-tok']);
      freshMock.verify();
    });

    it('should start a new refresh once the previous one has finished', () => {
      localStorage.setItem(USER_KEY, JSON.stringify({ username: 'alice', token: 'old-tok' }));

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      });
      const freshService = TestBed.inject(AuthService);
      const freshMock = TestBed.inject(HttpTestingController);

      freshService.refreshAccessToken().subscribe();
      freshMock.expectOne((r) => r.url.endsWith('/v1/auth/refresh')).flush({ token: 'tok-1' });

      freshService.refreshAccessToken().subscribe();
      freshMock.expectOne((r) => r.url.endsWith('/v1/auth/refresh')).flush({ token: 'tok-2' });

      expect(freshService.token()).toBe('tok-2');
      freshMock.verify();
    });

    it('should share a failed refresh and allow a retry afterwards', () => {
      localStorage.setItem(USER_KEY, JSON.stringify({ username: 'alice', token: 'old-tok' }));

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [provideHttpClient(), provideHttpClientTesting(), provideRouter([])],
      });
      const freshService = TestBed.inject(AuthService);
      const freshMock = TestBed.inject(HttpTestingController);
      let errors = 0;

      freshService.refreshAccessToken().subscribe({ error: () => errors++ });
      freshService.refreshAccessToken().subscribe({ error: () => errors++ });
      freshMock
        .expectOne((r) => r.url.endsWith('/v1/auth/refresh'))
        .flush('Unauthorized', { status: 401, statusText: 'Unauthorized' });

      expect(errors).toBe(2);

      freshService.refreshAccessToken().subscribe();
      freshMock.expectOne((r) => r.url.endsWith('/v1/auth/refresh')).flush({ token: 'new-tok' });
      freshMock.verify();
    });

    it('should return an error observable without a request when not logged in', () => {
      let errorCaught = false;
      service.refreshAccessToken().subscribe({ error: () => (errorCaught = true) });
      expect(errorCaught).toBe(true);
    });
  });
});
