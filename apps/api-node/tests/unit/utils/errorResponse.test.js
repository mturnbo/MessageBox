import { describe, expect, it, jest } from '@jest/globals';
import { errorBody, sendError } from '#utils/errorResponse.js';

describe('errorBody', () => {
  it('includes the request id when the request has one', () => {
    expect(errorBody({ id: 'abc' }, 'Nope')).toEqual({ error: { message: 'Nope', requestId: 'abc' } });
  });

  it('includes details alongside the request id', () => {
    expect(errorBody({ id: 'abc' }, 'Bad', ['field x'])).toEqual({
      error: { message: 'Bad', details: ['field x'], requestId: 'abc' },
    });
  });

  it('omits requestId when there is no request or no id', () => {
    expect(errorBody(undefined, 'Nope')).toEqual({ error: { message: 'Nope' } });
    expect(errorBody({}, 'Nope')).toEqual({ error: { message: 'Nope' } });
  });
});

describe('sendError', () => {
  it('reads the request id from res.req', () => {
    const res = { req: { id: 'abc' }, status: jest.fn().mockReturnThis(), json: jest.fn().mockReturnThis() };

    sendError(res, 404, 'Message not found');

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res.json).toHaveBeenCalledWith({ error: { message: 'Message not found', requestId: 'abc' } });
  });
});
