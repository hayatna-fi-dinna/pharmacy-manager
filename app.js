'use strict';
/* ================= إدارة الصيدلية — تطبيق أوفلاين ================= */

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = n => { n = Number(n); return isFinite(n) ? n : 0; };
const money = n => { n = num(n); return n.toLocaleString('en-US', { maximumFractionDigits: 2 }); };
const pad2 = n => String(n).padStart(2, '0');
const dstr = (d = new Date()) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const uid = (p = 'x') => p + Date.now().toString(36).slice(-5) + Math.random().toString(36).slice(2, 6);
const daysBetween = (a, b) => Math.round((b - a) / 86400000);
const AR_MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const monthAr = mk => { const p = String(mk).split('-'); return (AR_MONTHS[parseInt(p[1], 10) - 1] || '') + ' ' + p[0]; };

/* ---------- IndexedDB ---------- */
const store = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('pharmpro', 1);
    r.onupgradeneeded = () => { if (!r.result.objectStoreNames.contains('kv')) r.result.createObjectStore('kv'); };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  return {
    async get(k) { try { const db = await open(); return await new Promise((res, rej) => { const q = db.transaction('kv', 'readonly').objectStore('kv').get(k); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); }); } catch (e) { return null; } },
    async set(k, v) { try { const db = await open(); await new Promise((res, rej) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(v, k); tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); }); return true; } catch (e) { return false; } }
  };
})();

/* ---------- state ---------- */
const freshDB = () => ({
  v: 1,
  settings: { name: 'صيدلية د. إسماعيل سعد دلال', branch: 'b1', expWarn: 90, lastBackup: null, tax: 0 },
  branches: [{ id: 'b1', name: 'الفرع الرئيسي' }],
  users: [],
  items: {}, sales: [], purchases: [], suppliers: [], customers: [], payments: [], employees: [], deliveries: []
});
let DB = freshDB();
let CAT = null, CAT_ERR = false;
let ROUTE = 'home';
let SESSION = null;
const isAdmin = () => !!(SESSION && SESSION.role === 'admin');
const ADMIN_ROUTES = ['settings', 'branches', 'staff', 'backup', 'users', 'reports'];

/* ================= AUTH ================= */
function makeSalt() {
  const b = new Uint8Array(12);
  if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(b);
  else for (let i = 0; i < 12; i++) b[i] = Math.floor(Math.random() * 256);
  return [...b].map(x => x.toString(16).padStart(2, '0')).join('');
}
async function hashPass(pw, salt) {
  const s = salt + '|' + pw;
  if (window.crypto && crypto.subtle && crypto.subtle.deriveBits) {
    try {
      const enc = new TextEncoder();
      const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
      const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode(salt), iterations: 120000, hash: 'SHA-256' }, key, 256);
      return 'p1:' + [...new Uint8Array(bits)].map(x => x.toString(16).padStart(2, '0')).join('');
    } catch (e) {}
  }
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; }
  return 'f1:' + h.toString(16);
}
async function verifyPass(user, pw) { return !!user && user.pass === await hashPass(pw, user.salt); }
function lockApp() { SESSION = null; ROUTE = 'home'; document.body.classList.add('locked'); render(); }
function renderLock() {
  const users = DB.users || [];
  document.body.classList.add('locked');
  $('#tabbar').style.display = 'none';
  $('#branchBtn').style.display = 'none';
  $('#view').innerHTML = '<div class="lockwrap"><div class="card lockcard">' +
    '<div class="locklogo">Rx</div>' +
    '<h2 style="margin:8px 0 2px;font-size:17px">' + esc(DB.settings.name || 'إدارة الصيدلية') + '</h2>' +
    '<div class="muted" style="margin-bottom:14px">ادخل بكلمة السر عشان تفتح البرنامج</div>' +
    '<div class="field"><label>المستخدم</label><select id="lockUser">' + users.map(u => '<option value="' + u.id + '">' + esc(u.name) + (u.role === 'admin' ? ' (مدير)' : '') + '</option>').join('') + '</select></div>' +
    '<div class="field"><label>كلمة السر</label><input id="lockPass" type="password" autocomplete="current-password"></div>' +
    '<div class="btnbar"><button class="btn primary block" id="lockGo">دخول</button></div>' +
    '<div class="muted" style="margin-top:10px;font-size:11.5px">الموظف بيدخل بصلاحيات محدودة (بيع وتوريد وعرض بس).</div>' +
    '</div></div>';
  const go = async () => {
    const u = DB.users.find(x => x.id === $('#lockUser').value);
    const pw = $('#lockPass').value;
    if (!u || !pw) { toast('اكتب كلمة السر'); return; }
    if (!(await verifyPass(u, pw))) { toast('كلمة السر غلط'); return; }
    SESSION = { id: u.id, name: u.name, role: u.role };
    document.body.classList.remove('locked');
    $('#tabbar').style.display = '';
    $('#branchBtn').style.display = '';
    render(); toast('أهلاً ' + u.name);
  };
  $('#lockGo').onclick = go;
  $('#lockPass').addEventListener('keydown', e => { if (e.key === 'Enter') go(); });
  $('#lockPass').focus();
}
function renderSetup() {
  document.body.classList.add('locked');
  $('#tabbar').style.display = 'none';
  $('#branchBtn').style.display = 'none';
  $('#view').innerHTML = '<div class="lockwrap"><div class="card lockcard">' +
    '<div class="locklogo">Rx</div>' +
    '<h2 style="margin:8px 0 2px;font-size:17px">إعداد أول مرة</h2>' +
    '<div class="muted" style="margin-bottom:14px">اعمل حساب المدير (انت) — بكلمة السر دي هتفتح البرنامج وتدير كل حاجة.</div>' +
    '<div class="field"><label>اسم الصيدلية</label><input id="setName" value="' + esc(DB.settings.name) + '"></div>' +
    '<div class="field"><label>اسمك (المدير)</label><input id="setUser" placeholder="د. إسماعيل"></div>' +
    '<div class="field"><label>كلمة السر (٤ حروف على الأقل)</label><input id="setPass" type="password"></div>' +
    '<div class="field"><label>تأكيد كلمة السر</label><input id="setPass2" type="password"></div>' +
    '<div class="btnbar"><button class="btn primary block" id="setGo">ابدأ</button></div></div></div>';
  $('#setGo').onclick = async () => {
    const name = $('#setUser').value.trim();
    const p1 = $('#setPass').value, p2 = $('#setPass2').value;
    if (!name) { toast('اكتب اسمك'); return; }
    if (p1.length < 4) { toast('كلمة السر قصيرة'); return; }
    if (p1 !== p2) { toast('كلمتين السر مش زي بعض'); return; }
    const salt = makeSalt();
    const pass = await hashPass(p1, salt);
    DB.settings.name = $('#setName').value.trim() || DB.settings.name;
    DB.users = [{ id: uid('u'), name, role: 'admin', salt, pass, ts: new Date().toISOString() }];
    save();
    SESSION = { id: DB.users[0].id, name, role: 'admin' };
    document.body.classList.remove('locked');
    $('#tabbar').style.display = '';
    $('#branchBtn').style.display = '';
    render(); toast('تم — أهلاً ' + name);
  };
}

let UI = { br: 'b1', stockFilter: 'mine', stockQ: '', };

function save() {
  clearTimeout(save._t);
  save._t = setTimeout(async () => {
    await store.set('db', DB);
    try { localStorage.setItem('pharmpro.db', JSON.stringify(DB)); } catch (e) {}
  }, 250);
}

async function boot() {
  const fromIdb = await store.get('db');
  if (fromIdb && fromIdb.items) DB = Object.assign(freshDB(), fromIdb);
  else {
    try { const raw = localStorage.getItem('pharmpro.db'); if (raw) DB = Object.assign(freshDB(), JSON.parse(raw)); } catch (e) {}
  }
  if (migrate(DB)) save();
  if (!DB.branches || !DB.branches.length) DB.branches = [{ id: 'b1', name: 'الفرع الرئيسي' }];
  UI.br = DB.settings.branch || DB.branches[0].id;
  $('#brandName').textContent = DB.settings.name || 'إدارة الصيدلية';
  if (window.__CATALOG__) {
    CAT = window.__CATALOG__;
  } else {
    try {
      const r = await fetch('catalog.json', { cache: 'force-cache' });
      CAT = await r.json();
    } catch (e) { CAT_ERR = true; CAT = { forms: [], ings: [], items: [] }; }
  }
  render();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ---------- helpers ---------- */
function toast(msg) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('on');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('on'), 2200);
}
function autoDir(root) {
  if (!root) return;
  root.querySelectorAll('input, textarea').forEach(el => {
    const t = (el.getAttribute('type') || 'text').toLowerCase();
    if (['text', 'search', 'tel', 'email', 'url'].includes(t) || el.tagName === 'TEXTAREA') el.setAttribute('dir', 'auto');
  });
}
function sheet(title, bodyHTML, opts = {}) {
  const root = $('#sheetRoot');
  root.innerHTML = '<div class="sheet-back"><div class="sheet"><div class="sheet-h"><b>' + esc(title) + '</b><button class="sheet-x" id="sheetX">✕</button></div><div class="sheet-b" id="sheetB">' + bodyHTML + '</div></div></div>';
  const close = () => { try { opts.onClose && opts.onClose(); } catch (e) {} root.innerHTML = ''; };
  $('#sheetX').onclick = close;
  root.firstElementChild.onclick = e => { if (e.target === root.firstElementChild) close(); };
  autoDir($('#sheetB'));
  if (opts.onMount) opts.onMount($('#sheetB'), close);
  return close;
}
const branchName = id => (DB.branches.find(b => b.id === id) || {}).name || '—';
const curBr = () => UI.br;
function itemKey(base, br) { return base + '@' + br; }
function baseOf(key) { return key.split('@')[0]; }
function catOf(key) { const b = baseOf(key); return b[0] === 'c' ? parseInt(b.slice(1), 10) : -1; }

function ensureItem(base, br) {
  const key = itemKey(base, br);
  if (DB.items[key]) return DB.items[key];
  let it;
  if (base[0] === 'c') {
    const c = CAT.items[parseInt(base.slice(1), 10)];
    if (!c) return null;
    it = { id: key, base, br, name: c[0], nameAr: c[1], size: c[2], form: c[3] >= 0 ? (CAT.forms[c[3]] || '') : '', price: c[4] || 0, cost: 0, qty: 0, min: 0, exp: '', barcode: '', mfr: c[5] || '', ing: c[6] >= 0 ? (CAT.ings[c[6]] || '') : '', cat: 1, unit: 'علبة', unitCfg: { useStrip: false, usePiece: false, stripsPerBox: 1, piecesPerStrip: 1 }, units: [{ k: 'box', n: 'علبة', f: 1 }], baseUnit: 'box', prices: { box: c[4] || 0 }, costPrices: { box: 0 }, batches: [] };
  } else {
    it = { id: key, base, br, name: '', nameAr: '', size: '', form: '', price: 0, cost: 0, qty: 0, min: 0, exp: '', barcode: '', mfr: '', ing: '', cat: 0, unit: 'علبة', unitCfg: { useStrip: false, usePiece: false, stripsPerBox: 1, piecesPerStrip: 1 }, units: [{ k: 'box', n: 'علبة', f: 1 }], baseUnit: 'box', prices: {}, costPrices: {}, batches: [] };
  }
  DB.items[key] = it;
  return it;
}

function itemsOf(br) {
  const out = [];
  for (const k in DB.items) { const it = DB.items[k]; if (!br || br === 'all' || it.br === br) out.push(it); }
  return out;
}
function stockStatus(it) {
  if (num(it.qty) <= 0) return 'zero';
  if (num(it.min) > 0 && num(it.qty) <= num(it.min)) return 'low';
  return 'ok';
}
function expiryStatus(it) {
  if (!it.exp) return null;
  const d = new Date(it.exp.length === 7 ? it.exp + '-01' : it.exp);
  if (isNaN(d)) return null;
  const dd = daysBetween(new Date(), d);
  if (dd < 0) return 'bad';
  if (dd <= num(DB.settings.expWarn || 90)) return 'exp';
  return null;
}

/* ---------- الوحدات: علبة / شريط / جزء ---------- */
const APP_VER = '2.1';
const round2 = n => Math.round(num(n) * 100) / 100;
const qnum = n => String(round2(n));
function unitCfgOf(it) {
  const c = (it && it.unitCfg) || {};
  return {
    useStrip: !!c.useStrip,
    usePiece: !!c.usePiece,
    stripsPerBox: num(c.stripsPerBox) > 0 ? num(c.stripsPerBox) : 1,
    piecesPerStrip: num(c.piecesPerStrip) > 0 ? num(c.piecesPerStrip) : 1
  };
}
function buildUnits(cfg) {
  const c = cfg || {};
  const spb = num(c.stripsPerBox) > 0 ? num(c.stripsPerBox) : 1;
  const pps = num(c.piecesPerStrip) > 0 ? num(c.piecesPerStrip) : 1;
  if (c.useStrip && c.usePiece) return [{ k: 'box', n: 'علبة', f: spb * pps }, { k: 'strip', n: 'شريط', f: pps }, { k: 'piece', n: 'جزء', f: 1 }];
  if (c.useStrip) return [{ k: 'box', n: 'علبة', f: spb }, { k: 'strip', n: 'شريط', f: 1 }];
  if (c.usePiece) return [{ k: 'box', n: 'علبة', f: pps }, { k: 'piece', n: 'جزء', f: 1 }];
  return [{ k: 'box', n: 'علبة', f: 1 }];
}
function unitsOf(it) {
  if (!it) return [{ k: 'box', n: 'علبة', f: 1 }];
  let us = (it.units && it.units.length) ? it.units.slice() : null;
  if (!us) us = buildUnits(unitCfgOf(it));
  us.sort((a, b) => num(b.f) - num(a.f));
  return us;
}
function baseKey(it) {
  const us = unitsOf(it);
  if (it && it.baseUnit && us.some(u => u.k === it.baseUnit)) return it.baseUnit;
  return us.length ? us[us.length - 1].k : 'box';
}
function unitByKey(it, k) {
  const us = unitsOf(it);
  return us.find(u => u.k === k) || us[us.length - 1] || { k: 'box', n: 'علبة', f: 1 };
}
function unitFactor(it, k) { return num(unitByKey(it, k).f) || 1; }
function unitName(it, k) { return unitByKey(it, k).n || 'وحدة'; }
function pricePer(it, k) {
  if (it && it.prices && it.prices[k] !== undefined && it.prices[k] !== null && it.prices[k] !== '') return num(it.prices[k]);
  const b = unitByKey(it, baseKey(it));
  return round2(num(it.price) * (unitFactor(it, k) / (num(b.f) || 1)));
}
function costPer(it, k) {
  if (it && it.costPrices && it.costPrices[k] !== undefined && it.costPrices[k] !== null && it.costPrices[k] !== '') return num(it.costPrices[k]);
  const b = unitByKey(it, baseKey(it));
  return round2(num(it.cost) * (unitFactor(it, k) / (num(b.f) || 1)));
}
function qtyText(it, q) {
  const us = unitsOf(it);
  let rem = num(q);
  const neg = rem < 0;
  if (neg) rem = -rem;
  const parts = [];
  us.forEach(u => {
    const f = num(u.f) || 1;
    const n = Math.floor((rem + 1e-9) / f);
    if (n > 0) { parts.push(n + ' ' + u.n); rem -= n * f; }
  });
  if (rem > 0.004) parts.push(qnum(rem) + ' ' + (us[us.length - 1] || { n: 'وحدة' }).n);
  const s = parts.length ? parts.join(' + ') : '0';
  return neg ? '-' + s : s;
}
function boxEq(it, q) {
  const top = unitsOf(it)[0] || { n: 'علبة', f: 1 };
  return qnum(num(q) / (num(top.f) || 1)) + ' ' + top.n;
}
function unitsHint(units) {
  const us = (units || []).slice().sort((a, b) => num(b.f) - num(a.f));
  if (us.length <= 1) return 'علبة بس — لو بتبيع بالشريط أو الجزء فعّلهم فوق.';
  const top = us[0];
  return '1 ' + top.n + ' = ' + us.slice(1).map(u => qnum(num(top.f) / (num(u.f) || 1)) + ' ' + u.n).join(' = ');
}
function topUnit(it) { return unitsOf(it)[0] || { k: 'box', n: 'علبة', f: 1 }; }
function topPrice(it) { return pricePer(it, topUnit(it).k); }
function topCost(it) { return costPer(it, topUnit(it).k); }

/* ---------- الباركود ---------- */
function barcodeList(it) {
  if (!it || !it.barcode) return [];
  return String(it.barcode).split(/[,\s;|]+/).map(s => s.trim()).filter(Boolean);
}
function findByBarcode(code, br) {
  const c = String(code || '').trim();
  if (!c) return null;
  const scoped = itemsOf(br === 'all' || !br ? null : br).find(it => barcodeList(it).includes(c));
  if (scoped) return scoped;
  return itemsOf(null).find(it => barcodeList(it).includes(c)) || null;
}

/* ---------- ترحيل البيانات القديمة (بدون ما تضيع) ---------- */
function supplierTotals(db, id) {
  const ps = (db.purchases || []).filter(p => p.sup === id);
  const total = ps.reduce((a, p) => a + num(p.total), 0);
  const paidInv = ps.reduce((a, p) => a + num(p.paid), 0);
  const pays = (db.payments || []).filter(x => x.kind === 'supplier' && x.party === id);
  const paidExtra = pays.reduce((a, x) => a + num(x.amount), 0);
  const paid = paidInv + paidExtra;
  return { invoices: ps, payments: pays, count: ps.length, total, paidInv, paidExtra, paid, remaining: Math.max(0, round2(total - paid)) };
}
function customerTotals(db, id) {
  const ss = (db.sales || []).filter(s => s.cust === id);
  const credit = ss.filter(s => s.method === 'credit');
  const total = credit.reduce((a, s) => a + num(s.total), 0);
  const pays = (db.payments || []).filter(x => x.kind === 'customer' && x.party === id);
  const paid = pays.reduce((a, x) => a + num(x.amount), 0);
  return { invoices: ss, payments: pays, count: ss.length, total, paid, remaining: Math.max(0, round2(total - paid)) };
}
function syncBalances(db) {
  (db.suppliers || []).forEach(s => { s.balance = supplierTotals(db, s.id).remaining; });
  (db.customers || []).forEach(c => { c.balance = customerTotals(db, c.id).remaining; });
}
function migrate(db) {
  let changed = false;
  if (num(db.v) < 2) {
    for (const k in (db.items || {})) {
      const it = db.items[k];
      if (!it.units || !it.units.length) {
        it.units = [{ k: 'box', n: it.unit || 'علبة', f: 1 }];
        it.baseUnit = 'box';
        it.unitCfg = { useStrip: false, usePiece: false, stripsPerBox: 1, piecesPerStrip: 1 };
        changed = true;
      }
      if (!it.prices) { it.prices = {}; it.prices[baseKey(it)] = num(it.price); }
      if (!it.costPrices) { it.costPrices = {}; it.costPrices[baseKey(it)] = num(it.cost); }
      if (!it.batches) it.batches = [];
      it.unit = unitName(it, baseKey(it));
    }
    (db.purchases || []).forEach(p => {
      if (p.disc === undefined) p.disc = 0;
      if (!p.discType) p.discType = 'amt';
      if (p.sub === undefined) p.sub = round2(num(p.total) + num(p.disc));
      (p.lines || []).forEach(l => {
        if (l.unit === undefined) { l.unit = 'box'; l.f = 1; l.unitName = 'علبة'; }
        if (l.bonus === undefined) l.bonus = 0;
        if (l.batch === undefined) l.batch = '';
      });
      changed = true;
    });
    (db.sales || []).forEach(s => (s.lines || []).forEach(l => {
      if (l.unit === undefined) { l.unit = 'box'; l.f = 1; l.unitName = 'علبة'; }
    }));
    db.v = 2;
    changed = true;
  }
  const before = JSON.stringify((db.suppliers || []).map(s => s.balance)) + JSON.stringify((db.customers || []).map(c => c.balance));
  syncBalances(db);
  if (before !== JSON.stringify((db.suppliers || []).map(s => s.balance)) + JSON.stringify((db.customers || []).map(c => c.balance))) changed = true;
  return changed;
}

/* ---------- product search ---------- */
function matchItem(it, q) {
  if (!q) return true;
  if (barcodeList(it).some(b => b.toLowerCase() === q)) return true;
  return (it.name || '').toLowerCase().includes(q) || (it.nameAr || '').includes(q) || (it.ing || '').toLowerCase().includes(q);
}
function searchProducts(q, br, limit = 40) {
  q = (q || '').trim().toLowerCase();
  const out = [];
  const seen = new Set();
  // الباركود بالظبط الأول
  if (/^[0-9]{4,}$/.test(q)) {
    const hit = findByBarcode(q, br);
    if (hit) { out.push(hit); seen.add(hit.base); }
  }
  for (const it of itemsOf(br)) {
    if (matchItem(it, q) && !out.includes(it)) { out.push(it); seen.add(it.base); }
    if (out.length >= limit) break;
  }
  if (CAT && out.length < limit) {
    for (let i = 0; i < CAT.items.length && out.length < limit; i++) {
      const c = CAT.items[i];
      const base = 'c' + i;
      if (seen.has(base)) continue;
      const hay = (c[0] + ' ' + c[1] + ' ' + (c[6] >= 0 ? CAT.ings[c[6]] : '')).toLowerCase();
      if (!q || hay.includes(q)) out.push({ ghost: true, base, c });
    }
  }
  return out;
}

/* ---------- router ---------- */
const ROUTES = {};
function go(r) { ROUTE = r; render(); window.scrollTo(0, 0); }
function render() {
  if (!DB.users || !DB.users.length) { renderSetup(); return; }
  if (!SESSION) { renderLock(); return; }
  if (ADMIN_ROUTES.includes(ROUTE) && !isAdmin()) { ROUTE = 'home'; toast('الشاشة دي للمدير بس'); }
  $$('#tabbar .tab').forEach(b => b.classList.toggle('on', b.dataset.route === ROUTE || (ROUTE.startsWith(b.dataset.route) && b.dataset.route !== 'more')));
  $('#branchBtn').textContent = UI.br === 'all' ? 'كل الفروع' : branchName(UI.br);
  $('#brandName').textContent = DB.settings.name || 'إدارة الصيدلية';
  const v = $('#view');
  const fn = ROUTES[ROUTE] || ROUTES.home;
  v.innerHTML = fn();
  autoDir(v);
  (fn.mount || (() => {}))(v);
}
function setRoute(r) { ROUTE = r; render(); }


const ICONS = {
  users: '<circle cx="9" cy="8" r="3.2"/><path d="M2.8 20c0-3.2 2.8-5.2 6.2-5.2s6.2 2 6.2 5.2"/><path d="M16.5 5.2a3 3 0 0 1 0 5.6"/><path d="M18 14.4c2 .5 3.4 2.2 3.4 4.4"/>',
  factory: '<path d="M3 20.5V10l5 3V10l5 3V8.5l5 3V20.5z"/><path d="M3 20.5h18"/><path d="M7 6.5V3.5h3v3"/>',
  briefcase: '<rect x="2.8" y="7.4" width="18.4" height="12.6" rx="2.2"/><path d="M9 7.4V5.2h6v2.2"/><path d="M2.8 12.4h18.4"/>',
  scooter: '<circle cx="6" cy="17.4" r="3.1"/><circle cx="18.2" cy="17.4" r="3.1"/><path d="M9.1 17.4h6"/><path d="M14.4 6.2h3l1.2 8.4"/><path d="M5.2 9.4h5.2"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.4"/><path d="M15.6 15.6 21 21"/>',
  bell: '<path d="M6 9.4a6 6 0 0 1 12 0c0 4 1.4 5.6 1.4 5.6H4.6S6 13.4 6 9.4z"/><path d="M9.6 18.6a2.6 2.6 0 0 0 4.8 0"/>',
  store: '<path d="M3.4 9.6 5 4.4h14l1.6 5.2"/><path d="M3.4 9.6a2.6 2.6 0 0 0 4.4 1.9 2.6 2.6 0 0 0 4.4 0 2.6 2.6 0 0 0 4.4 0 2.6 2.6 0 0 0 4.4-1.9"/><path d="M5 12.2v8h14v-8"/><path d="M9.6 20.2v-5h4.8v5"/>',
  chart: '<path d="M3.4 20.6h17.2"/><rect x="5" y="12" width="3.4" height="8.6" rx="1"/><rect x="10.3" y="7" width="3.4" height="13.6" rx="1"/><rect x="15.6" y="10" width="3.4" height="10.6" rx="1"/>',
  save: '<path d="M4 4h12.4L20 7.6V20H4z"/><path d="M8 4v6h8V4"/><path d="M8 20v-5.4h8V20"/>',
  gear: '<circle cx="12" cy="12" r="3.2"/><path d="M12 3.4v2.2M12 18.4v2.2M4.9 4.9l1.6 1.6M17.5 17.5l1.6 1.6M3.4 12h2.2M18.4 12h2.2M4.9 19.1l1.6-1.6M17.5 6.5l1.6-1.6"/>',
  pill: '<rect x="3.2" y="8.4" width="17.6" height="7.2" rx="3.6" transform="rotate(-45 12 12)"/><path d="M9.2 9.2l5.6 5.6"/>',
  receipt: '<path d="M6 3.4h12v17.2l-3-1.8-3 1.8-3-1.8-3 1.8z"/><path d="M9 8.6h6M9 12.4h4"/>',
  truck: '<rect x="2.4" y="7.4" width="10.4" height="8.4" rx="1.4"/><path d="M12.8 10.4h3.6l3 3v2.4h-6.6z"/><circle cx="6.2" cy="18" r="1.5"/><circle cx="16.6" cy="18" r="1.5"/>',
  wallet: '<rect x="3" y="6.4" width="18" height="13.2" rx="2.4"/><path d="M3 10.4h18"/><circle cx="16.6" cy="15" r="1.2"/>',
  arrowUp: '<path d="M12 19V5"/><path d="M6.4 10.6 12 5l5.6 5.6"/>',
  arrowDown: '<path d="M12 5v14"/><path d="M17.6 13.4 12 19l-5.6-5.6"/>',
  box: '<path d="M3.2 7.6 12 3.2l8.8 4.4v8.8L12 20.8 3.2 16.4z"/><path d="M3.2 7.6 12 12l8.8-4.4"/><path d="M12 12v8.8"/>',
  cash: '<rect x="2.8" y="6.6" width="18.4" height="11" rx="2.2"/><circle cx="12" cy="12.1" r="2.6"/><path d="M6 10v4M18 10v4"/>',
  pin: '<path d="M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.8 7 11 7 11z"/><circle cx="12" cy="10" r="2.6"/>',
  lock: '<rect x="4.6" y="10.4" width="14.8" height="9.6" rx="2"/><path d="M8.2 10.4V7.6a3.8 3.8 0 0 1 7.6 0v2.8"/>',
  camera: '<path d="M3.2 8.4h3.4l1.4-2.2h6l1.4 2.2h3.4v11H3.2z"/><circle cx="12" cy="13.6" r="3.2"/>',
  print: '<path d="M6.4 9V3.6h11.2V9"/><rect x="3.2" y="9" width="17.6" height="7.2" rx="1.6"/><path d="M6.4 16.2h11.2v4.2H6.4z"/>'
};
function ico(n, size) {
  const s = size || 18;
  return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s + '" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[n] || '') + '</svg>';
}

/* ---------- shared pieces ---------- */
function branchChips() {
  return '<div class="chips" id="brChips">' + DB.branches.map(b => '<button class="chip' + (UI.br === b.id ? ' on' : '') + '" data-br="' + b.id + '">' + esc(b.name) + '</button>').join('') +
    (DB.branches.length > 1 ? '<button class="chip' + (UI.br === 'all' ? ' on' : '') + '" data-br="all">كل الفروع</button>' : '') + '</div>';
}
function bindBranchChips(root) {
  $$('#brChips .chip', root).forEach(b => b.onclick = () => { UI.br = b.dataset.br; DB.settings.branch = UI.br === 'all' ? (DB.branches[0] || {}).id : UI.br; save(); render(); });
}
function kpi(lbl, val, cls = '') {
  return '<div class="kpi ' + cls + '"><span class="k-lbl">' + lbl + '</span><span class="k-val">' + val + '</span></div>';
}
function itemRow(it, opts = {}) {
  const st = stockStatus(it), ex = expiryStatus(it);
  const name = it.nameAr || it.name;
  const sub = [it.ing, it.size, it.form].filter(Boolean).join(' · ') || (it.mfr || '');
  const badges = [];
  const multi = unitsOf(it).length > 1;
  if (num(it.qty) > 0) badges.push('<span class="badge ' + st + '">' + esc(qtyText(it, it.qty)) + '</span>');
  else badges.push('<span class="badge zero">صفر</span>');
  if (multi) badges.push('<span class="badge">= ' + esc(boxEq(it, it.qty)) + '</span>');
  if (ex === 'bad') badges.push('<span class="badge bad">منتهي</span>');
  else if (ex === 'exp') badges.push('<span class="badge exp">' + esc(it.exp) + '</span>');
  return '<button class="row" data-key="' + esc(it.id) + '">' +
    '<span class="avatar">' + esc((name || '؟').slice(0, 1)) + '</span>' +
    '<span class="row-main"><span class="row-t"><bdi>' + esc(name) + '</bdi></span><span class="row-s"><bdi>' + esc(sub) + '</bdi></span></span>' +
    '<span class="row-end"><span class="price">' + money(topPrice(it)) + ' <small>ج.م' + (multi ? '/' + esc(topUnit(it).n) : '') + '</small></span><span style="display:flex;gap:3px">' + badges.join('') + '</span></span>' +
    '</button>';
}

/* ================= HOME ================= */
ROUTES.home = function () {
  const br = UI.br;
  const its = itemsOf(br);
  const today = dstr();
  const mk = today.slice(0, 7);
  const sales = DB.sales.filter(s => br === 'all' || s.br === br);
  const todaySales = sales.filter(s => s.ts.slice(0, 10) === today);
  const monthSales = sales.filter(s => s.ts.slice(0, 7) === mk);
  const sum = a => a.reduce((x, s) => x + num(s.total), 0);
  const profit = monthSales.reduce((x, s) => x + s.lines.reduce((y, l) => y + (num(l.price) - num(l.cost) * (num(l.f) || 1)) * num(l.qty), 0) - num(s.disc), 0);
  const low = its.filter(i => stockStatus(i) === 'low' || (num(i.min) > 0 && num(i.qty) <= num(i.min)));
  const expSoon = its.filter(i => expiryStatus(i) === 'exp');
  const expired = its.filter(i => expiryStatus(i) === 'bad');
  const stockVal = its.reduce((x, i) => x + num(i.qty) * num(i.cost || i.price), 0);
  // last 7 days
  const days = [...Array(7)].map((_, k) => { const d = new Date(); d.setDate(d.getDate() - (6 - k)); return dstr(d); });
  const per = days.map(d => sum(sales.filter(s => s.ts.slice(0, 10) === d)));
  const max = Math.max(1, ...per);
  const bars = per.map((v, i) => {
    const h = Math.round((v / max) * 92);
    return '<rect x="' + (i * 14 + 4) + '" y="' + (96 - h) + '" width="6" height="' + h + '" rx="2" fill="' + (i === 6 ? '#1f5d50' : '#8cc0b2') + '"/>';
  }).join('');
  // top items this month
  const tally = {};
  monthSales.forEach(s => s.lines.forEach(l => { tally[l.name] = (tally[l.name] || 0) + num(l.qty); }));
  const top = Object.entries(tally).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const topMax = Math.max(1, ...top.map(t => t[1]));

  const hasData = Object.keys(DB.items).length > 0;
  const lb = DB.settings.lastBackup ? new Date(String(DB.settings.lastBackup).replace(' ', 'T')).getTime() : 0;
  const backupDue = hasData && (!lb || (Date.now() - lb) > 7 * 86400000);
  return '<div class="sec">' + branchChips() + '</div>' +
    (backupDue ? '<div class="card sec" style="background:var(--warn-bg);box-shadow:none"><div style="display:flex;gap:10px;align-items:center"><div style="flex:1"><b style="font-size:13.5px">خد نسخة احتياطية النهاردة</b><div class="muted" style="color:#7a4a00">البيانات محفوظة على جهازك بس — لو اتمسحت بيانات المتصفح هتضيع.</div></div><button class="btn primary sm" data-go="backup">نسخة</button></div></div>' : '') +
    '<div class="grid2 sec">' +
      kpi('مبيعات النهاردة', money(sum(todaySales)) + ' <small>ج.م</small>', 'accent') +
      kpi('مبيعات الشهر', money(sum(monthSales)) + ' <small>ج.م</small>') +
      kpi('أرباح الشهر (تقديري)', money(profit) + ' <small>ج.م</small>') +
      kpi('قيمة المخزون', money(stockVal) + ' <small>ج.م</small>') +
    '</div>' +
    '<div class="grid3 sec">' +
      '<div class="kpi"><span class="k-lbl">أصناف</span><span class="k-val">' + its.length + '</span></div>' +
      '<div class="kpi warn"><span class="k-lbl">نواقص</span><span class="k-val">' + low.length + '</span></div>' +
      '<div class="kpi bad"><span class="k-lbl">منتهي</span><span class="k-val">' + expired.length + '</span></div>' +
    '</div>' +
    (expSoon.length || expired.length ? '<div class="pill-note">فيه ' + expired.length + ' صنف منتهي و' + expSoon.length + ' قرب ينتهي — افتح التنبيهات.</div>' : '') +
    '<div class="card sec"><div class="sec-h" style="margin-top:0"><h2>مبيعات آخر ٧ أيام</h2><button class="link" data-go="reports">تقارير</button></div>' +
      (max <= 1 ? '<div class="empty" style="padding:26px 0">لسه مفيش مبيعات الأسبوع ده</div>' : '<svg class="chart" viewBox="0 0 100 100" preserveAspectRatio="none">' + bars + '</svg>') +
      '<div class="chart-lbl">' + days.map(d => '<span>' + d.slice(8) + '</span>').join('') + '</div></div>' +
    '<div class="card sec"><div class="sec-h" style="margin-top:0"><h2>أكتر الأصناف حركة (الشهر)</h2></div>' +
      (top.length ? top.map(([n, q]) => '<div class="bar-row"><span style="font-size:12px;width:40%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"><bdi>' + esc(n) + '</bdi></span><span class="bar-track"><span class="bar-fill" style="width:' + Math.round(q / topMax * 100) + '%"></span></span><b style="font-size:12px">' + q + '</b></div>').join('') : '<div class="empty">لسه مفيش مبيعات الشهر ده</div>') +
    '</div>' +
    '<div class="sec-h"><h2>آخر العمليات</h2><button class="link" data-go="sell">بيع جديد</button></div>' +
    '<div class="list">' + (sales.slice(-5).reverse().map(s => '<div class="row"><span class="avatar">🧾</span><span class="row-main"><span class="row-t">' + esc(s.custName || 'عميل نقدي') + '</span><span class="row-s">' + esc(s.ts.slice(0, 10)) + ' · ' + s.lines.length + ' صنف</span></span><span class="row-end"><span class="price">' + money(s.total) + '</span></span></div>').join('') || '<div class="empty">مفيش عمليات لسه</div>') + '</div>';
};
ROUTES.home.mount = root => {
  bindBranchChips(root);
  $$('[data-go]', root).forEach(b => b.onclick = () => setRoute(b.dataset.go));
};

/* ================= STOCK ================= */
ROUTES.stock = function () {
  const q = UI.stockQ.trim().toLowerCase();
  let rows = [];
  if (UI.stockFilter === 'mine') {
    rows = itemsOf(UI.br).filter(it => matchItem(it, q)).sort((a, b) => (a.nameAr || a.name).localeCompare(b.nameAr || b.name, 'ar'));
  } else {
    rows = searchProducts(q, UI.br, 200).map(r => r.ghost ? { ghost: true, base: r.base, c: r.c } : r);
  }
  if (UI.stockFilter === 'low') rows = itemsOf(UI.br).filter(i => num(i.min) > 0 && num(i.qty) <= num(i.min) && matchItem(i, q));
  if (UI.stockFilter === 'exp') rows = itemsOf(UI.br).filter(i => (expiryStatus(i) === 'exp' || expiryStatus(i) === 'bad') && matchItem(i, q));
  const countMine = itemsOf(UI.br).length;
  return '<div class="search sec"><span class="ic">🔍</span><input id="stockQ" placeholder="اسم الصنف أو الباركود…" value="' + esc(UI.stockQ) + '">' + (UI.stockQ ? '<button class="clr" id="clrQ">✕</button>' : '') + '<button class="clr" id="scanQ" title="قراءة باركود">' + ico('camera', 16) + '</button></div>' +
    '<div class="chips sec">' +
      ['mine|اللي عندي', 'all|كل الأصناف', 'low|نواقص', 'exp|قرب ينتهي'].map(x => { const [k, l] = x.split('|'); return '<button class="chip' + (UI.stockFilter === k ? ' on' : '') + '" data-f="' + k + '">' + l + (k === 'mine' ? ' <span class="n">' + countMine + '</span>' : '') + '</button>'; }).join('') +
    '</div>' +
    (UI.stockFilter === 'all' ? '<div class="pill-info">دي كل منتجات «معاك في الصيدلية» — دوس على أي صنف تضيفه لمخزونك بالسعر والكمية.</div>' : '') +
    '<div class="list">' + (rows.length ? rows.map(r => {
      if (r.ghost) {
        const c = r.c; const nm = c[1] || c[0];
        return '<button class="row" data-cat="' + esc(r.base) + '"><span class="avatar">＋</span><span class="row-main"><span class="row-t"><bdi>' + esc(nm) + '</bdi></span><span class="row-s"><bdi>' + esc([c[6] >= 0 ? CAT.ings[c[6]] : '', c[2], c[5]].filter(Boolean).join(' · ')) + '</bdi></span></span><span class="row-end"><span class="price">' + (c[4] ? money(c[4]) + ' <small>ج.م</small>' : '<small>سعر مش متحدد</small>') + '</span></span></button>';
      }
      return itemRow(r);
    }).join('') : '<div class="empty">' + (UI.stockFilter === 'all' ? 'مفيش نتايج — جرّب اسم تاني' : 'مفيش أصناف هنا لسه. اضغط «＋ صنف» أو دور في «كل الأصناف».') + '</div>') + '</div>' +
    (rows.length >= 200 ? '<div class="empty">بنعرض أول 200 — ضيّق البحث</div>' : '') +
    '<button class="fab" id="addManual">＋</button>';
};
ROUTES.stock.mount = root => {
  const inp = $('#stockQ', root);
  if (inp) {
    inp.oninput = () => { UI.stockQ = inp.value; const pos = inp.selectionStart; render(); const n = $('#stockQ'); if (n) { n.focus(); n.setSelectionRange(pos, pos); } };
  }
  const clr = $('#clrQ', root); if (clr) clr.onclick = () => { UI.stockQ = ''; render(); };
  const sc = $('#scanQ', root);
  if (sc) sc.onclick = () => scanSheet(code => {
    const hit = findByBarcode(code, UI.br);
    if (hit) { UI.stockQ = ''; openItem(hit.id); }
    else barcodeNotFound(code, {
      onNew: bc => { const it = ensureItem('m' + uid(''), UI.br === 'all' ? DB.branches[0].id : UI.br); openItem(it.id, false, { barcode: bc }); },
      onManual: () => { UI.stockQ = code; render(); }
    });
  });
  $$('[data-f]', root).forEach(b => b.onclick = () => { UI.stockFilter = b.dataset.f; render(); });
  $$('[data-key]', root).forEach(b => b.onclick = () => openItem(b.dataset.key));
  $$('[data-cat]', root).forEach(b => b.onclick = () => openItem(itemKey(b.dataset.cat, UI.br === 'all' ? DB.branches[0].id : UI.br), true));
  const add = $('#addManual', root); if (add) add.onclick = () => openItem(null);
};

/* ================= ITEM SHEET ================= */
function openItem(key, isNew, prefill) {
  let it = null;
  if (key) it = DB.items[key] || ensureItem(baseOf(key), (key.split('@')[1] || UI.br));
  const br = it ? it.br : (UI.br === 'all' ? DB.branches[0].id : UI.br);
  const cfg0 = unitCfgOf(it || {});
  const v = it || { name: '', nameAr: '', ing: '', mfr: '', size: '', form: '', price: 0, cost: 0, qty: 0, min: 0, exp: '', barcode: (prefill && prefill.barcode) || '', cat: 0 };
  const st = { cfg: cfg0, units: buildUnits(cfg0), prices: {}, costs: {} };
  st.units.forEach(u => {
    st.prices[u.k] = it ? pricePer(it, u.k) : (u.k === 'box' ? num(v.price) || '' : '');
    st.costs[u.k] = it ? costPer(it, u.k) : '';
  });
  const unitCard = () => '<div class="card" style="box-shadow:none;border:1px solid var(--line);padding:11px;margin-bottom:10px">' +
    '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px"><b style="font-size:13px">الوحدات</b><span class="muted" style="text-align:left">' + esc(unitsHint(st.units)) + '</span></div>' +
    '<div class="chips">' +
      '<button class="chip on" disabled>علبة</button>' +
      '<button class="chip' + (st.cfg.useStrip ? ' on' : '') + '" id="uStrip">شريط</button>' +
      '<button class="chip' + (st.cfg.usePiece ? ' on' : '') + '" id="uPiece">جزء</button>' +
    '</div>' +
    '<div class="two" style="margin-top:8px">' +
      '<div class="field" style="margin:0"><label>العلبة فيها كام شريط؟</label><input id="uSpb" inputmode="decimal" value="' + qnum(st.cfg.stripsPerBox) + '"' + (st.cfg.useStrip ? '' : ' disabled') + '></div>' +
      '<div class="field" style="margin:0"><label>الشريط فيه كام جزء؟</label><input id="uPps" inputmode="decimal" value="' + qnum(st.cfg.piecesPerStrip) + '"' + (st.cfg.usePiece ? '' : ' disabled') + '></div>' +
    '</div></div>';
  const priceCard = () => '<div class="card" style="box-shadow:none;border:1px solid var(--line);padding:11px;margin-bottom:10px"><b style="font-size:13px">الأسعار لكل وحدة</b>' +
    st.units.map(u => '<div class="two" style="margin-top:8px">' +
      '<div class="field" style="margin:0"><label>بيع ' + esc(u.n) + ' (ج.م)</label><input data-up="' + u.k + '" inputmode="decimal" value="' + (st.prices[u.k] === '' || st.prices[u.k] === undefined ? '' : qnum(st.prices[u.k])) + '"' + (isAdmin() ? '' : ' readonly') + '></div>' +
      '<div class="field" style="margin:0"><label>شراء ' + esc(u.n) + ' (ج.م)</label><input data-uc="' + u.k + '" inputmode="decimal" value="' + (st.costs[u.k] === '' || st.costs[u.k] === undefined ? '' : qnum(st.costs[u.k])) + '"' + (isAdmin() ? '' : ' readonly') + '></div>' +
    '</div>').join('') +
    '<div class="muted" style="margin-top:6px">الكمية بتتخزن بالـ' + esc(st.units[st.units.length - 1].n) + ' والعرض بيتحوّل للعلبة.</div></div>';
  const body = (isNew && it ? '<div class="pill-info">ده صنف من كتالوج «معاك في الصيدلية». حدّد الوحدات والكمية وسعر الشراء.</div>' : '') +
    '<div class="field"><label>الاسم بالعربي</label><input id="f_ar" value="' + esc(v.nameAr) + '" placeholder="مثال: بنادول اكسترا"></div>' +
    '<div class="field"><label>الاسم بالإنجليزي / الاسم في الفاتورة</label><input id="f_en" value="' + esc(v.name) + '"></div>' +
    '<div class="two"><div class="field"><label>المادة الفعالة</label><input id="f_ing" value="' + esc(v.ing) + '"></div>' +
    '<div class="field"><label>الشركة</label><input id="f_mfr" value="' + esc(v.mfr) + '"></div></div>' +
    '<div id="unitsCard">' + unitCard() + '</div>' +
    '<div id="priceCard">' + priceCard() + '</div>' +
    '<div class="two"><div class="field"><label>الكمية الحالية (' + esc(st.units[st.units.length - 1].n) + ')</label><input id="f_qty" inputmode="decimal" value="' + (num(v.qty) || 0) + '"></div>' +
    '<div class="field"><label>الحد الأدنى (تنبيه نواقص)</label><input id="f_min" inputmode="decimal" value="' + (num(v.min) || 0) + '"></div></div>' +
    '<div class="two"><div class="field"><label>تاريخ الانتهاء</label><input id="f_exp" type="month" value="' + esc(v.exp || '') + '"></div>' +
    '<div class="field"><label>الباركود</label><div style="display:flex;gap:6px"><input id="f_bc" inputmode="numeric" value="' + esc(v.barcode || '') + '" style="flex:1"><button class="btn sm soft" id="bcScan" style="flex:none">' + ico('camera', 16) + '</button></div></div></div>' +
    '<div class="two"><div class="field"><label>الحجم / القوة</label><input id="f_size" value="' + esc(v.size || '') + '"></div>' +
    '<div class="field"><label>الفرع</label><select id="f_br">' + DB.branches.map(b => '<option value="' + b.id + '"' + (b.id === br ? ' selected' : '') + '>' + esc(b.name) + '</option>').join('') + '</select></div></div>' +
    '<div class="btnbar"><button class="btn primary block" id="saveItem">حفظ</button></div>' +
    (it && isAdmin() ? '<div class="btnbar"><button class="btn danger" id="delItem">حذف الصنف</button></div>' : '');

  const close = sheet(isNew ? 'إضافة صنف' : 'الصنف', body, {
    onMount(root) {
      const bindUnits = () => {
        const us = $('#uStrip', root), up = $('#uPiece', root);
        if (us) us.onclick = () => { st.cfg.stripsPerBox = num($('#uSpb', root).value) || 1; st.cfg.piecesPerStrip = num($('#uPps', root).value) || 1; st.cfg.useStrip = !st.cfg.useStrip; redraw(); };
        if (up) up.onclick = () => { st.cfg.stripsPerBox = num($('#uSpb', root).value) || 1; st.cfg.piecesPerStrip = num($('#uPps', root).value) || 1; st.cfg.usePiece = !st.cfg.usePiece; redraw(); };
        const spb = $('#uSpb', root); if (spb) spb.onchange = () => { st.cfg.stripsPerBox = num(spb.value) || 1; st.cfg.piecesPerStrip = num($('#uPps', root).value) || 1; redraw(); };
        const pps = $('#uPps', root); if (pps) pps.onchange = () => { st.cfg.piecesPerStrip = num(pps.value) || 1; st.cfg.stripsPerBox = num($('#uSpb', root).value) || 1; redraw(); };
      };
      const bindPrices = () => {
        $$('[data-up]', root).forEach(inp => inp.onchange = () => { st.prices[inp.dataset.up] = inp.value; });
        $$('[data-uc]', root).forEach(inp => inp.onchange = () => { st.costs[inp.dataset.uc] = inp.value; });
      };
      const redraw = () => {
        const oldUnits = st.units.map(u => u.k);
        st.units = buildUnits(st.cfg);
        st.units.forEach(u => {
          if (st.prices[u.k] === undefined) st.prices[u.k] = '';
          if (st.costs[u.k] === undefined) st.costs[u.k] = '';
        });
        $('#unitsCard', root).innerHTML = unitCard();
        $('#priceCard', root).innerHTML = priceCard();
        bindUnits(); bindPrices();
        const ql = root.querySelector('label[for], #f_qty');
        const qty = $('#f_qty', root);
        if (qty) { const lab = qty.parentElement.querySelector('label'); if (lab) lab.textContent = 'الكمية الحالية (' + st.units[st.units.length - 1].n + ')'; }
      };
      bindUnits(); bindPrices();
      const bc = $('#bcScan', root);
      if (bc) bc.onclick = () => scanSheet(code => { const f = $('#f_bc', root); if (f) f.value = code; });
      $('#saveItem', root).onclick = () => {
        const g = id => $('#' + id, root).value.trim();
        const target = it || { id: itemKey('m' + uid(''), br), base: 'm' + uid(''), br, cat: 0 };
        const newBr = $('#f_br', root).value;
        if (!g('f_ar') && !g('f_en')) { toast('اكتب اسم الصنف'); return; }
        st.cfg.stripsPerBox = num($('#uSpb', root).value) || 1;
        st.cfg.piecesPerStrip = num($('#uPps', root).value) || 1;
        $$('[data-up]', root).forEach(inp => { st.prices[inp.dataset.up] = inp.value; });
        $$('[data-uc]', root).forEach(inp => { st.costs[inp.dataset.uc] = inp.value; });
        const newUnits = buildUnits(st.cfg);
        const newBase = newUnits[newUnits.length - 1].k;
        const fNew = k => { const u = newUnits.find(x => x.k === k); return u ? (num(u.f) || 1) : 1; };
        const oldBase = it ? baseKey(it) : newBase;
        const qRatio = it ? fNew(oldBase) : 1;
        target.nameAr = g('f_ar'); target.name = g('f_en') || g('f_ar'); target.ing = g('f_ing'); target.mfr = g('f_mfr');
        target.qty = round2(num(g('f_qty')) * qRatio); target.min = round2(num(g('f_min')) * qRatio);
        target.exp = g('f_exp'); target.barcode = g('f_bc'); target.size = g('f_size'); target.br = newBr;
        target.unitCfg = st.cfg; target.units = newUnits; target.baseUnit = newBase;
        target.unit = unitName(target, newBase);
        target.prices = {}; target.costPrices = {};
        newUnits.forEach(u => {
          const p = st.prices[u.k], c = st.costs[u.k];
          if (p !== '' && p !== undefined && num(p) > 0) target.prices[u.k] = num(p);
          if (c !== '' && c !== undefined && num(c) > 0) target.costPrices[u.k] = num(c);
        });
        const top = newUnits[0];
        const pBase = target.prices[newBase] !== undefined ? target.prices[newBase] : (target.prices[top.k] !== undefined ? target.prices[top.k] / (num(top.f) || 1) : 0);
        const cBase = target.costPrices[newBase] !== undefined ? target.costPrices[newBase] : (target.costPrices[top.k] !== undefined ? target.costPrices[top.k] / (num(top.f) || 1) : 0);
        target.price = round2(pBase); target.cost = round2(cBase);
        if (it && it.br !== newBr) {
          const nk = itemKey(it.base, newBr);
          if (DB.items[nk]) { toast('الصنف موجود في الفرع ده بالفعل'); return; }
          delete DB.items[it.id]; target.id = nk; DB.items[nk] = target;
        } else {
          target.by = SESSION ? SESSION.name : ''; target.updatedAt = new Date().toISOString();
          DB.items[target.id] = target;
        }
        save(); close(); render(); toast('اتحفظ');
      };
      const del = $('#delItem', root);
      if (del) del.onclick = () => {
        if (!confirm('تحذف الصنف من المخزون؟')) return;
        delete DB.items[it.id]; save(); close(); render(); toast('اتحذف');
      };
    }
  });
}

/* ================= SELL (POS) ================= */
let CART = { lines: [], cust: '', method: 'cash', disc: 0 };
function cartTotal() {
  const sub = CART.lines.reduce((x, l) => x + num(l.price) * num(l.qty), 0);
  return { sub, total: Math.max(0, sub - num(CART.disc)) };
}
function renderCart() {
  const box = $('#cart'); if (!box) return;
  if (!CART.lines.length) { box.innerHTML = '<div class="empty">السلة فاضية — دوّر على صنف فوق</div>'; }
  else {
    box.innerHTML = CART.lines.map((l, i) =>
      '<div class="line"><div class="lm"><b><bdi>' + esc(l.name) + '</bdi></b><span>' + money(l.price) + ' ج.م × ' + qnum(l.qty) + ' ' + esc(l.unitName || 'علبة') + ' = ' + money(num(l.price) * num(l.qty)) + '</span></div>' +
      '<div class="qty-box"><button data-dec="' + i + '">−</button><input data-q="' + i + '" inputmode="decimal" value="' + l.qty + '"><button data-inc="' + i + '">＋</button></div></div>').join('');
  }
  $$('[data-inc]', box).forEach(b => b.onclick = () => { CART.lines[+b.dataset.inc].qty = num(CART.lines[+b.dataset.inc].qty) + 1; renderCart(); renderTotals(); });
  $$('[data-dec]', box).forEach(b => b.onclick = () => { const i = +b.dataset.dec; CART.lines[i].qty = num(CART.lines[i].qty) - 1; if (CART.lines[i].qty <= 0) CART.lines.splice(i, 1); renderCart(); renderTotals(); });
  $$('[data-q]', box).forEach(inp => inp.onchange = () => { const i = +inp.dataset.q; CART.lines[i].qty = Math.max(0, num(inp.value)); if (!CART.lines[i].qty) CART.lines.splice(i, 1); renderCart(); renderTotals(); });
  renderTotals();
}
function renderTotals() {
  const box = $('#posTotals'); if (!box) return;
  const { sub, total } = cartTotal();
  box.innerHTML = '<div class="tot"><span>الإجمالي</span><b>' + money(sub) + ' ج.م</b></div>' +
    '<div class="tot"><span>خصم</span><input id="discIn" inputmode="decimal" style="width:90px;text-align:center;border:1px solid var(--line);border-radius:9px;padding:6px" value="' + (CART.disc || '') + '"></div>' +
    '<div class="tot big"><span>المطلوب</span><b>' + money(total) + ' ج.م</b></div>' +
    '<div class="two" style="margin-top:10px"><button class="btn ' + (CART.method === 'cash' ? 'primary' : '') + '" data-m="cash">نقدي</button><button class="btn ' + (CART.method === 'credit' ? 'primary' : '') + '" data-m="credit">آجل على العميل</button></div>' +
    '<div class="btnbar"><button class="btn primary block" id="saveSale">حفظ البيع</button></div>';
  $('#discIn', box).onchange = e => { CART.disc = num(e.target.value); renderTotals(); };
  $$('[data-m]', box).forEach(b => b.onclick = () => { CART.method = b.dataset.m; renderTotals(); });
  $('#saveSale', box).onclick = () => saveSale();
}
function saveSale() {
  if (!CART.lines.length) { toast('السلة فاضية'); return; }
  const br = UI.br === 'all' ? DB.branches[0].id : UI.br;
  const { sub, total } = cartTotal();
  if (CART.method === 'credit' && !CART.cust) { toast('اختار العميل الأول'); return; }
  const cust = DB.customers.find(c => c.id === CART.cust);
  const sale = {
    id: uid('s'), ts: new Date().toISOString(), br, cust: CART.cust || '', custName: cust ? cust.name : 'عميل نقدي',
    lines: CART.lines.map(l => ({ key: l.key, name: l.name, unit: l.unit, unitName: l.unitName, f: num(l.f) || 1, qty: num(l.qty), price: num(l.price), cost: num(l.cost) })),
    total, disc: num(CART.disc), method: CART.method, by: SESSION ? SESSION.name : ''
  };
  CART.lines.forEach(l => { const it = DB.items[l.key]; if (it) it.qty = round2(num(it.qty) - num(l.qty) * (num(l.f) || 1)); });
  if (CART.method === 'credit' && cust) cust.balance = round2(num(cust.balance) + total);
  DB.sales.push(sale);
  save();
  CART = { lines: [], cust: '', method: 'cash', disc: 0 };
  render(); toast('تم البيع — ' + money(total) + ' ج.م');
  setTimeout(() => openSale(sale.id), 150);
}

ROUTES.sell = function () {
  const custs = DB.customers.map(c => '<option value="' + c.id + '"' + (CART.cust === c.id ? ' selected' : '') + '>' + esc(c.name) + (num(c.balance) ? ' (' + money(c.balance) + ')' : '') + '</option>').join('');
  return '<div class="search sec"><span class="ic">🔍</span><input id="posQ" placeholder="اسم الصنف أو الباركود…" autocomplete="off"><button class="clr" id="posClr">✕</button><button class="clr" id="posScan" title="قراءة باركود">' + ico('camera', 16) + '</button></div>' +
    '<div id="posRes" class="list" style="margin-bottom:12px"></div>' +
    '<div class="sec-h"><h2>السلة</h2><button class="link" id="clearCart">تفريغ</button></div>' +
    '<div class="card" id="cart"></div>' +
    '<div class="field" style="margin-top:10px"><label>العميل (للآجل أو الفاتورة)</label><select id="posCust"><option value="">عميل نقدي</option>' + custs + '</select></div>' +
    '<div class="card" id="posTotals"></div>';
};
ROUTES.sell.mount = function (root) {
  const q = $('#posQ', root), res = $('#posRes', root);
  let t = null;
  const draw = () => {
    if (!q.value.trim()) { res.innerHTML = '<div class="empty">اكتب أول حرفين من اسم الصنف</div>'; return; }
    const list = searchProducts(q.value, UI.br, 6);
    res.innerHTML = list.length ? list.map(r => {
      if (r.ghost) {
        const c = r.c;
        return '<button class="row" data-add-cat="' + r.base + '"><span class="avatar">＋</span><span class="row-main"><span class="row-t"><bdi>' + esc(c[1] || c[0]) + '</bdi></span><span class="row-s"><bdi>' + esc([c[6] >= 0 ? CAT.ings[c[6]] : '', c[2]].filter(Boolean).join(' · ')) + '</bdi></span></span><span class="row-end"><span class="price">' + money(c[4]) + ' <small>ج.م</small></span><span class="badge zero">مش في المخزون</span></span></button>';
      }
      const multi = unitsOf(r).length > 1;
      return '<button class="row" data-add="' + esc(r.id) + '"><span class="avatar">' + esc((r.nameAr || r.name || '؟').slice(0, 1)) + '</span><span class="row-main"><span class="row-t"><bdi>' + esc(r.nameAr || r.name) + '</bdi></span><span class="row-s"><bdi>' + esc([r.ing, r.size].filter(Boolean).join(' · ')) + '</bdi></span></span><span class="row-end"><span class="price">' + money(topPrice(r)) + ' <small>ج.م' + (unitsOf(r).length > 1 ? '/' + esc(topUnit(r).n) : '') + '</small></span><span class="badge ' + stockStatus(r) + '">رصيد ' + esc(qtyText(r, r.qty)) + '</span></span></button>';
    }).join('') : '<div class="empty">مفيش نتايج</div>';
    $$('[data-add]', res).forEach(b => b.onclick = () => addToCart(b.dataset.add));
    $$('[data-add-cat]', res).forEach(b => b.onclick = () => { const it = ensureItem(b.dataset.addCat, UI.br === 'all' ? DB.branches[0].id : UI.br); if (it) addToCart(it.id); });
  };
  q.oninput = () => { clearTimeout(t); t = setTimeout(draw, 120); };
  $('#posClr', root).onclick = () => { q.value = ''; draw(); q.focus(); };
  const ps = $('#posScan', root);
  if (ps) ps.onclick = () => scanSheet(code => {
    const hit = findByBarcode(code, UI.br);
    if (hit) { addToCart(hit.id); q.value = ''; draw(); toast('اتضاف: ' + (hit.nameAr || hit.name)); }
    else barcodeNotFound(code, {
      onNew: bc => { const it = ensureItem('m' + uid(''), UI.br === 'all' ? DB.branches[0].id : UI.br); openItem(it.id, false, { barcode: bc }); },
      onManual: () => { q.value = code; draw(); q.focus(); }
    });
  });
  $('#clearCart', root).onclick = () => { CART.lines = []; renderCart(); };
  $('#posCust', root).onchange = e => { CART.cust = e.target.value; };
  draw(); renderCart();
  function addToCart(key) {
    const it = DB.items[key]; if (!it) return;
    pickUnit(it, (uk) => {
      const f = unitFactor(it, uk);
      const line = CART.lines.find(l => l.key === key && l.unit === uk);
      if (line) line.qty = num(line.qty) + 1;
      else CART.lines.push({ key, name: it.nameAr || it.name, unit: uk, unitName: unitName(it, uk), f, qty: 1, price: pricePer(it, uk), cost: num(it.cost) });
      renderCart();
    });
  }
};

function pickUnit(it, cb) {
  const us = unitsOf(it);
  if (us.length <= 1) { cb(baseKey(it)); return; }
  const nm = it.nameAr || it.name;
  sheet('الوحدة — ' + nm,
    '<div class="chips">' + us.map(u => '<button class="chip" data-uu="' + u.k + '">' + esc(u.n) + ' · ' + money(pricePer(it, u.k)) + ' ج.م</button>').join('') + '</div>' +
    '<div class="pill-info" style="margin-top:10px">' + esc(unitsHint(us)) + ' — الرصيد: ' + esc(qtyText(it, it.qty)) + '</div>', {
    onMount(r, close) {
      $$('[data-uu]', r).forEach(b => b.onclick = () => { close(); cb(b.dataset.uu); });
    }
  });
}

/* ================= PURCHASE ================= */
let PUR = { sup: '', lines: [], paid: '', disc: '', discType: 'amt' };
function purCalc() {
  const sub = PUR.lines.reduce((a, l) => a + num(l.qty) * num(l.cost), 0);
  const d = PUR.discType === 'pct' ? sub * num(PUR.disc) / 100 : num(PUR.disc);
  const disc = Math.min(Math.max(0, d), sub);
  const total = round2(sub - disc);
  const paid = PUR.paid === '' ? total : num(PUR.paid);
  return { sub: round2(sub), disc: round2(disc), total, paid, due: Math.max(0, round2(total - paid)) };
}
const lineTotal = l => round2(num(l.qty) * num(l.cost));
function purStockHint(it, l) {
  const base = round2((num(l.qty) + num(l.bonus || 0)) * (num(l.f) || unitFactor(it, l.unit)));
  return 'هيدخل المخزون: ' + qtyText(it, base) + (num(l.bonus) ? ' (منهم بونص ' + qnum(l.bonus) + ' ' + unitName(it, l.unit) + ')' : '');
}
function renderPurLines() {
  const box = $('#purLines'); if (!box) return;
  if (!PUR.lines.length) { box.innerHTML = '<div class="empty">ضيف أصناف الفاتورة من البحث فوق</div>'; return; }
  box.innerHTML = PUR.lines.map((l, i) => {
    const it = DB.items[l.key] || { units: [{ k: 'box', n: 'علبة', f: 1 }], baseUnit: 'box' };
    const us = unitsOf(it);
    return '<div class="pline">' +
      '<div class="pline-h"><b><bdi>' + esc(l.name) + '</bdi></b><button class="pline-x" data-pdel="' + i + '">✕</button></div>' +
      '<div class="three">' +
        '<div class="field"><label>الوحدة</label><select data-pu="' + i + '">' + us.map(u => '<option value="' + u.k + '"' + (l.unit === u.k ? ' selected' : '') + '>' + esc(u.n) + '</option>').join('') + '</select></div>' +
        '<div class="field"><label>الكمية</label><input data-pq="' + i + '" inputmode="decimal" value="' + l.qty + '"></div>' +
        '<div class="field"><label>سعر الشراء</label><input data-pc="' + i + '" inputmode="decimal" value="' + l.cost + '"></div>' +
      '</div>' +
      '<div class="two">' +
        '<div class="field"><label>بونص (مجاني)</label><input data-pb="' + i + '" inputmode="decimal" value="' + (num(l.bonus) ? l.bonus : '') + '" placeholder="0"></div>' +
        '<div class="field"><label>رقم التشغيلة (Batch)</label><input data-pba="' + i + '" value="' + esc(l.batch || '') + '"></div>' +
      '</div>' +
      '<div class="two">' +
        '<div class="field"><label>تاريخ الانتهاء</label><input data-pe="' + i + '" type="month" value="' + esc(l.exp || '') + '"></div>' +
        '<div class="field"><label>إجمالي السطر</label><div class="pline-t" id="plt' + i + '">' + money(lineTotal(l)) + ' ج.م</div></div>' +
      '</div>' +
      '<div class="muted" id="plb' + i + '">' + esc(purStockHint(it, l)) + '</div>' +
    '</div>';
  }).join('');
  const redrawLine = i => {
    const it = DB.items[PUR.lines[i].key];
    const a = $('#plt' + i), b = $('#plb' + i);
    if (a) a.textContent = money(lineTotal(PUR.lines[i])) + ' ج.م';
    if (b && it) b.textContent = purStockHint(it, PUR.lines[i]);
  };
  $$('[data-pdel]', box).forEach(x => x.onclick = () => { PUR.lines.splice(+x.dataset.pdel, 1); renderPurLines(); renderPurTotals(); });
  $$('[data-pu]', box).forEach(s => s.onchange = () => {
    const i = +s.dataset.pu, it = DB.items[PUR.lines[i].key];
    PUR.lines[i].unit = s.value;
    PUR.lines[i].f = unitFactor(it, s.value);
    PUR.lines[i].unitName = unitName(it, s.value);
    const c = costPer(it, s.value);
    if (c > 0) PUR.lines[i].cost = c;
    renderPurLines(); renderPurTotals();
  });
  $$('[data-pq]', box).forEach(inp => inp.oninput = () => { const i = +inp.dataset.pq; PUR.lines[i].qty = num(inp.value); redrawLine(i); renderPurTotals(); });
  $$('[data-pc]', box).forEach(inp => inp.oninput = () => { const i = +inp.dataset.pc; PUR.lines[i].cost = num(inp.value); redrawLine(i); renderPurTotals(); });
  $$('[data-pb]', box).forEach(inp => inp.oninput = () => { const i = +inp.dataset.pb; PUR.lines[i].bonus = num(inp.value); redrawLine(i); });
  $$('[data-pba]', box).forEach(inp => inp.oninput = () => { PUR.lines[+inp.dataset.pba].batch = inp.value; });
  $$('[data-pe]', box).forEach(inp => inp.onchange = () => { PUR.lines[+inp.dataset.pe].exp = inp.value; });
}
function renderPurTotals() {
  const box = $('#purTot'); if (!box) return;
  const c = purCalc();
  box.innerHTML =
    '<div class="tot"><span>إجمالي الأصناف</span><b>' + money(c.sub) + ' ج.م</b></div>' +
    '<div class="tot"><span>خصم (خصم المورد)</span><span style="display:flex;gap:6px;align-items:center"><input id="purDisc" inputmode="decimal" style="width:86px;text-align:center;border:1px solid var(--line);border-radius:9px;padding:6px" value="' + (PUR.disc === '' ? '' : PUR.disc) + '" placeholder="0"><button class="btn sm ' + (PUR.discType === 'pct' ? 'primary' : 'soft') + '" id="purDiscType" style="min-width:44px">' + (PUR.discType === 'pct' ? '%' : 'ج.م') + '</button></span></div>' +
    '<div class="tot"><span>الإجمالي بعد الخصم</span><b>' + money(c.total) + ' ج.م</b></div>' +
    '<div class="tot"><span>المدفوع للمورد</span><input id="purPaid" inputmode="decimal" style="width:100px;text-align:center;border:1px solid var(--line);border-radius:9px;padding:6px" value="' + (PUR.paid === '' ? c.total : PUR.paid) + '"></div>' +
    '<div class="tot big"><span>الباقي على الصيدلية</span><b>' + money(c.due) + ' ج.م</b></div>' +
    '<div class="btnbar"><button class="btn primary block" id="savePur">حفظ التوريد</button></div>';
  $('#purDisc').onchange = e => { PUR.disc = e.target.value; renderPurTotals(); };
  $('#purDiscType').onclick = () => { PUR.discType = PUR.discType === 'pct' ? 'amt' : 'pct'; renderPurTotals(); };
  $('#purPaid').onchange = e => { PUR.paid = e.target.value; renderPurTotals(); };
  $('#savePur').onclick = savePurchase;
}
function savePurchase() {
  if (!PUR.lines.length) { toast('مفيش أصناف'); return; }
  const br = UI.br === 'all' ? DB.branches[0].id : UI.br;
  const c = purCalc();
  const sup = DB.suppliers.find(s => s.id === PUR.sup);
  const p = {
    id: uid('p'), ts: new Date().toISOString(), by: SESSION ? SESSION.name : '', br,
    sup: PUR.sup || '', supName: sup ? sup.name : 'مورد نقدي',
    lines: PUR.lines.map(l => ({ key: l.key, name: l.name, unit: l.unit, unitName: l.unitName, f: num(l.f) || 1, qty: num(l.qty), cost: num(l.cost), bonus: num(l.bonus || 0), exp: l.exp || '', batch: l.batch || '' })),
    sub: c.sub, disc: c.disc, discType: PUR.discType, total: c.total, paid: c.paid, due: c.due
  };
  PUR.lines.forEach(l => {
    const it = DB.items[l.key]; if (!it) return;
    const f = num(l.f) || unitFactor(it, l.unit);
    const addBase = round2((num(l.qty) + num(l.bonus || 0)) * f);
    const cBase = f > 0 ? num(l.cost) / f : 0;
    const oldQ = num(it.qty), oldC = num(it.cost);
    const newQ = oldQ + addBase;
    it.cost = round2(newQ > 0 ? ((oldQ > 0 ? oldQ * oldC : 0) + addBase * cBase) / newQ : cBase);
    it.costPrices = it.costPrices || {};
    it.costPrices[l.unit] = num(l.cost);
    it.costPrices[baseKey(it)] = it.cost;
    it.qty = round2(newQ);
    if (l.exp) {
      it.batches = it.batches || [];
      it.batches.push({ batch: l.batch || '', exp: l.exp, qty: addBase, ts: p.ts });
      if (!it.exp || l.exp < it.exp) it.exp = l.exp;
    }
  });
  DB.purchases.push(p);
  if (sup) sup.balance = supplierTotals(DB, sup.id).remaining;
  save();
  PUR = { sup: PUR.sup, lines: [], paid: '', disc: '', discType: 'amt' };
  render(); toast('تم التوريد — ' + money(c.total) + ' ج.م');
}
ROUTES.buy = function () {
  const sups = DB.suppliers.map(s => '<option value="' + s.id + '"' + (PUR.sup === s.id ? ' selected' : '') + '>' + esc(s.name) + (num(s.balance) ? ' — عليه ' + money(s.balance) : '') + '</option>').join('');
  return '<div class="field"><label>المورد</label><select id="purSup"><option value="">مورد نقدي</option>' + sups + '</select></div>' +
    '<div style="display:flex;justify-content:flex-start;gap:8px"><button class="btn sm soft" id="newSup" style="margin-bottom:10px">＋ مورد جديد</button><button class="btn sm soft" id="supAcc" style="margin-bottom:10px">حساب المورد</button></div>' +
    '<div class="search sec"><span class="ic">🔍</span><input id="purQ" placeholder="دوّر على الصنف اللي جاي في التوريد…" autocomplete="off"><button class="clr" id="purScan" title="قراءة باركود">' + ico('camera', 16) + '</button></div>' +
    '<div id="purRes" class="list" style="margin-bottom:12px"></div>' +
    '<div class="sec-h"><h2>أصناف الفاتورة</h2><button class="link" id="purClear">تفريغ</button></div>' +
    '<div id="purLines"></div>' +
    '<div class="card" id="purTot"></div>' +
    '<div class="sec-h"><h2>آخر التوريدات</h2></div>' +
    '<div class="list">' + (DB.purchases.slice(-6).reverse().map(p => '<button class="row" data-pur="' + p.id + '"><span class="avatar">🚚</span><span class="row-main"><span class="row-t">' + esc(p.supName) + '</span><span class="row-s">' + esc(p.ts.slice(0, 10)) + ' · ' + p.lines.length + ' صنف' + (num(p.disc) ? ' · خصم ' + money(p.disc) : '') + (num(p.due) ? ' · باقي ' + money(p.due) : '') + '</span></span><span class="row-end"><span class="price">' + money(p.total) + '</span></span></button>').join('') || '<div class="empty">مفيش توريدات لسه</div>') + '</div>';
};
ROUTES.buy.mount = function (root) {
  const q = $('#purQ', root), res = $('#purRes', root);
  $('#purSup', root).onchange = e => { PUR.sup = e.target.value; };
  $('#newSup', root).onclick = () => partyForm('supplier', () => { render(); });
  $('#supAcc', root).onclick = () => { if (PUR.sup) partyDetail('supplier', PUR.sup); else toast('اختار المورد الأول'); };
  $('#purClear', root).onclick = () => { PUR.lines = []; renderPurLines(); renderPurTotals(); };
  $$('[data-pur]', root).forEach(b => b.onclick = () => purchaseDetail(b.dataset.pur));
  let t = null;
  const draw = () => {
    if (!q.value.trim()) { res.innerHTML = '<div class="empty">اكتب أول حرفين من اسم الصنف</div>'; return; }
    const list = searchProducts(q.value, UI.br, 12);
    res.innerHTML = list.length ? list.map(r => {
      if (r.ghost) { const c = r.c; return '<button class="row" data-pcat="' + r.base + '"><span class="avatar">＋</span><span class="row-main"><span class="row-t"><bdi>' + esc(c[1] || c[0]) + '</bdi></span><span class="row-s"><bdi>' + esc([c[6] >= 0 ? CAT.ings[c[6]] : '', c[2]].filter(Boolean).join(' · ')) + '</bdi></span></span><span class="row-end"><span class="price">' + money(c[4]) + '</span></span></button>'; }
      return '<button class="row" data-padd="' + esc(r.id) + '"><span class="avatar">' + esc((r.nameAr || r.name || '؟').slice(0, 1)) + '</span><span class="row-main"><span class="row-t"><bdi>' + esc(r.nameAr || r.name) + '</bdi></span><span class="row-s">آخر شراء ' + money(topCost(r)) + ' / ' + esc(topUnit(r).n) + ' · رصيد ' + esc(qtyText(r, r.qty)) + '</span></span><span class="row-end"><span class="badge ' + stockStatus(r) + '">' + esc(qtyText(r, r.qty)) + '</span></span></button>';
    }).join('') : '<div class="empty">مفيش نتايج</div>';
    $$('[data-padd]', res).forEach(b => b.onclick = () => addPur(b.dataset.padd));
    $$('[data-pcat]', res).forEach(b => b.onclick = () => { const it = ensureItem(b.dataset.pcat, UI.br === 'all' ? DB.branches[0].id : UI.br); if (it) addPur(it.id); });
  };
  q.oninput = () => { clearTimeout(t); t = setTimeout(draw, 120); };
  const ps = $('#purScan', root);
  if (ps) ps.onclick = () => scanSheet(code => {
    const hit = findByBarcode(code, UI.br);
    if (hit) { addPur(hit.id); toast('اتضاف: ' + (hit.nameAr || hit.name)); }
    else barcodeNotFound(code, {
      onNew: bc => { const it = ensureItem('m' + uid(''), UI.br === 'all' ? DB.branches[0].id : UI.br); openItem(it.id, false, { barcode: bc }); },
      onManual: () => { q.value = code; draw(); q.focus(); }
    });
  });
  renderPurLines(); renderPurTotals(); draw();
  function addPur(key) {
    const it = DB.items[key]; if (!it) return;
    const uk = topUnit(it).k;
    const l = PUR.lines.find(x => x.key === key);
    if (l) l.qty = num(l.qty) + 1;
    else PUR.lines.push({ key, name: it.nameAr || it.name, unit: uk, unitName: unitName(it, uk), f: unitFactor(it, uk), qty: 1, cost: num(costPer(it, uk)) || num(pricePer(it, uk)), bonus: 0, exp: it.exp || '', batch: '' });
    renderPurLines(); renderPurTotals();
  }
};


/* ================= INVOICE / PRINT ================= */
function invoiceHTML(sale) {
  const d = new Date(sale.ts);
  const dt = dstr(d) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  const rows = sale.lines.map((l, i) => '<tr><td>' + (i + 1) + '</td><td>' + esc(l.name) + '</td><td>' + qnum(l.qty) + ' ' + esc(l.unitName || 'علبة') + '</td><td>' + money(l.price) + '</td><td>' + money(num(l.qty) * num(l.price)) + '</td></tr>').join('');
  return '<div class="inv">' +
    '<div class="inv-h"><b>' + esc(DB.settings.name || 'الصيدلية') + '</b><div>' + esc(branchName(sale.br)) + '</div></div>' +
    '<div class="inv-meta"><span>فاتورة رقم: ' + esc(String(sale.id).slice(-6).toUpperCase()) + '</span><span>' + dt + '</span></div>' +
    '<div class="inv-meta"><span>العميل: ' + esc(sale.custName || 'عميل نقدي') + '</span><span>' + (sale.method === 'credit' ? 'آجل' : 'نقدي') + '</span></div>' +
    '<table class="inv-t"><thead><tr><th>#</th><th>الصنف</th><th>الكمية</th><th>السعر</th><th>الإجمالي</th></tr></thead><tbody>' + rows + '</tbody></table>' +
    '<div class="inv-tot"><div><span>الإجمالي</span><b>' + money(num(sale.total) + num(sale.disc)) + ' ج.م</b></div>' +
    (num(sale.disc) ? '<div><span>الخصم</span><b>' + money(sale.disc) + ' ج.م</b></div>' : '') +
    '<div class="inv-grand"><span>المطلوب</span><b>' + money(sale.total) + ' ج.م</b></div></div>' +
    '<div class="inv-f">شكراً لتعاملكم — ' + esc(DB.settings.name || '') + '</div></div>';
}
function printHTML(html) {
  let el = document.getElementById('printArea');
  if (!el) { el = document.createElement('div'); el.id = 'printArea'; document.body.appendChild(el); }
  el.innerHTML = html;
  setTimeout(() => window.print(), 120);
}
function openSale(id) {
  const s = DB.sales.find(x => x.id === id); if (!s) return;
  const body = '<div class="card" style="box-shadow:none;border:1px solid var(--line)">' +
    '<div class="kv"><span>التاريخ</span><span>' + esc(s.ts.slice(0, 16).replace('T', ' ')) + '</span></div>' +
    '<div class="kv"><span>العميل</span><span>' + esc(s.custName || 'عميل نقدي') + '</span></div>' +
    '<div class="kv"><span>الدفع</span><span>' + (s.method === 'credit' ? 'آجل' : 'نقدي') + '</span></div>' +
    '<div class="kv"><span>الفرع</span><span>' + esc(branchName(s.br)) + '</span></div></div>' +
    '<div class="sec-h"><h2>الأصناف</h2></div>' +
    '<div class="list">' + s.lines.map(l => '<div class="row"><span class="avatar">💊</span><span class="row-main"><span class="row-t">' + esc(l.name) + '</span><span class="row-s">' + qnum(l.qty) + ' ' + esc(l.unitName || 'علبة') + ' × ' + money(l.price) + ' ج.م</span></span><span class="row-end"><span class="price">' + money(num(l.qty) * num(l.price)) + '</span></span></div>').join('') + '</div>' +
    '<div class="card" style="margin-top:10px"><div class="tot"><span>الإجمالي</span><b>' + money(num(s.total) + num(s.disc)) + ' ج.م</b></div>' + (num(s.disc) ? '<div class="tot"><span>خصم</span><b>' + money(s.disc) + '</b></div>' : '') + '<div class="tot big"><span>المطلوب</span><b>' + money(s.total) + ' ج.م</b></div></div>' +
    '<div class="btnbar"><button class="btn primary block" id="printInv">' + ico('print', 17) + ' طباعة / حفظ PDF</button></div>' +
    '<div class="btnbar"><button class="btn danger" id="delSale">حذف الفاتورة وإرجاع الأصناف</button></div>';
  sheet('فاتورة', body, {
    onMount(r, close) {
      $('#printInv', r).onclick = () => printHTML(invoiceHTML(s));
      $('#delSale', r).onclick = () => {
        if (!confirm('هتتحذف الفاتورة والأصناف ترجع للمخزون. متأكد؟')) return;
        s.lines.forEach(l => { const it = DB.items[l.key]; if (it) it.qty = num(it.qty) + num(l.qty); });
        if (s.method === 'credit' && s.cust) { const c = DB.customers.find(x => x.id === s.cust); if (c) c.balance = num(c.balance) - num(s.total); }
        DB.sales = DB.sales.filter(x => x.id !== s.id); save(); close(); render(); toast('اتحذفت');
      };
    }
  });
}
ROUTES.sales = function () {
  const br = UI.br;
  const list = DB.sales.filter(s => br === 'all' || s.br === br).slice().reverse();
  const sum = list.reduce((a, s) => a + num(s.total), 0);
  return '<div class="sec">' + branchChips() + '</div>' +
    '<div class="card sec"><div class="kv"><span>عدد الفواتير</span><b>' + list.length + '</b></div><div class="kv"><span>إجمالي المبيعات</span><b>' + money(sum) + ' ج.م</b></div></div>' +
    '<div class="list">' + (list.length ? list.slice(0, 200).map(s => '<button class="row" data-s="' + s.id + '"><span class="avatar">' + ico('receipt', 16) + '</span><span class="row-main"><span class="row-t">' + esc(s.custName || 'عميل نقدي') + '</span><span class="row-s">' + esc(s.ts.slice(0, 16).replace('T', ' ')) + ' · ' + s.lines.length + ' صنف · ' + (s.method === 'credit' ? 'آجل' : 'نقدي') + '</span></span><span class="row-end"><span class="price">' + money(s.total) + '</span></span></button>').join('') : '<div class="empty">مفيش فواتير لسه</div>') + '</div>';
};
ROUTES.sales.mount = root => { bindBranchChips(root); $$('[data-s]', root).forEach(b => b.onclick = () => openSale(b.dataset.s)); };

/* ================= BARCODE SCANNER ================= */
let SCAN = null;
function stopScan() {
  if (!SCAN) return;
  try { if (SCAN.reader && SCAN.reader.reset) SCAN.reader.reset(); } catch (e) {}
  try { if (SCAN.stream) SCAN.stream.getTracks().forEach(t => t.stop()); } catch (e) {}
  try { if (SCAN.timer) clearInterval(SCAN.timer); } catch (e) {}
  SCAN = null;
}
function scanSheet(onCode) {
  const hasCam = !!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  const hasZX = !!(window.ZXing && window.ZXing.BrowserMultiFormatReader);
  const body =
    '<div id="scanLive">' + (hasCam ? '<div class="scanwrap"><video id="scanVideo" playsinline muted></video><div class="scan-frame"></div></div><div class="pill-info" id="scanHint">وجّه الكاميرا على الباركود…</div>' : '<div class="pill-note">المتصفح ده مش بيفتح الكاميرا. اكتب الباركود تحت.</div>') + '</div>' +
    '<div class="field" style="margin-top:10px"><label>أو اكتب الباركود بإيدك</label><input id="scanManual" inputmode="numeric" placeholder="مثال: 6221005123456"></div>' +
    '<div class="btnbar"><button class="btn primary block" id="scanGo">بحث بالباركود</button></div>' +
    '<div class="btnbar"><button class="btn block" id="scanCancel">إلغاء</button></div>';
  const close = sheet('قراءة باركود', body, {
    onClose: stopScan,
    onMount(root) {
      $('#scanCancel', root).onclick = () => close();
      const go = v => {
        const c = String(v || '').trim();
        if (!c) { toast('اكتب الباركود'); return; }
        stopScan(); close(); onCode(c);
      };
      $('#scanGo', root).onclick = () => go($('#scanManual', root).value);
      $('#scanManual', root).addEventListener('keydown', e => { if (e.key === 'Enter') go(e.target.value); });
      const v = $('#scanVideo', root);
      if (!v || !hasCam) return;
      const fail = () => { const box = $('#scanLive', root); if (box) box.innerHTML = '<div class="pill-note">مش قادر أفتح الكاميرا. اسمح للمتصفح بالكاميرا أو اكتب الباركود تحت.</div>'; };
      if (hasZX) {
        try {
          const reader = new window.ZXing.BrowserMultiFormatReader();
          SCAN = { reader };
          reader.decodeFromConstraints({ video: { facingMode: { ideal: 'environment' } } }, v, res => {
            if (res) go(res.getText());
          }).catch(fail);
        } catch (e) { fail(); }
      } else if ('BarcodeDetector' in window) {
        navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }).then(stream => {
          v.srcObject = stream; v.play();
          const det = new BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'code_39', 'itf', 'qr_code'] });
          SCAN = { stream, timer: setInterval(async () => {
            try { const codes = await det.detect(v); if (codes && codes.length) go(codes[0].rawValue); } catch (e) {}
          }, 350) };
        }).catch(fail);
      } else {
        const box = $('#scanLive', root);
        if (box) box.innerHTML = '<div class="pill-note">قراءة الباركود بالكاميرا مش مدعومة في المتصفح ده. اكتب الباركود تحت، أو استخدم قارئ USB/بلوتوث.</div>';
      }
    }
  });
}
function barcodeNotFound(code, opts) {
  const o = opts || {};
  sheet('الباركود مش موجود',
    '<div class="pill-note">الباركود <b>' + esc(code) + '</b> مش مربوط بأي صنف في مخزونك.</div>' +
    '<div class="btnbar"><button class="btn primary block" id="bnAdd">＋ ضيف صنف جديد بالباركود ده</button></div>' +
    '<div class="btnbar"><button class="btn block" id="bnManual">أكتب اسم الصنف بنفسي</button></div>' +
    '<div class="muted" style="margin-top:8px">لما تضيف الصنف الباركود هيتحفظ معاه، والمرة الجاية هيتعرف عليه على طول.</div>', {
    onMount(r, close) {
      $('#bnAdd', r).onclick = () => { close(); o.onNew && o.onNew(code); };
      $('#bnManual', r).onclick = () => { close(); o.onManual && o.onManual(); };
    }
  });
}


/* ================= USERS (admin) ================= */
ROUTES.users = function () {
  const users = DB.users || [];
  return '<div class="sec-h"><h2>المستخدمين والصلاحيات</h2></div>' +
    '<div class="list">' + users.map(u => '<button class="row" data-u="' + u.id + '"><span class="avatar">' + esc(u.name.slice(0, 1)) + '</span><span class="row-main"><span class="row-t">' + esc(u.name) + (SESSION && SESSION.id === u.id ? ' (انت)' : '') + '</span><span class="row-s">' + (u.role === 'admin' ? 'مدير — كل الصلاحيات' : 'موظف — بيع وتوريد وعرض بس') + '</span></span><span class="row-end"><span class="badge ' + (u.role === 'admin' ? 'ok' : '') + '">' + (u.role === 'admin' ? 'مدير' : 'موظف') + '</span></span></button>').join('') + '</div>' +
    '<div class="btnbar"><button class="btn primary block" id="addUser">＋ مستخدم جديد</button></div>' +
    '<div class="pill-info">الموظف يقدر يبيع ويورّد ويشوف المخزون والعملاء والتوصيل، بس مش بيفتح الإعدادات ولا الفروع ولا الأجور ولا يغيّر الأسعار ولا يعمل نسخة احتياطية. اسم اللي عمل كل عملية بيتسجل معاها.</div>';
};
ROUTES.users.mount = root => {
  $$('[data-u]', root).forEach(b => b.onclick = () => userSheet(b.dataset.u));
  $('#addUser', root).onclick = () => userForm();
};
function userForm() {
  sheet('مستخدم جديد',
    '<div class="field"><label>الاسم</label><input id="un"></div>' +
    '<div class="field"><label>الصلاحية</label><select id="ur"><option value="staff">موظف (بيع وتوريد وعرض)</option><option value="admin">مدير (كل الصلاحيات)</option></select></div>' +
    '<div class="field"><label>كلمة السر (٤ حروف على الأقل)</label><input id="up" type="password"></div>' +
    '<div class="btnbar"><button class="btn primary block" id="usv">حفظ</button></div>', {
    onMount(r, close) {
      $('#usv', r).onclick = async () => {
        const name = $('#un', r).value.trim(), pw = $('#up', r).value, role = $('#ur', r).value;
        if (!name) { toast('اكتب الاسم'); return; }
        if (pw.length < 4) { toast('كلمة السر قصيرة'); return; }
        const salt = makeSalt();
        DB.users.push({ id: uid('u'), name, role, salt, pass: await hashPass(pw, salt), ts: new Date().toISOString(), by: SESSION.name });
        save(); close(); render(); toast('اتضاف');
      };
    }
  });
}
function userSheet(id) {
  const u = DB.users.find(x => x.id === id); if (!u) return;
  const me = SESSION && SESSION.id === u.id;
  const body = '<div class="card" style="box-shadow:none;border:1px solid var(--line)"><div class="kv"><span>الصلاحية</span><b>' + (u.role === 'admin' ? 'مدير' : 'موظف') + '</b></div>' +
    '<div class="kv"><span>اتضاف</span><span>' + esc((u.ts || '').slice(0, 10)) + '</span></div></div>' +
    (me ? '<div class="sec-h"><h2>تغيير كلمة السر</h2></div>' +
      '<div class="field"><label>كلمة السر الحالية</label><input id="cp0" type="password"></div>' +
      '<div class="field"><label>كلمة السر الجديدة</label><input id="cp1" type="password"></div>' +
      '<div class="btnbar"><button class="btn primary block" id="cpGo">تغيير</button></div>' : '') +
    (!me ? '<div class="btnbar"><button class="btn danger block" id="uDel">حذف المستخدم</button></div>' : '');
  sheet(u.name, body, {
    onMount(r, close) {
      const cp = $('#cpGo', r);
      if (cp) cp.onclick = async () => {
        const cur = $('#cp0', r).value, nw = $('#cp1', r).value;
        if (!(await verifyPass(u, cur))) { toast('كلمة السر الحالية غلط'); return; }
        if (nw.length < 4) { toast('كلمة السر الجديدة قصيرة'); return; }
        u.salt = makeSalt(); u.pass = await hashPass(nw, u.salt);
        save(); close(); toast('اتغيرت');
      };
      const del = $('#uDel', r);
      if (del) del.onclick = () => {
        if (!confirm('تحذف ' + u.name + '؟')) return;
        const admins = DB.users.filter(x => x.role === 'admin');
        if (u.role === 'admin' && admins.length === 1) { toast('لازم يفضل مدير واحد على الأقل'); return; }
        DB.users = DB.users.filter(x => x.id !== u.id); save(); close(); render();
      };
    }
  });
}

/* ================= MORE ================= */
ROUTES.more = function () {
  const tiles = [
    ['sales', 'receipt', 'الفواتير والمبيعات', DB.sales.length + ' فاتورة'],
    ['customers', 'users', 'العملاء والآجل', DB.customers.length + ' عميل'],
    ['suppliers', 'factory', 'الموردين', DB.suppliers.length + ' مورد'],
    ['staff', 'briefcase', 'أجور الموظفين', DB.employees.length + ' موظف'],
    ['delivery', 'pin', 'التوصيل', DB.deliveries.filter(d => d.status !== 'done' && d.status !== 'cancel').length + ' أوردر شغال'],
    ['price', 'search', 'بحث سعر ورصيد', 'للعميل على السريع'],
    ['alerts', 'bell', 'التنبيهات', 'نواقص وصلاحية'],
    ['branches', 'store', 'الفروع', DB.branches.length + ' فرع'],
    ['reports', 'chart', 'التقارير والشيتات', 'تصدير Excel/CSV'],
    ['backup', 'save', 'نسخة احتياطية', DB.settings.lastBackup ? 'آخر نسخة ' + DB.settings.lastBackup : 'مافيش نسخة بعد'],
    ['users', 'users', 'المستخدمين والصلاحيات', (DB.users || []).length + ' مستخدم'],
    ['settings', 'gear', 'الإعدادات', 'اسم الصيدلية والفروع'],
    ['lock', 'lock', 'قفل البرنامج', 'خروج وتسجيل دخول تاني']
  ].filter(t => isAdmin() || ['customers', 'delivery', 'price', 'alerts', 'sales', 'lock'].includes(t[0]));
  return '<div class="grid2">' + tiles.map(t => '<button class="tile" data-go="' + t[0] + '"><span class="t-ic">' + ico(t[1], 19) + '</span><b>' + t[2] + '</b><span>' + esc(t[3]) + '</span></button>').join('') + '</div>' +
    '<div class="pill-info" style="margin-top:14px">البيانات كلها محفوظة على جهازك بس. اعمل نسخة احتياطية كل فترة من «نسخة احتياطية».</div>';
};
ROUTES.more.mount = root => $$('[data-go]', root).forEach(b => b.onclick = () => { if (b.dataset.go === 'lock') lockApp(); else setRoute(b.dataset.go); });

/* ================= CUSTOMERS / SUPPLIERS ================= */
function partyList(kind) {
  const arr = kind === 'customer' ? DB.customers : DB.suppliers;
  const bal = arr.reduce((x, p) => x + num(p.balance), 0);
  return '<div class="card sec"><div class="kv"><span>' + (kind === 'customer' ? 'إجمالي المستحق على العملاء' : 'إجمالي المستحق للموردين') + '</span><b>' + money(bal) + ' ج.م</b></div></div>' +
    '<div class="list">' + (arr.length ? arr.map(p => '<button class="row" data-p="' + p.id + '"><span class="avatar">' + esc(p.name.slice(0, 1)) + '</span><span class="row-main"><span class="row-t">' + esc(p.name) + '</span><span class="row-s">' + esc(p.phone || 'بدون رقم') + '</span></span><span class="row-end"><span class="price" style="' + (num(p.balance) ? 'color:var(--danger)' : '') + '">' + money(p.balance) + '</span><small class="muted">' + (kind === 'customer' ? 'عليه' : 'له') + '</small></span></button>').join('') : '<div class="empty">مفيش سجلات لسه</div>') + '</div>' +
    '<button class="fab" id="addParty">＋</button>';
}
function partyScreen(kind) {
  return function () {
    return '<div class="sec-h"><h2>' + (kind === 'customer' ? 'العملاء' : 'الموردين') + '</h2></div>' + partyList(kind);
  };
}
partyScreen.mount = null;
ROUTES.customers = partyScreen('customer');
ROUTES.suppliers = partyScreen('supplier');
['customers', 'suppliers'].forEach(r => {
  ROUTES[r].mount = root => {
    const kind = r === 'customers' ? 'customer' : 'supplier';
    $$('[data-p]', root).forEach(b => b.onclick = () => partyDetail(kind, b.dataset.p));
    $('#addParty', root).onclick = () => partyForm(kind, () => render());
  };
});
function partyForm(kind, done) {
  sheet(kind === 'customer' ? 'عميل جديد' : 'مورد جديد',
    '<div class="field"><label>الاسم</label><input id="pn"></div><div class="field"><label>الرقم</label><input id="pp" inputmode="tel"></div><div class="field"><label>ملاحظات</label><input id="pno"></div><div class="btnbar"><button class="btn primary block" id="ps">حفظ</button></div>',
    {
      onMount(root, close) {
        $('#ps', root).onclick = () => {
          const name = $('#pn', root).value.trim(); if (!name) { toast('اكتب الاسم'); return; }
          const p = { id: uid(kind === 'customer' ? 'c' : 'v'), name, phone: $('#pp', root).value.trim(), note: $('#pno', root).value.trim(), balance: 0, ts: new Date().toISOString() };
          (kind === 'customer' ? DB.customers : DB.suppliers).push(p);
          save(); close(); done && done(); toast('اتحفظ');
        };
      }
    });
}
function partyTotals(kind, id) { return kind === 'supplier' ? supplierTotals(DB, id) : customerTotals(DB, id); }
function partyDetail(kind, id) {
  const arr = kind === 'customer' ? DB.customers : DB.suppliers;
  const p = arr.find(x => x.id === id); if (!p) return;
  const t = partyTotals(kind, id);
  p.balance = t.remaining;
  const isSup = kind === 'supplier';
  const stmt = [];
  t.invoices.forEach(s => stmt.push({ ts: s.ts, type: 'inv', s }));
  t.payments.forEach(x => stmt.push({ ts: x.ts, type: 'pay', x }));
  stmt.sort((a, b) => (a.ts < b.ts ? 1 : -1));
  const head = '<div class="card" style="box-shadow:none;border:1px solid var(--line)">' +
    '<div class="kv"><span>' + (isSup ? 'إجمالي التوريدات' : 'إجمالي المبيعات (آجل)') + '</span><b>' + money(t.total) + ' ج.م</b></div>' +
    '<div class="kv"><span>' + (isSup ? 'إجمالي اللي اتدفع' : 'إجمالي اللي اتحصل') + '</span><b>' + money(t.paid) + ' ج.م</b></div>' +
    '<div class="kv" style="border-top:1px solid var(--line);margin-top:4px;padding-top:8px"><b>' + (isSup ? 'الباقي (مديونية المورد)' : 'الباقي عليه') + '</b><b style="color:var(--danger)">' + money(t.remaining) + ' ج.م</b></div>' +
    '<div class="kv"><span>الرقم</span><span>' + esc(p.phone || '—') + '</span></div>' +
    (p.note ? '<div class="kv"><span>ملاحظات</span><span>' + esc(p.note) + '</span></div>' : '') + '</div>';
  const body = head +
    '<div class="btnbar"><button class="btn primary" id="payBtn">تسجيل دفعة</button><button class="btn" id="callBtn">اتصال</button></div>' +
    '<div class="sec-h"><h2>كشف الحساب</h2><span class="muted">' + stmt.length + ' حركة</span></div>' +
    '<div class="list">' + (stmt.length ? stmt.map(r => {
      if (r.type === 'inv') {
        const s = r.s;
        const extra = isSup ? (num(s.due) ? ' · باقي ' + money(s.due) : ' · مدفوعة') : (s.method === 'credit' ? ' · آجل' : ' · نقدي');
        return '<button class="row" data-stinv="' + esc(s.id) + '" data-stkind="' + kind + '"><span class="avatar">' + (isSup ? '🚚' : '🧾') + '</span><span class="row-main"><span class="row-t">' + (isSup ? 'فاتورة توريد' : 'فاتورة') + ' · ' + money(s.total) + ' ج.م</span><span class="row-s">' + esc(String(s.ts).slice(0, 10)) + extra + '</span></span><span class="row-end"><span class="price">' + money(s.total) + '</span></span></button>';
      }
      const x = r.x;
      return '<div class="row"><span class="avatar">💵</span><span class="row-main"><span class="row-t">دفعة · ' + money(x.amount) + ' ج.م</span><span class="row-s">' + esc(String(x.ts).slice(0, 10)) + (x.note ? ' · ' + esc(x.note) : '') + '</span></span><span class="row-end"><span class="price" style="color:var(--ok)">−' + money(x.amount) + '</span></span></div>';
    }).join('') : '<div class="empty">مفيش حركات لسه</div>') + '</div>' +
    '<div class="btnbar"><button class="btn danger" id="delParty">حذف</button></div>';
  sheet((isSup ? 'حساب المورد — ' : 'حساب العميل — ') + p.name, body, {
    onMount(root, close) {
      $('#payBtn', root).onclick = () => paymentSheet(kind, id, () => { close(); partyDetail(kind, id); render(); });
      $('#callBtn', root).onclick = () => { if (p.phone) location.href = 'tel:' + p.phone; };
      $('#delParty', root).onclick = () => {
        if (!confirm('تحذف ' + p.name + '؟')) return;
        const i = arr.findIndex(x => x.id === id); arr.splice(i, 1); save(); close(); render();
      };
      $$('[data-stinv]', root).forEach(b => b.onclick = () => {
        if (b.dataset.stkind === 'supplier') purchaseDetail(b.dataset.stinv); else openSale(b.dataset.stinv);
      });
    }
  });
}
function paymentSheet(kind, id, done) {
  const arr = kind === 'customer' ? DB.customers : DB.suppliers;
  const p = arr.find(x => x.id === id); if (!p) return;
  const t = partyTotals(kind, id);
  const isSup = kind === 'supplier';
  sheet('تسجيل دفعة — ' + p.name,
    '<div class="card" style="box-shadow:none;border:1px solid var(--line)"><div class="kv"><span>الباقي الحالي</span><b>' + money(t.remaining) + ' ج.م</b></div></div>' +
    '<div class="field"><label>المبلغ (ج.م)</label><input id="payAmt" inputmode="decimal" value="' + (t.remaining ? qnum(t.remaining) : '') + '"></div>' +
    '<div class="field"><label>ملاحظة</label><input id="payNote" placeholder="' + (isSup ? 'دفعة نقدية / تحويل' : 'تحصيل نقدي') + '"></div>' +
    '<div class="field"><label>التاريخ</label><input id="payDate" type="date" value="' + dstr() + '"></div>' +
    '<div class="btnbar"><button class="btn primary block" id="payGo">تسجيل الدفعة</button></div>', {
    onMount(r, close) {
      $('#payGo', r).onclick = () => {
        const a = num($('#payAmt', r).value);
        if (a <= 0) { toast('اكتب المبلغ'); return; }
        const d = $('#payDate', r).value || dstr();
        DB.payments.push({ id: uid('pay'), ts: d + 'T' + new Date().toTimeString().slice(0, 5) + ':00', by: SESSION ? SESSION.name : '', kind, party: id, amount: a, note: $('#payNote', r).value.trim() });
        p.balance = partyTotals(kind, id).remaining;
        save(); close(); done && done(); toast('اتسجلت الدفعة');
      };
    }
  });
}
function purchaseDetail(id) {
  const p = DB.purchases.find(x => x.id === id); if (!p) return;
  const body = '<div class="card" style="box-shadow:none;border:1px solid var(--line)">' +
    '<div class="kv"><span>المورد</span><b>' + esc(p.supName) + '</b></div>' +
    '<div class="kv"><span>التاريخ</span><span>' + esc(String(p.ts).slice(0, 16).replace('T', ' ')) + '</span></div>' +
    '<div class="kv"><span>الفرع</span><span>' + esc(branchName(p.br)) + '</span></div>' +
    (num(p.disc) ? '<div class="kv"><span>الخصم</span><span>' + money(p.disc) + (p.discType === 'pct' ? ' (' + qnum(p.disc) + '%)' : '') + '</span></div>' : '') +
    '</div>' +
    '<div class="sec-h"><h2>الأصناف</h2></div>' +
    '<div class="list">' + p.lines.map(l => '<div class="row"><span class="avatar">💊</span><span class="row-main"><span class="row-t">' + esc(l.name) + '</span><span class="row-s">' + qnum(l.qty) + ' ' + esc(l.unitName || 'علبة') + ' × ' + money(l.cost) + (num(l.bonus) ? ' · بونص ' + qnum(l.bonus) : '') + (l.batch ? ' · تشغيلة ' + esc(l.batch) : '') + (l.exp ? ' · ' + esc(l.exp) : '') + '</span></span><span class="row-end"><span class="price">' + money(num(l.qty) * num(l.cost)) + '</span></span></div>').join('') + '</div>' +
    '<div class="card" style="margin-top:10px"><div class="tot"><span>الإجمالي</span><b>' + money(p.total) + ' ج.م</b></div><div class="tot"><span>المدفوع</span><b>' + money(p.paid) + '</b></div><div class="tot big"><span>الباقي</span><b>' + money(p.due) + ' ج.م</b></div></div>';
  sheet('فاتورة توريد', body, {});
}

/* ================= STAFF ================= */
ROUTES.staff = function () {
  const mk = dstr().slice(0, 7);
  const list = DB.employees;
  return '<div class="sec-h"><h2>الموظفين</h2></div>' +
    '<div class="list">' + (list.length ? list.map(e => {
      const ent = (e.entries || []).filter(x => x.ts.slice(0, 7) === mk);
      const adv = ent.filter(x => x.type === 'advance').reduce((a, x) => a + num(x.amount), 0);
      const ded = ent.filter(x => x.type === 'deduct').reduce((a, x) => a + num(x.amount), 0);
      const net = num(e.salary) - adv - ded;
      return '<button class="row" data-e="' + e.id + '"><span class="avatar">' + esc(e.name.slice(0, 1)) + '</span><span class="row-main"><span class="row-t">' + esc(e.name) + '</span><span class="row-s">' + esc(e.role || '') + ' · صافي الشهر ' + money(net) + '</span></span><span class="row-end"><span class="price">' + money(e.salary) + '</span><small class="muted">راتب</small></span></button>';
    }).join('') : '<div class="empty">ضيف أول موظف</div>') + '</div>' +
    '<button class="fab" id="addEmp">＋</button>';
};
ROUTES.staff.mount = root => {
  $$('[data-e]', root).forEach(b => b.onclick = () => empDetail(b.dataset.e));
  $('#addEmp', root).onclick = () => {
    sheet('موظف جديد', '<div class="field"><label>الاسم</label><input id="en"></div><div class="field"><label>الوظيفة</label><input id="er" placeholder="مساعد / محاسب / توصيل"></div><div class="field"><label>الراتب الشهري (ج.م)</label><input id="es" inputmode="decimal"></div><div class="btnbar"><button class="btn primary block" id="esv">حفظ</button></div>', {
      onMount(r, close) {
        $('#esv', r).onclick = () => {
          const name = $('#en', r).value.trim(); if (!name) { toast('اكتب الاسم'); return; }
          DB.employees.push({ id: uid('e'), name, role: $('#er', r).value.trim(), salary: num($('#es', r).value), entries: [] });
          save(); close(); render(); toast('اتضاف');
        };
      }
    });
  };
};
function empDetail(id) {
  const e = DB.employees.find(x => x.id === id); if (!e) return;
  const mk = dstr().slice(0, 7);
  const ent = (e.entries || []).filter(x => x.ts.slice(0, 7) === mk);
  const adv = ent.filter(x => x.type === 'advance').reduce((a, x) => a + num(x.amount), 0);
  const ded = ent.filter(x => x.type === 'deduct').reduce((a, x) => a + num(x.amount), 0);
  const paid = ent.filter(x => x.type === 'pay').reduce((a, x) => a + num(x.amount), 0);
  const body = '<div class="card" style="box-shadow:none;border:1px solid var(--line)">' +
    '<div class="kv"><span>الراتب</span><b>' + money(e.salary) + ' ج.م</b></div>' +
    '<div class="kv"><span>سلف الشهر</span><span>' + money(adv) + '</span></div>' +
    '<div class="kv"><span>خصم الشهر</span><span>' + money(ded) + '</span></div>' +
    '<div class="kv"><span>اتصرف فعليًا</span><span>' + money(paid) + '</span></div>' +
    '<div class="kv" style="border-top:1px solid var(--line);margin-top:6px;padding-top:8px"><b>الصافي المستحق</b><b>' + money(num(e.salary) - adv - ded) + ' ج.م</b></div></div>' +
    '<div class="btnbar"><button class="btn soft" id="bAdv">سلفة</button><button class="btn soft" id="bDed">خصم</button><button class="btn primary" id="bPay">صرف</button></div>' +
    '<div class="sec-h"><h2>حركات الشهر</h2></div>' +
    '<div class="list">' + (ent.length ? ent.slice().reverse().map(x => '<div class="row"><span class="avatar">' + (x.type === 'advance' ? '↗' : x.type === 'deduct' ? '↘' : '💵') + '</span><span class="row-main"><span class="row-t">' + (x.type === 'advance' ? 'سلفة' : x.type === 'deduct' ? 'خصم' : 'صرف راتب') + ' — ' + money(x.amount) + '</span><span class="row-s">' + esc(x.ts.slice(0, 10)) + ' ' + esc(x.note || '') + '</span></span></div>').join('') : '<div class="empty">مفيش حركات الشهر ده</div>') + '</div>' +
    '<div class="btnbar"><button class="btn danger" id="delEmp">حذف الموظف</button></div>';
  sheet(e.name, body, {
    onMount(r, close) {
      const add = (type, label) => () => {
        const v = prompt(label, ''); if (v === null) return;
        const a = num(v); if (a <= 0) return;
        (e.entries = e.entries || []).push({ id: uid('se'), ts: new Date().toISOString(), type, amount: a, note: '' });
        save(); close(); empDetail(id); toast('اتسجل');
      };
      $('#bAdv', r).onclick = add('advance', 'قيمة السلفة');
      $('#bDed', r).onclick = add('deduct', 'قيمة الخصم');
      $('#bPay', r).onclick = () => {
        const net = num(e.salary) - adv - ded - paid;
        if (net <= 0) { toast('مفيش مستحق'); return; }
        if (!confirm('تسجيل صرف ' + money(net) + ' ج.م؟')) return;
        e.entries.push({ id: uid('se'), ts: new Date().toISOString(), type: 'pay', amount: net, note: 'صرف راتب الشهر' });
        save(); close(); empDetail(id); render(); toast('اتصرف');
      };
      $('#delEmp', r).onclick = () => { if (!confirm('تحذف الموظف؟')) return; const i = DB.employees.findIndex(x => x.id === id); DB.employees.splice(i, 1); save(); close(); render(); };
    }
  });
}

/* ================= DELIVERY ================= */
const DST = { new: 'جديد', onway: 'في الطريق', done: 'اتسلّم', cancel: 'ملغي' };
ROUTES.delivery = function () {
  const ds = DB.deliveries.slice().reverse();
  const open = ds.filter(d => d.status === 'new' || d.status === 'onway');
  return '<div class="chips sec">' + ['new|جديد', 'onway|في الطريق', 'done|اتسلّم', 'cancel|ملغي'].map(x => { const p = x.split('|'); return '<span class="chip">' + p[1] + ' <span class="n">' + ds.filter(d => d.status === p[0]).length + '</span></span>'; }).join('') + '</div>' +
    '<div class="sec-h"><h2>أوردرات شغالة (' + open.length + ')</h2></div>' +
    '<div class="list">' + (ds.length ? ds.map(d => '<button class="row" data-d="' + d.id + '"><span class="avatar">🛵</span><span class="row-main"><span class="row-t">' + esc(d.name) + '</span><span class="row-s">' + esc(d.addr || '') + ' · ' + esc(d.ts.slice(0, 10)) + ' · ' + money(d.total) + ' ج.م</span></span><span class="row-end"><span class="badge ' + (d.status === 'done' ? 'ok' : d.status === 'cancel' ? 'bad' : d.status === 'onway' ? 'exp' : 'low') + '">' + DST[d.status] + '</span></span></button>').join('') : '<div class="empty">مفيش أوردرات توصيل</div>') + '</div>' +
    '<button class="fab" id="addDel">＋</button>';
};
ROUTES.delivery.mount = root => {
  $$('[data-d]', root).forEach(b => b.onclick = () => delDetail(b.dataset.d));
  $('#addDel', root).onclick = () => delForm();
};
function delForm() {
  sheet('أوردر توصيل جديد',
    '<div class="field"><label>اسم العميل</label><input id="dn"></div>' +
    '<div class="field"><label>الرقم</label><input id="dp" inputmode="tel"></div>' +
    '<div class="field"><label>العنوان</label><input id="da"></div>' +
    '<div class="field"><label>الأصناف (سطر لكل صنف: الاسم × الكمية × السعر)</label><textarea id="di" rows="3" placeholder="بنادول اكسترا × 2 × 45"></textarea></div>' +
    '<div class="two"><div class="field"><label>سعر التوصيل</label><input id="df" inputmode="decimal" value="0"></div><div class="field"><label>المندوب</label><input id="dd"></div></div>' +
    '<div class="btnbar"><button class="btn primary block" id="dsv">حفظ</button></div>', {
    onMount(r, close) {
      $('#dsv', r).onclick = () => {
        const name = $('#dn', r).value.trim(); if (!name) { toast('اكتب اسم العميل'); return; }
        const raw = $('#di', r).value.split('\n').map(s => s.trim()).filter(Boolean);
        const lines = raw.map(s => { const p = s.split(/[×x*]/).map(y => y.trim()); return { name: p[0], qty: num(p[1] || 1), price: num(p[2] || 0) }; });
        const fee = num($('#df', r).value);
        const total = lines.reduce((a, l) => a + l.qty * l.price, 0) + fee;
        DB.deliveries.push({ id: uid('d'), by: SESSION ? SESSION.name : '', ts: new Date().toISOString(), br: UI.br === 'all' ? DB.branches[0].id : UI.br, name, phone: $('#dp', r).value.trim(), addr: $('#da', r).value.trim(), lines, fee, total, driver: $('#dd', r).value.trim(), status: 'new', note: '' });
        save(); close(); render(); toast('اتضاف');
      };
    }
  });
}
function delDetail(id) {
  const d = DB.deliveries.find(x => x.id === id); if (!d) return;
  const body = '<div class="card" style="box-shadow:none;border:1px solid var(--line)">' +
    '<div class="kv"><span>الحالة</span><b>' + DST[d.status] + '</b></div>' +
    '<div class="kv"><span>الرقم</span><span>' + esc(d.phone || '—') + '</span></div>' +
    '<div class="kv"><span>العنوان</span><span>' + esc(d.addr || '—') + '</span></div>' +
    '<div class="kv"><span>المندوب</span><span>' + esc(d.driver || '—') + '</span></div>' +
    '<div class="kv"><span>التوصيل</span><span>' + money(d.fee) + ' ج.م</span></div>' +
    '<div class="kv"><span>الإجمالي</span><b>' + money(d.total) + ' ج.م</b></div></div>' +
    '<div class="sec-h"><h2>الأصناف</h2></div>' +
    '<div class="list">' + ((d.lines || []).map(l => '<div class="row"><span class="avatar">💊</span><span class="row-main"><span class="row-t">' + esc(l.name) + '</span><span class="row-s">' + l.qty + ' × ' + money(l.price) + '</span></span></div>').join('') || '<div class="empty">مفيش أصناف</div>') + '</div>' +
    '<div class="chips" style="margin-top:12px">' + Object.keys(DST).map(k => '<button class="chip' + (d.status === k ? ' on' : '') + '" data-s="' + k + '">' + DST[k] + '</button>').join('') + '</div>' +
    '<div class="btnbar"><button class="btn" id="dCall">اتصال</button><button class="btn danger" id="dDel">حذف</button></div>';
  sheet('أوردر — ' + d.name, body, {
    onMount(r, close) {
      $$('[data-s]', r).forEach(b => b.onclick = () => { d.status = b.dataset.s; save(); close(); render(); toast('الحالة: ' + DST[d.status]); });
      $('#dCall', r).onclick = () => { if (d.phone) location.href = 'tel:' + d.phone; };
      $('#dDel', r).onclick = () => { if (!confirm('تحذف الأوردر؟')) return; DB.deliveries = DB.deliveries.filter(x => x.id !== id); save(); close(); render(); };
    }
  });
}

/* ================= BRANCHES ================= */
ROUTES.branches = function () {
  return '<div class="sec-h"><h2>الفروع</h2></div>' +
    '<div class="list">' + DB.branches.map(b => {
      const its = itemsOf(b.id);
      const val = its.reduce((a, i) => a + num(i.qty) * num(i.cost || i.price), 0);
      const sales = DB.sales.filter(s => s.br === b.id && s.ts.slice(0, 7) === dstr().slice(0, 7)).reduce((a, s) => a + num(s.total), 0);
      return '<button class="row" data-b="' + b.id + '"><span class="avatar">🏪</span><span class="row-main"><span class="row-t">' + esc(b.name) + '</span><span class="row-s">' + its.length + ' صنف · مخزون ' + money(val) + ' ج.م · مبيعات الشهر ' + money(sales) + '</span></span></button>';
    }).join('') + '</div>' +
    '<div class="btnbar"><button class="btn primary block" id="addBr">＋ فرع جديد</button></div>' +
    '<div class="pill-info" style="margin-top:12px">كل فرع مخزونه وفواتيره لوحده، وتقدر تشوف الاتنين مع بعض من زر الفرع فوق أو باختيار «كل الفروع».</div>';
};
ROUTES.branches.mount = root => {
  $$('[data-b]', root).forEach(b => b.onclick = () => {
    const br = DB.branches.find(x => x.id === b.dataset.b);
    sheet('الفرع: ' + br.name, '<div class="field"><label>اسم الفرع</label><input id="bn" value="' + esc(br.name) + '"></div><div class="btnbar"><button class="btn primary block" id="bsv">حفظ</button></div>' + (DB.branches.length > 1 ? '<div class="btnbar"><button class="btn danger block" id="bdel">حذف الفرع وكل بياناته</button></div>' : ''), {
      onMount(r, close) {
        $('#bsv', r).onclick = () => { br.name = $('#bn', r).value.trim() || br.name; save(); close(); render(); };
        const d = $('#bdel', r); if (d) d.onclick = () => {
          if (!confirm('هيتحذف الفرع وكل مخزونه وفواتيره. متأكد؟')) return;
          DB.branches = DB.branches.filter(x => x.id !== br.id);
          for (const k in DB.items) if (DB.items[k].br === br.id) delete DB.items[k];
          DB.sales = DB.sales.filter(s => s.br !== br.id); DB.purchases = DB.purchases.filter(p => p.br !== br.id);
          if (UI.br === br.id) UI.br = DB.branches[0].id;
          save(); close(); render();
        };
      }
    });
  });
  $('#addBr', root).onclick = () => {
    const name = prompt('اسم الفرع الجديد', ''); if (!name) return;
    DB.branches.push({ id: uid('b'), name: name.trim() }); save(); render(); toast('اتضاف');
  };
};

/* ================= ALERTS ================= */
ROUTES.alerts = function () {
  const its = itemsOf(UI.br);
  const low = its.filter(i => num(i.min) > 0 && num(i.qty) <= num(i.min)).sort((a, b) => num(a.qty) - num(b.qty));
  const exp = its.filter(i => expiryStatus(i) === 'exp').sort((a, b) => (a.exp || '').localeCompare(b.exp || ''));
  const bad = its.filter(i => expiryStatus(i) === 'bad');
  return '<div class="sec">' + branchChips() + '</div>' +
    '<div class="sec-h"><h2>نواقص (' + low.length + ')</h2></div>' +
    '<div class="list">' + (low.length ? low.slice(0, 40).map(i => itemRow(i)).join('') : '<div class="empty">مفيش نواقص — كل الأصناف فوق الحد الأدنى</div>') + '</div>' +
    '<div class="sec-h"><h2>قرب ينتهي (' + exp.length + ')</h2></div>' +
    '<div class="list">' + (exp.length ? exp.slice(0, 40).map(i => itemRow(i)).join('') : '<div class="empty">مفيش أصناف قرب تنتهي</div>') + '</div>' +
    '<div class="sec-h"><h2>منتهي (' + bad.length + ')</h2></div>' +
    '<div class="list">' + (bad.length ? bad.slice(0, 40).map(i => itemRow(i)).join('') : '<div class="empty">مفيش أصناف منتهية</div>') + '</div>';
};
ROUTES.alerts.mount = root => {
  bindBranchChips(root);
  $$('[data-key]', root).forEach(b => b.onclick = () => openItem(b.dataset.key));
};

/* ================= QUICK PRICE ================= */
ROUTES.price = function () {
  return '<div class="search sec"><span class="ic">🔍</span><input id="pq" placeholder="اكتب اسم الصنف للعميل…" autocomplete="off"></div>' +
    '<div id="pres"></div>' +
    '<div class="pill-info">الشاشة دي للعميل: بيقولك اسم الصنف، تكتبه هنا، يطلع السعر والرصيد على طول.</div>';
};
ROUTES.price.mount = root => {
  const q = $('#pq', root), res = $('#pres', root);
  let t = null;
  const draw = () => {
    const list = searchProducts(q.value, UI.br, 8);
    if (!q.value.trim()) { res.innerHTML = ''; return; }
    res.innerHTML = list.length ? list.map(r => {
      if (r.ghost) { const c = r.c; return '<div class="card"><div class="row-t" style="font-size:15px"><bdi>' + esc(c[1] || c[0]) + '</bdi></div><div class="row-s" style="margin:3px 0 8px"><bdi>' + esc([c[6] >= 0 ? CAT.ings[c[6]] : '', c[2], c[5]].filter(Boolean).join(' · ')) + '</bdi></div><div class="tot big" style="border:0;margin:0;padding:0"><span style="font-size:13px;color:var(--ink-2)">السعر</span><b style="font-size:22px">' + (c[4] ? money(c[4]) + ' ج.م' : '—') + '</b></div><div class="muted" style="margin-top:4px">مش في مخزونك</div></div>'; }
      const st = stockStatus(r);
      const us = unitsOf(r);
      const priceLines = us.length > 1
        ? us.map(u => '<div class="kv"><span>' + esc(u.n) + '</span><span>' + money(pricePer(r, u.k)) + ' ج.م</span></div>').join('')
        : '<div class="tot big" style="border:0;margin:0;padding:0"><span style="font-size:13px;color:var(--ink-2)">السعر</span><b style="font-size:22px">' + money(pricePer(r, baseKey(r))) + ' ج.م</b></div>';
      return '<div class="card"><div class="row-t" style="font-size:15px"><bdi>' + esc(r.nameAr || r.name) + '</bdi></div><div class="row-s" style="margin:3px 0 8px"><bdi>' + esc([r.ing, r.size].filter(Boolean).join(' · ')) + '</bdi></div>' + priceLines + '<div class="kv"><span>الرصيد</span><span class="badge ' + st + '">' + esc(qtyText(r, r.qty)) + '</span></div>' + (us.length > 1 ? '<div class="kv"><span>يعادل</span><span>' + esc(boxEq(r, r.qty)) + '</span></div>' : '') + (r.exp ? '<div class="kv"><span>الانتهاء</span><span>' + esc(r.exp) + '</span></div>' : '') + '</div>';
    }).join('') : '<div class="empty">مفيش صنف بالاسم ده</div>';
  };
  q.oninput = () => { clearTimeout(t); t = setTimeout(draw, 120); };
  q.focus();
};

/* ================= REPORTS ================= */
function csv(rows) {
  return '\ufeff' + rows.map(r => r.map(c => { const s = String(c === null || c === undefined ? '' : c); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(',')).join('\r\n');
}
function download(name, text, type) {
  const blob = new Blob([text], { type: type || 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
function exportCSV(kind) {
  const br = UI.br;
  if (kind === 'stock') {
    const rows = [['الاسم', 'المادة الفعالة', 'الشركة', 'الباركود', 'الفرع', 'الرصيد', 'الحد الأدنى', 'سعر البيع', 'سعر الشراء', 'الانتهاء', 'قيمة المخزون']];
    itemsOf(br).forEach(i => rows.push([i.nameAr || i.name, i.ing, i.mfr, i.barcode, branchName(i.br), i.qty, i.min, i.price, i.cost, i.exp, num(i.qty) * num(i.cost || i.price)]));
    download('stock-' + dstr() + '.csv', csv(rows));
  } else if (kind === 'sales') {
    const rows = [['التاريخ', 'الفرع', 'العميل', 'النوع', 'الإجمالي', 'الخصم', 'الأصناف']];
    DB.sales.filter(s => br === 'all' || s.br === br).forEach(s => rows.push([s.ts.slice(0, 16).replace('T', ' '), branchName(s.br), s.custName, s.method === 'credit' ? 'آجل' : 'نقدي', s.total, s.disc, s.lines.map(l => l.name + ' x' + l.qty + ' @' + l.price).join(' | ')]));
    download('sales-' + dstr() + '.csv', csv(rows));
  } else if (kind === 'purchases') {
    const rows = [['التاريخ', 'الفرع', 'المورد', 'الإجمالي', 'المدفوع', 'الباقي', 'الأصناف']];
    DB.purchases.filter(s => br === 'all' || s.br === br).forEach(s => rows.push([s.ts.slice(0, 16).replace('T', ' '), branchName(s.br), s.supName, s.total, s.paid, s.due, s.lines.map(l => l.name + ' x' + l.qty + ' @' + l.cost).join(' | ')]));
    download('purchases-' + dstr() + '.csv', csv(rows));
  } else if (kind === 'customers') {
    const rows = [['الاسم', 'الرقم', 'الرصيد المستحق', 'ملاحظات']];
    DB.customers.forEach(c => rows.push([c.name, c.phone, c.balance, c.note]));
    download('customers-' + dstr() + '.csv', csv(rows));
  } else if (kind === 'suppliers') {
    const rows = [['الاسم', 'الرقم', 'الرصيد', 'ملاحظات']];
    DB.suppliers.forEach(c => rows.push([c.name, c.phone, c.balance, c.note]));
    download('suppliers-' + dstr() + '.csv', csv(rows));
  } else if (kind === 'deliveries') {
    const rows = [['التاريخ', 'العميل', 'الرقم', 'العنوان', 'المندوب', 'الإجمالي', 'الحالة']];
    DB.deliveries.forEach(d => rows.push([d.ts.slice(0, 16).replace('T', ' '), d.name, d.phone, d.addr, d.driver, d.total, DST[d.status]]));
    download('deliveries-' + dstr() + '.csv', csv(rows));
  } else if (kind === 'staff') {
    const rows = [['الموظف', 'الوظيفة', 'الراتب', 'السلف', 'الخصومات', 'الصافي']];
    const mk = dstr().slice(0, 7);
    DB.employees.forEach(e => {
      const ent = (e.entries || []).filter(x => x.ts.slice(0, 7) === mk);
      const adv = ent.filter(x => x.type === 'advance').reduce((a, x) => a + num(x.amount), 0);
      const ded = ent.filter(x => x.type === 'deduct').reduce((a, x) => a + num(x.amount), 0);
      rows.push([e.name, e.role, e.salary, adv, ded, num(e.salary) - adv - ded]);
    });
    download('staff-' + dstr() + '.csv', csv(rows));
  }
}
ROUTES.reports = function () {
  const br = UI.br;
  const mk = dstr().slice(0, 7);
  const sales = DB.sales.filter(s => (br === 'all' || s.br === br));
  const ms = sales.filter(s => s.ts.slice(0, 7) === mk);
  const tot = ms.reduce((a, s) => a + num(s.total), 0);
  const profit = ms.reduce((a, s) => a + s.lines.reduce((y, l) => y + (num(l.price) - num(l.cost) * (num(l.f) || 1)) * num(l.qty), 0) - num(s.disc), 0);
  const pur = DB.purchases.filter(p => (br === 'all' || p.br === br) && p.ts.slice(0, 7) === mk).reduce((a, p) => a + num(p.total), 0);
  const exp = itemsOf(br).reduce((a, i) => a + num(i.qty) * num(i.cost || i.price), 0);
  return '<div class="sec">' + branchChips() + '</div>' +
    '<div class="card sec"><div class="sec-h" style="margin-top:0"><h2>ملخص ' + monthAr(mk) + '</h2></div>' +
    '<div class="kv"><span>مبيعات الشهر</span><b>' + money(tot) + ' ج.م</b></div>' +
    '<div class="kv"><span>أرباح تقديرية</span><b>' + money(profit) + ' ج.م</b></div>' +
    '<div class="kv"><span>توريد الشهر</span><b>' + money(pur) + ' ج.م</b></div>' +
    '<div class="kv"><span>قيمة المخزون الحالية</span><b>' + money(exp) + ' ج.م</b></div></div>' +
    '<div class="sec-h"><h2>تصدير شيتات (CSV يفتح في Excel)</h2></div>' +
    '<div class="grid2">' +
      [['stock', 'box', 'المخزون'], ['sales', 'receipt', 'المبيعات'], ['purchases', 'truck', 'التوريد'], ['customers', 'users', 'العملاء'], ['suppliers', 'factory', 'الموردين'], ['deliveries', 'pin', 'التوصيل'], ['staff', 'briefcase', 'الأجور']]
        .map(x => '<button class="tile" data-x="' + x[0] + '"><span class="t-ic">' + ico(x[1], 17) + '</span><b>' + x[2] + '</b><span>تنزيل CSV</span></button>').join('') +
    '</div>';
};
ROUTES.reports.mount = root => {
  bindBranchChips(root);
  $$('[data-x]', root).forEach(b => b.onclick = () => { exportCSV(b.dataset.x); toast('اتنزل الملف'); });
};

/* ================= BACKUP ================= */
ROUTES.backup = function () {
  return '<div class="card sec"><div class="sec-h" style="margin-top:0"><h2>نسخة احتياطية</h2></div>' +
    '<div class="muted">الملف فيه كل حاجة: المخزون، الفواتير، العملاء، الموردين، الأجور، التوصيل، الفروع. خليه على واتساب أو جوجل درايف.</div>' +
    '<div class="btnbar"><button class="btn primary block" id="bkExp">تنزيل نسخة احتياطية</button></div>' +
    '<div class="btnbar"><button class="btn block" id="bkImp">استرجاع من ملف</button></div>' +
    '<input type="file" id="bkFile" accept="application/json,.json" style="display:none">' +
    '<div class="kv" style="margin-top:10px"><span>آخر نسخة</span><span>' + esc(DB.settings.lastBackup || 'مافيش') + '</span></div></div>' +
    '<div class="pill-note">لو غيّرت موبايل أو مسحت بيانات المتصفح، البيانات هتضيع. نزّل نسخة كل يوم أو اتنين.</div>';
};
ROUTES.backup.mount = root => {
  $('#bkExp', root).onclick = () => {
    DB.settings.lastBackup = dstr() + ' ' + new Date().toTimeString().slice(0, 5);
    save();
    download('pharmacy-backup-' + dstr() + '.json', JSON.stringify(DB), 'application/json');
    render(); toast('اتنزلت النسخة');
  };
  $('#bkImp', root).onclick = () => $('#bkFile', root).click();
  $('#bkFile', root).onchange = e => {
    const f = e.target.files[0]; if (!f) return;
    const rd = new FileReader();
    rd.onload = () => {
      try {
        const obj = JSON.parse(rd.result);
        if (!obj.items) throw new Error('bad');
        if (!confirm('هيتم استبدال كل البيانات الحالية بالنسخة دي. متأكد؟')) return;
        DB = Object.assign(freshDB(), obj); migrate(DB); save(); render(); toast('تم الاسترجاع');
      } catch (err) { toast('الملف مش نسخة صالحة'); }
    };
    rd.readAsText(f);
  };
};

/* ================= SETTINGS ================= */
ROUTES.settings = function () {
  return '<div class="card sec"><div class="sec-h" style="margin-top:0"><h2>بيانات الصيدلية</h2></div>' +
    '<div class="field"><label>اسم الصيدلية (بيظهر فوق)</label><input id="stName" value="' + esc(DB.settings.name) + '"></div>' +
    '<div class="field"><label>تنبيه الصلاحية قبل كام يوم</label><input id="stExp" inputmode="numeric" value="' + (DB.settings.expWarn || 90) + '"></div>' +
    '<div class="btnbar"><button class="btn primary block" id="stSave">حفظ</button></div></div>' +
    '<div class="card sec"><div class="sec-h" style="margin-top:0"><h2>حول</h2></div>' +
    '<div class="muted">برنامج إدارة صيدلية شغّال أوفلاين. كتالوج الأصناف والأسعار من تطبيق «معاك في الصيدلية» (بيانات eg-drugs، رخصة CC BY 4.0). الأسعار استرشادية — عدّلها على أسعارك.</div>' +
    '<div class="kv" style="margin-top:8px"><span>الإصدار</span><span>' + esc(APP_VER) + '</span></div>' +
    '<div class="kv"><span>عدد الأصناف في الكتالوج</span><span>' + (CAT ? CAT.items.length.toLocaleString('en-US') : '—') + '</span></div>' +
    '<div class="kv"><span>أصناف في مخزونك</span><span>' + Object.keys(DB.items).length + '</span></div></div>' +
    '<div class="card sec"><div class="btnbar"><button class="btn danger block" id="wipe">مسح كل البيانات والبدء من جديد</button></div></div>';
};
ROUTES.settings.mount = root => {
  $('#stSave', root).onclick = () => {
    DB.settings.name = $('#stName', root).value.trim() || DB.settings.name;
    DB.settings.expWarn = num($('#stExp', root).value) || 90;
    save(); render(); toast('اتحفظ');
  };
  $('#wipe', root).onclick = () => {
    if (!confirm('هيتحذف كل حاجة نهائي. متأكد؟')) return;
    if (!confirm('آخر تأكيد: امسح كل البيانات؟')) return;
    DB = freshDB(); save(); render(); toast('اتمسح');
  };
};

/* ================= INIT ================= */
$('#tabbar').addEventListener('click', e => {
  const b = e.target.closest('.tab'); if (!b) return;
  setRoute(b.dataset.route);
});
$('#lockBtn').onclick = () => { if (confirm('تقفل البرنامج؟')) lockApp(); };
$('#branchBtn').onclick = () => {
  const body = '<div class="chips">' + DB.branches.map(b => '<button class="chip' + (UI.br === b.id ? ' on' : '') + '" data-sb="' + b.id + '">' + esc(b.name) + '</button>').join('') +
    (DB.branches.length > 1 ? '<button class="chip' + (UI.br === 'all' ? ' on' : '') + '" data-sb="all">كل الفروع</button>' : '') + '</div>' +
    '<div class="btnbar"><button class="btn soft block" id="brManage">إدارة الفروع</button></div>';
  sheet('اختار الفرع', body, {
    onMount(r, close) {
      $$('[data-sb]', r).forEach(b => b.onclick = () => { UI.br = b.dataset.sb; DB.settings.branch = UI.br === 'all' ? DB.branches[0].id : UI.br; save(); close(); render(); });
      $('#brManage', r).onclick = () => { close(); setRoute('branches'); };
    }
  });
};
boot();
