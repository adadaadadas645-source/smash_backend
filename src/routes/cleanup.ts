import { Router } from 'express';
import { z } from 'zod';
import { requireAdmin } from '../middleware/auth';
import { asyncRoute } from '../middleware/errorHandler';
import { limits } from '../middleware/rateLimits';
import { messageCleanupService } from '../services/messageCleanupService';
import { logBusinessEvent } from '../utils/logger';

/**
 * Old chat messages taken away (services/messageCleanupService.ts), behind the x-admin-key header.
 * The server also runs it by itself (MESSAGE_CLEANUP_EVERY_HOURS); this is for a run now or a look.
 *
 * GET  /admin/cleanup/messages                 the rule, whether it is on, its last run and what it did
 * POST /admin/cleanup/messages                 a run now  { dryRun?: true } only counts what would go
 */
export function createCleanupRouter(): Router {
  const router = Router();
  router.use(limits.admin, requireAdmin);

  router.get(
    '/messages',
    asyncRoute(async (_req, res) => res.json({ success: true, ...(await messageCleanupService.status()) })),
  );

  router.post(
    '/messages',
    asyncRoute(async (req, res) => {
      const { dryRun } = z.object({ dryRun: z.boolean().optional() }).strict().parse(req.body ?? {});
      const result = await messageCleanupService.run(!!dryRun);
      logBusinessEvent('message_cleanup_run', { dryRun: !!dryRun, dm: result.dm.deleted, team: result.team.deleted, skipped: result.skipped ?? null });
      res.json({ success: true, ...result });
    }),
  );

  return router;
}
