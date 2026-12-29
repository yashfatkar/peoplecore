import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { ipKeyGenerator, rateLimit } from 'express-rate-limit';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { permissionsOf, type User } from './access.js';
import { audit } from './audit.js';
import { config } from './config.js';
import { one, pool, transaction, type Db } from './db.js';
import { AppError, route } from './http.js';

const derive = promisify(scrypt) as (p: string, salt: string, len: number) => Promise<Buffer>;
export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await derive(password, salt, 32)).toString('hex')}`;
}
async function passwordMatches(password: string, stored: string) {
  const [salt, hash] = stored.split(':');
  return timingSafeEqual(await derive(password, salt, 32), Buffer.from(hash, 'hex'));
}
const dummyHash = hashPassword(randomUUID());
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const signedOut = () => new AppError(401, 'SIGNED_OUT', 'Please sign in.');

const cookie = { httpOnly: true, sameSite: 'lax' as const, secure: config.cookieSecure, path: '/' };
const WEEK = 7 * 24 * 3600_000;

async function startSession(db: Db, res: Response, userId: string, family: string) {
  const refresh = randomBytes(32).toString('base64url');
  await db.query('INSERT INTO refresh_tokens (token_hash, user_id, family, expires_at) VALUES ($1,$2,$3,$4)', [
    sha(refresh), userId, family, new Date(Date.now() + WEEK),
  ]);
  const access = jwt.sign({ fam: family }, config.jwtSecret, { subject: userId, expiresIn: '15m' });
  return () => {
    res.cookie('pc_access', access, { ...cookie, maxAge: 15 * 60_000 });
    res.cookie('pc_refresh', refresh, { ...cookie, maxAge: WEEK });
  };
}

export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  let claims: any;
  try {
    claims = jwt.verify(req.cookies?.pc_access ?? '', config.jwtSecret, { algorithms: ['HS256'] });
  } catch {
    throw signedOut();
  }
  // Browsers do not let other websites add this header, which blocks forged requests.
  if (req.method !== 'GET' && !req.get('x-peoplecore')) throw new AppError(403, 'MISSING_HEADER', 'Send the X-PeopleCore header.');
  // Role and session are read fresh, so a removed user or a sign-out takes effect at once.
  const user = await one<User>(pool, `
    SELECT id, org_id AS "orgId", role, name, email, manager_id AS "managerId", timezone FROM employees u
    WHERE id = $1 AND status <> 'left' AND EXISTS (SELECT 1 FROM refresh_tokens t WHERE t.family = $2 AND t.revoked_at IS NULL AND t.expires_at > now())`,
    [claims.sub, claims.fam]);
  if (!user) throw signedOut();
  req.user = user;
  req.family = claims.fam;
  next();
}

export const authRoutes = Router();
const loginLimit = rateLimit({ windowMs: 15 * 60_000, limit: config.test ? 1000 : 30, standardHeaders: true, legacyHeaders: false,
  keyGenerator: (req) => `${ipKeyGenerator(req.ip ?? '')}:${String(req.body?.email ?? '').trim().toLowerCase()}`,
  handler: () => { throw new AppError(429, 'TOO_MANY_TRIES', 'Too many sign-in tries. Wait 15 minutes.'); } });
authRoutes.use('/auth/login', loginLimit);

route(authRoutes, 'post', '/auth/login', {
  summary: 'Sign in; sets the session cookies', public: true,
  body: z.object({ email: z.string().trim().toLowerCase().pipe(z.email()), password: z.string().min(1).max(200) }),
}, async (_req, body, res) => {
  const user = await one(pool, `SELECT id, password_hash FROM employees WHERE email = $1 AND status <> 'left'`, [body.email]);
  const ok = await passwordMatches(body.password, user?.password_hash ?? (await dummyHash));
  if (!user || !ok) throw new AppError(401, 'WRONG_LOGIN', 'Email or password is wrong.');
  (await startSession(pool, res, user.id, randomUUID()))();
  return { ok: true };
});

route(authRoutes, 'post', '/auth/refresh', { summary: 'Swap the refresh cookie for a new session', public: true }, async (req, _b, res) => {
  const token = String(req.cookies?.pc_refresh ?? '');
  const setCookies = await transaction(async (tx) => {
    const row = await one(tx, `SELECT *, expires_at < now() AS expired, revoked_at < now() - interval '10 seconds' AS reused
      FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE`, [sha(token)]);
    if (!row || row.expired) return null;
    if (row.reused) {
      // An old token came back: treat it as stolen and close every session in the family.
      await tx.query('UPDATE refresh_tokens SET revoked_at = now() WHERE family = $1 AND revoked_at IS NULL', [row.family]);
      return null;
    }
    const alive = await one(tx, 'SELECT 1 FROM refresh_tokens WHERE family = $1 AND revoked_at IS NULL', [row.family]);
    if (!alive) return null;
    await tx.query('UPDATE refresh_tokens SET revoked_at = coalesce(revoked_at, now()) WHERE token_hash = $1', [row.token_hash]);
    return startSession(tx, res, row.user_id, row.family);
  });
  if (!setCookies) throw signedOut();
  setCookies();
  return { ok: true };
});

export const accountRoutes = Router();
route(accountRoutes, 'post', '/auth/logout', { summary: 'Sign out and cancel the session' }, async (req, _b, res) => {
  await pool.query('UPDATE refresh_tokens SET revoked_at = now() WHERE family = $1 AND revoked_at IS NULL', [req.family]);
  res.clearCookie('pc_access', cookie);
  res.clearCookie('pc_refresh', cookie);
});
route(accountRoutes, 'get', '/me', { summary: 'The signed-in user and what they may do' }, async (req) => {
  const org = await one(pool, 'SELECT name FROM orgs WHERE id = $1', [req.user.orgId]);
  return { ...req.user, orgName: org.name, permissions: permissionsOf(req.user), aiEnabled: config.aiEnabled };
});
export const newPassword = z.string().min(10, 'Use at least 10 characters.').max(200);
route(accountRoutes, 'post', '/me/password', { summary: 'Change your own password; signs out your other devices', body: z.strictObject({ current: z.string().min(1).max(200), next: newPassword }) }, async (req, b) => {
  const me = await one(pool, 'SELECT password_hash FROM employees WHERE id = $1', [req.user.id]);
  if (!(await passwordMatches(b.current, me.password_hash))) throw new AppError(400, 'INVALID_INPUT', 'Your current password is wrong.', [{ field: 'current', message: 'This is not your current password.' }]);
  const hash = await hashPassword(b.next);
  await transaction(async (tx) => {
    await tx.query('UPDATE employees SET password_hash = $2 WHERE id = $1', [req.user.id, hash]);
    await tx.query('UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND family <> $2 AND revoked_at IS NULL', [req.user.id, req.family]);
    await audit(tx, req, 'password.changed', 'employee', req.user.id);
  });
});
