import { HttpInterceptorFn } from '@angular/common/http';

export const REQUEST_ID_HEADER = 'X-Request-Id';

// Tags each API call with a UUID that both APIs log and return in error responses as requestId
export const requestIdInterceptor: HttpInterceptorFn = (req, next) => {
  if (req.headers.has(REQUEST_ID_HEADER)) {
    return next(req);
  }
  return next(req.clone({ setHeaders: { [REQUEST_ID_HEADER]: crypto.randomUUID() } }));
};
