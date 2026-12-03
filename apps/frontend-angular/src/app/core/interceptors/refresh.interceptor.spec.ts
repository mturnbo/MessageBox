import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors, HttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { authInterceptor } from './auth.interceptor';
import { refreshInterceptor } from './refresh.interceptor';
import { AuthService } from '../services/auth.service';

const UNAUTHORIZED = { status: 401, statusText: 'Unauthorized' };
const isRefresh = (r: { url: string }) => r.url.endsWith('/v1/auth/refresh');

describe('refreshInterceptor', () => {
  let httpMock: HttpTestingController;
  let httpClient: HttpClient;
  let authService: AuthService;

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('mb_user', JSON.stringify({ username: 'alice', token: 'old-tok' }));
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([authInterceptor, refreshInterceptor])),
        provideHttpClientTesting(),
        provideRouter([]),
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
    httpClient = TestBed.inject(HttpClient);
    authService = TestBed.inject(AuthService);
  });

  afterEach(() => {
    httpMock.verify();
    localStorage.clear();
  });

  it('should pass non-401 errors through without refreshing', () => {
    let status = 0;
    httpClient.get('/api/test').subscribe({ error: (err) => (status = err.status) });

    httpMock.expectOne('/api/test').flush('Server Error', { status: 500, statusText: 'Server Error' });

    expect(status).toBe(500);
    httpMock.expectNone(isRefresh);
  });

  it('should refresh on 401 and retry the request with the new token', () => {
    let body: unknown;
    httpClient.get('/api/test').subscribe((res) => (body = res));

    httpMock.expectOne('/api/test').flush('Unauthorized', UNAUTHORIZED);
    httpMock.expectOne(isRefresh).flush({ token: 'new-tok' });
    const retried = httpMock.expectOne('/api/test');
    expect(retried.request.headers.get('Authorization')).toBe('Bearer new-tok');
    retried.flush({ ok: true });

    expect(body).toEqual({ ok: true });
  });

  it('should send a single refresh for parallel 401s and retry every request', () => {
    const results: unknown[] = [];
    ['/api/a', '/api/b', '/api/c'].forEach((url) => httpClient.get(url).subscribe((res) => results.push(res)));

    ['/api/a', '/api/b', '/api/c'].forEach((url) => httpMock.expectOne(url).flush('Unauthorized', UNAUTHORIZED));
    httpMock.expectOne(isRefresh).flush({ token: 'new-tok' });

    ['/api/a', '/api/b', '/api/c'].forEach((url) => {
      const retried = httpMock.expectOne(url);
      expect(retried.request.headers.get('Authorization')).toBe('Bearer new-tok');
      retried.flush({ url });
    });

    expect(results).toHaveLength(3);
  });

  it('should retry with the current token without refreshing when a refresh already finished', () => {
    httpClient.get('/api/a').subscribe();
    httpClient.get('/api/b').subscribe();
    const first = httpMock.expectOne('/api/a');
    const second = httpMock.expectOne('/api/b');

    first.flush('Unauthorized', UNAUTHORIZED);
    httpMock.expectOne(isRefresh).flush({ token: 'new-tok' });
    httpMock.expectOne('/api/a').flush({});

    second.flush('Unauthorized', UNAUTHORIZED);
    httpMock.expectNone(isRefresh);
    const retried = httpMock.expectOne('/api/b');
    expect(retried.request.headers.get('Authorization')).toBe('Bearer new-tok');
    retried.flush({});
  });

  it('should log out and fail every waiting request when the shared refresh fails', () => {
    const logoutSpy = vi.spyOn(authService, 'logout');
    let errors = 0;
    ['/api/a', '/api/b'].forEach((url) => httpClient.get(url).subscribe({ error: () => errors++ }));

    ['/api/a', '/api/b'].forEach((url) => httpMock.expectOne(url).flush('Unauthorized', UNAUTHORIZED));
    httpMock.expectOne(isRefresh).flush('Unauthorized', UNAUTHORIZED);
    httpMock.expectOne((r) => r.url.endsWith('/v1/auth/logout')).flush(null, { status: 204, statusText: 'No Content' });

    expect(errors).toBe(2);
    expect(logoutSpy).toHaveBeenCalled();
    expect(authService.isLoggedIn()).toBe(false);
  });

  it('should not log out when the retried request fails after a successful refresh', () => {
    const logoutSpy = vi.spyOn(authService, 'logout');
    let status = 0;
    httpClient.get('/api/test').subscribe({ error: (err) => (status = err.status) });

    httpMock.expectOne('/api/test').flush('Unauthorized', UNAUTHORIZED);
    httpMock.expectOne(isRefresh).flush({ token: 'new-tok' });
    httpMock.expectOne('/api/test').flush('Server Error', { status: 500, statusText: 'Server Error' });

    expect(status).toBe(500);
    expect(logoutSpy).not.toHaveBeenCalled();
    expect(authService.isLoggedIn()).toBe(true);
  });

  it('should not refresh for auth endpoints', () => {
    let status = 0;
    httpClient.post('/v1/auth', {}).subscribe({ error: (err) => (status = err.status) });

    httpMock.expectOne('/v1/auth').flush('Unauthorized', UNAUTHORIZED);

    expect(status).toBe(401);
    httpMock.expectNone(isRefresh);
  });
});
