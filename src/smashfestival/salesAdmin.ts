import { Request, Response, Router } from 'express';
import type { RequestHandler } from 'express';
import { config } from '../config';
import { db } from '../firebase';
import { requireAdmin } from '../middleware/auth';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { mailOwner, mailReady } from '../services/mailer';
import { saleText } from '../services/saleMail';
import { findSfProduct } from './catalog';
import { cookieOf, PAGE_CSP, passGood, wrap } from './levelReport';
import { SF_LIST_PRICES } from './catalog';
import { sf } from './store';

/**
 * Every purchase so far, both stores (Smash Festival, or Kingdom Smash with ?game=kingdom), with the player's name.
 *   GET  /admin/sales              the page (cookie of /admin/levels); ?json=1 or x-admin-key: the list
 *   POST /admin/sales/test-mail    a test mail to the owner, to see the mail settings work
 */
interface Row { store: string; productId: string; status: string; environment: string; playerId: string; name: string; username: string; country: string; price: string; at: number; orderId: string }

async function sales(game: 'sf' | 'kingdom'): Promise<Row[]> {
  const cols = game === 'sf'
    ? [{ store: 'Android', c: sf.purchases() }, { store: 'iOS', c: sf.purchasesIos() }]
    : [{ store: 'Android', c: db.collection(config.collections.purchases) }, { store: 'iOS', c: db.collection(config.collections.purchasesIos) }];
  const players = game === 'sf' ? sf.players() : db.collection(config.collections.players);
  const rows: Row[] = [];
  for (const { store, c } of cols) {
    const snap = await c.limit(2000).get();
    for (const d of snap.docs) {
      const x = d.data();
      const apple = x.apple as { price?: number; currency?: string; storefront?: string } | undefined;
      const at = (x.purchasedAt ?? x.createdAt)?.toMillis?.() ?? 0;
      rows.push({
        store, productId: String(x.productId ?? ''), status: String(x.status ?? ''), environment: String(x.environment ?? ''),
        playerId: String(x.playerId ?? ''), name: '', username: '', country: String(apple?.storefront ?? x.google?.regionCode ?? ''),
        price: apple?.price != null ? `${apple.price / 1000} ${apple.currency ?? ''}` : game === 'sf' ? `${SF_LIST_PRICES[String(x.productId)] ?? '?'} (liste)` : '',
        at, orderId: String(x.orderId ?? x.transactionId ?? ''),
      });
    }
  }
  const ids = [...new Set(rows.map((r) => r.playerId).filter(Boolean))];
  for (let i = 0; i < ids.length; i += 100) {
    const docs = await db.getAll(...ids.slice(i, i + 100).map((id) => players.doc(id)));
    for (const p of docs) {
      for (const r of rows.filter((x) => x.playerId === p.id)) {
        r.name = String(p.get('name') ?? '');
        r.username = String(p.get('username') ?? '');
        r.country ||= String(p.get('country') ?? '');
      }
    }
  }
  return rows.sort((a, b) => b.at - a.at);
}

export function salesAdminRoutes(r: Router, slow: RequestHandler): void {
  const allowed = (req: Request) => !!config.adminApiKey && (passGood(cookieOf(req), config.adminApiKey) || !!req.get('x-admin-key'));
  const viaKey = (req: Request, res: Response, next: () => void) => (req.get('x-admin-key') ? requireAdmin(req, res, next) : next());

  r.get('/admin/sales', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) { res.redirect(303, 'levels'); return; }
    res.set('Cache-Control', 'no-store');
    const game = req.query.game === 'kingdom' ? 'kingdom' : 'sf';
    if (req.get('x-admin-key') || req.query.json === '1') res.json({ success: true, game, mailReady: mailReady(), sales: await sales(game) });
    else res.set('Content-Security-Policy', PAGE_CSP).type('html').send(page());
  }));

  /** The sales so far, one mail each (Smash Festival, or Kingdom Smash with game=kingdom); the real ones only unless all=1. */
  r.post('/admin/sales/resend', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
    const game = req.query.game === 'kingdom' ? 'kingdom' : 'sf';
    const all = (await sales(game)).filter((x) => req.query.all === '1' || (x.status === 'granted' && !/sandbox|test|xcode/i.test(x.environment)));
    const list = all.slice(0, 50).reverse();
    let sent = 0;
    for (const x of list) {
      const m = saleText({
        game: game === 'sf' ? 'Smash Festival' : 'Kingdom Smash', platform: x.store === 'iOS' ? 'iOS' : 'Android', playerId: x.playerId,
        playersCollection: '', productId: x.productId, contents: game === 'sf' ? findSfProduct(x.productId) ?? null : null,
        listPrice: x.price, country: x.country, environment: x.environment, orderId: x.orderId, at: x.at,
      }, { name: x.name, username: x.username, country: x.country });
      if (await mailOwner('(Geçmiş satış) ' + m.subject, m.html, m.text)) sent++;
    }
    res.set('Cache-Control', 'no-store').json({ success: true, sent, of: list.length });
  }));

  r.post('/admin/sales/test-mail', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
    const sent = await mailOwner('Deneme: satış bildirimi çalışıyor', '<p>Bu bir deneme mailidir. Satışlar böyle gelecek.</p>', 'Bu bir deneme mailidir.');
    res.set('Cache-Control', 'no-store').json({ success: true, sent, mailReady: mailReady(), to: config.mail.to });
  }));
}

function page(): string {
  return wrap(`<h1>Satışlar</h1>
<p>Bugüne kadarki bütün satın almalar. Her yeni satış ayrıca mail olarak gelir.</p>
<nav><a href="levels">Takılma raporu</a><a href="economy">Ekonomi</a><a href="coins">Altın defteri</a><a href="home">Ana sayfa etkinlikleri</a></nav>
<div id="msg"></div>
<form onsubmit="return false" style="max-width:520px"><label>Oyun<select id="game" onchange="load()"><option value="sf">Smash Festival</option><option value="kingdom">Kingdom Smash</option></select></label>
<label><input type="checkbox" id="real" style="width:auto" checked onchange="draw()"> Sadece gerçek satışlar (test ve reddedilenler gizli)</label>
<button type="button" onclick="testMail()">Deneme maili gönder</button></form>
<div id="cards" class="cards"></div><div id="list"></div>
<script>
const $=id=>document.getElementById(id);let S=[],M=false;
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
async function load(){try{const r=await fetch('sales?json=1&game='+$('game').value);const j=await r.json();if(!j.success)throw new Error(j.message);S=j.sales;M=j.mailReady;draw()}catch(e){$('msg').innerHTML='<p class="err">'+esc(e.message)+'</p>'}}
function draw(){const real=$('real').checked;const rows=S.filter(s=>!real||(s.status==='granted'&&!/sandbox|test|xcode/i.test(s.environment||'')));
 const by={};rows.forEach(s=>by[s.productId]=(by[s.productId]||0)+1);
 $('msg').innerHTML=M?'':'<p class="err">Mail ayarı yok: Render\\'da SMTP_USER ve SMTP_PASS (Gmail uygulama şifresi) girilince satış mailleri gelir.</p>';
 $('cards').innerHTML='<div><b>'+rows.length+'</b><span>Satış</span></div><div><b>'+rows.filter(s=>s.store==='Android').length+'</b><span>Android</span></div><div><b>'+rows.filter(s=>s.store==='iOS').length+'</b><span>iOS</span></div>'+Object.entries(by).sort((a,b)=>b[1]-a[1]).slice(0,3).map(([k,v])=>'<div><b>'+v+'</b><span>'+esc(k)+'</span></div>').join('');
 $('list').innerHTML=rows.length?'<div class="wide"><table><tr><th>Zaman</th><th>Mağaza</th><th>Ürün</th><th>Fiyat</th><th>Oyuncu</th><th>Ülke</th><th>Durum</th><th>Ortam</th></tr>'+rows.map(s=>'<tr><td>'+(s.at?new Date(s.at).toLocaleString('tr-TR'):'')+'</td><td>'+s.store+'</td><td>'+esc(s.productId)+'</td><td>'+esc(s.price)+'</td><td>'+esc(s.username||s.name||'')+' <span style="color:var(--dim)">'+esc(s.playerId)+'</span></td><td>'+esc(s.country)+'</td><td>'+esc(s.status)+'</td><td>'+esc(s.environment)+'</td></tr>').join('')+'</table></div>':'<p>Satış yok.</p>'}
async function testMail(){try{const r=await fetch('sales/test-mail',{method:'POST'});const j=await r.json();$('msg').innerHTML=j.sent?'<p><b>Deneme maili gönderildi: '+esc(j.to)+'</b></p>':'<p class="err">Gönderilemedi: '+(j.mailReady?'ayar hatalı (şifre?)':'mail ayarı yok')+'</p>'}catch(e){$('msg').innerHTML='<p class="err">'+esc(e.message)+'</p>'}}
load();
</script>`);
}
