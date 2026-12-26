import { json, Request, Response, Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { requireAdmin } from '../middleware/auth';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { DEAL_KEYS } from './economyRules';
import { findPlayers, splitList } from './findPlayers';
import { allHomeEvents, removeHomeEvent, saveHomeEvent } from './homeEvents';
import { homeEventInput, PAGES } from './homeEventsRules';
import { cookieOf, PAGE_CSP, passGood, wrap } from './levelReport';

/**
 * The owner's home page events (homeEventsRules.ts).
 *   GET    /admin/home              the page, or the list (x-admin-key or ?json=1)
 *   POST   /admin/home              { id?, kind, deal|page, hours, start, end, to, players (ids, usernames or names), … }
 *   DELETE /admin/home/:id
 */
export function homeEventsAdminRoutes(r: Router, slow: RequestHandler): void {
  const allowed = (req: Request) => !!config.adminApiKey && (passGood(cookieOf(req), config.adminApiKey) || !!req.get('x-admin-key'));
  const viaKey = (req: Request, res: Response, next: () => void) => (req.get('x-admin-key') ? requireAdmin(req, res, next) : next());
  const guard = (req: Request) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
  };

  r.get('/admin/home', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) { res.redirect(303, 'levels'); return; }
    res.set('Cache-Control', 'no-store');
    if (req.get('x-admin-key') || req.query.json === '1') res.json({ success: true, events: await allHomeEvents(), deals: DEAL_KEYS, pages: PAGES });
    else res.set('Content-Security-Policy', PAGE_CSP).type('html').send(page());
  }));

  r.post('/admin/home', slow, viaKey, json({ limit: '128kb' }), asyncRoute(async (req, res) => {
    guard(req);
    const body = { ...(req.body as Record<string, unknown>) };
    const id = typeof body.id === 'string' && body.id ? body.id.slice(0, 64) : null;
    let notFound: string[] = [];
    if (body.to === 'players') {
      const found = await findPlayers(splitList(body.players));
      notFound = found.notFound;
      body.players = found.ids;
      if (!found.ids.length) throw new AppError(400, 'bad_request', 'oyuncu bulunamadı: ' + notFound.join(', '));
    } else body.players = [];
    const e = homeEventInput.safeParse(body);
    if (!e.success) throw new AppError(400, 'bad_request', e.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const saved = await saveHomeEvent(id, e.data);
    res.set('Cache-Control', 'no-store').json({ success: true, id: saved, notFound, events: await allHomeEvents() });
  }));

  r.delete('/admin/home/:id', slow, viaKey, asyncRoute(async (req, res) => {
    guard(req);
    await removeHomeEvent(z.string().min(1).max(64).parse(req.params.id));
    res.set('Cache-Control', 'no-store').json({ success: true, events: await allHomeEvents() });
  }));
}

function page(): string {
  return wrap(`<h1>Ana sayfa etkinlikleri</h1>
<p>Smash Festival. İstediğin zaman, istediğin oyunculara (ya da herkese) ana sayfada bir kampanya kartı ya da bir sayfa açtırırsın. Oyuncu her birini bir kez, sakin bir anda görür (altın uçarken, balon çıkarken değil). 1.11 ve sonrası sürümlerde.</p>
<nav><a href="levels">Takılma raporu</a><a href="economy">Ekonomi</a><a href="coins">Altın defteri</a><a href="level-patches">Bölümler</a><a href="ads">Reklam</a><a href="push">Bildirim</a></nav>
<div id="msg"></div>
<h2>Yeni etkinlik</h2>
<form onsubmit="return false" style="max-width:520px"><input type="hidden" id="eid">
<label>Ne gösterilsin<select id="kind" onchange="show()"><option value="deal">Kampanya kartı (Welcome Deal gibi)</option><option value="page">Bir sayfa</option></select></label>
<div data-k="deal"><label>Kampanya<select id="deal"></select></label><label>Kaç saat sürsün<input id="hours" value="24" inputmode="numeric"></label></div>
<div data-k="page"><label>Sayfa<select id="page"></select></label></div>
<label>Başlangıç<input id="start" type="datetime-local"></label>
<label>Bitiş<input id="end" type="datetime-local"></label>
<label>Kime<select id="to" onchange="show()"><option value="all">Herkese</option><option value="players">Seçtiğim oyunculara</option></select></label>
<div data-t="players"><label>Oyuncular: kullanıcı adı, oyundaki isim ya da id (virgülle ya da alt alta)<textarea id="players" rows="3" style="width:100%;padding:10px;border-radius:9px;font-size:15px"></textarea></label></div>
<label>Bu bölümden<input id="fromLevel" value="1" inputmode="numeric"></label>
<label>Bu bölüme kadar<input id="toLevel" value="100000" inputmode="numeric"></label>
<label>Satın alanlar<select id="buyers"><option value="any">Hepsi</option><option value="yes">Sadece satın almış olanlar</option><option value="no">Sadece hiç almamış olanlar</option></select></label>
<label>Not<input id="note" maxlength="300"></label>
<button type="button" onclick="save()">Kaydet</button><button type="button" onclick="clearForm()" style="background:var(--line);color:var(--ink)">Formu temizle</button></form>
<h2>Etkinlikler</h2><div id="list"></div>
<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const PN={shop:'Mağaza',rank:'Sıralama',champions:'Ayın şampiyonları',balloon:'Balon',duck:'Ördek yarışı',jump:'Zıplama yarışı',noads:'Reklamları kaldır',lives:'Canlar'};
let EV=[];
const local=ms=>{const d=new Date(ms);d.setMinutes(d.getMinutes()-d.getTimezoneOffset());return d.toISOString().slice(0,16)};
function show(){document.querySelectorAll('[data-k]').forEach(d=>d.style.display=d.dataset.k===$('kind').value?'':'none');document.querySelectorAll('[data-t]').forEach(d=>d.style.display=d.dataset.t===$('to').value?'':'none')}
async function call(p,m,b){const r=await fetch('home'+p,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined});const j=await r.json().catch(()=>({}));if(!r.ok||!j.success)throw new Error(j.message||('hata '+r.status));return j}
function say(h,bad){$('msg').innerHTML='<p class="'+(bad?'err':'')+'"><b>'+h+'</b></p>';scrollTo(0,0)}
function clearForm(){$('eid').value='';$('start').value=local(Date.now());$('end').value=local(Date.now()+3*86400000);$('players').value='';$('note').value=''}
function render(){const now=Date.now();$('list').innerHTML=EV.length?'<div class="wide"><table><tr><th>Ne</th><th>Kime</th><th>Ne zaman</th><th>Durum</th><th>Gösterilen</th><th>Not</th><th></th></tr>'+EV.map(e=>{const st=!e.active?'durduruldu':now<e.start?'bekliyor':now>=e.end?'bitti':'yayında';return '<tr><td>'+(e.kind==='deal'?'Kampanya: '+esc(e.deal)+' ('+e.hours+' sa)':'Sayfa: '+esc(PN[e.page]||e.page))+'</td><td>'+(e.to==='all'?'Herkes':e.players.length+' oyuncu')+(e.fromLevel>1||e.toLevel<100000?' · bölüm '+e.fromLevel+'-'+e.toLevel:'')+(e.buyers!=='any'?(e.buyers==='yes'?' · alanlar':' · almayanlar'):'')+'</td><td>'+new Date(e.start).toLocaleString('tr-TR')+' → '+new Date(e.end).toLocaleString('tr-TR')+'</td><td>'+st+'</td><td>'+(e.shown||0)+'</td><td style="white-space:normal">'+esc(e.note||'')+'</td><td><a href="#" onclick="edit(\\''+e.id+'\\');return false">düzenle</a> · <a href="#" onclick="toggle(\\''+e.id+'\\');return false">'+(e.active?'durdur':'aç')+'</a> · <a href="#" onclick="del(\\''+e.id+'\\');return false">sil</a></td></tr>'}).join('')+'</table></div>':'<p>Henüz etkinlik yok.</p>'}
function body(){return {id:$('eid').value||undefined,kind:$('kind').value,deal:$('kind').value==='deal'?$('deal').value:undefined,hours:+$('hours').value,page:$('kind').value==='page'?$('page').value:undefined,start:new Date($('start').value).getTime(),end:new Date($('end').value).getTime(),to:$('to').value,players:$('players').value,fromLevel:+$('fromLevel').value,toLevel:+$('toLevel').value,buyers:$('buyers').value,note:$('note').value,active:true}}
async function save(){try{const j=await call('','POST',body());EV=j.events;render();say('Kaydedildi.'+(j.notFound.length?' Bulunamayan: '+esc(j.notFound.join(', ')):''));clearForm()}catch(e){say(esc(e.message),true)}}
function edit(id){const e=EV.find(x=>x.id===id);$('eid').value=id;$('kind').value=e.kind;if(e.deal)$('deal').value=e.deal;$('hours').value=e.hours;if(e.page)$('page').value=e.page;$('start').value=local(e.start);$('end').value=local(e.end);$('to').value=e.to;$('players').value=e.players.join(', ');$('fromLevel').value=e.fromLevel;$('toLevel').value=e.toLevel;$('buyers').value=e.buyers;$('note').value=e.note||'';show();scrollTo(0,0)}
async function toggle(id){try{const e=EV.find(x=>x.id===id);const b={...e,active:!e.active};delete b.createdAt;delete b.shown;const j=await call('','POST',b);EV=j.events;render()}catch(x){say(esc(x.message),true)}}
async function del(id){if(!confirm('Silinsin mi?'))return;try{const j=await call('/'+id,'DELETE');EV=j.events;render()}catch(e){say(esc(e.message),true)}}
(async()=>{try{const j=await call('?json=1','GET');EV=j.events;$('deal').innerHTML=j.deals.map(d=>'<option>'+d+'</option>').join('');$('page').innerHTML=j.pages.map(p=>'<option value="'+p+'">'+(PN[p]||p)+'</option>').join('');clearForm();show();render()}catch(e){say(esc(e.message),true)}})();
</script>`);
}
