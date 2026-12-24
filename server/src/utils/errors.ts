import { ERROR_CODES, type ApiError, type ApiErrorCode, type ApiSuccess } from '@gate-manager/shared';
import type { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { ZodError } from 'zod';

export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ApiErrorCode | string;
  public readonly details?: Record<string, unknown>;

  constructor(
    statusCode: number,
    code: ApiErrorCode | string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export function ok<T>(data: T): ApiSuccess<T> {
  return { ok: true, data };
}

export function fail(
  code: ApiErrorCode | string,
  message: string,
  details?: Record<string, unknown>,
): ApiError {
  return {
    ok: false,
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  };
}

export function parseOrThrow<T>(
  schema: { safeParse: (input: unknown) => { success: true; data: T } | { success: false; error: ZodError } },
  input: unknown,
): T {
  const result = schema.safeParse(input);
  if (!result.success) {
    throw new AppError(
      400,
      ERROR_CODES.INVALID_REQUEST,
      result.error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
      {
        issues: result.error.issues.map((i) => ({
          path: i.path.join('.'),
          message: i.message,
          code: i.code,
        })),
      },
    );
  }
  return result.data;
}

export function fastifyErrorHandler(
  error: FastifyError | AppError | ZodError | Error,
  _request: FastifyRequest,
  reply: FastifyReply,
): void {
  if (error instanceof AppError) {
    void reply.status(error.statusCode).send(fail(error.code, error.message, error.details));
    return;
  }

  if (error instanceof ZodError) {
    void reply.status(400).send(
      fail(
        ERROR_CODES.INVALID_REQUEST,
        error.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; '),
        {
          issues: error.issues,
        },
      ),
    );
    return;
  }

  const fastifyErr = error as FastifyError;
  if (fastifyErr.code === 'FST_REQ_FILE_TOO_LARGE') {
    void reply
      .status(400)
      .send(fail(ERROR_CODES.INVALID_REQUEST, 'Uploaded file exceeds the 2 MB size limit.'));
    return;
  }

  if (typeof fastifyErr.statusCode === 'number' && fastifyErr.statusCode >= 400 && fastifyErr.statusCode < 500) {
    const code =
      fastifyErr.statusCode === 404
        ? ERROR_CODES.NOT_FOUND
        : fastifyErr.statusCode === 401
          ? ERROR_CODES.UNAUTHORIZED
          : ERROR_CODES.INVALID_REQUEST;
    void reply.status(fastifyErr.statusCode).send(fail(code, fastifyErr.message || 'Invalid request'));
    return;
  }

  void reply
    .status(500)
    .send(fail(ERROR_CODES.INTERNAL_ERROR, error.message || 'Internal server error'));
}
