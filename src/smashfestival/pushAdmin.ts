import { json, Request, Response, Router, urlencoded } from 'express';
import type { RequestHandler } from 'express';
import { config } from '../config';
import { requireAdmin } from '../middleware/auth';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { cookieOf, esc, passGood, wrap } from './levelReport';
import { sendSfPush } from './push';
import { MAX_LIST, pushSendSchema, type PushReport } from './pushRules';
import { sf } from './store';

/**
 * The owner's page for pushes (push.ts): one endpoint for one player, a list of up to 100, or everyone. Opened by the
 * same key and cookie as /admin/levels; for a script the same fields as JSON with the x-admin-key header.
 *
 * GET  /admin/push   the page (how many phones can get one), or JSON with x-admin-key
 * POST /admin/push   to=all|players, players="p_… or usernames, comma or new line", title, body, dry (count only)
 */
async function phones(): Promise<{ ios: number; android: number }> {
  const [ios, android] = await Promise.all([
    sf.players().where('push.env', 'in', ['sandbox', 'production']).count().get(),
    sf.players().where('push.env', '==', 'fcm').count().get(),
  ]);
  return { ios: ios.data().count, android: android.data().count };
}

function page(count: { ios: number; android: number }, report: PushReport | null, error: string | null): string {
  const done = report
    ? `<p><b>${report.dry ? 'Deneme (gönderilmedi)' : 'Gönderildi'}:</b> ${report.withToken} telefon bulundu, ${report.sent} gitti, ${report.failed} gitmedi${report.removed ? `, ${report.removed} eski token silindi` : ''}.${report.notFound.length ? ` Bulunamayan: ${esc(report.notFound.join(', '))}` : ''}</p>`
    : '';
  return wrap(`<h1>Bildirim gönder</h1><p>Smash Festival. Oyun kapalıyken telefona gider. Şu an bildirim alabilen: <b>${count.ios}</b> iPhone, <b>${count.android}</b> Android (1.10 sürümünden itibaren dolar).</p>
${done}${error ? `<p class="err">${esc(error)}</p>` : ''}
<form method="post" action="push">
<label>Kime<select name="to"><option value="players">Seçtiğim oyuncular (en fazla ${MAX_LIST})</option><option value="all">Herkes</option></select></label>
<label>Hangi telefonlar<select name="platform"><option value="all">Hepsi (iPhone ve Android)</option><option value="android">Sadece Android</option><option value="ios">Sadece iPhone</option></select></label>
<label>Oyuncular: id (p_…) ya da kullanıcı adı, virgülle ya da alt alta<textarea name="players" rows="4" style="width:100%;padding:12px;border-radius:9px;font-size:16px"></textarea></label>
<label>Başlık<input name="title" maxlength="80" required placeholder="The Festival is waiting! 🎉"></label>
<label>Mesaj<input name="body" maxlength="240" required placeholder="New levels are ready. Smash them!"></label>
<label><input type="checkbox" name="dry" style="width:auto"> Sadece say, gönderme</label>
<button type="submit">Gönder</button></form>
<p><a href="levels">Oyuncular nerede takılıyor?</a> · <a href="ads">Reklam ayarları</a></p>`);
}

export function pushAdminRoutes(r: Router, slow: RequestHandler): void {
  const send = (res: Response, html: string, status = 200) => res.status(status).set('Cache-Control', 'no-store').type('html').send(html);
  const allowed = (req: Request) => !!config.adminApiKey && (passGood(cookieOf(req), config.adminApiKey) || !!req.get('x-admin-key'));
  const viaKey = (req: Request, res: Response, next: () => void) => (req.get('x-admin-key') ? requireAdmin(req, res, next) : next());

  r.get('/admin/push', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) { res.redirect(303, 'levels'); return; }
    const count = await phones();
    if (req.get('x-admin-key')) res.json({ success: true, phones: count });
    else send(res, page(count, null, null));
  }));

  r.post('/admin/push', slow, viaKey, urlencoded({ extended: false, limit: '16kb' }), json({ limit: '16kb' }), asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
    const api = !!req.get('x-admin-key');
    const parsed = pushSendSchema.safeParse(req.body);
    if (!parsed.success) {
      const msg = 'Eksik ya da geçersiz: ' + parsed.error.issues.map((i) => i.path.join('.') || i.message).join(', ');
      if (api) throw new AppError(400, 'bad_request', msg);
      send(res, page(await phones(), null, msg), 400);
      return;
    }
    const report = await sendSfPush(parsed.data);
    if (api) res.json({ success: true, ...report });
    else send(res, page(await phones(), report, null));
  }));
}
