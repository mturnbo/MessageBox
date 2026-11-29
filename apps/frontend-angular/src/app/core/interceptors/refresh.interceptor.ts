import { HttpErrorResponse, HttpInterceptorFn, HttpRequest } from '@angular/common/http';
import { inject } from '@angular/core';
import { catchError, switchMap, throwError } from 'rxjs';
import { AuthService } from '../services/auth.service';

const withToken = (req: HttpRequest<unknown>, token: string) =>
  req.clone({ setHeaders: { Authorization: `Bearer ${token}` } });

export const refreshInterceptor: HttpInterceptorFn = (req, next) => {
  const authService = inject(AuthService);

  if (req.url.includes('/v1/auth')) {
    return next(req);
  }

  return next(req).pipe(
    catchError((error: HttpErrorResponse) => {
      if (error.status !== 401) {
        return throwError(() => error);
      }

      // A refresh already finished after this request was sent: retry with the new token instead of refreshing again
      const currentToken = authService.token();
      if (currentToken && req.headers.get('Authorization') !== `Bearer ${currentToken}`) {
        return next(withToken(req, currentToken));
      }

      // Only a failed refresh logs the user out; an error from the retried request goes to the caller
      return authService.refreshAccessToken().pipe(
        catchError((refreshError) => {
          authService.logout();
          return throwError(() => refreshError);
        }),
        switchMap((response) => next(withToken(req, response.token)))
      );
    })
  );
};
