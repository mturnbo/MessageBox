import { Injectable, signal, computed } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Router } from '@angular/router';
import { Observable, throwError, tap, finalize, shareReplay } from 'rxjs';
import { environment } from '../../../environments/environment';
import { AuthUser, LoginRequest, LoginResponse } from '../../models/user.model';

const USER_KEY = 'mb_user';
// Older builds also stored each token under its own key; tokens now live only inside USER_KEY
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
  }

  login(credentials: LoginRequest): Observable<LoginResponse> {
    return this.http.post<LoginResponse>(`${environment.apiUrl}/v1/auth`, credentials).pipe(
      tap((response) => {
        this.setUser({
          username: response.username,
          token: response.token,
          refreshToken: response.refreshToken,
        });
      })
    );
  }

  logout(): void {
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
    const refreshToken = this._currentUser()?.refreshToken;
    if (!refreshToken) {
      return throwError(() => new Error('No refresh token available'));
    }
    this.refreshInFlight = this.http
      .post<{ token: string }>(`${environment.apiUrl}/v1/auth/refresh`, { refreshToken })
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

  private setUser(user: AuthUser): void {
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
