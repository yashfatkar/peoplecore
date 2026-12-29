import type { NextFunction, Request, Response, Router } from 'express';
import { z } from 'zod';
import { can, type Permission, type User } from './access.js';

export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = 'Record') => new AppError(404, 'NOT_FOUND', `${what} was not found.`);
export const forbidden = () => new AppError(403, 'FORBIDDEN', 'Your role does not allow this action.');
export const conflict = (code: string, message: string, details?: unknown) => new AppError(409, code, message, details);

declare global {
  namespace Express {
    interface Request { user: User; requestId: string; family?: string }
  }
}

type Options<B extends z.ZodType> = { summary: string; permission?: Permission; body?: B; public?: boolean; status?: number };
export type Documented = Options<z.ZodType> & { method: string; path: string };
/** Every route registered below also lands here; the API documentation is built from this list. */
export const documented: Documented[] = [];

/** Registers a route with its permission check, body validation and documentation in one place. */
export function route<B extends z.ZodType = z.ZodUnknown>(
  router: Router, method: 'get' | 'post' | 'patch' | 'delete' | 'put', path: string, options: Options<B>,
  handler: (req: Request, body: z.infer<B>, res: Response) => Promise<unknown>,
) {
  documented.push({ ...options, method, path });
  router[method](path, async (req: Request, res: Response) => {
    if (options.permission && !can(req.user, options.permission)) throw forbidden();
    for (const [key, value] of Object.entries(req.params))
      if (key.toLowerCase().endsWith('id') && !z.uuid().safeParse(value).success) throw notFound();
    const body = options.body ? options.body.parse(req.body ?? {}) : undefined;
    const result = await handler(req, body as z.infer<B>, res);
    if (!res.headersSent) result === undefined ? res.status(204).end() : res.status(options.status ?? 200).json(result);
  });
}

export function paging(req: Request) {
  const q = z.object({
    page: z.coerce.number().int().min(1).max(10000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(20),
    q: z.string().trim().max(100).default(''),
  }).parse(req.query);
  return { ...q, offset: (q.page - 1) * q.pageSize, like: `%${q.q.replace(/[\\%_]/g, '\\$&')}%` };
}

export const page = (p: ReturnType<typeof paging>, data: unknown[], total: number) => ({ data, page: p.page, pageSize: p.pageSize, total });
export const text = (max = 200) => z.string().trim().min(1, 'This cannot be empty.').max(max);
export const isoDate = z.iso.date('Choose a date.');

export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction) {
  let e: AppError;
  if (err instanceof AppError) e = err;
  else if (err instanceof z.ZodError)
    e = new AppError(400, 'INVALID_INPUT', 'Some fields need fixing.', err.issues.map((i) => ({ field: i.path.join('.'), message: i.message })));
  else if (err?.type === 'entity.too.large') e = new AppError(413, 'TOO_LARGE', 'The request is too large (limit 2 MB).');
  else if (err?.type === 'entity.parse.failed') e = new AppError(400, 'INVALID_JSON', 'The request body is not valid JSON.');
  else if (err?.constraint === 'leave_overlap') e = conflict('LEAVE_OVERLAP', 'You already have leave on one of these days.');
  else if (err?.constraint === 'enough_leave') e = conflict('NOT_ENOUGH_LEAVE', 'There are not enough days left for this type of leave.');
  else if (err?.constraint === 'one_open_correction') e = conflict('ALREADY_ASKED', 'A correction for this day is already waiting.');
  else if (err?.code === '23505') e = conflict('DUPLICATE', 'A record with the same details already exists.');
  else if (err?.code === '23503') e = new AppError(400, 'INVALID_LINK', 'A linked record does not exist.');
  else {
    console.error(JSON.stringify({ level: 'error', requestId: req.requestId, path: req.path, error: err?.message, stack: err?.stack }));
    e = new AppError(500, 'INTERNAL', 'Something went wrong on our side. Quote the request ID when reporting it.');
  }
  res.status(e.status).json({ error: { code: e.code, message: e.message, details: e.details, requestId: req.requestId } });
}
