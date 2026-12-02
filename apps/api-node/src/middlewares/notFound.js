import { sendError } from '#utils/errorResponse.js';

export const notFound = (req, res) => sendError(res, 404, "Route doesn't exist!");
