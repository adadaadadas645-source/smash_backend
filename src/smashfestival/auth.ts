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
}

export function issueToken(playerId: string): { token: string; expiresAt: string } {
  const expiresIn = config.jwt.ttlDays * 86400;
  const token = jwt.sign({ typ: 'player' }, config.jwt.secret, { algorithm: 'HS256', subject: playerId, issuer: config.jwt.issuer, audience: AUDIENCE, expiresIn, jwtid: randomUUID() });
  return { token, expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString() };
}

/** Whether the player is there and not banned, looked up once a minute. */
const known = new TtlCache<'ok' | 'banned' | 'none'>(60_000, 20_000);

export async function requireSfPlayer(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const token = /^Bearer (.+)$/.exec(req.get('authorization') ?? '')?.[1];
    if (!token) throw new AppError(401, 'missing_token');
    let id: string | undefined;
    try {
      id = (jwt.verify(token, config.jwt.secret, { algorithms: ['HS256'], issuer: config.jwt.issuer, audience: AUDIENCE }) as jwt.JwtPayload).sub;
    } catch (err) {
      throw new AppError(401, (err as Error).name === 'TokenExpiredError' ? 'token_expired' : 'invalid_token');
    }
    if (!id) throw new AppError(401, 'invalid_token');
    const playerId = id;
    const state = await known.getOrLoad(playerId, async () => {
      const snap = await sf.players().doc(playerId).get();
      return !snap.exists ? 'none' : snap.get('banned') ? 'banned' : 'ok';
    });
    if (state === 'none') {
      known.delete(playerId);
      throw new AppError(401, 'player_not_found');
    }
    if (state === 'banned') throw new AppError(403, 'player_banned');
    setContextPlayer(playerId);
    (req as SfRequest).playerId = playerId;
    next();
  } catch (err) {
    next(err);
  }
}
