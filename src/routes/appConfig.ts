import { Router } from 'express';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { adsConfigService, adsPlatform } from '../services/adsConfigService';
import { versionConfigService } from '../services/versionConfigService';

/**
 * GET /config/ads/android   { success, platform: "android", provider: "levelplay" | "admob" }
 * GET /config/ads/ios       { success, platform: "ios", provider: "levelplay" }
 * GET /config/version/:platform  { success, platform, latest, min }  the store's version and the oldest allowed
 *                                ("" each: nobody is asked to update; services/versionConfigService.ts)
 *
 * Which ad network the game starts on that platform (services/adsConfigService.ts). Asked at
 * every launch, before the player is signed in, so it needs no token; it says nothing about anyone.
 */
export function createAppConfigRouter(): Router {
  const router = Router();

  router.get(
    '/ads/:platform',
    asyncRoute(async (req, res) => {
      const parsed = adsPlatform.safeParse(req.params.platform);
      if (!parsed.success) throw new AppError(404, 'unknown_platform');
      const provider = await adsConfigService.get(parsed.data);
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ success: true, platform: parsed.data, provider });
    }),
  );

  router.get(
    '/version/:platform',
    asyncRoute(async (req, res) => {
      const parsed = adsPlatform.safeParse(req.params.platform);
      if (!parsed.success) throw new AppError(404, 'unknown_platform');
      const v = await versionConfigService.get(parsed.data);
      res.set('Cache-Control', 'public, max-age=60');
      res.json({ success: true, platform: parsed.data, ...v });
    }),
  );

  return router;
}
