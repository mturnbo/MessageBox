import { TestBed } from '@angular/core/testing';
import { provideHttpClient, withInterceptors, HttpClient, HttpHeaders } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { REQUEST_ID_HEADER, requestIdInterceptor } from './request-id.interceptor';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

describe('requestIdInterceptor', () => {
  let httpMock: HttpTestingController;
  let httpClient: HttpClient;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([requestIdInterceptor])),
        provideHttpClientTesting(),
      ],
    });
    httpMock = TestBed.inject(HttpTestingController);
    httpClient = TestBed.inject(HttpClient);
  });

  afterEach(() => {
    httpMock.verify();
  });

  it('should add a UUID v4 X-Request-Id header', () => {
    httpClient.get('/api/test').subscribe();

    const req = httpMock.expectOne('/api/test');
    expect(req.request.headers.get(REQUEST_ID_HEADER)).toMatch(UUID_PATTERN);
    req.flush({});
  });

  it('should give each request its own id', () => {
    httpClient.get('/api/one').subscribe();
    httpClient.get('/api/two').subscribe();

    const first = httpMock.expectOne('/api/one');
    const second = httpMock.expectOne('/api/two');
    expect(first.request.headers.get(REQUEST_ID_HEADER)).not.toBe(
      second.request.headers.get(REQUEST_ID_HEADER),
    );
    first.flush({});
    second.flush({});
  });

  it('should keep an id the caller already set', () => {
    const headers = new HttpHeaders({ [REQUEST_ID_HEADER]: 'caller-id' });
    httpClient.get('/api/test', { headers }).subscribe();

    const req = httpMock.expectOne('/api/test');
    expect(req.request.headers.get(REQUEST_ID_HEADER)).toBe('caller-id');
    req.flush({});
  });
});
