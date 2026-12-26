import { json, Request, Response, Router, urlencoded } from 'express';
import type { RequestHandler } from 'express';
import { config } from '../config';
import { requireAdmin } from '../middleware/auth';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { adsOf, type SfAds, type SfAdsPlatform } from './ads';
import { forgetSfAds } from './adsStore';
import { cleanForm, SCENARIO_NAMES, SCENARIOS, scheduleInput, scheduleOf } from './adsSchedule';
import { cookieOf, esc, passGood, wrap } from './levelReport';
import { sf, sfLog } from './store';

/**
 * The owner's page for the ads between levels: which scenario (adsSchedule.ts), from which level, how often. Opened by the
 * same key and cookie as /admin/levels. Also for a script: the same fields as JSON with the x-admin-key header.
 *
 * GET  /admin/ads           the page (the cookie), or JSON with x-admin-key
 * POST /admin/ads           platform=both|ios|android, scenario=…, interFromLevel=…, … (form or JSON)
 */
const PLATFORMS: SfAdsPlatform[] = ['ios', 'android'];

async function current(): Promise<Record<SfAdsPlatform, SfAds>> {
  const docs = await Promise.all(PLATFORMS.map((p) => sf.config().doc(`ads_${p}`).get()));
  return { ios: adsOf('ios', docs[0].data()), android: adsOf('android', docs[1].data()) };
}

const yes = (b: boolean) => (b ? 'evet' : 'hayır');

function page(now: Record<SfAdsPlatform, SfAds>, saved: string | null, error: string | null): string {
  const row = (label: string, f: (a: SfAds) => string) => `<tr><td>${label}</td><td>${esc(f(now.ios))}</td><td>${esc(f(now.android))}</td></tr>`;
  const options = SCENARIO_NAMES.map((n) => `<option value="${n}">${esc(SCENARIOS[n].label)}</option>`).join('');
  return wrap(`<h1>Bölüm arası reklamlar</h1><p>Smash Festival. Değişiklik oyunun bir sonraki açılışında geçer, güncelleme gerekmez. Senaryolar ve sıklık 1.10 ve sonrası sürümlerde; ilk reklamın bölümü ve dakika aralığı eski sürümlerde de geçerli.</p>
${saved ? `<p><b>Kaydedildi: ${esc(saved)}</b></p>` : ''}${error ? `<p class="err">${esc(error)}</p>` : ''}
<h2>Şu an</h2><div class="wide"><table><thead><tr><th></th><th>iOS</th><th>Android</th></tr></thead><tbody>
${row('Senaryo', (a) => a.interScenario)}${row('İlk reklam bu bölümden sonra', (a) => String(a.interFromLevel))}
${row('Kazanınca', (a) => yes(a.interOnWin))}${row('Kaybedince', (a) => yes(a.interOnLose))}${row('Bölümden çıkarken', (a) => yes(a.interOnQuit))}
${row('Her kaç fırsatta bir', (a) => String(a.interEvery))}${row('İki reklam arası en az (sn)', (a) => String(a.interFrequency))}
${row('Açılıştan sonra reklamsız (sn)', (a) => String(a.interGraceSeconds))}${row('Test: her denemede', (a) => yes(a.interOnEveryTry))}
</tbody></table></div>
<h2>Değiştir</h2><form method="post" action="ads">
<label>Hangi oyun<select name="platform"><option value="both">iOS ve Android</option><option value="ios">Yalnız iOS</option><option value="android">Yalnız Android</option></select></label>
<label>Senaryo<select name="scenario"><option value="">Senaryoyu değiştirme</option>${options}</select></label>
<label>İlk reklam bu bölümden sonra (boş: değiştirme)<input name="interFromLevel" inputmode="numeric" placeholder="20"></label>
<label>İki reklam arası en az kaç saniye (boş: senaryonunki)<input name="interFrequency" inputmode="numeric"></label>
<label>Her kaç fırsatta bir (boş: senaryonunki)<input name="interEvery" inputmode="numeric"></label>
<label>Açılıştan sonra kaç saniye reklamsız (boş: senaryonunki)<input name="interGraceSeconds" inputmode="numeric"></label>
<button type="submit">Kaydet</button></form>
<p><a href="levels">Oyuncular nerede takılıyor?</a></p>`);
}

export function adsAdminRoutes(r: Router, slow: RequestHandler): void {
  const send = (res: Response, html: string, status = 200) => res.status(status).set('Cache-Control', 'no-store').type('html').send(html);
  /** The browser with the cookie of /admin/levels, or a script with x-admin-key. */
  const allowed = (req: Request) => !!config.adminApiKey && (passGood(cookieOf(req), config.adminApiKey) || !!req.get('x-admin-key'));
  const viaKey = (req: Request, res: Response, next: () => void) => (req.get('x-admin-key') ? requireAdmin(req, res, next) : next());

  r.get('/admin/ads', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) {
      res.redirect(303, 'levels');
      return;
    }
    const now = await current();
    if (req.get('x-admin-key')) res.json({ success: true, ...now, scenarios: SCENARIOS });
    else send(res, page(now, null, null));
  }));

  r.post('/admin/ads', slow, viaKey, urlencoded({ extended: false, limit: '4kb' }), json({ limit: '4kb' }), asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
    const api = !!req.get('x-admin-key');
    const parsed = scheduleInput.safeParse(cleanForm(req.body as Record<string, unknown>));
    if (!parsed.success) {
      const msg = 'Bir değer geçersiz: ' + parsed.error.issues.map((i) => i.path.join('.')).join(', ');
      if (api) throw new AppError(400, 'bad_request', msg);
      send(res, page(await current(), null, msg), 400);
      return;
    }
    const fields = scheduleOf(parsed.data);
    if (!Object.keys(fields).length) {
      if (api) throw new AppError(400, 'bad_request', 'nothing to change');
      send(res, page(await current(), null, 'Değişecek bir şey seçilmedi.'), 400);
      return;
    }
    const targets = parsed.data.platform === 'both' ? PLATFORMS : [parsed.data.platform];
    await Promise.all(targets.map((p) => sf.config().doc(`ads_${p}`).set(fields, { merge: true })));
    forgetSfAds();
    sfLog('admin_ads_changed', undefined, { platforms: targets, ...fields });
    const what = `${targets.join(' ve ')}: ${Object.entries(fields).map(([k, v]) => `${k}=${v}`).join(', ')}`;
    if (api) res.json({ success: true, changed: fields, platforms: targets, ...(await current()) });
    else send(res, page(await current(), what, null));
  }));
}
