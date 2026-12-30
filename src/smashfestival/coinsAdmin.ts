import { Request, Response, Router } from 'express';
import type { RequestHandler } from 'express';
import { config } from '../config';
import { requireAdmin } from '../middleware/auth';
import { usernameKey } from '../services/accountService';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { account } from './account';
import { coinBalances, coinDays, coinPlayer } from './coins';
import { cookieOf, PAGE_CSP, passGood, wrap } from './levelReport';
import { sf } from './store';

/**
 * Where the coins come from and where they go (coins.ts).
 *   GET /admin/coins           the page (cookie of /admin/levels)
 *   GET /admin/coins?json=1    { days, balances } (or with x-admin-key)
 *   GET /admin/coins/player?q= one player's totals and last 200 events: player id, username or the name the game shows
 */
export function coinsAdminRoutes(r: Router, slow: RequestHandler): void {
  const allowed = (req: Request) => !!config.adminApiKey && (passGood(cookieOf(req), config.adminApiKey) || !!req.get('x-admin-key'));
  const viaKey = (req: Request, res: Response, next: () => void) => (req.get('x-admin-key') ? requireAdmin(req, res, next) : next());

  r.get('/admin/coins', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) { res.redirect(303, 'levels'); return; }
    res.set('Cache-Control', 'no-store');
    if (req.get('x-admin-key') || req.query.json === '1') {
      const days = Math.min(90, Math.max(1, Number(req.query.days ?? 14) || 14));
      res.json({ success: true, days: await coinDays(days), balances: await coinBalances() });
    } else res.set('Content-Security-Policy', PAGE_CSP).type('html').send(page());
  }));

  r.get('/admin/coins/player', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
    const q = String(req.query.q ?? '').trim().slice(0, 64);
    if (!q) throw new AppError(400, 'bad_request', 'q');
    let ids: string[] = [];
    if (q.startsWith('p_')) ids = [q];
    else {
      const u = await sf.usernames().doc(usernameKey(q)).get();
      if (u.exists && u.get('playerId')) ids = [u.get('playerId') as string];
      else ids = (await sf.players().where('name', '==', q).limit(5).get()).docs.map((d) => d.id);
    }
    const found = await Promise.all(ids.map(async (id) => ({ id, coins: await coinPlayer(id) })));
    res.set('Cache-Control', 'no-store').json({ success: true, players: found });
  }));

  // GET /admin/coins/player/results?q=&level= one player's recent level results (balls given/left, shots, extras), newest first
  r.get('/admin/coins/player/results', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
    const q = String(req.query.q ?? '').trim().slice(0, 64);
    const level = Math.floor(Number(req.query.level));
    if (!q) throw new AppError(400, 'bad_request', 'q');
    let id = q;
    if (!q.startsWith('p_')) {
      const u = await sf.usernames().doc(usernameKey(q)).get();
      if (!u.exists || !u.get('playerId')) throw new AppError(404, 'player_not_found');
      id = u.get('playerId') as string;
    }
    let query = sf.levelResults().where('playerId', '==', id);
    if (Number.isFinite(level) && level >= 1) query = query.where('level', '==', level);
    const snap = await query.limit(200).get();
    const rows = snap.docs.map((d) => {
      const x = d.data();
      const at = x.at?.toMillis?.() ?? 0;
      return { at, level: x.level, won: x.won, quit: x.quit ?? false, fixed: x.fixed ?? false, ballsGiven: x.ballsGiven, ballsLeft: x.ballsLeft,
        extraBalls: x.extraBalls ?? 0, shots: x.shots, blocksTotal: x.blocksTotal, blocksLeft: x.blocksLeft, powers: x.powers ?? {}, videoContinues: x.videoContinues ?? 0, appVersion: x.appVersion ?? null };
    }).sort((a, b) => b.at - a.at).slice(0, 50);
    res.set('Cache-Control', 'no-store').json({ success: true, playerId: id, results: rows });
  }));

  // POST /admin/coins/player/level { q, level }: one player's level (only when q names exactly one player)
  r.post('/admin/coins/player/level', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
    const q = String(req.body?.q ?? '').trim().slice(0, 64);
    const level = Math.floor(Number(req.body?.level));
    if (!q || !Number.isFinite(level) || level < 1 || level > 1000) throw new AppError(400, 'bad_request', 'q, level 1-1000');
    let ids: string[] = [];
    if (q.startsWith('p_')) ids = [q];
    else {
      const u = await sf.usernames().doc(usernameKey(q)).get();
      if (u.exists && u.get('playerId')) ids = [u.get('playerId') as string];
      else ids = (await sf.players().where('name', '==', q).limit(5).get()).docs.map((d) => d.id);
    }
    if (ids.length !== 1) throw new AppError(ids.length ? 409 : 404, ids.length ? 'several_players' : 'player_not_found');
    res.set('Cache-Control', 'no-store').json({ success: true, playerId: ids[0], ...(await account.setLevel(ids[0], level)) });
  }));
}

function page(): string {
  return wrap(`<h1>Altın defteri</h1>
<p>Smash Festival. Oyuncuların kazandığı ve harcadığı her altın, nereden geldiği ve nereye gittiğiyle. 1.11 ve sonrası sürümlerden gelir; telefon toplu gönderir (bölüm sonunda, oyundan çıkarken).</p>
<nav><a href="levels">Takılma raporu</a><a href="economy">Ekonomi</a><a href="level-patches">Bölümler</a><a href="ads">Reklam</a><a href="push">Bildirim</a></nav>
<div id="msg"></div>
<h2>Oyuncuların elindeki altın</h2><div id="bal" class="cards"></div><div id="buckets"></div>
<h2>Son günler</h2><label style="max-width:200px">Gün sayısı<select id="days" onchange="load()"><option>7</option><option selected>14</option><option>30</option><option>90</option></select></label>
<div id="sum"></div><h3>Gelen altın (nereden)</h3><div id="in"></div><h3>Giden altın (nereye)</h3><div id="out"></div>
<h2>Bir oyuncu</h2><form onsubmit="who();return false"><label>Kullanıcı adı, oyundaki isim ya da oyuncu id<input id="q" placeholder="Colman"></label><button>Göster</button></form><div id="who"></div>
<h2>Oyuncunun bölümünü ayarla</h2><p>Test hesabı için. Kayıtlı oyun ve geçilen bölüm sayısı değişir; telefonda görünmesi için o telefonda Ayarlar → Restore Account ile hesaba yeniden girilir. Bu haftanın, bu ayın ve süren Ördek Yarışı'nın puanları sıfırlanır (önceki dönemler ve alınmış ödüller kalır).</p>
<form onsubmit="setLv();return false"><label>Kullanıcı adı ya da oyuncu id<input id="lq" placeholder="Cristiona"></label><label>Bölüm<input id="lv" type="number" min="1" max="1000" placeholder="50"></label><button>Ayarla</button></form><div id="lvmsg"></div>
<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const N={level_win:'Bölüm kazanma',balloon:'Balon sandığı',balloon_end:'Balon (etkinlik sonu)',duck_race:'Ördek yarışı',jump_race:'Zıplama yarışı',rank_week:'Haftalık sıralama',rank_month:'Aylık sıralama',video_mystery:'Hediye video',continue:'Continue (ilk)',continue_again:'Continue (sonraki)',buy_rockets:'Roket alma',lives_refill:'Can doldurma',buy_rocket:'Roket alma',buy_wand:'Sihirli değnek alma',buy_giant:'Dev top alma',buy_unlimited:'Sınırsız güç alma',prize:'Ödül',chest:'Sandık',bonus:'Bonus',spend:'Harcama',other:'Diğer'};
const nm=k=>N[k]||(k.startsWith('purchase_')?'Satın alma: '+k.slice(9):k.startsWith('deal_')?'Kampanya: '+k.slice(5):k);
const fmt=v=>Math.round(v).toLocaleString('tr-TR');
async function get(u){const r=await fetch(u);const j=await r.json().catch(()=>({}));if(!r.ok||!j.success)throw new Error(j.message||('hata '+r.status));return j}
function table(rows,days,key){const src={};for(const d of rows)for(const [k,v] of Object.entries(d[key]||{}))src[k]=(src[k]||0)+v;const ks=Object.keys(src).sort((a,b)=>src[b]-src[a]);if(!ks.length)return '<p>Henüz yok.</p>';const tot=ks.reduce((s,k)=>s+src[k],0);
 return '<div class="wide"><table><tr><th>Kaynak</th><th>Toplam</th><th>Pay</th>'+days.map(d=>'<th>'+d.day.slice(5)+'</th>').join('')+'</tr>'+ks.map(k=>'<tr><td>'+esc(nm(k))+'</td><td>'+fmt(src[k])+'</td><td>%'+Math.round(src[k]*100/tot)+'</td>'+days.map(d=>'<td>'+(d[key]&&d[key][k]?fmt(d[key][k]):'')+'</td>').join('')+'</tr>').join('')+'</table></div>'}
async function load(){try{const j=await get('coins?json=1&days='+$('days').value);const b=j.balances;
 $('bal').innerHTML=[['Oyuncu',b.players],['Ortalama',fmt(b.average)],['Ortanca',fmt(b.median)],['En zengin %10',fmt(b.p90)+'+'],['En çok',fmt(b.max)]].map(([t,v])=>'<div><b>'+v+'</b><span>'+t+'</span></div>').join('');
 $('buckets').innerHTML='<div class="wide"><table><tr><th>Elindeki altın</th><th>Oyuncu</th></tr>'+b.buckets.map(x=>'<tr><td>'+fmt(x.from)+(x.to===null||x.to>1e12?'+':' – '+fmt(x.to-1))+'</td><td>'+x.players+'</td></tr>').join('')+'</table></div>';
 const days=[...j.days].reverse();const tin=days.reduce((s,d)=>s+Object.values(d.in||{}).reduce((a,v)=>a+v,0),0),tout=days.reduce((s,d)=>s+Object.values(d.out||{}).reduce((a,v)=>a+v,0),0);
 $('sum').innerHTML='<div class="cards"><div><b>'+fmt(tin)+'</b><span>Gelen</span></div><div><b>'+fmt(tout)+'</b><span>Giden</span></div><div><b>'+fmt(tin-tout)+'</b><span>Fark (birikim)</span></div><div><b>'+(tin?'%'+Math.round(tout*100/tin):'–')+'</b><span>Harcanan / gelen</span></div></div>';
 $('in').innerHTML=table(days,days,'in');$('out').innerHTML=table(days,days,'out')}catch(e){$('msg').innerHTML='<p class="err">'+esc(e.message)+'</p>'}}
async function who(){try{const j=await get('coins/player?q='+encodeURIComponent($('q').value));if(!j.players.length){$('who').innerHTML='<p>Bulunamadı.</p>';return}
 $('who').innerHTML=j.players.map(p=>{const c=p.coins;if(!c)return '<p>'+esc(p.id)+': henüz kayıt yok (1.11 öncesi sürüm olabilir).</p>';
  const list=(o)=>Object.entries(o||{}).sort((a,b)=>b[1]-a[1]).map(([k,v])=>esc(nm(k))+': '+fmt(v)).join('<br>')||'–';
  return '<h3>'+esc(p.id)+'</h3><div class="cards"><div><b>'+fmt(c.balance)+'</b><span>Elindeki</span></div><div><b>'+c.level+'</b><span>Bölüm</span></div><div><b>'+new Date(c.lastAt).toLocaleString('tr-TR')+'</b><span>Son kayıt</span></div></div><div class="wide"><table><tr><th>Toplam gelen</th><th>Toplam giden</th></tr><tr><td style="white-space:normal;text-align:left">'+list(c.in)+'</td><td style="white-space:normal;text-align:left">'+list(c.out)+'</td></tr></table></div>'+
  '<details><summary>Son '+(c.events||[]).length+' hareket</summary><div class="wide"><table><tr><th>Zaman</th><th>Ne</th><th>Altın</th><th>Kalan</th><th>Bölüm</th></tr>'+[...(c.events||[])].reverse().map(e=>'<tr><td>'+new Date(e.t*1000).toLocaleString('tr-TR')+'</td><td>'+esc(nm(e.s))+'</td><td>'+(e.d>0?'+':'')+fmt(e.d)+'</td><td>'+fmt(e.b)+'</td><td>'+e.l+'</td></tr>').join('')+'</table></div></details>'}).join('')}catch(e){$('who').innerHTML='<p class="err">'+esc(e.message)+'</p>'}}
async function setLv(){try{const r=await fetch('coins/player/level',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({q:$('lq').value,level:Number($('lv').value)})});const j=await r.json().catch(()=>({}));if(!r.ok||!j.success)throw new Error(j.message||j.error||('hata '+r.status));
 $('lvmsg').innerHTML='<p>'+esc(j.playerId)+': bölüm '+j.was+' → '+j.level+'. Telefonda Restore Account ile hesaba yeniden gir.</p>'}catch(e){$('lvmsg').innerHTML='<p class="err">'+esc(e.message)+'</p>'}}
load();
</script>`);
}
