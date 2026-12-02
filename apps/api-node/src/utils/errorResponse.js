// Error envelope for every API error; requestId (set by pino-http) lets a client report a failure we can find in the logs
export const errorBody = (req, message, details) => {
  const error = details ? { message, details } : { message };
  if (req?.id) {
    error.requestId = req.id;
  }
  return { error };
};

export const sendError = (res, statusCode, message, details) =>
  res.status(statusCode).json(errorBody(res.req, message, details));
