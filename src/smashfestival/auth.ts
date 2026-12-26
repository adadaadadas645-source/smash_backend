import { randomUUID } from 'crypto';
import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { AppError } from '../middleware/errorHandler';
import { setContextPlayer } from '../utils/context';
import { TtlCache } from '../utils/ttlCache';
import { sf } from './store';

/** Tokens of this game only: the other game's are refused here, and these there (the audience differs). */
const AUDIENCE = 'smash-festival';

export interface SfRequest extends Request {
  playerId: string;
  /** How many times the account had moved to another phone when this token was given. */
  tokenGen: number;
}

export function issueToken(playerId: string, gen: number): { token: string; expiresAt: string } {
  const expiresIn = config.jwt.ttlDays * 86400;
  const token = jwt.sign({ typ: 'player', gen }, config.jwt.secret, { algorithm: 'HS256', subject: playerId, issuer: config.jwt.issuer, audience: AUDIENCE, expiresIn, jwtid: randomUUID() });
  return { token, expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() };
}

/** Whether the player is there and not banned, and their account's count, looked up once a minute. */
const known = new TtlCache<{ state: 'ok' | 'banned' | 'none'; gen: number }>(60_000, 20_000);

/** After an account moved or was deleted: the next call looks again. */
export const forgetKnown = (playerId: string) => known.delete(playerId);

export async function requireSfPlayer(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
    if (!token) throw new AppError(401, 'missing_token');
    let id: string | undefined;
    let tokenGen = 0;
    try {
      const claims = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'], issuer: config.jwt.issuer, audience: AUDIENCE }) as jwt.JwtPayload;
      id = claims.sub;
      tokenGen = (claims.gen as number | undefined) ?? 0;
    } catch (err) {
      throw new AppError(401, (err as Error).name === 'TokenExpiredError' ? 'token_expired' : 'invalid_token');
    }
    if (!id) throw new AppError(401, 'invalid_token');
    const playerId = id;
    const { state, gen } = await known.getOrLoad(playerId, async () => {
      const snap = await sf.players().doc(playerId).get();
      return { state: !snap.exists ? 'none' : snap.get('banned') ? 'banned' : 'ok', gen: (snap.get('gen') as number | undefined) ?? 0 };
    });
    if (state === 'none') {
      known.delete(playerId);
      throw new AppError(401, 'player_not_found');
    }
    if (state === 'banned') throw new AppError(403, 'player_banned');
    // The account was opened on another phone since.
    if (gen !== tokenGen) throw new AppError(401, 'session_replaced');
    setContextPlayer(playerId);
    (req as SfRequest).tokenGen = tokenGen;
    (req as SfRequest).playerId = playerId;
    next();
  } catch (err) {
    next(err);
  }
}

/** The player a token belongs to, without asking the database: for an answer that only differs for testers. */
export function playerOfToken(req: Request): string | undefined {
  const token = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
  if (!token) return undefined;
  try {
    const claims = jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'], issuer: config.jwt.issuer, audience: AUDIENCE }) as jwt.JwtPayload;
    return claims.sub;
  } catch {
    return undefined;
  }
}
