import { Injectable, signal, computed } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { Observable, throwError, tap, finalize, shareReplay } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthUser, LoginRequest, LoginResponse } from '../../models/user.model';

const USER_KEY = 'mb_user';
// Older builds also stored each token under its own key; the access token now lives only inside USER_KEY
const LEGACY_TOKEN_KEYS = ['mb_token', 'mb_refresh_token'];

@Injectable({ providedIn: 'root' })
export class AuthService {
  private readonly _currentUser = signal<AuthUser | null>(this.loadStoredUser());
  private refreshInFlight: Observable<{ token: string }> | null = null;

  readonly currentUser = this._currentUser.asReadonly();
  readonly isLoggedIn = computed(() => !!this._currentUser());
  readonly token = computed(() => this._currentUser()?.token ?? null);

  constructor(private http: HttpClient, private router: Router) {
    LEGACY_TOKEN_KEYS.forEach((key) => localStorage.removeItem(key));
    // Older builds kept the refresh token inside USER_KEY; it now lives only in an httpOnly cookie
    const storedUser = this._currentUser();
    if (storedUser) {
      this.setUser(storedUser);
    }
  }

  login(credentials: LoginRequest): Observable<LoginResponse> {
    return this.http
      .post<LoginResponse>(`${environment.apiUrl}/v1/auth`, credentials, { withCredentials: true })
      .pipe(tap((response) => this.setUser({ username: response.username, token: response.token })));
  }

  // The API clears the refresh token cookie; local state is cleared even if that request fails.
  // Parallel requests that fail a shared refresh each call logout, but only the first sends the request.
  logout(): void {
    if (this._currentUser()) {
      this.http
        .post(`${environment.apiUrl}/v1/auth/logout`, {}, { withCredentials: true })
        .subscribe({ error: () => undefined });
    }
    this._currentUser.set(null);
    localStorage.removeItem(USER_KEY);
    LEGACY_TOKEN_KEYS.forEach((key) => localStorage.removeItem(key));
    this.router.navigate(['/']);
  }

  // Concurrent callers share one in-flight refresh, so parallel 401s send a single refresh request
  refreshAccessToken(): Observable<{ token: string }> {
    if (this.refreshInFlight) {
      return this.refreshInFlight;
    }
    if (!this._currentUser()) {
      return throwError(() => new Error('Not logged in'));
    }
    this.refreshInFlight = this.http
      .post<{ token: string }>(`${environment.apiUrl}/v1/auth/refresh`, {}, { withCredentials: true })
      .pipe(
        tap((response) => {
          const currentUser = this._currentUser();
          if (currentUser) {
            this.setUser({ ...currentUser, token: response.token });
          }
        }),
        finalize(() => (this.refreshInFlight = null)),
        shareReplay(1)
      );
    return this.refreshInFlight;
  }

  private setUser({ username, token }: AuthUser): void {
    const user: AuthUser = { username, token };
    this._currentUser.set(user);
    localStorage.setItem(USER_KEY, JSON.stringify(user));
  }

  private loadStoredUser(): AuthUser | null {
    try {
      const raw = localStorage.getItem(USER_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }
}
