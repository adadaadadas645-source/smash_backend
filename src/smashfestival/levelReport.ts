import { createHmac } from 'crypto';
import { Request, Response, Router, urlencoded } from 'express';
import type { RequestHandler } from 'express';
import { config } from '../config';
import { Timestamp } from '../firebase';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { safeEqual } from '../services/tokenService';
import { TtlCache } from '../utils/ttlCache';
import { ENOUGH, hardest, LevelReport, levelReport, LevelRow, mostLeft, ReportPlayer, ReportResult, share } from './levelReportRules';
import { sf, sfLog } from './store';

/**
 * The owner's page: where the players get stuck. Behind the server's ADMIN_API_KEY (off without one), typed once into a form
 * and never in an address; a signed cookie then opens the page for a month. No script on it. Only counts, no player is named.
 *
 * GET  /admin/levels?days=7   the page, or the form asking for the key
 * POST /admin/levels          key=…  (the form)
 */
const COOKIE = 'sf_levels';
const DAY = 86_400_000;
const OPEN_FOR = 30 * DAY;
const DAYS = [1, 3, 7, 30, 90];
/** So many rows are read at most; the page says so when there were more. */
const MOST = 50_000;

const sign = (until: number, key: string) => createHmac('sha256', key).update(`smash-festival-levels:${until}`).digest('hex');

export function passFor(key: string, now = Date.now()): string {
  const until = now + OPEN_FOR;
  return `${until}.${sign(until, key)}`;
}

export function passGood(pass: string | undefined, key: string, now = Date.now()): boolean {
  const m = /^(\d{13})\.([a-f0-9]{64})$/.exec(pass ?? '');
  return !!m && Number(m[1]) > now && safeEqual(m[2], sign(Number(m[1]), key));
}

export const cookieOf = (req: Request) => new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`).exec(req.get('cookie') ?? '')?.[1];

const ms = (v: unknown): number => (v instanceof Timestamp ? v.toMillis() : 0);
const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

const cache = new TtlCache<{ report: LevelReport; at: number; cut: boolean }>(5 * 60_000, 20);

async function read(days: number) {
  return cache.getOrLoad(String(days), async () => {
    const now = Date.now();
    const since = Timestamp.fromMillis(now - days * DAY);
    const [playerRows, resultRows, active] = await Promise.all([
      sf.players().where('createdAt', '>=', since).orderBy('createdAt', 'desc').limit(MOST).select('passed', 'createdAt', 'lastSeenAt', 'passedAt', 'hidden').get(),
      sf.levelResults().where('at', '>=', since).orderBy('at', 'desc').limit(MOST)
        .select('playerId', 'level', 'won', 'quit', 'tryNo', 'ballsLeft', 'extraBalls', 'videoContinues', 'coinContinues', 'seconds', 'at').get(),
      sf.players().where('lastSeenAt', '>=', Timestamp.fromMillis(now - DAY)).count().get(),
    ]);
    const results: ReportResult[] = resultRows.docs.map((d) => ({
      playerId: String(d.get('playerId')),
      level: num(d.get('level')),
      won: d.get('won') === true,
      quit: d.get('quit') === true,
      tryNo: num(d.get('tryNo')) || 1,
      ballsLeft: num(d.get('ballsLeft')),
      extraBalls: num(d.get('extraBalls')),
      continues: num(d.get('videoContinues')) + num(d.get('coinContinues')),
      seconds: num(d.get('seconds')),
      at: ms(d.get('at')),
    }));
    const lastResult = new Map<string, number>();
    for (const r of results) lastResult.set(r.playerId, Math.max(r.at, lastResult.get(r.playerId) ?? 0));
    const players: ReportPlayer[] = playerRows.docs
      .filter((d) => d.get('hidden') !== true)
      .map((d) => ({
        id: d.id,
        passed: num(d.get('passed')),
        createdAt: ms(d.get('createdAt')),
        seenAt: Math.max(ms(d.get('lastSeenAt')), ms(d.get('passedAt')), lastResult.get(d.id) ?? 0),
      }));
    return { report: levelReport(players, results, active.data().count, now), at: now, cut: playerRows.size >= MOST || resultRows.size >= MOST };
  });
}

// ---------------------------------------------------------------- the page

export const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
const pct = (v: number | null) => (v === null ? '–' : `%${Math.round(v * 100)}`);
const one = (v: number | null) => (v === null ? '–' : v.toFixed(1).replace('.', ','));
const time = (s: number | null) => (s === null ? '–' : s < 90 ? `${Math.round(s)} sn` : `${one(s / 60)} dk`);

/** For the owner's pages that run their own script (bölümler, ekonomi): helmet's policy allows no inline script. */
export const PAGE_CSP = "default-src 'self'; script-src 'self' 'unsafe-inline'; script-src-attr 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";

export const wrap = (body: string) => `<!doctype html><html lang="tr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">
<title>Smash Festival - Bölümler</title>
<style>
:root{--bg:#f4f6fb;--card:#fff;--ink:#17233f;--dim:#5c6885;--line:#dfe5f1;--blue:#1f5fd6;--red:#c62f3b;--redbg:#fdecee}
@media (prefers-color-scheme:dark){:root{--bg:#0f1628;--card:#18223a;--ink:#eaf0ff;--dim:#9fabc8;--line:#2a3654;--blue:#6d9dff;--red:#ff7b86;--redbg:#3a1d2a}}
*{box-sizing:border-box}body{margin:0;font:15px/1.45 -apple-system,Segoe UI,Roboto,sans-serif;background:var(--bg);color:var(--ink)}
main{max-width:1280px;margin:0 auto;padding:24px 16px 60px}h1{font-size:24px;margin:0 0 4px}h2{font-size:18px;margin:30px 0 4px}p{margin:4px 0 12px;color:var(--dim)}
nav{display:flex;flex-wrap:wrap;gap:8px;margin:16px 0}nav a{padding:8px 14px;border-radius:9px;border:1px solid var(--line);background:var(--card);color:var(--ink);text-decoration:none}
nav a[aria-current]{background:var(--blue);border-color:var(--blue);color:#fff;font-weight:600}
@media (prefers-color-scheme:dark){nav a[aria-current],button{color:#0f1628}}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px}.cards div{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:14px}
.cards b{display:block;font-size:26px;font-variant-numeric:tabular-nums}.cards span{color:var(--dim)}
.wide{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:12px}
table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:9px 12px;text-align:right;white-space:nowrap;border-top:1px solid var(--line)}
th{color:var(--dim);font-weight:600;font-size:13px;border-top:0}th:first-child,td:first-child{text-align:left;font-weight:600}.hot{color:var(--red);background:var(--redbg);font-weight:600}
form{max-width:400px}label{display:block;margin-top:12px;color:var(--dim);font-size:14px}input,select,button{width:100%;padding:12px;border-radius:9px;font-size:16px}input,select{border:1px solid var(--line);background:var(--card);color:var(--ink);margin-top:4px}
button{margin-top:12px;border:0;background:var(--blue);color:#fff;font-weight:600}.err{color:var(--red)}
</style></head><body><main>${body}</main></body></html>`;

const keyPage = (wrong: boolean) =>
  wrap(`<h1>Smash Festival bölümleri</h1><p>Sunucunun yönetici anahtarını yaz (Render, Environment, ADMIN_API_KEY). Bu tarayıcı 30 gün hatırlar.</p>
${wrong ? '<p class="err">Anahtar yanlış.</p>' : ''}<form method="post" action="levels"><input name="key" type="password" autocomplete="current-password" aria-label="Yönetici anahtarı" maxlength="200" required autofocus>
<button type="submit">Aç</button></form>`);

function table(rows: LevelRow[], empty: string): string {
  if (!rows.length) return `<p>${empty}</p>`;
  const cell = (text: string, hot = false) => `<td${hot ? ' class="hot"' : ''}>${text}</td>`;
  return `<div class="wide"><table><thead><tr><th>Bölüm</th><th>Gelen</th><th>Geçen</th><th>Burada bırakan</th><th>İlk denemede geçme</th><th>Deneme</th><th>Kayıp</th><th>Yarıda çıkma</th><th>Geçme denemesi</th><th>Artan top</th><th>Continue</th><th>Süre</th></tr></thead><tbody>${rows
    .map((r) => {
      const left = share(r.stopped, r.reached), first = share(r.firstWins, r.firstTries);
      return `<tr>${cell(String(r.level))}${cell(String(r.reached))}${cell(`${r.passed} (${pct(share(r.passed, r.reached))})`)}${cell(`${r.stopped} (${pct(left)})`, r.reached >= ENOUGH && left !== null && left >= 0.1)}${cell(pct(first), r.firstTries >= ENOUGH && first !== null && first < 0.5)}${cell(String(r.tries))}${cell(String(r.losses))}${cell(String(r.quits))}${cell(one(r.winTry))}${cell(one(r.spareBalls))}${cell(String(r.continues))}${cell(time(r.seconds))}</tr>`;
    })
    .join('')}</tbody></table></div>`;
}

export function levelPage(report: LevelReport, days: number, at: number, cut = false): string {
  const came = (level: number) => share(report.rows.find((r) => r.level === level)?.passed ?? 0, report.newPlayers);
  const when = new Date(at).toLocaleString('tr-TR', { timeZone: 'Europe/Istanbul', dateStyle: 'medium', timeStyle: 'short' });
  return wrap(`<h1>Oyuncular nerede takılıyor?</h1><p>Smash Festival, iOS ve Android birlikte. ${esc(when)} itibarıyla, 5 dakikada bir yenilenir.</p>
<nav>${DAYS.map((d) => `<a href="levels?days=${d}"${d === days ? ' aria-current="page"' : ''}>Son ${d === 1 ? '24 saat' : `${d} gün`}</a>`).join('')}</nav>
<div class="cards"><div><b>${report.newPlayers}</b><span>yeni oyuncu</span></div><div><b>${report.activeToday}</b><span>son 24 saatte oynayan</span></div>
<div><b>${pct(came(1))}</b><span>1. bölümü geçen</span></div><div><b>${pct(came(5))}</b><span>5. bölümü geçen</span></div><div><b>${pct(came(10))}</b><span>10. bölümü geçen</span></div>
<div><b>${report.median}</b><span>ortadaki oyuncunun geçtiği bölüm</span></div></div>
${cut ? `<p class="err">Çok kayıt var: yalnız en yeni ${MOST} tanesi sayıldı.</p>` : ''}
<h2>En çok bırakılan bölümler</h2><p>Bu bölüme gelip geçmeden 2 gündür oyunu açmayan yeni oyuncular.</p>${table(mostLeft(report), 'Henüz 2 gündür dönmeyen yeni oyuncu yok.')}
<h2>En zor bölümler</h2><p>Denemelerin en azı kazanılan bölümler (en az ${ENOUGH} oyuncu denemiş).</p>${table(hardest(report), 'Henüz yeterli kayıt yok.')}
<p><a href="ads">Bölüm arası reklam ayarları</a></p>
<h2>Bütün bölümler</h2><p>Gelen, geçen ve bırakan yalnız bu süredeki yeni oyuncuları, diğer sütunlar herkesin bölüm sonuçlarını sayar. Yarıda çıkma 1.10 sürümünden itibaren gelir.</p>${table(report.rows, 'Henüz kayıt yok.')}`);
}

// ---------------------------------------------------------------- the routes

export function levelReportRoutes(r: Router, slow: RequestHandler): void {
  const send = (res: Response, html: string, status = 200) => res.status(status).set('Cache-Control', 'no-store').type('html').send(html);

  r.get('/admin/levels', slow, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!passGood(cookieOf(req), config.adminApiKey)) {
      send(res, keyPage(false), 401);
      return;
    }
    const asked = Number(req.query.days);
    const days = DAYS.includes(asked) ? asked : 7;
    const { report, at, cut } = await read(days);
    send(res, levelPage(report, days, at, cut));
  }));

  r.post('/admin/levels', slow, urlencoded({ extended: false, limit: '4kb' }), asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    const key = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    if (!key || !safeEqual(key, config.adminApiKey)) {
      sfLog('admin_key_rejected', undefined, { ip: req.ip }, 'warn');
      send(res, keyPage(true), 401);
      return;
    }
    res.cookie(COOKIE, passFor(config.adminApiKey), { httpOnly: true, secure: config.isProduction, sameSite: 'strict', maxAge: OPEN_FOR, path: req.baseUrl + '/admin' });
    res.redirect(303, 'levels');
  }));
}
