import { NextFunction, Request, Response, Router } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { safePlayerName } from '../services/profile';
import { currentContext } from '../utils/context';
import { errorInfo } from '../utils/safeLog';
import { issueToken, requireSfPlayer, SfRequest } from './auth';
import { countryOfLocale, countryOfRequest } from './country';
import { verifySfPurchase } from './purchases';
import { verifySfIosPurchase } from './purchasesIos';
import { AVATARS } from './rules';
import { service } from './service';
import { dropOldLogs, sfLog } from './store';

/**
 * Smash Festival's part of the server: /api/v1/smash-festival/…
 * Its own players, tokens, limits, logs and collections (store.ts); it is mounted ahead of the
 * other game's request log, so nothing of it lands in that game's data.
 *
 * POST /auth/register  { deviceSecret, name, avatar, passed, locale? } → { token, expiresAt, player }
 * POST /auth/token     { playerId, deviceSecret }                      → the same
 * GET  /me                                    → { player, prizes: [ { kind, period, place, scope, prize } ] }
 * PATCH /me            { name?, avatar? }     → { player }
 * POST /wins           { passed, firstTry }   → { passed, week, month, duck }
 * GET  /boards?kind=all|week|month&scope=world|country → { rows, me, country, endsInMs }
 * GET  /champions?scope=world|country         → { months: [ { month, rows } ] }
 * POST /prizes/claim   { kind, period }       → { place, prize, … }
 * GET  /duck                                  → { race, endsInMs, rows, result }
 * POST /duck/claim     { race }              → { race, place, prize }
 * POST /purchases/verify { productId?, receipt } → { status, grant, productId, tokenHash, contents, … }       (Google Play)
 * POST /purchases/ios/verify { productId?, transactionId } → the same                                        (App Store)
 */
const limit = (windowMs: number, max: number, perPlayer = false) =>
  rateLimit({
    windowMs,
    limit: max,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    keyGenerator: (req) => (perPlayer ? (req as SfRequest).playerId : '') || `ip:${req.ip}`,
    handler: (_req, _res, next) => next(new AppError(429, 'rate_limited')),
  });

const secret = z.string().regex(/^[a-f0-9]{64}$/);
const name = z.string().max(64).transform((v) => safePlayerName(v));
const avatar = z.enum(AVATARS);
const passed = z.number().int().min(0).max(100_000);
const kind = z.enum(['week', 'month']);
const scope = z.enum(['world', 'country']);

const registerBody = z.object({ deviceSecret: secret, name, avatar: avatar.catch('seagull'), passed, locale: z.string().max(12).optional().catch(undefined) });
const tokenBody = z.object({ playerId: z.string().regex(/^p_[A-Za-z0-9_-]{10,40}$/), deviceSecret: secret });

export function createSmashFestivalRouter(): Router {
  const r = Router();
  r.use(limit(60_000, 600));

  r.post('/auth/register', limit(3_600_000, 60), asyncRoute(async (req, res) => {
    const b = registerBody.parse(req.body);
    const player = await service.register({ ...b, ipCountry: countryOfRequest(req), phoneCountry: countryOfLocale(b.locale) });
    res.status(201).json({ success: true, ...issueToken(player.playerId), player });
  }));
  r.post('/auth/token', limit(900_000, 120), asyncRoute(async (req, res) => {
    const b = tokenBody.parse(req.body);
    const player = await service.signIn(b.playerId, b.deviceSecret);
    res.json({ success: true, ...issueToken(player.playerId), player });
  }));

  r.use(requireSfPlayer, limit(60_000, 120, true));

  r.get('/me', asyncRoute<SfRequest>(async (req, res) => {
    res.json({ success: true, ...(await service.me(req.playerId, countryOfRequest(req))) });
  }));
  r.patch('/me', limit(60_000, 20, true), asyncRoute<SfRequest>(async (req, res) => {
    const b = z.object({ name: name.optional(), avatar: avatar.optional() }).parse(req.body);
    res.json({ success: true, player: await service.profile(req.playerId, b) });
  }));
  r.post('/wins', limit(60_000, 30, true), asyncRoute<SfRequest>(async (req, res) => {
    const b = z.object({ passed, firstTry: z.array(z.number().int()).max(1000).default([]) }).parse(req.body);
    res.json({ success: true, ...(await service.wins(req.playerId, b.passed, b.firstTry)) });
  }));
  r.get('/boards', asyncRoute<SfRequest>(async (req, res) => {
    const q = z.object({ kind: z.enum(['all', 'week', 'month']), scope }).parse(req.query);
    res.json({ success: true, ...(await service.board(req.playerId, q.kind, q.scope)) });
  }));
  r.get('/champions', asyncRoute<SfRequest>(async (req, res) => {
    res.json({ success: true, ...(await service.champions(req.playerId, scope.parse(req.query.scope))) });
  }));
  r.post('/prizes/claim', asyncRoute<SfRequest>(async (req, res) => {
    res.json({ success: true, ...(await service.claim(req.playerId, kind.parse(req.body?.kind), z.string().max(12).parse(req.body?.period))) });
  }));
  r.get('/duck', asyncRoute<SfRequest>(async (req, res) => {
    res.json({ success: true, ...(await service.duck(req.playerId)) });
  }));
  r.post('/duck/claim', asyncRoute<SfRequest>(async (req, res) => {
    res.json({ success: true, ...(await service.claimDuck(req.playerId, z.string().max(12).parse(req.body?.race))) });
  }));

  r.post('/purchases/verify', limit(60_000, 30, true), asyncRoute<SfRequest>(async (req, res) => {
    const b = z.object({ productId: z.string().max(64).optional(), receipt: z.string().min(20).max(20_000) }).parse(req.body);
    res.json({ success: true, ...(await verifySfPurchase(req.playerId, b)) });
  }));

  r.post('/purchases/ios/verify', limit(60_000, 30, true), asyncRoute<SfRequest>(async (req, res) => {
    const b = z.object({ productId: z.string().max(128).optional(), transactionId: z.string().regex(/^\d{1,32}$/) }).parse(req.body);
    res.json({ success: true, ...(await verifySfIosPurchase(req.playerId, b)) });
  }));

  r.use((_req, _res, next) => next(new AppError(404, 'not_found')));
  // Its own: the shared one writes to the other game's log collection.
  r.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    const requestId = currentContext()?.requestId;
    if (err instanceof z.ZodError) {
      res.status(400).json({ success: false, error: 'invalid_request', requestId });
      return;
    }
    if (err instanceof AppError) {
      if (err.status !== 401 && err.status !== 409) sfLog('refused', (req as SfRequest).playerId, { error: err.code, path: req.path }, 'warn');
      res.status(err.status).json({ success: false, error: err.code, requestId });
      return;
    }
    sfLog('error', (req as SfRequest).playerId, { path: req.path, error: errorInfo(err) as unknown as Record<string, unknown> }, 'error');
    res.status(500).json({ success: false, error: 'internal_error', requestId });
  });

  setInterval(() => void dropOldLogs().catch(() => undefined), 6 * 3_600_000).unref();
  return r;
}
