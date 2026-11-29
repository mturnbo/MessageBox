import { CustomError } from './customError.js';
import { DatabaseError } from './databaseError.js';
import { IsApiError } from '#utils/ApiErrors.js';
import logger from '#config/logger.js';

export const handleDatabaseError = (error, operation) => {
    logger.error(error, `Database error during ${operation}`);

    const errorMap = {
        'ECONNREFUSED': {
            message: 'Unable to connect to database. Please check if MySQL server is running.',
            userMessage: 'Database connection error. Please try again later.'
        },
        'ER_ACCESS_DENIED_ERROR': {
            message: 'Database access denied. Check credentials.',
            userMessage: 'Database configuration error. Please contact support.'
        },
        'ER_BAD_DB_ERROR': {
            message: 'Database does not exist.',
            userMessage: 'Database configuration error. Please contact support.'
        },
        'ETIMEDOUT': {
            message: 'Database connection timeout.',
            userMessage: 'Database is taking too long to respond. Please try again.'
        },
        'PROTOCOL_CONNECTION_LOST': {
            message: 'Database connection was lost.',
            userMessage: 'Lost connection to database. Please try again.'
        },
        'ER_DUP_ENTRY': {
            message: 'Duplicate entry detected.',
            userMessage: 'This record already exists.'
        }
    };

    const errorInfo = errorMap[error.code] || {
        message: error.message,
        userMessage: 'An unexpected database error occurred.'
    };

    throw new DatabaseError(errorInfo.userMessage, error);
};

// http-errors convention (used by body-parser for e.g. malformed JSON): expose marks a message safe for clients
const isExposedClientError = (error) => (
    error.expose === true && error.status >= 400 && error.status < 500
);

export const handleError = (error, req, res, next) => {
    if (error instanceof CustomError || IsApiError(error)) {
        return res.status(error.statusCode).json({ error: { message: error.message } });
    }
    if (isExposedClientError(error)) {
        return res.status(error.status).json({ error: { message: error.message } });
    }
    // Unexpected errors can carry SQL or stack details, so log them and send a generic message
    (req.log ?? logger).error({ err: error }, 'Unhandled error');
    return res.status(500).json({ error: { message: 'Internal Server Error' } });
};
