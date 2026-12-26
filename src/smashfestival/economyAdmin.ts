import { json, Request, Response, Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { requireAdmin } from '../middleware/auth';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { economyHistory, economyRollback, setEconomy, sfEconomy, sfEconomyInput } from './economy';
import { ECONOMY_DEFAULT, economyInput, POWERS } from './economyRules';
import { playerOfToken } from './auth';
import { economyFor, playerEconomyView, setPlayerEconomy } from './personal';
import { findPlayers, splitList } from './findPlayers';
import { cookieOf, PAGE_CSP, passGood, wrap } from './levelReport';

/**
 * The economy from outside the game (economyRules.ts).
 *   GET  /config/economy            the whole of it, for the game (no key)
 *   GET  /admin/economy             the page (cookie of /admin/levels), or { economy, input, defaults, history } with x-admin-key
 *   POST /admin/economy             { input, note } the owner's values become these (left out: the game's own)
 *   POST /admin/economy/rollback    { id } back to what it was before that change
 */
export function economyRoutes(r: Router, slow: RequestHandler): void {
  r.get('/config/economy', asyncRoute(async (req, res) => {
    res.set('Cache-Control', 'no-store');
    // With the player's token: their own shop (personal.ts); without: everyone's.
    res.json({ success: true, ...(await economyFor(playerOfToken(req))) });
  }));

  const allowed = (req: Request) => !!config.adminApiKey && (passGood(cookieOf(req), config.adminApiKey) || !!req.get('x-admin-key'));
  const viaKey = (req: Request, res: Response, next: () => void) => (req.get('x-admin-key') ? requireAdmin(req, res, next) : next());
  const guard = (req: Request) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
  };
  const state = async () => ({ economy: await sfEconomy(), input: await sfEconomyInput(), defaults: ECONOMY_DEFAULT, history: await economyHistory() });

  r.get('/admin/economy', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) { res.redirect(303, 'levels'); return; }
    res.set('Cache-Control', 'no-store');
    if (req.get('x-admin-key') || req.query.json === '1') res.json({ success: true, ...(await state()) });
    else res.set('Content-Security-Policy', PAGE_CSP).type('html').send(page());
  }));

  r.post('/admin/economy', slow, viaKey, json({ limit: '64kb' }), asyncRoute(async (req, res) => {
    guard(req);
    const b = z.object({ input: economyInput, note: z.string().trim().max(300).default('') }).safeParse(req.body);
    if (!b.success) throw new AppError(400, 'bad_request', b.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    await setEconomy(b.data.input, b.data.note);
    res.set('Cache-Control', 'no-store').json({ success: true, ...(await state()) });
  }));

  /** One player's (or a list's) own values, favourite, and what they get now. */
  r.get('/admin/economy/player', slow, viaKey, asyncRoute(async (req, res) => {
    guard(req);
    const { ids, notFound } = await findPlayers(splitList(String(req.query.q ?? '')));
    const players = await Promise.all(ids.slice(0, 5).map((id) => playerEconomyView(id)));
    res.set('Cache-Control', 'no-store').json({ success: true, players, notFound });
  }));

  r.post('/admin/economy/player', slow, viaKey, json({ limit: '64kb' }), asyncRoute(async (req, res) => {
    guard(req);
    const b = z.object({
      players: z.union([z.string().max(10_000), z.array(z.string().max(64)).max(500)]),
      input: economyInput.default({}),
      favorite: z.enum(POWERS).or(z.literal('')).optional(),
      note: z.string().trim().max(300).default(''),
    }).safeParse(req.body);
    if (!b.success) throw new AppError(400, 'bad_request', b.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    const { ids, notFound } = await findPlayers(splitList(b.data.players));
    if (!ids.length) throw new AppError(404, 'not_found', 'oyuncu bulunamadı: ' + notFound.join(', '));
    await setPlayerEconomy(ids, b.data.input, b.data.favorite, b.data.note);
    res.set('Cache-Control', 'no-store').json({ success: true, players: ids.length, notFound });
  }));

  r.post('/admin/economy/rollback', slow, viaKey, json({ limit: '4kb' }), asyncRoute(async (req, res) => {
    guard(req);
    const id = z.object({ id: z.string().min(1).max(64) }).safeParse(req.body);
    if (!id.success) throw new AppError(400, 'bad_request', 'id');
    try { await economyRollback(id.data.id); } catch { throw new AppError(404, 'not_found', 'geçmişte böyle bir kayıt yok'); }
    res.set('Cache-Control', 'no-store').json({ success: true, ...(await state()) });
  }));
}

function page(): string {
  return wrap(`<h1>Oyun ekonomisi</h1>
<p>Smash Festival. Boş bırakılan ya da oyundakiyle aynı olan her değer oyundaki gibi kalır. Değişiklik telefona açılışta ve oyuna dönünce gider; 1.11 ve sonrası sürümlerde. Sıralama ve ördek yarışı ödülleri sunucudan verildiği için eski sürümlerde de geçer.</p>
<nav><a href="levels">Takılma raporu</a><a href="level-patches">Bölümler</a><a href="ads">Reklam</a><a href="push">Bildirim</a></nav>
<div id="msg"></div><div id="form">Yükleniyor…</div>
<h2>Tek oyuncuya özel</h2><p>Bir oyuncunun (ya da listenin) paket içeriğini, en sevdiği gücü ve Continue'da önce gelecek teklifi ayrıca ayarla. Fiyat değişmez. Burada yazdıkların herkes için kuralın önüne geçer.</p>
<form onsubmit="return false"><label>Oyuncu(lar): kullanıcı adı, oyundaki isim ya da id<input id="pq" placeholder="Colman"></label><button type="button" onclick="pLoad()">Göster</button></form><div id="pview"></div>
<h2>Geçmiş</h2><div id="hist"></div>
<style>.grid input{width:90px;padding:6px;margin:0;font-size:14px}.grid td,.grid th{padding:4px 6px}.mod{outline:2px solid var(--blue)}fieldset{border:1px solid var(--line);border-radius:12px;margin:16px 0;padding:8px 14px;background:var(--card)}legend{font-weight:600}</style>
<script>
const $=id=>document.getElementById(id);let D,E,I;
var BL=[['minFactor','Çarpan en az (oyuncunun topu dosyanın en az bu katı)'],['maxFactor','Çarpan en fazla'],['targetSpare','"Tam kıvamında" kazanma: elde kalan top payı (0,08 = %8)'],['learnWin','Kazanınca ne kadar hızlı öğrensin (0-1)'],['learnLose','Kaybedince ne kadar hızlı öğrensin (0-1)'],['loseExtra','Kaybedince kalan parça payına eklenen'],['aimLearn','Kayıptan öğrenmek için en az isabet (0,6 = %60)'],['powerBalls','Kullanılan bir güç kaç top sayılsın'],['minBalls','Hiçbir bölümde bundan az top yok'],['firstFloor','İlk 10 bölüm: ölçü en fazla bu kata indirsin (0,85 = %15 az)'],['firstLostBalls','İlk 10 bölüm iki kez kaybedilince + top'],['giftLevels','İlk kaç bölüme hediye top'],['giftBalls','Hediye top sayısı'],['earlyLevels','Bu bölüme kadar dosyadaki top en fazla ...'],['earlyBalls','... bu kadar sayılsın'],['lost2Factor','İki kez kaybedilen bölümde çarpan en az'],['lost3Factor','Üç kez kaybedilen bölümde çarpan en az'],['powerCutPer','Elde tutulan her güç için kesinti'],['powerCutFree','İlk kaç güç kesintisiz'],['coinCutBase','Altın kesintisi (devam fiyatını geçince)'],['coinCutPer1000','Her 1000 altın için ek kesinti'],['bonusFrom','Tekrar denemede ek top: en az kaç parça kalmışsa'],['bonusPer','... kaç parçaya 1 top'],['bonusMax','... en fazla kaç top'],['aimFull','Ek topun tamamı için isabet en az'],['aimHalf','Ek topun yarısı için isabet en az']];
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const NAMES={pack_starter:'Starter Pack',pack_power:'Power Pack',pack_small:'Small Bundle',pack_medium:'Medium Bundle',pack_large:'Large Bundle',coins_1000:'1000 altın',coins_5000:'5000 altın',coins_10000:'10000 altın',coins_25000:'25000 altın',coins_50000:'50000 altın',coins_100000:'100000 altın',pack_comeback:'Comeback Offer (Continue)',offer_coins:'Coin Offer (Continue)',offer_wand:'Magic Offer (Continue)',offer_giant:'Giant Offer (Continue)',offer_unlimited:'Unlimited Offer (Continue)',offer_power:'Power Pack (Continue)'};
const F=['coins','lifeMinutes','balls','rocket','wand','giant','unlimited'],FH=['Altın','Sınırsız can (dk)','Top','Roket','Değnek','Dev top','Sınırsız güç'];
const inp=(id,v,d,step)=>'<input id="'+id+'" value="'+v+'" data-d="'+d+'" '+(step?'step="'+step+'"':'')+' inputmode="decimal" oninput="this.classList.toggle(\\'mod\\',this.value!=this.dataset.d)" class="'+(v!=d?'mod':'')+'">';
const lab=(t,h)=>'<label>'+t+h+'</label>';
async function call(p,m,b){const r=await fetch('economy'+p,{method:m,headers:{'content-type':'application/json'},body:b?JSON.stringify(b):undefined});const j=await r.json().catch(()=>({}));if(!r.ok||!j.success)throw new Error(j.message||('hata '+r.status));return j}
function say(h,bad){$('msg').innerHTML='<p class="'+(bad?'err':'')+'"><b>'+h+'</b></p>';scrollTo(0,0)}
function own(list,key,id){return (I[list]&&I[list][id])||{}}
function render(){
 const o=I,pb=E.packBonus;
 let h='<fieldset><legend>Can</legend><div class="grid"><table><tr><td>En fazla can</td><td>'+inp('l_max',E.lives.max,D.lives.max)+'</td></tr><tr><td>Bir can kaç dakikada dolsun</td><td>'+inp('l_min',E.lives.minutes,D.lives.minutes)+'</td></tr></table></div></fieldset>';
 h+='<fieldset><legend>Para ve güç kesintisi (top ölçüsü)</legend><div class="grid"><table><tr><td>Güçlerden en fazla (%)</td><td>'+inp('c_pow',Math.round(E.cut.maxPower*100),Math.round(D.cut.maxPower*100))+'</td></tr><tr><td>Altından en fazla (%)</td><td>'+inp('c_coin',Math.round(E.cut.maxCoin*100),Math.round(D.cut.maxCoin*100))+'</td></tr><tr><td>Toplam en fazla (%)</td><td>'+inp('c_max',Math.round(E.cut.max*100),Math.round(D.cut.max*100))+'</td></tr><tr><td>Satın alanlara bunun yüzde kaçı</td><td>'+inp('c_buy',Math.round(E.cut.buyer*100),Math.round(D.cut.buyer*100))+'</td></tr></table></div></fieldset>';
 h+='<fieldset><legend>Continue? (toplar bitince)</legend><div class="grid"><table><tr><td>Altınla kaç top</td><td>'+inp('k_balls',E.continue.coinBalls,D.continue.coinBalls)+'</td></tr><tr><td>İlk devam fiyatı (altın)</td><td>'+inp('k_cost',E.continue.coinCost,D.continue.coinCost)+'</td></tr><tr><td>Sonraki devamlar (altın)</td><td>'+inp('k_again',E.continue.coinCostAgain,D.continue.coinCostAgain)+'</td></tr><tr><td>Reklam izleyip devam</td><td><select id="k_video" style="width:auto;padding:6px"><option value="0"'+(E.continue.video?'':' selected')+'>Kapalı (sadece altın)</option><option value="1"'+(E.continue.video?' selected':'')+'>Açık</option></select></td></tr><tr><td>Reklamla kaç top (0: kalan parçaya göre 3 ya da 5)</td><td>'+inp('k_vballs',E.continue.videoBalls,D.continue.videoBalls)+'</td></tr></table><p>Reklam her denemede bir kez sunulur.</p></div></fieldset>';
 h+='<fieldset><legend>Mağaza paketleri</legend><label>Bütün paketlere % fazla altın (kampanya)'+inp('p_bonus',pb,0)+'</label><p>Aşağıdakiler bonussuz değerler; fiyat mağazadan değişir.</p><div class="wide grid"><table><tr><th>Paket</th>'+FH.map(x=>'<th>'+x+'</th>').join('')+'</tr>'+D.packs.map(p=>{const m=own('packs',0,p.id);return '<tr><td>'+esc(NAMES[p.id]||p.id)+'</td>'+F.map(f=>'<td>'+inp('pk_'+p.id+'_'+f,m[f]??p[f],p[f])+'</td>').join('')+'</tr>'}).join('')+'</table></div></fieldset>';
 h+='<fieldset><legend>Ana sayfa kampanyaları (Starter Pack fiyatına)</legend><div class="wide grid"><table><tr><th>Kampanya</th>'+FH.map(x=>'<th>'+x+'</th>').join('')+'</tr>'+D.deals.map(p=>{const m=own('deals',0,p.key);return '<tr><td>'+esc(p.key)+'</td>'+F.map(f=>'<td>'+inp('dl_'+p.key+'_'+f,m[f]??p[f],p[f])+'</td>').join('')+'</tr>'}).join('')+'</table></div></fieldset>';
 h+='<fieldset><legend>Balon sandıkları (35 sandığın altını)</legend><div class="grid">'+E.balloon.map((v,i)=>'<span style="display:inline-block;margin:3px">'+(i+1)+'. '+inp('b_'+i,v,D.balloon[i])+'</span>').join('')+'</div><p>Roketli sandıklar altın vermez (oyundaki gibi).</p></fieldset>';
 h+='<fieldset><legend>Ördek yarışı ödülleri (altın)</legend><div class="grid"><table><tr><th>1.</th><th>2.</th><th>3.</th><th>4.-10. her biri</th></tr><tr>'+E.duck.map((v,i)=>'<td>'+inp('d_'+i,v,D.duck[i])+'</td>').join('')+'</tr></table></div></fieldset>';
 for(const [k,t] of [['week','Haftalık sıralama'],['month','Aylık sıralama (kupa)']])h+='<fieldset><legend>'+t+' ödülleri</legend><div class="grid"><table><tr><th></th><th>Altın</th><th>Roket</th><th>Sınırsız can (dk)</th></tr>'+[0,1,2].map(i=>'<tr><td>'+(i+1)+'.</td>'+['coins','rockets','lifeMinutes'].map(f=>'<td>'+inp(k+'_'+i+'_'+f,E[k][i][f],D[k][i][f])+'</td>').join('')+'</tr>').join('')+'</table></div></fieldset>';
 const PS=E.personal;
 h+='<fieldset><legend>Kişiye özel paketler (herkes için kural)</legend><p>Oyuncunun en sevdiği güç; parayla aldıkları (her güç 3 puan), altınla aldıkları (2) ve bölümlerde kullandıkları (1) toplanarak bulunur. Fiyat değişmez, sadece içerik.</p><div class="grid"><table>'+
 '<tr><td style="white-space:normal">Pakette o güç yoksa, paketin en büyük gücü onunla değişsin (ör. 3 roket → 3 dev top)</td><td><select id="ps_swap" style="width:auto;padding:6px"><option value="0"'+(PS.swapToFavorite?'':' selected')+'>Kapalı</option><option value="1"'+(PS.swapToFavorite?' selected':'')+'>Açık</option></select></td></tr>'+
 '<tr><td>Nerelerde</td><td>'+[['packs','Mağaza'],['deals','Kampanyalar'],['offers','Continue teklifleri']].map(([k,t])=>'<label style="display:inline;margin-right:10px"><input type="checkbox" id="ps_in_'+k+'" style="width:auto"'+(PS.swapIn.includes(k)?' checked':'')+'> '+t+'</label>').join('')+'</td></tr>'+
 '<tr><td style="white-space:normal">Continue ekranında önce o gücün teklifi gelsin</td><td><select id="ps_cont" style="width:auto;padding:6px"><option value="0"'+(PS.continueByFavorite?'':' selected')+'>Kapalı</option><option value="1"'+(PS.continueByFavorite?' selected':'')+'>Açık</option></select></td></tr>'+
 '<tr><td>Continue ekranında herkese önce bu teklif</td><td><select id="ps_first" style="width:auto;padding:6px">'+[['','Kalan parçaya göre (şu anki)'],['pack_comeback','Comeback (roket)'],['offer_coins','Coin Offer'],['offer_wand','Magic (değnek)'],['offer_giant','Giant (dev top)'],['offer_unlimited','Unlimited'],['offer_power','Power Pack']].map(([v,t])=>'<option value="'+v+'"'+(E.continueFirst===v?' selected':'')+'>'+t+'</option>').join('')+'</select></td></tr></table></div></fieldset>';
 h+='<fieldset><legend>Oyun müziği</legend><select id="music" style="width:auto;padding:6px">'+[['music_game','1 - Şu anki (music_game)'],['music_game2','2 - Daha sert (music_game2)'],['music_game3','3 - Yeni (music_game3)']].map(([v,t])=>'<option value="'+v+'"'+(E.music===v?' selected':'')+'>'+t+'</option>').join('')+'</select><p>Telefonda o müzik dosyası yoksa (eski sürüm) şu anki çalar. Oyuna dönünce ya da açılışta değişir.</p></fieldset>';
 const DB=D.balls,EB=E.balls;
 h+='<fieldset><legend>Top mekanizması (her ayar)</legend><p>Oyuncuya verilen top: bölüm dosyasındaki top × oyuncunun çarpanı (oynayışından öğrenilir), eksi kesinti, artı hediyeler. Değiştirmeden önce bir kez düşün: herkesin bütün bölümlerini etkiler.</p><div class="grid"><table>'+BL.map(([k,t])=>'<tr><td style="white-space:normal">'+t+'</td><td>'+inp('bl_'+k,EB[k],DB[k])+'</td></tr>').join('')+
 '<tr><td>Top dosyadakini hiç geçmesin (hediyeler hariç)</td><td><select id="bl_capToFile" style="width:auto;padding:6px"><option value="1"'+(EB.capToFile?' selected':'')+'>Evet</option><option value="0"'+(EB.capToFile?'':' selected')+'>Hayır</option></select></td></tr>'+
 '<tr><td>İlk 10 bölümün topları (virgülle)</td><td><input id="bl_firstBalls" style="width:260px" value="'+EB.firstBalls.join(', ')+'"></td></tr>'+
 '<tr><td>Belli bölümlere herkese ek top (bölüm:top, virgülle; ör. 15:4, 40:2)</td><td><input id="bl_extra" style="width:260px" value="'+EB.extra.map(x=>x.level+':'+x.balls).join(', ')+'"></td></tr></table></div></fieldset>';
 const P=D.pieces,Q=E.pieces;
 h+='<fieldset><legend>Eşyaların gücü (topa karşı)</legend><p>Kademe: her kademe eşyayı topa karşı %'+Math.round(P.notchStep*100)+' daha sağlam yapar. Ağırlık 1 = şu anki; 1,5 = %50 daha ağır. Güçler (TNT, roket, dev top) eşyayı ağırlığına göre iter.</p><div class="grid"><table><tr><td>Genel sağlamlık çarpanı</td><td>'+inp('pc_st',Q.sturdiness,P.sturdiness)+'</td></tr><tr><td>Bir kademenin değeri (0,10 = %10)</td><td>'+inp('pc_step',Q.notchStep,P.notchStep)+'</td></tr><tr><td>Kavanozu kıran darbe hızı</td><td>'+inp('pc_jar',Q.jarBreak,P.jarBreak)+'</td></tr></table></div><div class="wide grid"><table><tr><th>Eşya</th><th>Kademe</th><th>Büyük olanı (buz)</th><th>Ağırlık</th></tr>'+P.types.map((k,x)=>{const q=Q.types[x];return '<tr><td>'+esc(k.name)+' ('+k.type+')</td><td>'+inp('pt_'+k.type+'_notches',q.notches,k.notches)+'</td><td>'+inp('pt_'+k.type+'_notchesBig',q.notchesBig,k.notchesBig)+'</td><td>'+inp('pt_'+k.type+'_mass',q.mass,k.mass)+'</td></tr>'}).join('')+'</table></div></fieldset>';
 h+='<form onsubmit="return false"><label>Not<input id="note" maxlength="300" placeholder="neden"></label><button type="button" onclick="save()">Kaydet</button><button type="button" style="background:var(--red)" onclick="reset()">Hepsini oyundaki haline döndür</button></form>';
 $('form').innerHTML=h;
 $('hist').innerHTML=HIST.length?'<div class="wide"><table><tr><th>Ne zaman</th><th>Not</th><th>Değişen</th><th></th></tr>'+HIST.map(x=>'<tr><td>'+new Date(x.at).toLocaleString('tr-TR')+'</td><td>'+esc(x.note||'')+'</td><td>'+esc(Object.keys(x.after||{}).join(', ')||'hepsi oyundaki')+'</td><td><a href="#" onclick="undo(\\''+x.id+'\\');return false">bundan önceki haline dön</a></td></tr>').join('')+'</table></div>':'<p>Henüz değişiklik yok.</p>'}
const n=id=>{const v=Number($(id).value);if(!Number.isFinite(v))throw new Error('Sayı değil: '+id);return v};
function build(){const i={};const diff=(a,b)=>Object.keys(a).some(k=>a[k]!==b[k]);
 const lives={max:n('l_max'),minutes:n('l_min')};if(diff(lives,D.lives))i.lives=lives;
 const cut={maxPower:n('c_pow')/100,maxCoin:n('c_coin')/100,max:n('c_max')/100,buyer:n('c_buy')/100};if(diff(cut,D.cut))i.cut=cut;
 const k={coinBalls:n('k_balls'),coinCost:n('k_cost'),coinCostAgain:n('k_again'),video:$('k_video').value==='1',videoBalls:n('k_vballs')};if(diff(k,D.continue))i.continue=k;
 if(n('p_bonus'))i.packBonus=n('p_bonus');
 for(const [list,key,pre] of [['packs','id','pk_'],['deals','key','dl_']]){const o={};for(const p of D[list]){const m={};for(const f of F){const v=n(pre+p[key]+'_'+f);if(v!==p[f])m[f]=v}if(Object.keys(m).length)o[p[key]]=m}if(Object.keys(o).length)i[list]=o}
 const b=D.balloon.map((_,x)=>n('b_'+x));if(b.some((v,x)=>v!==D.balloon[x]))i.balloon=b;
 const d=D.duck.map((_,x)=>n('d_'+x));if(d.some((v,x)=>v!==D.duck[x]))i.duck=d;
 for(const kk of ['week','month']){const a=[0,1,2].map(x=>({coins:n(kk+'_'+x+'_coins'),rockets:n(kk+'_'+x+'_rockets'),lifeMinutes:n(kk+'_'+x+'_lifeMinutes')}));if(a.some((p,x)=>diff(p,{coins:D[kk][x].coins,rockets:D[kk][x].rockets,lifeMinutes:D[kk][x].lifeMinutes})))i[kk]=a}
 if($('music').value!==D.music)i.music=$('music').value;
 {const ps={swapToFavorite:$('ps_swap').value==='1',continueByFavorite:$('ps_cont').value==='1',swapIn:['packs','deals','offers'].filter(k=>$('ps_in_'+k).checked)};if(ps.swapToFavorite!==D.personal.swapToFavorite||ps.continueByFavorite!==D.personal.continueByFavorite||ps.swapIn.join()!==D.personal.swapIn.join())i.personal=ps;
  if($('ps_first').value!==D.continueFirst)i.continueFirst=$('ps_first').value}
 {const DB=D.balls,b={};for(const [k] of BL){const v=n('bl_'+k);if(v!==DB[k])b[k]=v}
  const cap=$('bl_capToFile').value==='1';if(cap!==DB.capToFile)b.capToFile=cap;
  const fb=$('bl_firstBalls').value.split(/[\s,;]+/).filter(Boolean).map(Number);if(fb.some(x=>!Number.isInteger(x)))throw new Error('İlk 10 bölümün topları sayı olmalı');if(fb.join()!==DB.firstBalls.join())b.firstBalls=fb;
  const ex=$('bl_extra').value.split(/[\s,;]+/).filter(Boolean).map(x=>{const [l,c]=x.split(':').map(Number);if(!Number.isInteger(l)||!Number.isInteger(c))throw new Error('Ek top: bölüm:top yaz');return {level:l,balls:c}});if(JSON.stringify(ex)!==JSON.stringify(DB.extra))b.extra=ex;
  if(Object.keys(b).length)i.balls=b}
 const pc={};for(const [id,f] of [['pc_st','sturdiness'],['pc_step','notchStep'],['pc_jar','jarBreak']]){const v=n(id);if(v!==D.pieces[f])pc[f]=v}
 const pt={};for(const k of D.pieces.types){const m={};for(const f of ['notches','notchesBig','mass']){const v=n('pt_'+k.type+'_'+f);if(v!==k[f])m[f]=v}if(Object.keys(m).length)pt[k.type]=m}
 if(Object.keys(pt).length)pc.types=pt;if(Object.keys(pc).length)i.pieces=pc;
 return i}
let HIST=[];
function use(j){D=j.defaults;E=j.economy;I=j.input;HIST=j.history;render()}
async function load(){try{use(await call('?json=1','GET'))}catch(e){say(esc(e.message),true)}}
async function save(){try{const input=build();const j=await call('','POST',{input,note:$('note').value});use(j);say('Kaydedildi. Değişen: '+(Object.keys(input).join(', ')||'yok, hepsi oyundaki gibi'))}catch(e){say(esc(e.message),true)}}
async function reset(){if(!confirm('Hepsi oyundaki haline dönsün mü?'))return;try{use(await call('','POST',{input:{},note:'hepsi oyundaki haline'}));say('Hepsi oyundaki haline döndü.')}catch(e){say(esc(e.message),true)}}
async function undo(id){if(!confirm('Bu değişiklikten önceki haline dönsün mü?'))return;try{use(await call('/rollback','POST',{id}));say('Geri alındı.')}catch(e){say(esc(e.message),true)}}
const PW={rocket:'Roket',wand:'Değnek',giant:'Dev top',unlimited:'Sınırsız güç'};
let PV=null;
async function pLoad(){try{const r=await fetch('economy/player?q='+encodeURIComponent($('pq').value));const j=await r.json();if(!j.success)throw new Error(j.message);if(!j.players.length){$('pview').innerHTML='<p>Bulunamadı.</p>';return}PV=j.players[0];pRender(j)}catch(e){say(esc(e.message),true)}}
function pRender(j){const p=PV,t=p.taste,own=p.own.input||{},E2=p.economy;
 let h=(j.players.length>1?'<p class="err">'+j.players.length+' oyuncu bu isimde; ilki gösteriliyor ('+esc(p.playerId)+'). Kaydet hepsine uygular.</p>':'<p>'+esc(p.playerId)+'</p>')+
 '<div class="cards"><div><b>'+(t.favorite?PW[t.favorite]:'—')+'</b><span>En sevdiği güç'+(t.set?' (elle)':'')+'</span></div>'+Object.entries(t.scores).map(([k,v])=>'<div><b>'+v+'</b><span>'+PW[k]+' puanı</span></div>').join('')+'</div>'+
 '<div class="grid"><table><tr><td>En sevdiği güç (elle)</td><td><select id="pf" style="width:auto;padding:6px"><option value="">Oynayışından bulunsun</option>'+Object.entries(PW).map(([k,v])=>'<option value="'+k+'"'+(p.own.favorite===k?' selected':'')+'>'+v+'</option>').join('')+'</select></td></tr>'+
 '<tr><td>Continue ekranında önce</td><td><select id="pc" style="width:auto;padding:6px">'+[['','Kalan parçaya göre (şu anki)'],['pack_comeback','Comeback (roket)'],['offer_coins','Coin Offer'],['offer_wand','Magic (değnek)'],['offer_giant','Giant (dev top)'],['offer_unlimited','Unlimited'],['offer_power','Power Pack']].map(([v,t2])=>'<option value="'+v+'"'+((own.continueFirst||'')===v?' selected':'')+'>'+(v?t2:'Herkes için kurala göre')+'</option>').join('')+'</select></td></tr></table></div>'+
 '<p>Şu an aldığı paketler (değiştirdiğin hücreler bu oyuncuya özel kaydedilir):</p><div class="wide grid"><table><tr><th>Paket</th>'+FH.map(x=>'<th>'+x+'</th>').join('')+'</tr>'+E2.packs.map(q=>'<tr><td>'+esc(NAMES[q.id]||q.id)+'</td>'+F.map(f=>'<td>'+inp('pp_'+q.id+'_'+f,q[f],q[f])+'</td>').join('')+'</tr>').join('')+'</table></div>'+
 '<form onsubmit="return false"><label>Not<input id="pn" value="'+esc(p.own.note||'')+'"></label><button type="button" onclick="pSave()">Bu oyuncu(lar) için kaydet</button><button type="button" style="background:var(--red)" onclick="pClear()">Bu oyuncunun özel ayarlarını sil</button></form>';
 $('pview').innerHTML=h}
async function pPost(b){const r=await fetch('economy/player',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)});const j=await r.json();if(!j.success)throw new Error(j.message);return j}
async function pSave(){try{const own=JSON.parse(JSON.stringify(PV.own.input||{}));const packs=own.packs||{};
 for(const q of PV.economy.packs){for(const f of F){const v=n('pp_'+q.id+'_'+f);if(v!==q[f]){packs[q.id]=packs[q.id]||{};packs[q.id][f]=v}}}
 if(Object.keys(packs).length)own.packs=packs;const c=$('pc').value;if(c)own.continueFirst=c;else delete own.continueFirst;
 const j=await pPost({players:$('pq').value,input:own,favorite:$('pf').value,note:$('pn').value});say('Kaydedildi: '+j.players+' oyuncu.'+(j.notFound.length?' Bulunamayan: '+esc(j.notFound.join(', ')):''));pLoad()}catch(e){say(esc(e.message),true)}}
async function pClear(){if(!confirm('Bu oyuncunun özel ayarları silinsin mi?'))return;try{await pPost({players:$('pq').value,input:{},favorite:'',note:''});say('Silindi; herkes için kural geçerli.');pLoad()}catch(e){say(esc(e.message),true)}}
load();
</script>`);
}
