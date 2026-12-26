import { NextFunction, Request, Response, Router, urlencoded } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { safePlayerName } from '../services/profile';
import { currentContext } from '../utils/context';
import { errorInfo } from '../utils/safeLog';
import { account, deletePage, saveSchema } from './account';
import { sfAdsPlatform } from './ads';
import { sfAds } from './adsStore';
import { sfLevelBalls } from './levelBalls';
import { adsAdminRoutes } from './adsAdmin';
import { pushAdminRoutes } from './pushAdmin';
import { levelPatchRoutes } from './levelPatchAdmin';
import { economyRoutes } from './economyAdmin';
import { coinsAdminRoutes } from './coinsAdmin';
import { coinBatch, saveCoinEvents } from './coins';
import { homeEventsAdminRoutes } from './homeEventsAdmin';
import { salesAdminRoutes } from './salesAdmin';
import { homeEventsFor, sawHomeEvent } from './homeEvents';
import { saveSfPushToken } from './push';
import { pushTokenSchema } from './pushRules';
import { sfVersion } from './versionStore';
import { issueToken, requireSfPlayer, SfRequest } from './auth';
import { countryOfLocale, countryOfRequest } from './country';
import { verifySfPurchase } from './purchases';
import { verifySfIosPurchase } from './purchasesIos';
import { levelReportRoutes } from './levelReport';
import { AVATARS } from './rules';
import { service } from './service';
import { levelResultSchema, skill, dropOldResults } from './skill';
import { dropOldLogs, sfLog } from './store';

/**
 * Smash Festival's part of the server: /api/v1/smash-festival/…
 * Its own players, tokens, limits, logs and collections (store.ts); it is mounted ahead of the
 * other game's request log, so nothing of it lands in that game's data.
 *
 * POST /auth/register  { deviceSecret, name, avatar, passed, locale? } → { token, expiresAt, player }
 * POST /auth/token     { playerId, deviceSecret }                      → the same
 * POST /auth/recover   { username, password, deviceSecret }           → the same, with save: { rev, keys } | null
 *   (the account opened on this phone: the old phone's tokens stop working, 401 session_replaced)
 * POST /me/account     { username, password } → { player }              (once: 409 username_taken / account_exists)
 * GET  /me/save                               → { save: { rev, keys } | null }
 * PUT  /me/save        { rev, keys }          → { rev }                 (409 stale_save when a newer one is stored)
 * DELETE /me                                  → { deleted: true }       (the player and all that is theirs, for good)
 * GET, POST /account/delete                   the same from a web page, with the username and password (Google Play asks for one)
 * GET  /config/ads/ios|android                → the ads' ids and numbers (ads.ts); no token, it says nothing about anyone
 * GET  /config/version/ios|android            → { enabled, latest, min, url, latestCode } for the Update card (version.ts); no token
 * GET  /admin/ads, POST /admin/ads           the owner's page for the ads between levels (adsAdmin.ts): scenario, first level, how often
 * GET  /admin/push, POST /admin/push         the owner's page for pushes (pushAdmin.ts): one player, up to 100, or everyone
 * POST /me/push { token, env }               the phone's push token (iPhone APNs sandbox|production, Android fcm)
 * GET  /config/economy                       → lives, cuts, "Continue?", shop contents, deals, chests, prizes (economyAdmin.ts); no token
 * GET  /config/level-patches?label=…         → the owner's level changes, order and switch (levelPatchAdmin.ts); no token
 * GET  /config/levels                         → { mechanism, retryBonus, balls[1000] } who decides a level's balls (levelBalls.ts); no token
 * POST /me/coins      { events: [{ i, t, d, b, l, s }] } → { taken, seq } the coins' ledger (coins.ts)
 * GET  /me                                    → { player, prizes: [ { kind, period, place, scope, prize } ] }
 * PATCH /me            { name?, avatar? }     → { player }
 * POST /wins           { passed, firstTry }   → { passed, week, month, duck }
 * GET  /admin/levels?days=7  the owner's page: where players get stuck, behind ADMIN_API_KEY   (levelReport.ts)
 * POST /levels/result  { level, won, balls…, blocks…, powers… } → { plan: { factor, rate, n } }   (skill.ts)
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
    res.status(201).json({ success: true, ...issueToken(player.playerId, 0), player });
  }));
  r.post('/auth/token', limit(900_000, 120), asyncRoute(async (req, res) => {
    const b = tokenBody.parse(req.body);
    const { player, gen } = await service.signIn(b.playerId, b.deviceSecret);
    res.json({ success: true, ...issueToken(player.playerId, gen), player });
  }));
  r.post('/auth/recover', limit(900_000, 20), asyncRoute(async (req, res) => {
    const b = z.object({ username: z.string().max(64), password: z.string().max(64), deviceSecret: secret }).parse(req.body);
    const { player, gen, save } = await account.recover(b.username, b.password, b.deviceSecret);
    res.json({ success: true, ...issueToken(player.playerId, gen), player, save });
  }));

  r.get('/account/delete', (_req, res) => {
    res.type('html').send(deletePage());
  });
  r.post('/account/delete', limit(900_000, 20), urlencoded({ extended: false, limit: '4kb' }), asyncRoute(async (req, res) => {
    const text = (v: unknown) => (typeof v === 'string' ? v.slice(0, 64) : '');
    const username = text(req.body?.username);
    try {
      await account.removeWithPassword(username, text(req.body?.password));
      res.type('html').send(deletePage('done', username));
    } catch (err) {
      if (!(err instanceof AppError)) throw err;
      res.status(err.status).type('html').send(deletePage(err.code === 'account_locked' ? 'locked' : 'wrong', username));
    }
  }));

  r.get('/config/ads/:platform', asyncRoute(async (req, res) => {
    const platform = sfAdsPlatform.safeParse(req.params.platform);
    if (!platform.success) throw new AppError(404, 'not_found');
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, ...(await sfAds(platform.data)) });
  }));

  r.get('/config/version/:platform', asyncRoute(async (req, res) => {
    const platform = sfAdsPlatform.safeParse(req.params.platform);
    if (!platform.success) throw new AppError(404, 'not_found');
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, platform: platform.data, ...(await sfVersion(platform.data)) });
  }));

  r.get('/config/levels', asyncRoute(async (_req, res) => {
    res.set('Cache-Control', 'public, max-age=60');
    res.json({ success: true, ...(await sfLevelBalls()) });
  }));

  // The owner's page (levelReport.ts): where the players get stuck.
  levelReportRoutes(r, limit(900_000, 100));
  // The owner's page for the ads between levels (adsAdmin.ts).
  adsAdminRoutes(r, limit(900_000, 100));
  // The owner's page for pushes (pushAdmin.ts): one player, up to 100, or everyone.
  pushAdminRoutes(r, limit(900_000, 100));
  // The owner's changes to the levels, and the game's asks for them (levelPatchAdmin.ts).
  levelPatchRoutes(r, limit(900_000, 600));
  // The economy (economyAdmin.ts): lives, cuts, "Continue?", shop contents, deals, chests, prizes.
  economyRoutes(r, limit(900_000, 200));
  // Where the coins come from and go (coinsAdmin.ts).
  coinsAdminRoutes(r, limit(900_000, 300));
  // Deals and pages put on players' home pages when the owner chooses (homeEventsAdmin.ts).
  homeEventsAdminRoutes(r, limit(900_000, 300));
  // Every purchase so far, both games, and a test of the sale mails (salesAdmin.ts).
  salesAdminRoutes(r, limit(900_000, 100));

  r.use(requireSfPlayer, limit(60_000, 120, true));

  r.get('/me', asyncRoute<SfRequest>(async (req, res) => {
    res.json({ success: true, ...(await service.me(req.playerId, countryOfRequest(req))) });
  }));
  r.patch('/me', limit(60_000, 20, true), asyncRoute<SfRequest>(async (req, res) => {
    const b = z.object({ name: name.optional(), avatar: avatar.optional() }).parse(req.body);
    res.json({ success: true, player: await service.profile(req.playerId, b) });
  }));
  r.delete('/me', limit(3_600_000, 20, true), asyncRoute<SfRequest>(async (req, res) => {
    await account.remove(req.playerId, 'game');
    res.json({ success: true, deleted: true });
  }));
  // The coins' ledger (coins.ts): every coin in and out, in batches, each counted once.
  r.post('/me/coins', limit(60_000, 30, true), asyncRoute<SfRequest>(async (req, res) => {
    const body = coinBatch.parse(req.body);
    res.json({ success: true, ...(await saveCoinEvents(req.playerId, body.events)) });
  }));

  // The owner's home page events for this player (homeEvents.ts), and one seen.
  r.get('/me/home', asyncRoute<SfRequest>(async (req, res) => {
    const level = Math.max(1, Math.min(100_000, Number(req.query.level) || 1));
    res.set('Cache-Control', 'no-store').json({ success: true, events: await homeEventsFor(req.playerId, level) });
  }));
  r.post('/me/home/seen', limit(60_000, 30, true), asyncRoute<SfRequest>(async (req, res) => {
    await sawHomeEvent(req.playerId, z.string().min(1).max(64).parse(req.body?.id));
    res.json({ success: true });
  }));

  r.post('/me/push', limit(60_000, 10, true), asyncRoute<SfRequest>(async (req, res) => {
    const body = pushTokenSchema.parse(req.body);
    await saveSfPushToken(req.playerId, body.token, body.env);
    res.json({ success: true });
  }));

  r.post('/me/account', limit(3_600_000, 20, true), asyncRoute<SfRequest>(async (req, res) => {
    const b = z.object({ username: z.string().max(64), password: z.string().max(64) }).parse(req.body);
    res.json({ success: true, player: await account.create(req.playerId, b.username, b.password) });
  }));
  r.get('/me/save', limit(60_000, 20, true), asyncRoute<SfRequest>(async (req, res) => {
    res.json({ success: true, save: await account.save(req.playerId) });
  }));
  r.put('/me/save', limit(60_000, 20, true), asyncRoute<SfRequest>(async (req, res) => {
    res.json({ success: true, rev: await account.keep(req.playerId, req.tokenGen, saveSchema.parse(req.body)) });
  }));
  r.post('/wins', limit(60_000, 30, true), asyncRoute<SfRequest>(async (req, res) => {
    const b = z.object({ passed, firstTry: z.array(z.number().int()).max(1000).default([]) }).parse(req.body);
    res.json({ success: true, ...(await service.wins(req.playerId, b.passed, b.firstTry)) });
  }));
  r.post('/levels/result', limit(60_000, 60, true), asyncRoute<SfRequest>(async (req, res) => {
    res.json({ success: true, ...(await skill.result(req.playerId, levelResultSchema.parse(req.body))) });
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
    const b = z.object({
      productId: z.string().max(64).optional(), receipt: z.string().min(20).max(20_000),
      // What the store showed the player (from 1.12), only for the owner's sale mail.
      // Never a reason to refuse a purchase: anything odd is dropped.
      price: z.unknown().optional(), currency: z.unknown().optional(),
    }).parse(req.body);
    const price = typeof b.price === 'number' && b.price > 0 && b.price < 1_000_000 ? b.price : undefined;
    const currency = typeof b.currency === 'string' && /^[A-Z]{3}$/.test(b.currency) ? b.currency : undefined;
    res.json({ success: true, ...(await verifySfPurchase(req.playerId, { productId: b.productId, receipt: b.receipt, price, currency })) });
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
      res.status(err.status).json({ success: false, error: err.code, ...(err.details ? { details: err.details } : {}), requestId });
      return;
    }
    sfLog('error', (req as SfRequest).playerId, { path: req.path, error: errorInfo(err) as unknown as Record<string, unknown> }, 'error');
    res.status(500).json({ success: false, error: 'internal_error', requestId });
  });

  setInterval(() => void dropOldLogs().catch(() => undefined), 6 * 3_600_000).unref();
  setInterval(() => void dropOldResults().catch(() => undefined), 6 * 3_600_000).unref();
  return r;
}
