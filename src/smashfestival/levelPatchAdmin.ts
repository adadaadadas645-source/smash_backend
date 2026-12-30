import { json, Request, Response, Router } from 'express';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { requireAdmin } from '../middleware/auth';
import { AppError, asyncRoute } from '../middleware/errorHandler';
import { playerOfToken } from './auth';
import { cookieOf, PAGE_CSP, passGood, wrap } from './levelReport';
import {
  filesOf, history, inspect, isTester, overview, putPatches, removePatches, rollback, setEnabled, setOrder, setTest, setTesters,
  sfLevelFiles, sfLevelManifest,
} from './levelPatches';
import { bulkBody, FILES, levelsOnly, MAX_SLOT, OBSTACLES, orderBody, patchBody, PIECE_NAMES, PIECE_TYPES } from './levelPatchRules';
import { LevelError } from './levelResolve';
import { setFixedBalls, sfFixedBalls } from './levelBalls';

/**
 * The owner's changes to the levels from outside the game (levelPatches.ts), and what the game asks for.
 *
 * For the game (no key):
 *   GET  /config/level-patches?label=…          what to play; { same: true } when the label is still right
 *   GET  /config/level-patches/files?ids=1,2     the worked-out level files
 *
 * For the owner (the cookie of /admin/levels in a browser, or the x-admin-key header from a script). "levels" are
 * level numbers ("300-310, 400" or [300, 301]); with byFile: true they are the level files themselves.
 *   GET    /admin/level-patches                  the page (browser) or every change, the switch, the order, the testers
 *   GET    /admin/level-patches/help             every step, piece and obstacle, with examples
 *   GET    /admin/level-patches/level/:n         a level as shipped, as it is now, its pieces numbered (?file=1: n is a file)
 *   POST   /admin/level-patches/preview          { level, ops?, spread?, json?, mode } what it would make, nothing saved
 *   PUT    /admin/level-patches/level/:n         { ops?, spread?, json?, test?, note? } this level's change becomes this
 *   POST   /admin/level-patches/level/:n/append  the same, the steps added after the ones it has
 *   DELETE /admin/level-patches/level/:n         back to the game's own
 *   POST   /admin/level-patches/bulk             { levels, mode: set|append, ops?, spread?, json?, test?, note? }
 *   POST   /admin/level-patches/remove           { levels }  back to the game's own
 *   POST   /admin/level-patches/publish          { levels }  test-only changes made live
 *   POST   /admin/level-patches/unpublish        { levels }  live changes made test-only again
 *   POST   /admin/level-patches/order            { map: { "50": 120 }, swap: [[50, 51]], mode: merge|replace }
 *   POST   /admin/level-patches/testers          { add: [...], remove: [...] } player ids or usernames
 *   POST   /admin/level-patches/enabled          { enabled: false } every phone back to the game's own levels
 *   POST   /admin/level-patches/fixed-balls      { level, balls } this level always starts with exactly these balls for
 *                                                everyone (the measure leaves it alone); balls 0: dealt by the measure again
 *   GET    /admin/level-patches/history?level=&limit=
 *   POST   /admin/level-patches/rollback         { id } one entry, or { batch } everything changed together
 */
const ids = z.string().max(400).transform((s) => s.split(',').map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= FILES));

export function levelPatchRoutes(r: Router, slow: RequestHandler): void {
  r.get('/config/level-patches', asyncRoute(async (req, res) => {
    const tester = await isTester(playerOfToken(req)).catch(() => false);
    const m = await sfLevelManifest(tester);
    res.set('Cache-Control', 'no-store');
    const asked = typeof req.query.label === 'string' ? req.query.label : '';
    if (!m.label || (asked && asked === m.label)) res.json({ success: true, same: true, label: m.label || asked });
    else res.json({ success: true, same: false, tester, ...m });
  }));

  r.get('/config/level-patches/files', asyncRoute(async (req, res) => {
    const want = ids.safeParse(req.query.ids ?? '');
    if (!want.success || !want.data.length) throw new AppError(400, 'bad_request', 'ids=1,2,3');
    const tester = await isTester(playerOfToken(req)).catch(() => false);
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, files: await sfLevelFiles(want.data, tester) });
  }));

  const allowed = (req: Request) => !!config.adminApiKey && (passGood(cookieOf(req), config.adminApiKey) || !!req.get('x-admin-key'));
  const viaKey = (req: Request, res: Response, next: () => void) => (req.get('x-admin-key') ? requireAdmin(req, res, next) : next());
  const admin = [slow, viaKey, json({ limit: '1mb' })];
  const guard = (req: Request) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) throw new AppError(401, 'invalid_admin_key');
  };
  /** The owner's mistakes as 400 with what was wrong, in Turkish. */
  const route = (fn: (req: Request, res: Response) => Promise<unknown>) => asyncRoute(async (req, res) => {
    guard(req);
    try {
      const out = await fn(req, res);
      if (out !== undefined) res.set('Cache-Control', 'no-store').json({ success: true, ...(out as object) });
    } catch (err) {
      if (err instanceof LevelError) throw new AppError(400, 'bad_level', err.message);
      if (err instanceof z.ZodError) throw new AppError(400, 'bad_request', err.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      throw err;
    }
  });
  const levelParam = (req: Request) => {
    const n = Number(req.params.n);
    if (!Number.isInteger(n) || n < 1 || n > MAX_SLOT) throw new LevelError('bölüm numarası geçersiz');
    return n;
  };

  r.get('/admin/level-patches', slow, viaKey, asyncRoute(async (req, res) => {
    if (!config.adminApiKey) throw new AppError(404, 'not_found');
    if (!allowed(req)) {
      res.redirect(303, 'levels');
      return;
    }
    if (req.get('x-admin-key') || req.query.json === '1') res.set('Cache-Control', 'no-store').json({ success: true, ...(await overview()), fixedBalls: await sfFixedBalls().catch(() => ({})) });
    else res.status(200).set('Cache-Control', 'no-store').set('Content-Security-Policy', PAGE_CSP).type('html').send(page());
  }));

  r.get('/admin/level-patches/help', ...admin, route(async () => ({
    pieces: PIECE_TYPES.map((t) => ({ type: t, name: PIECE_NAMES[t] })),
    obstacles: OBSTACLES,
    examples: {
      'level 300: 4 pieces in the middle become TNT': { ops: [{ op: 'convert', count: 4, to: 51, near: 'center' }] },
      'levels 300-350: 2 TNT each, test only': { levels: '300-350', mode: 'append', test: true, ops: [{ op: 'convert', count: 2, to: 51 }] },
      'pieces 3 and 7 become ice': { ops: [{ op: 'set_type', idx: [3, 7], type: 61 }] },
      'a moving table and a hammer': { spread: { slide: true, added: true, obstacle: 'hammer' } },
      'every table spins at 40°/s, the rest of the level as it is': { spreadPatch: { spin: true }, ops: [{ op: 'table_motion', spin: { on: true, speed: 40 } }] },
      'two shields going up and down, and a hammer': { spreadPatch: { obstacle: 'shield', obstacle2: 'hammer' }, ops: [{ op: 'blockers', blockers: [
        { width: 2.6, initZ: -2, startNormalized: 0, minPos: { x: -2, y: 4 }, maxPos: { x: -2, y: 9 }, posHalfCycleDuration: 2.5, initRotEuler: 0, rotInSecEuler: 0 },
        { width: 2.6, initZ: -2, startNormalized: 0.5, minPos: { x: 2, y: 4 }, maxPos: { x: 2, y: 9 }, posHalfCycleDuration: 2.5, initRotEuler: 0, rotInSecEuler: 0 }] }] },
      '5 more balls in the file': { ops: [{ op: 'set_moves', moveCount: 30 }] },
      'level 50 plays file 120, and 60 and 61 change places': { map: { 50: 120 }, swap: [[60, 61]] },
    },
  })));

  r.get('/admin/level-patches/level/:n', ...admin, route(async (req) => inspect(levelParam(req), req.query.file === '1')));

  r.post('/admin/level-patches/preview', ...admin, route(async (req) => {
    const b = patchBody.extend({ level: z.number().int().min(1).max(MAX_SLOT), byFile: z.boolean().default(false), mode: z.enum(['set', 'append']).default('set') }).parse(req.body);
    return inspect(b.level, b.byFile, { body: b, mode: b.mode });
  }));

  const one = (mode: 'set' | 'append') => route(async (req) => {
    const body = patchBody.parse(req.body);
    const byFile = req.query.file === '1' || req.body?.byFile === true;
    const { files, notes } = await filesOf([levelParam(req)], byFile);
    return { mapped: notes, ...(await putPatches(files, body, mode)) };
  });
  r.put('/admin/level-patches/level/:n', ...admin, one('set'));
  r.post('/admin/level-patches/level/:n/append', ...admin, one('append'));
  r.delete('/admin/level-patches/level/:n', ...admin, route(async (req) => {
    const { files, notes } = await filesOf([levelParam(req)], req.query.file === '1');
    return { mapped: notes, ...(await removePatches(files)) };
  }));

  r.post('/admin/level-patches/bulk', ...admin, route(async (req) => {
    const b = bulkBody.parse(req.body);
    const { files, notes } = await filesOf(b.levels, b.byFile);
    return { mapped: notes, ...(await putPatches(files, b, b.mode)) };
  }));
  r.post('/admin/level-patches/remove', ...admin, route(async (req) => {
    const b = levelsOnly.parse(req.body);
    const { files, notes } = await filesOf(b.levels, b.byFile);
    return { mapped: notes, ...(await removePatches(files, b.note)) };
  }));
  for (const [path, test] of [['publish', false], ['unpublish', true]] as const) {
    r.post(`/admin/level-patches/${path}`, ...admin, route(async (req) => {
      const b = levelsOnly.parse(req.body);
      const { files, notes } = await filesOf(b.levels, b.byFile);
      return { mapped: notes, ...(await setTest(files, test, b.note)) };
    }));
  }

  r.post('/admin/level-patches/order', ...admin, route(async (req) => {
    const after = await setOrder(orderBody.parse(req.body));
    return { order: after.order };
  }));
  r.post('/admin/level-patches/testers', ...admin, route(async (req) => {
    const list = z.array(z.string().trim().min(1).max(64)).max(50).default([]);
    const b = z.object({ add: list, remove: list }).parse(req.body);
    return setTesters(b.add, b.remove);
  }));
  r.post('/admin/level-patches/enabled', ...admin, route(async (req) => {
    const b = z.object({ enabled: z.boolean() }).parse(req.body);
    return { enabled: (await setEnabled(b.enabled)).enabled };
  }));
  r.post('/admin/level-patches/fixed-balls', ...admin, route(async (req) => {
    const b = z.object({ level: z.number().int().min(1).max(1000), balls: z.number().int().min(0).max(200) }).parse(req.body);
    try {
      return { fixedBalls: await setFixedBalls(b.level, b.balls) };
    } catch (err) {
      throw new LevelError(err instanceof Error ? err.message : 'olmadı');
    }
  }));
  r.get('/admin/level-patches/history', ...admin, route(async (req) => {
    const level = Number(req.query.level ?? 0);
    const limit = Number(req.query.limit ?? 50) || 50;
    let file: number | undefined;
    if (level) file = (await filesOf([level], req.query.file === '1')).files[0];
    return { file, history: await history(file, limit) };
  }));
  r.post('/admin/level-patches/rollback', ...admin, route(async (req) => {
    const b = z.object({ id: z.string().max(64).optional(), batch: z.string().max(64).optional() }).refine((x) => x.id || x.batch, 'id or batch').parse(req.body);
    return rollback(b.id, b.batch);
  }));
}

function page(): string {
  const types = PIECE_TYPES.filter((t, i, a) => a.findIndex((x) => PIECE_NAMES[x] === PIECE_NAMES[t]) === i || t === 62 || t === 22);
  const typeOptions = types.map((t) => `<option value="${t}">${PIECE_NAMES[t]} (${t})</option>`).join('');
  const obstacleOptions = OBSTACLES.map((o) => `<option>${o}</option>`).join('');
  return wrap(`<h1>Bölüm değişiklikleri</h1>
<p>Smash Festival. Oyundaki 1000 bölüm olduğu gibi duruyor; burada yaptığın değişiklikler oyuna sunucudan gider. Telefon açılışta, oyuna dönünce ve ana sayfadayken yarım dakikada bir bakar; değişiklik bir sonraki bölüm açılışında geçer (oynanmakta olan bölüm değişmez). 1.11 ve sonrası sürümlerde çalışır.</p>
<nav><a href="levels">Takılma raporu</a><a href="ads">Reklam ayarları</a><a href="push">Bildirim</a></nav>
<div id="msg"></div>
<h2>Durum</h2><div class="cards" id="cards"></div>
<form onsubmit="return false"><button type="button" id="toggle"></button></form>

<h2>Bir bölüme bak</h2>
<form onsubmit="look();return false"><label>Bölüm<input id="lookN" inputmode="numeric" placeholder="300"></label><button>Göster</button></form>
<div id="look"></div>

<h2>Değiştir</h2>
<form onsubmit="return false" style="max-width:520px">
<label>Bölümler (tek, aralık ya da liste)<input id="levels" placeholder="300 ya da 300-350, 400"></label>
<label>Ne yapılsın<select id="act" onchange="show()">
<option value="convert">Parça çevir (TNT, buz, taş…)</option>
<option value="set_type">Belli parçaları çevir (numarayla)</option>
<option value="set_moves">Top sayısı (bölüm dosyasındaki)</option>
<option value="set_difficulty">Zorluk</option>
<option value="motion">Masa hareketi (dönme hızı, inip kalkma, kayma)</option>
<option value="obstacles">Engeller (tür, kaç tane, nereden nereye gidecek)</option>
<option value="spread">Masa hareketi ve engel (açık/kapalı, eski)</option>
<option value="remove_pieces">Parça kaldır (numarayla)</option>
<option value="raw">Adımları JSON yaz (gelişmiş)</option>
<option value="json">Tüm bölüm dosyasını yükle (gelişmiş)</option>
</select></label>
<div data-for="convert"><label>Kaç parça<input id="count" inputmode="numeric" value="3"></label>
<label>Neye<select id="to">${typeOptions}</select></label>
<label>Hangi parçalardan (boş: sıradan hepsi)<select id="from" multiple size="5">${typeOptions}</select></label>
<label>Nereden<select id="near"><option value="center">Ortadan</option><option value="top">Üstten</option><option value="bottom">Alttan</option><option value="front">Öndeki (topa yakın)</option><option value="back">Arkadaki</option><option value="left">Soldan</option><option value="right">Sağdan</option><option value="random">Rastgele dağınık</option></select></label>
<label>Masa (boş: hepsi)<input id="tableId" inputmode="numeric"></label></div>
<div data-for="set_type"><label>Parça numaraları (bölüme bakınca görünür)<input id="idx" placeholder="3, 7, 12"></label><label>Neye<select id="to2">${typeOptions}</select></label></div>
<div data-for="remove_pieces"><label>Parça numaraları<input id="idx2" placeholder="3, 7, 12"></label></div>
<div data-for="set_moves"><label>Top sayısı<input id="moves" inputmode="numeric"></label></div>
<div data-for="set_difficulty"><label>Zorluk<select id="diff"><option value="0">Normal (yeşil)</option><option value="1">Zor (kırmızı)</option><option value="2">Çok zor (mor)</option></select></label></div>
<div data-for="spread">
<label><input type="checkbox" id="slide" style="width:auto"> Masa sağa sola kaysın</label>
<label><input type="checkbox" id="lift" style="width:auto"> Masa inip kalksın</label>
<label><input type="checkbox" id="spin" style="width:auto"> Masa dönsün</label>
<label><input type="checkbox" id="wagon" style="width:auto"> Vagon</label>
<label>Engel<select id="obs">${obstacleOptions}</select></label><label>İkinci engel<select id="obs2">${obstacleOptions}</select></label>
<label><input type="checkbox" id="nospread" style="width:auto"> Hareket/engel değişikliğini kaldır (oyundakine dön)</label></div>
<div data-for="motion">
<p class="hint">Önce yukarıdan bölüme bak: masaları ve yerlerini görürsün. Bir masa ya hep kayar ya inip kalkar, ikisi birden olmaz.</p>
<label>Masa (boş: hepsi; 0 ilk masa)<input id="mTable" inputmode="numeric"></label>
<label>Dönme<select id="mSpin"><option value="">değiştirme</option><option value="on">dönsün</option><option value="off">dönmesin</option></select></label>
<label>Dönme hızı (derece/sn; 14 yavaş, 30 orta, 60 hızlı)<input id="mSpinSpd" inputmode="decimal" value="20"></label>
<label>Yön<select id="mSpinDir"><option value="1">saat yönünün tersi</option><option value="-1">saat yönü</option></select></label>
<label>İnip kalkma<select id="mLift"><option value="">değiştirme</option><option value="on">inip kalksın</option><option value="off">inip kalkmasın</option></select></label>
<label>Ne kadar yükselsin (en fazla 3.1)<input id="mLiftH" inputmode="decimal" value="1.8"></label>
<label>İnip kalkma hızı (0.8 normal)<input id="mLiftSpd" inputmode="decimal" value="0.8"></label>
<label>Sağa sola kayma<select id="mSlide"><option value="">değiştirme</option><option value="on">kaysın</option><option value="off">kaymasın</option></select></label>
<label>Her yana ne kadar kaysın (1.3 normal)<input id="mSlideH" inputmode="decimal" value="1.3"></label>
<label>Kayma hızı (1 normal)<input id="mSlideSpd" inputmode="decimal" value="1"></label></div>
<div data-for="obstacles">
<p class="hint" id="oHint">Önce yukarıdan bölüme bak: parçaların durduğu yer burada görünür, yolları ona göre yazarsın.</p>
<label>Engel<select id="oKind" onchange="oShow()">${obstacleOptions}</select></label>
<div id="oPaths"><p class="hint">Kalkan ve pervanede her satır bir engel (en fazla 6). Satır yoksa oyun yerini kendi seçer. x: sol eksi, sağ artı; y: yükseklik. Oyun engeli parçaların dibinin biraz üstü ile ekranın üst kısmı arasında tutar.</p>
<div id="oRows"></div>
<button type="button" onclick="oAdd('v')">+ yukarı-aşağı giden</button> <button type="button" onclick="oAdd('h')">+ sağa-sola giden</button> <button type="button" onclick="oAdd('s')">+ duran</button></div>
<p class="hint" id="oAuto">Çekiç, köprü, çark ve gürzün yerini ve sallanmasını oyun parçalara göre kendisi ayarlar; aralıklarını buradan değiştirmek oyunun yeni sürümünü ister.</p>
<label>İkinci engel (ilkinin önünde, yerini oyun seçer)<select id="oKind2">${obstacleOptions}</select></label></div>
<div data-for="raw"><label>Adımlar (JSON dizi; örnekler: <a href="level-patches/help" target="_blank">yardım</a>)<textarea id="raw" rows="6" style="width:100%;font:13px monospace" placeholder='[{"op":"convert","count":2,"to":51}]'></textarea></label></div>
<div data-for="json"><label>Bölüm dosyası (Level300.json gibi)<textarea id="file" rows="6" style="width:100%;font:13px monospace"></textarea></label></div>
<label>Nasıl<select id="mode"><option value="append">Önceki değişikliklerin üstüne ekle</option><option value="set">Önceki değişiklikleri sil, sadece bu olsun</option></select></label>
<label><input type="checkbox" id="test" style="width:auto" checked> Sadece test oyuncuları görsün (sonra "yayına al")</label>
<label>Not<input id="note" maxlength="300" placeholder="neden"></label>
<button type="button" onclick="save(true)">Önizle (ilk bölüm, kaydetmez)</button>
<button type="button" onclick="save(false)">Kaydet</button>
<button type="button" onclick="levelsCall('publish')">Bu bölümleri yayına al</button>
<button type="button" onclick="levelsCall('remove')" style="background:var(--red)">Bu bölümleri oyundaki haline döndür</button>
</form>

<h2>Bölüm sırası</h2><p>Bir bölüm numarasında başka bir bölüm dosyası oynatılır. Yer değiştir: iki bölüm birbirinin yerine geçer.</p>
<form onsubmit="return false"><label>Yer değiştir (ör. 50 51)<input id="swap" placeholder="50 51"></label><button type="button" onclick="order('swap')">Yer değiştir</button>
<label>Bölüm → dosya (ör. 50 120: 50. bölümde 120'nin dosyası; 50 50: eski haline)<input id="map" placeholder="50 120"></label><button type="button" onclick="order('map')">Ayarla</button>
<button type="button" onclick="order('reset')" style="background:var(--red)">Sırayı tamamen sıfırla</button></form>
<div id="order"></div>

<h2>Her zaman aynı top</h2><p>Bu bölümlerde herkes her denemede tam bu kadar topla başlar; zorluk mekanizması (oyuncuya göre azaltma/artırma, tekrar bonusu) bu bölüme dokunmaz. Diğer bölümler eskisi gibi. Telefon açılışta ve oyuna dönünce alır (en geç 5 dakika).</p>
<form onsubmit="return false"><label>Bölüm ve top (ör. 499 32; 499 0: kaldır)<input id="fixed" placeholder="499 32"></label><button type="button" onclick="fixedSet()">Ayarla</button></form>
<div id="fixedList"></div>

<h2>Test oyuncuları</h2><p>Test olarak kaydedilen değişiklikleri sadece bunlar görür. Kullanıcı adı ya da oyuncu id (p_…).</p>
<form onsubmit="return false"><label>Oyuncu<input id="tester" placeholder="cey"></label><button type="button" onclick="testers('add')">Ekle</button><button type="button" onclick="testers('remove')">Çıkar</button></form>
<div id="testers"></div>

<h2>Değişen bölümler</h2><div id="list"></div>
<h2>Geçmiş</h2><div id="hist"></div>
<script>
const $=id=>document.getElementById(id);
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
const NAMES=${JSON.stringify(PIECE_NAMES)};
async function call(path,method,body){const r=await fetch('level-patches'+path,{method,headers:{'content-type':'application/json'},credentials:'same-origin',body:body?JSON.stringify(body):undefined});const j=await r.json().catch(()=>({message:'cevap okunamadı'}));if(!r.ok||!j.success)throw new Error(j.message||j.error||('hata '+r.status));return j}
function say(html,bad){$('msg').innerHTML='<p class="'+(bad?'err':'')+'"><b>'+html+'</b></p>';window.scrollTo(0,0)}
function show(){document.querySelectorAll('[data-for]').forEach(d=>d.style.display=d.dataset.for===$('act').value?'':'none')}
const nums=s=>s.split(/[\\s,;]+/).filter(Boolean).map(Number);
const census=c=>Object.entries(c).map(([k,v])=>esc(k)+': '+v).join(', ');
function stepBody(){const a=$('act').value,b={};
 if(a==='convert'){const from=[...$('from').selectedOptions].map(o=>+o.value);const op={op:'convert',count:+$('count').value,to:+$('to').value,near:$('near').value,seed:1};if(from.length)op.from=from;if($('tableId').value!=='')op.tableId=+$('tableId').value;b.ops=[op]}
 if(a==='set_type')b.ops=[{op:'set_type',idx:nums($('idx').value),type:+$('to2').value}];
 if(a==='remove_pieces')b.ops=[{op:'remove',idx:nums($('idx2').value)}];
 if(a==='set_moves')b.ops=[{op:'set_moves',moveCount:+$('moves').value}];
 if(a==='set_difficulty')b.ops=[{op:'set_difficulty',difficulty:+$('diff').value}];
 if(a==='spread')b.spread=$('nospread').checked?null:{slide:$('slide').checked,lift:$('lift').checked,spin:$('spin').checked,wagon:$('wagon').checked,added:true,obstacle:$('obs').value,obstacle2:$('obs2').value};
 if(a==='motion'){const op={op:'table_motion'};const t=$('mTable').value.trim();if(t!=='')op.tableId=+t;const sp={};
  if($('mSpin').value){op.spin={on:$('mSpin').value==='on',speed:Math.abs(+$('mSpinSpd').value||20)*+$('mSpinDir').value};if(op.spin.on)sp.spin=true;else if(t==='')sp.spin=false}
  if($('mLift').value){op.lift={on:$('mLift').value==='on',height:+$('mLiftH').value||1.8,speed:+$('mLiftSpd').value||0.8};if(op.lift.on)sp.lift=true;else if(t==='')sp.lift=false}
  if($('mSlide').value){op.slide={on:$('mSlide').value==='on',half:+$('mSlideH').value||1.3,speed:+$('mSlideSpd').value||1};if(op.slide.on)sp.slide=true;else if(t==='')sp.slide=false}
  if(!op.spin&&!op.lift&&!op.slide)throw new Error('Dönme, inip kalkma ya da kaymadan birini seç');b.ops=[op];b.spreadPatch=sp}
 if(a==='obstacles'){const k=$('oKind').value;b.spreadPatch={obstacle:k,obstacle2:$('oKind2').value};if(k==='shield'||k==='propeller')b.ops=[{op:'blockers',blockers:oRead()}]}
 if(a==='raw')b.ops=JSON.parse($('raw').value||'[]');
 if(a==='json')b.json=$('file').value;
 return b}
function result(j){let h=(j.changes||[]).slice(0,30).map(c=>'Bölüm '+c.file+(c.removed?': oyundaki haline döndü':'')+(c.pieces?': '+census(c.pieces):'')+(c.notes&&c.notes.length?' <span class="err">('+esc(c.notes.join(' '))+')</span>':'')).join('<br>');if((j.changes||[]).length>30)h+='<br>… ve '+(j.changes.length-30)+' bölüm daha';if(j.mapped&&j.mapped.length)h+='<br>'+j.mapped.slice(0,5).map(esc).join('<br>');return h}
async function save(preview){try{const levels=$('levels').value.trim();if(!levels)throw new Error('Bölüm yaz');const b=stepBody();b.test=$('test').checked;b.note=$('note').value;b.mode=$('mode').value;
 if(preview){const first=nums(levels.replace(/-.*/,''))[0];const j=await call('/preview','POST',{...b,level:first});say('Önizleme, bölüm '+first+' (dosya '+j.file+'): '+census(j.preview.pieces)+', top '+j.preview.moveCount+(j.notes.length?' — '+esc(j.notes.join(' ')):''));renderLook(j);return}
 const j=await call('/bulk','POST',{...b,levels});say('Kaydedildi. '+result(j));load()}catch(e){say(esc(e.message),true)}}
async function levelsCall(path){try{const levels=$('levels').value.trim();if(!levels)throw new Error('Bölüm yaz');if(path==='remove'&&!confirm(levels+' oyundaki haline dönsün mü?'))return;const j=await call('/'+path,'POST',{levels});say((path==='publish'?'Yayına alındı. ':'Döndü. ')+result(j));load()}catch(e){say(esc(e.message),true)}}
async function order(kind){try{let b;if(kind==='swap'){const [a,c]=nums($('swap').value);b={swap:[[a,c]]}}else if(kind==='map'){const [a,c]=nums($('map').value);b={map:{[a]:c}}}else{if(!confirm('Bütün sıra değişiklikleri silinsin mi?'))return;b={mode:'replace',map:{}}}const j=await call('/order','POST',b);say('Sıra kaydedildi.');load()}catch(e){say(esc(e.message),true)}}
async function fixedSet(){try{const [l,b]=nums($('fixed').value);if(!l||b===undefined||isNaN(b))throw new Error('Bölüm ve top yaz: 499 32');const j=await call('/fixed-balls','POST',{level:l,balls:b});say(b?('Bölüm '+l+' artık her zaman '+b+' topla başlar.'):('Bölüm '+l+' yine mekanizmayla.'));load()}catch(e){say(esc(e.message),true)}}
async function testers(kind){try{const v=$('tester').value.trim();const j=await call('/testers','POST',{[kind]:[v]});say('Test oyuncuları: '+j.testers.length+(j.notFound.length?' (bulunamadı: '+esc(j.notFound.join(', '))+')':''));load()}catch(e){say(esc(e.message),true)}}
async function undo(b){try{if(!confirm('Geri alınsın mı?'))return;const j=await call('/rollback','POST',b);say('Geri alındı: '+j.undone+' kayıt.');load()}catch(e){say(esc(e.message),true)}}
let LAST=null;
const f1=n=>Math.round(n*10)/10;
function oShow(){const k=$('oKind').value,laid=k==='shield'||k==='propeller';$('oPaths').style.display=laid?'':'none';$('oAuto').style.display=laid||k==='none'?'none':''}
function oAdd(kind,v){const B=LAST&&LAST.bounds,c=B?B.center:{x:0,y:4},lo=B?B.min:{x:-2,y:3,z:-2},hi=B?B.max:{x:2,y:6};
 v=v||(kind==='v'?{ax:c.x,ay:f1(lo.y+1),bx:c.x,by:f1(hi.y),t:2.5}:kind==='h'?{ax:f1(lo.x-0.5),ay:c.y,bx:f1(hi.x+0.5),by:c.y,t:2.5}:{ax:c.x,ay:c.y,bx:c.x,by:c.y,t:0});
 if($('oRows').children.length>=6)return say('En fazla 6 engel',true);const d=document.createElement('div');d.className='orow';d.style.cssText='border:1px solid #ccc;padding:6px;margin:6px 0;border-radius:6px';
 const inp=(id,lab,val)=>'<label style="display:inline-block;width:31%;margin-right:2%">'+lab+'<input data-k="'+id+'" inputmode="decimal" value="'+val+'"></label>';
 d.innerHTML=inp('ax','Başlangıç x',v.ax)+inp('ay','Başlangıç y',v.ay)+inp('t','Bir gidiş (sn; 0 durur)',v.t)+inp('bx','Bitiş x',v.bx)+inp('by','Bitiş y',v.by)+inp('w','Boyut (2-3.6)',v.w??2.6)+inp('p','Nereden başlasın (0-1)',v.p??0)+inp('r','Pervane dönüşü (derece/sn)',v.r??70)+'<button type="button" onclick="this.parentNode.remove()" style="background:var(--red)">sil</button>';
 $('oRows').appendChild(d)}
function oRead(){const z=LAST&&LAST.bounds?Math.max(-20,f1(LAST.bounds.min.z-1.2)):-2;return [...document.querySelectorAll('#oRows .orow')].map(d=>{const g=k=>+d.querySelector('[data-k="'+k+'"]').value||0;
 return {width:Math.min(20,Math.max(0.1,g('w'))),initZ:z,startNormalized:Math.min(1,Math.max(0,g('p'))),minPos:{x:g('ax'),y:g('ay')},maxPos:{x:g('bx'),y:g('by')},posHalfCycleDuration:Math.max(0,g('t')),initRotEuler:0,rotInSecEuler:g('r')}})}
function oLoad(j){$('oRows').innerHTML='';const s=j.now.spread||{};$('oKind').value=s.obstacle||'none';$('oKind2').value=s.obstacle2||'none';
 if(s.obstacle==='shield'||s.obstacle==='propeller')(j.blockers||[]).forEach(b=>oAdd('s',{ax:f1(b.minPos.x),ay:f1(b.minPos.y),bx:f1(b.maxPos.x),by:f1(b.maxPos.y),t:b.posHalfCycleDuration,w:b.width,p:b.startNormalized,r:b.rotInSecEuler}));oShow()}
function editFile(){if(!LAST)return;$('act').value='json';show();$('file').value=LAST.json;$('mode').value='set';$('file').scrollIntoView()}
function renderLook(j){LAST=j;const sp=s=>['slide','lift','spin','wagon'].filter(k=>s[k]).join(', ')+(s.obstacle&&s.obstacle!=='none'?' engel: '+s.obstacle:'')+(s.obstacle2&&s.obstacle2!=='none'?' + '+s.obstacle2:'')||'yok';
 $('look').innerHTML='<div class="wide"><table><tr><th></th><th>Oyundaki</th><th>Şu an</th>'+(j.preview?'<th>Önizleme</th>':'')+'</tr>'+
 '<tr><td>Dosya</td><td colspan="3">'+j.file+(j.patch?(j.patch.test?' (değişiklik test oyuncularında)':' (değişiklik yayında)'):' (değişiklik yok)')+'</td></tr>'+
 '<tr><td>Top</td><td>'+j.own.moveCount+'</td><td>'+j.now.moveCount+'</td>'+(j.preview?'<td>'+j.preview.moveCount+'</td>':'')+'</tr>'+
 '<tr><td>Zorluk</td><td>'+j.own.difficulty+'</td><td>'+j.now.difficulty+'</td>'+(j.preview?'<td>'+j.preview.difficulty+'</td>':'')+'</tr>'+
 '<tr><td>Parçalar</td><td style="white-space:normal">'+census(j.own.pieces)+'</td><td style="white-space:normal">'+census(j.now.pieces)+'</td>'+(j.preview?'<td style="white-space:normal">'+census(j.preview.pieces)+'</td>':'')+'</tr>'+
 '<tr><td>Hareket/engel</td><td>'+sp(j.own.spread)+'</td><td>'+sp(j.now.spread)+'</td>'+(j.preview?'<td>'+(j.preview.spread?sp(j.preview.spread):'')+'</td>':'')+'</tr></table></div>'+
 (j.notes&&j.notes.length?'<p class="err">'+esc(j.notes.join(' '))+'</p>':'')+
 (j.bounds?'<p>Parçaların yeri: x '+j.bounds.min.x+' … '+j.bounds.max.x+', y '+j.bounds.min.y+' … '+j.bounds.max.y+' (orta x '+j.bounds.center.x+', y '+j.bounds.center.y+')</p>':'')+
 '<p>Masalar: '+(j.tables||[]).map(t=>'<b>'+t.id+'</b> (x '+f1(t.pos.x)+', y '+f1(t.pos.y)+(t.doRot?', dönüyor '+t.rotSpd+'°/sn':'')+(t.movV?', inip kalkıyor '+f1(t.movVMax-t.movVMin):'')+(t.movH?', kayıyor '+f1(t.movHMin)+'…'+f1(t.movHMax):'')+')').join(', ')+'</p>'+
 '<p><button type="button" onclick="editFile()">Bu bölümün dosyasını aç ve elle düzenle</button></p>'+
 '<details><summary>Parça numaraları ('+j.pieceList.length+')</summary><div class="wide"><table><tr><th>No</th><th>Parça</th><th>Boy</th><th>Masa</th><th>x</th><th>y</th><th>z</th></tr>'+j.pieceList.map(p=>'<tr><td>'+p.i+'</td><td>'+esc(NAMES[p.type]||p.type)+' ('+p.type+')</td><td>'+p.size+'</td><td>'+p.tableId+'</td><td>'+p.pos.x+'</td><td>'+p.pos.y+'</td><td>'+p.pos.z+'</td></tr>').join('')+'</table></div></details>'}
async function look(){try{const n=+$('lookN').value;const j=await call('/level/'+n,'GET');renderLook(j);oLoad(j);$('levels').value=n;const h=await call('/history?level='+n+'&limit=20','GET');$('look').innerHTML+=hist(h.history)}catch(e){say(esc(e.message),true)}}
function hist(rows){if(!rows.length)return '<p>Geçmiş yok.</p>';return '<div class="wide"><table><tr><th>Ne zaman</th><th>Ne</th><th>Not</th><th></th></tr>'+rows.map(h=>'<tr><td>'+new Date(h.at).toLocaleString('tr-TR')+'</td><td>'+(h.kind==='patch'?'Bölüm dosyası '+h.file+(h.after?(h.after.test?' (test)':' (yayında)'):' → oyundaki hali'):esc(h.kind))+'</td><td style="white-space:normal">'+esc(h.note||'')+'</td><td><a href="#" onclick="undo({id:\\''+h.id+'\\'});return false">bunu geri al</a> · <a href="#" onclick="undo({batch:\\''+h.batch+'\\'});return false">hepsini (aynı anda yapılanlar)</a></td></tr>').join('')+'</table></div>'}
async function load(){try{const j=await call('?json=1','GET');
 $('cards').innerHTML='<div><b>'+(j.enabled?'Açık':'Kapalı')+'</b><span>Sunucudan bölüm değişikliği</span></div><div><b>'+j.patches.length+'</b><span>Değişen bölüm dosyası</span></div><div><b>'+j.patches.filter(p=>p.test).length+'</b><span>Sadece testte</span></div><div><b>'+Object.keys(j.order).length+'</b><span>Yeri değişen bölüm</span></div><div><b>'+j.testers.length+'</b><span>Test oyuncusu</span></div>';
 const t=$('toggle');t.textContent=j.enabled?'Hepsini kapat (herkes oyundaki bölümleri oynasın)':'Tekrar aç';t.style.background=j.enabled?'var(--red)':'';t.onclick=async()=>{if(!confirm(j.enabled?'Kapatılsın mı? Değişiklikler silinmez, sadece durur.':'Açılsın mı?'))return;try{await call('/enabled','POST',{enabled:!j.enabled});load()}catch(e){say(esc(e.message),true)}};
 $('order').innerHTML=Object.keys(j.order).length?'<p>'+Object.entries(j.order).map(([s,f])=>'Bölüm '+s+' → dosya '+f).join(', ')+'</p>':'<p>Sıra oyundaki gibi.</p>';
 const fx=Object.entries(j.fixedBalls||{});$('fixedList').innerHTML='<p>'+(fx.length?fx.map(([l,b])=>'Bölüm '+l+': her zaman '+b+' top').join(', '):'Yok; bütün bölümler mekanizmayla.')+'</p>';
 $('testers').innerHTML='<p>'+(j.testers.length?j.testers.map(esc).join(', '):'Test oyuncusu yok.')+'</p>';
 $('list').innerHTML=j.patches.length?'<div class="wide"><table><tr><th>Dosya</th><th>Durum</th><th>Adım</th><th>Hareket</th><th>Not</th></tr>'+j.patches.map(p=>'<tr><td><a href="#" onclick="$(\\'lookN\\').value='+p.file+';look();return false">'+p.file+'</a></td><td>'+(p.test?'test':'yayında')+'</td><td>'+p.ops+(p.json?' + dosya':'')+'</td><td>'+(p.spread?'var':'')+'</td><td style="white-space:normal">'+esc(p.note||'')+'</td></tr>').join('')+'</table></div>':'<p>Hiç değişiklik yok; herkes oyundaki bölümleri oynuyor.</p>';
 const h=await call('/history?limit=50','GET');$('hist').innerHTML=hist(h.history)}catch(e){say(esc(e.message),true)}}
show();oShow();load();
</script>`);
}
