import type { Request } from 'express';
import type { Db } from './db.js';

export function audit(db: Db, req: Pick<Request, 'user' | 'requestId'>, action: string, type?: string, id?: string, detail: unknown = {}) {
  return db.query(
    'INSERT INTO audit_log (org_id, user_id, action, record_type, record_id, detail, request_id) VALUES ($1,$2,$3,$4,$5,$6,$7)',
    [req.user.orgId, req.user.id || null, action, type ?? null, id ?? null, JSON.stringify(detail), req.requestId],
  );
}
