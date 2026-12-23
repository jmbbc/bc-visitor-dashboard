import {currentUnitArrears} from './unit-arrears-display.mjs?v=20261031-1';
import {createClearedUnitStore,isClearedUnit,unitBalanceCategory} from './cleared-unit-store.mjs?v=phase2';
import {validateHomestayLots,quoteHomestayParking} from './homestay-model.mjs?v=20261031-all-1';
import {isParkingExempt} from './parking-vehicle-type.mjs?v=20261015-type-1';
import {registrationVehicles} from './parking-unit-ledger.mjs?v=20261031-hs-1';
import {groupParkingDay} from './parking-day-groups.mjs?v=20261015-merge-1';
// js/dashboard.js — full patched version with parking save fixes, deterministic doc IDs,
// and assignLotTransaction (Firestore transaction) for atomic parking assignment.
//
// NOTE: This file now supports per-page date filters. There are three separate
// date inputs: `filterDateSummary`, `filterDateCheckedIn`, and `filterDateParking`.
// Each page uses its own selected date and changing one won't affect the others.

import {
  collection, query, where, getDocs, getDocsFromServer, onSnapshot, orderBy, limit, doc, updateDoc, serverTimestamp,
  addDoc, setDoc, Timestamp, getDoc, runTransaction, writeBatch, getCountFromServer
} from "https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js";
import {
  signInWithEmailAndPassword, signOut, onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/9.23.0/firebase-auth.js";
import {weeklyParkingPayment} from './parking-week-payment.mjs?v=20261015-type-1';
import {normalizeVerificationCode,isVerificationCode} from './registration-verification.mjs?v=amount-1';

const DASHBOARD_PREVIEW_MODE = new URLSearchParams(window.location.search).get('preview') === '1';
let dashboardHasAdminClaim = false;

/* ---------- helpers ---------- */
function formatDateOnly(ts){
  if (!ts) return '-';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  const dd = String(d.getDate()).padStart(2,'0');
  const mm = String(d.getMonth()+1).padStart(2,'0');
  const yy = d.getFullYear();
  return `${dd}/${mm}/${yy}`;
}
function formatDateTime(ts){
  if (!ts) return '-';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (!d || isNaN(d.getTime())) return '-';
  const dd = String(d.getDate()).padStart(2,'0');
  const mm = String(d.getMonth()+1).padStart(2,'0');
  const yyyy = d.getFullYear();
  const hh = String(d.getHours()).padStart(2,'0');
  const min = String(d.getMinutes()).padStart(2,'0');
  return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
}
function formatTime(ts){
  if (!ts) return '-';
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  if (!d || isNaN(d.getTime())) return '-';
  const hh = String(d.getHours()).padStart(2,'0');
  const min = String(d.getMinutes()).padStart(2,'0');
  return `${hh}:${min}`;
}
function formatAmount(val){
  try {
    if (val === null || val === undefined) return '—';
    const num = Number(val);
    if (!isFinite(num)) return '—';
    return num.toLocaleString('en-MY', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  } catch(e){ return '—'; }
}
function isoDateString(d){ const dd = String(d.getDate()).padStart(2,'0'); const mm = String(d.getMonth()+1).padStart(2,'0'); const yy = d.getFullYear(); return `${yy}-${mm}-${dd}`; }

// Arrears helpers: determine category and free days
function computeArrearsCategory(amount){ if (typeof amount !== 'number' || isNaN(amount)) return null; if (amount <= 1) return 1; if (amount <= 400) return 2; return 3; }
function freeDaysForCategory(cat){ if (cat === 1) return 3; if (cat === 2) return 1; return 0; }

// Compute charge based on category, eta and etd. Returns { total, breakdownLines }
function computeChargeForDates(cat, eta, etd){ try {
  if (![2,3].includes(cat)) return { total: 0, breakdown: [] };
  const toDateOnly = (d) => { if (!d) return null; try { const dt = (d && d.toDate) ? d.toDate() : (d instanceof Date ? d : new Date(d)); if (!dt || isNaN(dt.getTime())) return null; return new Date(dt.getFullYear(), dt.getMonth(), dt.getDate(),0,0,0,0); } catch(e){ return null; } };
  const start = toDateOnly(eta);
  const end = toDateOnly(etd) || start;
  if (!start || !end || end.getTime() < start.getTime()) return { total: 0, breakdown: [] };
  const dayMs = 24*60*60*1000;
  const totalDays = Math.floor((end.getTime() - start.getTime())/dayMs) + 1;
  const free = Math.max(0, Math.min(freeDaysForCategory(cat), totalDays));
  const chargedDays = Math.max(0, totalDays - free);
  const rateMap = { 2: 5, 3: 15 };
  const rate = rateMap[cat] || 0;
  const total = chargedDays * rate;
  const lines = [];
  for (let i=0;i<totalDays;i++){ const d = new Date(start.getTime()); d.setDate(d.getDate() + i); const dd = String(d.getDate()).padStart(2,'0'); const mm = String(d.getMonth()+1).padStart(2,'0'); const yyyy = d.getFullYear(); const label = (i < free) ? 'Percuma' : `RM ${formatAmount(rate)}`; lines.push(`${dd}/${mm}/${yyyy} = ${label}`); }
  return { total, breakdown: lines };
} catch(e){ return { total:0, breakdown:[] }; } }
function showLoginMsg(el, m, ok=true){ el.textContent = m; el.style.color = ok ? 'green' : 'red'; }
function toast(msg, ok = true, opts = {}){
  // opts.duration ms (default 3000)
  const duration = typeof opts.duration === 'number' ? opts.duration : 3000;
  // ensure container exists
  let container = document.getElementById('toastContainer');
  if (!container) {
    container = document.createElement('div');
    container.id = 'toastContainer';
    document.body.appendChild(container);
  }
  const t = document.createElement('div');
  t.className = `msg ${ok ? 'ok' : 'err'} show`;
  t.textContent = msg; // a11y
  t.setAttribute('role','status'); t.setAttribute('aria-live','polite'); t.setAttribute('aria-atomic','true');

  // allow optional close button for errors (improves accessibility)
  if (!ok) {
    const close = document.createElement('button');
    close.className = 'toast-close';
    close.type = 'button';
    close.setAttribute('aria-label','Tutup pemberitahuan');
    close.textContent = '×';
    close.addEventListener('click', ()=>{ if (!t._removed) { t._removed = true; t.classList.add('fade'); setTimeout(()=> t.remove(), 220); } });
    // add as last child (keep message readable)
    t.appendChild(close);
  }

  container.appendChild(t);
  // schedule auto-dismiss
  const hide = ()=>{ if (!t._removed) { t._removed = true; t.classList.add('fade'); setTimeout(()=> t.remove(), 220); } };
  let timer = setTimeout(hide, duration);
  // pause on hover
  t.addEventListener('mouseenter', ()=>{ clearTimeout(timer); });
  t.addEventListener('mouseleave', ()=>{ timer = setTimeout(hide, 1200); });
  return t;
}

// showConfirm(title, message) -> Promise<boolean>
function showConfirm(title, message, opts = {}){
  return new Promise(resolve => {
    try {
      const modal = document.getElementById('confirmModal');
      if (!modal) return resolve(window.confirm(message || title || 'Sahkan?'));
      const titleEl = document.getElementById('confirmModalTitle');
      const msgEl = document.getElementById('confirmModalMessage');
      const btnCancel = document.getElementById('confirmModalCancel');
      const btnConfirm = document.getElementById('confirmModalConfirm');
      const btnClose = document.getElementById('confirmModalClose');

      titleEl.textContent = title || 'Sahkan tindakan';
      msgEl.textContent = message || '';
      btnConfirm.textContent = (opts.confirmText || 'Sahkan');
      btnCancel.textContent = (opts.cancelText || 'Batal');

      // show
      modal.classList.remove('hidden'); modal.setAttribute('aria-hidden','false');
      // store previous focus
      const prevFocus = document.activeElement;
      // focus confirm for keyboard users
      try { btnConfirm.focus(); } catch(e){}

      // handlers
      const cleanup = () => {
        try { modal.classList.add('hidden'); modal.setAttribute('aria-hidden','true'); } catch(e){}
        try { if (prevFocus && prevFocus.focus) prevFocus.focus(); } catch(e){}
        btnConfirm.removeEventListener('click', onConfirm);
        btnCancel.removeEventListener('click', onCancel);
        btnClose.removeEventListener('click', onCancel);
        document.removeEventListener('keydown', onKey);
        modal.removeEventListener('click', onBackdrop);
      };
      const onConfirm = (e) => { e && e.preventDefault && e.preventDefault(); cleanup(); resolve(true); };
      const onCancel = (e) => { e && e.preventDefault && e.preventDefault(); cleanup(); resolve(false); };
      const onKey = (e) => { if (e.key === 'Escape') onCancel(); else if (e.key === 'Enter') onConfirm(); };
      const onBackdrop = (e) => { if (e.target === modal) onCancel(); };

      btnConfirm.addEventListener('click', onConfirm);
      btnCancel.addEventListener('click', onCancel);
      btnClose.addEventListener('click', onCancel);
      document.addEventListener('keydown', onKey);
      modal.addEventListener('click', onBackdrop);
    } catch(e){ resolve(false); }
  });
}
function escapeHtml(s){ if (!s) return ''; return String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function normalizePhoneForWhatsapp(raw){
  let p = String(raw || '').trim();
  p = p.replace(/[\s\-().]/g,'');
  if (!p) return '#';
  if (p.startsWith('+')) return `https://wa.me/${p.replace(/^\+/,'')}`;
  if (p.startsWith('0')) return `https://wa.me/6${p.replace(/^0+/,'')}`;
  return `https://wa.me/${p}`;
}

/* ---------- Category Mapping (moved early to avoid TDZ) ---------- */
const VISITOR_FORM_CATEGORIES = ['Homestay', 'Pelawat', 'Kontraktor', 'Penghantaran Barang', 'Pindah Rumah', 'Pelawat Khas', 'Drop-off'];

const categoryClassMap = {
  'Pelawat': 'cat-pelawat',
  'Kontraktor': 'cat-kontraktor',
  'Penghantaran Barang': 'cat-penghantaran',
  'Pindah Rumah': 'cat-pindah',
  'Pelawat Khas': 'cat-pelawat-khas',
  'Drop-off': 'cat-dropoff',
  // Legacy aliases / fallback
  'Pindah barang': 'cat-pindah',
  'Kenderaan': 'cat-lain',
  'Penghuni': 'cat-lain',
  'Lain-lain': 'cat-lain'
};

/* ---------- DOM refs ---------- */
const loginBox = document.getElementById('loginBox');
const loginBtn = document.getElementById('loginBtn');
const logoutBtn = document.getElementById('logoutBtn');
const loginMsg = document.getElementById('loginMsg');
const dashboardArea = document.getElementById('dashboardArea');
const who = document.getElementById('who');
const listAreaSummary = document.getElementById('listAreaSummary');
const listAreaCheckedIn = document.getElementById('listAreaCheckedIn');
const summarySearch = document.getElementById('summarySearch');
const verificationForm = document.getElementById('verificationForm');
const verificationCodeInput = document.getElementById('verificationCodeInput');
const verificationResult = document.getElementById('verificationResult');
const purgeBeforeDate = document.getElementById('purgeBeforeDate');
const purgeOldBtn = document.getElementById('purgeOldBtn');
// per-page date inputs (summary, checked-in, parking)
const filterDateSummary = document.getElementById('filterDateSummary');
const filterDateCheckedIn = document.getElementById('filterDateCheckedIn');
const summaryDateWrap = document.getElementById('summaryDateWrap');
const checkedInDateWrap = document.getElementById('checkedInDateWrap');
// parking page uses internal week navigator; track its current yyyy-mm-dd
let parkingCurrentDate = null;
const todayLabel = document.getElementById('todayLabel');
const todayTime = document.getElementById('todayTime');
const kpiWrap = document.getElementById('kpiWrap');
const kpiFilterHint = document.getElementById('kpiFilterHint');
const injectedControls = document.getElementById('injectedControls');
const adminClaimIndicator = document.getElementById('adminClaimIndicator');
const refreshAdminClaimBtn = document.getElementById('refreshAdminClaimBtn');

// Units cache (unitId -> doc data) used to display unit category fallback
const unitsCache = Object.create(null);
// Read-only snapshot for admin modules. Mutations remain owned by dashboard.js.
window.__getDashboardUnits = () => Object.assign({}, unitsCache);
// Flag set when reading units collection fails due to insufficient permissions
let unitsLoadPermissionDenied = false;
// Units cache policy: fetch at most once per day per browser unless force refresh.
const UNITS_CACHE_STORAGE_KEY = 'dashboard:unitsCache:v1';
const UNITS_CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const UNITS_META_CHECK_COOLDOWN_MS = 2 * 60 * 1000;
let unitsCacheLastSyncAt = 0;
let unitsCacheInFlight = null;
let unitsMetaLastCheckAt = 0;
let unitsMetaCheckInFlight = null;

function clearUnitsCacheObject(){
  Object.keys(unitsCache).forEach((k) => { delete unitsCache[k]; });
}

function getUnitsCacheCount(){
  return Object.keys(unitsCache).length;
}

function persistUnitsCacheToStorage(source = 'local'){
  try {
    const payload = {
      syncedAt: Date.now(),
      source,
      data: unitsCache
    };
    localStorage.setItem(UNITS_CACHE_STORAGE_KEY, JSON.stringify(payload));
    unitsCacheLastSyncAt = payload.syncedAt;
  } catch (e) {
    console.warn('[units] persist cache failed', e);
  }
}

function hydrateUnitsCacheFromStorage({ allowStale = false } = {}){
  try {
    const raw = localStorage.getItem(UNITS_CACHE_STORAGE_KEY);
    if (!raw) return false;
    const parsed = JSON.parse(raw);
    const syncedAt = Number(parsed && parsed.syncedAt ? parsed.syncedAt : 0);
    const data = parsed && typeof parsed.data === 'object' ? parsed.data : null;
    if (!data) return false;
    const ageMs = Date.now() - syncedAt;
    if (!allowStale && (!syncedAt || ageMs > UNITS_CACHE_TTL_MS)) return false;

    clearUnitsCacheObject();
    Object.keys(data).forEach((k) => { unitsCache[k] = data[k]; });
    unitsCacheLastSyncAt = syncedAt || Date.now();
    return true;
  } catch (e) {
    console.warn('[units] hydrate cache failed', e);
    return false;
  }
}

function isUnitsCacheFreshInMemory(){
  if (!getUnitsCacheCount()) return false;
  if (!unitsCacheLastSyncAt) return false;
  return (Date.now() - unitsCacheLastSyncAt) <= UNITS_CACHE_TTL_MS;
}

function toEpochMs(value){
  if (!value) return 0;
  if (typeof value === 'number') return Number.isFinite(value) ? value : 0;

  try {
    if (value && typeof value.toDate === 'function') {
      const dt = value.toDate();
      const ms = dt instanceof Date ? dt.getTime() : NaN;
      return Number.isFinite(ms) ? ms : 0;
    }
  } catch (e) {
    return 0;
  }

  const dt = new Date(value);
  const ms = dt.getTime();
  return Number.isFinite(ms) ? ms : 0;
}

async function maybeRefreshUnitsCacheFromRemoteMeta(){
  if (!window.__FIRESTORE) return { checked: false, reason: 'firestore-unavailable' };
  if (!unitsCacheLastSyncAt || !getUnitsCacheCount()) return { checked: false, reason: 'no-local-cache' };

  if (unitsMetaCheckInFlight) return unitsMetaCheckInFlight;

  const now = Date.now();
  if ((now - unitsMetaLastCheckAt) < UNITS_META_CHECK_COOLDOWN_MS) {
    return { checked: false, reason: 'cooldown' };
  }
  unitsMetaLastCheckAt = now;

  const request = (async () => {
    try {
      const metaRef = doc(window.__FIRESTORE, 'unitMeta', 'import');
      const metaSnap = await getDoc(metaRef);
      if (!metaSnap.exists()) return { checked: true, refreshed: false, reason: 'no-meta' };

      const data = metaSnap.data() || {};
      const remoteUpdatedMs = toEpochMs(data.importedAt || data.updatedAt || data.lastUpdatedAt);
      if (!remoteUpdatedMs) return { checked: true, refreshed: false, reason: 'meta-no-timestamp' };

      if (remoteUpdatedMs <= unitsCacheLastSyncAt) {
        return { checked: true, refreshed: false, reason: 'cache-current', remoteUpdatedMs };
      }

      console.info('[units] remote import newer than local cache; refreshing');
      await loadAllUnitsToCache({ force: true });
      return { checked: true, refreshed: true, remoteUpdatedMs };
    } catch (e) {
      console.warn('[units] remote meta check failed', e);
      return { checked: false, refreshed: false, error: e };
    } finally {
      unitsMetaCheckInFlight = null;
    }
  })();

  unitsMetaCheckInFlight = request;
  return request;
}

function setAdminLoggedIn(val){
  try { sessionStorage.setItem('admin_logged_in', val ? '1' : '0'); } catch(e) {}
  try {
    // Enable/disable admin-only controls
    const enable = !!val;
    const csvImportBtn = document.getElementById('csvImportBtn'); if (csvImportBtn) csvImportBtn.disabled = !enable;
    const csvForceWriteBtn = document.getElementById('csvForceWriteBtn'); if (csvForceWriteBtn) csvForceWriteBtn.disabled = !enable;
    const migrateApplyBtn = document.getElementById('migrateApplyBtn'); if (migrateApplyBtn) migrateApplyBtn.disabled = !enable;
    const saveUnitBtn = document.getElementById('saveUnitBtn'); if (saveUnitBtn) saveUnitBtn.disabled = !enable;
    const unitAddBtn = document.getElementById('unitAddBtn'); if (unitAddBtn) unitAddBtn.disabled = !enable;

    // Also toggle visibility of admin containers/buttons so "Log Keluar" is present when using admin claim
    const adminControls = document.getElementById('adminControls'); if (adminControls) adminControls.style.display = enable ? 'block' : 'none';
    const adminOpenLoginBtn = document.getElementById('adminOpenLoginBtn'); if (adminOpenLoginBtn) adminOpenLoginBtn.style.display = enable ? 'none' : 'inline-block';
    const adminLogoutButton = document.getElementById('adminLogoutBtn'); if (adminLogoutButton) adminLogoutButton.style.display = enable ? 'inline-block' : 'none';
    const sidebarLoginBtn = document.getElementById('sidebarAdminLoginBtn'); if (sidebarLoginBtn) sidebarLoginBtn.style.display = enable ? 'none' : 'inline-block';
    const sidebarLogoutBtn = document.getElementById('sidebarAdminLogoutBtn'); if (sidebarLogoutBtn) sidebarLogoutBtn.style.display = enable ? 'inline-block' : 'none';
    const parkingLogoutBtnEl = document.getElementById('parkingAdminLogoutBtn'); if (parkingLogoutBtnEl) parkingLogoutBtnEl.style.display = enable ? 'inline-block' : 'none';
  } catch(e) { /* ignore */ }
}
function isAdminLoggedIn(){ try { return sessionStorage.getItem('admin_logged_in') === '1'; } catch(e){ return false; } }

function setAdminClaimIndicator(state){
  if (!adminClaimIndicator) return;
  if (state === true) {
    adminClaimIndicator.textContent = 'Firebase admin claim: Ya';
    adminClaimIndicator.style.color = '#166534';
    return;
  }
  if (state === false) {
    adminClaimIndicator.textContent = 'Firebase admin claim: Tidak';
    adminClaimIndicator.style.color = 'var(--muted)';
    return;
  }
  if (state === 'checking') {
    adminClaimIndicator.textContent = 'Firebase admin claim: semakan...';
    adminClaimIndicator.style.color = 'var(--muted)';
    return;
  }
  adminClaimIndicator.textContent = 'Firebase admin claim: -';
  adminClaimIndicator.style.color = 'var(--muted)';
}

async function readAdminClaim(user, forceRefresh){
  if (!user || typeof user.getIdTokenResult !== 'function') {
    setAdminClaimIndicator(null);
    return false;
  }
  setAdminClaimIndicator('checking');
  try {
    const token = await user.getIdTokenResult(!!forceRefresh);
    const isAdminClaim = !!(token && token.claims && token.claims.admin === true);
    setAdminClaimIndicator(isAdminClaim);
    return isAdminClaim;
  } catch (err) {
    console.warn('readAdminClaim err', err);
    setAdminClaimIndicator(false);
    return false;
  }
}

function handlePermissionDenied(e, friendlyMsg){
  try {
    const code = e && e.code ? e.code : '';
    if (String(code).toLowerCase().includes('permission-denied') || String(e).toLowerCase().includes('missing or insufficient permissions')) {
      unitsLoadPermissionDenied = true;
      toast(friendlyMsg || 'Kebenaran tidak mencukupi untuk operasi ini. Log masuk sebagai admin atau gunakan skrip admin.', false);
      // set admin login msg (helpful inline hint)
      try { const m = document.getElementById('adminLoginMsg'); if (m) m.textContent = 'Amaran: Tiada kebenaran tulis pada collection units.'; } catch(err){}
      // disable write controls
      try { const csvImportBtn = document.getElementById('csvImportBtn'); if (csvImportBtn) csvImportBtn.disabled = true; } catch(e){}
      try { const csvForceWriteBtn = document.getElementById('csvForceWriteBtn'); if (csvForceWriteBtn) csvForceWriteBtn.disabled = true; } catch(e){}
      try { const migrateApplyBtn = document.getElementById('migrateApplyBtn'); if (migrateApplyBtn) migrateApplyBtn.disabled = true; } catch(e){}
      try { const saveUnitBtn = document.getElementById('saveUnitBtn'); if (saveUnitBtn) saveUnitBtn.disabled = true; } catch(e){}
      try { const unitAddBtn = document.getElementById('unitAddBtn'); if (unitAddBtn) unitAddBtn.disabled = true; } catch(e){}
      return true;
    }
  } catch(err){}
  return false;
}

function parseDateInputAtMidnight(v){
  if (!v) return null;
  const p = String(v).split('-');
  if (p.length !== 3) return null;
  const y = parseInt(p[0], 10);
  const m = parseInt(p[1], 10) - 1;
  const d = parseInt(p[2], 10);
  const dt = new Date(y, m, d, 0, 0, 0, 0);
  return isNaN(dt.getTime()) ? null : dt;
}

async function deleteOldResponsesBeforeDate(){
  if (!window.__FIRESTORE) { toast('Firestore belum sedia.', false); return; }
  const cutoffDate = parseDateInputAtMidnight(purgeBeforeDate?.value || '');
  if (!cutoffDate) { toast('Sila pilih tarikh cutoff dahulu.', false); return; }

  const cutoffLabel = formatDateOnly(cutoffDate);
  const ok = await showConfirm(
    'Padam Data Lama?',
    `Rekod responses dengan ETA sebelum ${cutoffLabel} akan dipadam. Tindakan ini tidak boleh dibatalkan.`,
    { confirmText: 'Ya, Padam', cancelText: 'Batal' }
  );
  if (!ok) return;

  if (purgeOldBtn) purgeOldBtn.disabled = true;
  try {
    const colRef = collection(window.__FIRESTORE, 'responses');
    const qRef = query(colRef, where('eta', '<', Timestamp.fromDate(cutoffDate)));
    const snap = await getDocs(qRef);
    if (snap.empty) {
      toast('Tiada data lama untuk dipadam.', true);
      return;
    }

    const total = snap.docs.length;
    const ok2 = await showConfirm(
      'Pengesahan Akhir',
      `Jumpa ${total} rekod. Teruskan padam semua rekod ini?`,
      { confirmText: 'Padam Semua', cancelText: 'Batal' }
    );
    if (!ok2) return;

    const CHUNK = 400;
    let deleted = 0;
    for (let i = 0; i < snap.docs.length; i += CHUNK) {
      const batch = writeBatch(window.__FIRESTORE);
      const part = snap.docs.slice(i, i + CHUNK);
      part.forEach((d) => batch.delete(d.ref));
      await batch.commit();
      deleted += part.length;
    }

    try {
      await addDoc(collection(window.__FIRESTORE, 'audit'), {
        action: 'bulk-delete-responses-before-date',
        cutoffDate: Timestamp.fromDate(cutoffDate),
        totalDeleted: deleted,
        at: serverTimestamp(),
        by: (window.__AUTH?.currentUser?.email || window.__AUTH?.currentUser?.uid || 'unknown')
      });
    } catch(e) { /* ignore audit failure */ }

    toast(`Selesai padam ${deleted} rekod lama.`, true);
    await loadTodayList();
  } catch (e) {
    console.error('deleteOldResponsesBeforeDate error', e);
    if (!handlePermissionDenied(e, 'Gagal padam data lama: tiada kebenaran yang mencukupi.')) {
      toast('Gagal padam data lama.', false);
    }
  } finally {
    if (purgeOldBtn) purgeOldBtn.disabled = false;
  }
}

async function loadAllUnitsToCache(opts = {}){
  const force = !!(opts && opts.force);

  if (!force && isUnitsCacheFreshInMemory()) {
    try { maybeRefreshUnitsCacheFromRemoteMeta().catch(() => {}); } catch (err) { /* ignore */ }
    try { renderUnitArrearsList(); } catch (err) { /* ignore */ }
    return { source: 'memory', count: getUnitsCacheCount() };
  }

  if (!force) {
    const hydrated = hydrateUnitsCacheFromStorage({ allowStale: false });
    if (hydrated) {
      try { maybeRefreshUnitsCacheFromRemoteMeta().catch(() => {}); } catch (err) { /* ignore */ }
      console.info('[units] loaded from local cache', getUnitsCacheCount());
      try { renderUnitArrearsList(); } catch (err) { /* ignore */ }
      return { source: 'storage', count: getUnitsCacheCount() };
    }
  }

  if (unitsCacheInFlight) return unitsCacheInFlight;
  if (!window.__FIRESTORE) return { source: 'none', count: getUnitsCacheCount() };

  const request = (async () => {
    try{
      const col = collection(window.__FIRESTORE, 'units');
      const snap = await getDocs(col);
      clearUnitsCacheObject();
      snap.forEach(d => { unitsCache[d.id] = d.data(); });
      unitsLoadPermissionDenied = false;
      persistUnitsCacheToStorage(force ? 'firestore-force' : 'firestore');
      renderSummaryWithSearch(responseCache.rows || []);
      console.info('[units] loaded', getUnitsCacheCount(), force ? '(force)' : '');
      try { renderUnitArrearsList(); } catch (err) { /* ignore */ }
      return { source: 'firestore', count: getUnitsCacheCount() };
    } catch(e) {
      console.warn('[units] cache load failed', e);
      // detect permission-denied and show a friendly hint in the UI
      try {
        const code = e && e.code ? e.code : '';
        if (code === 'permission-denied' || String(e).includes('Missing or insufficient permissions')) {
          unitsLoadPermissionDenied = true;
          toast('Tidak dapat baca units collection — semak Firestore rules (permission-denied)', false);
          try { const m = document.getElementById('adminLoginMsg'); if (m) m.textContent = 'Amaran: Tiada kebenaran baca units collection.'; } catch(e){}
          // disable write controls when permissions are insufficient
          try { const csvImportBtn = document.getElementById('csvImportBtn'); if (csvImportBtn) csvImportBtn.disabled = true; } catch(e){}
          try { const csvForceWriteBtn = document.getElementById('csvForceWriteBtn'); if (csvForceWriteBtn) csvForceWriteBtn.disabled = true; } catch(e){}
          try { const migrateApplyBtn = document.getElementById('migrateApplyBtn'); if (migrateApplyBtn) migrateApplyBtn.disabled = true; } catch(e){}
          try { const saveUnitBtn = document.getElementById('saveUnitBtn'); if (saveUnitBtn) saveUnitBtn.disabled = true; } catch(e){}
          try { const unitAddBtn = document.getElementById('unitAddBtn'); if (unitAddBtn) unitAddBtn.disabled = true; } catch(e){}
        }
      } catch(e) {}

      // Fallback to stale local cache so page still works without extra reads.
      const hydratedStale = hydrateUnitsCacheFromStorage({ allowStale: true });
      if (hydratedStale) {
        console.info('[units] fallback to stale local cache', getUnitsCacheCount());
        try { renderUnitArrearsList(); } catch (err) { /* ignore */ }
        return { source: 'storage-stale', count: getUnitsCacheCount(), error: e };
      }

      return { source: 'error', count: getUnitsCacheCount(), error: e };
    }
  })();

  unitsCacheInFlight = request.finally(() => { unitsCacheInFlight = null; });
  return unitsCacheInFlight;
}

const navSummary = document.getElementById('navSummary');
const navUnitArrears = document.getElementById('navUnitArrears');
const navCheckedIn = document.getElementById('navCheckedIn');
const navUnitSummary = document.getElementById('navUnitSummary');
const navParking = document.getElementById('navParking');
const navUnitAdmin = document.getElementById('navUnitAdmin');
const navWater = document.getElementById('navWater');
const exportCSVBtn = document.getElementById('exportCSVBtn');
const exportAllCSVBtn = document.getElementById('exportAllCSVBtn');
const parkingSearchInput = document.getElementById('parkingSearch');
const listAreaUnitContacts = document.getElementById('listAreaUnitContacts');
const unitContactsSearch = document.getElementById('unitContactsSearch');
const unitArrearsSearch = document.getElementById('unitArrearsSearch');
const unitArrearsMeta = document.getElementById('unitArrearsMeta');
const listAreaUnitArrears = document.getElementById('unitArrearsListArea');
const arrearsTrendMonth = document.getElementById('arrearsTrendMonth');
const arrearsTrendLoadBtn = document.getElementById('arrearsTrendLoadBtn');
const arrearsSnapshotSaveBtn = document.getElementById('arrearsSnapshotSaveBtn');
const arrearsTrendMeta = document.getElementById('arrearsTrendMeta');
const arrearsTrendChart = document.getElementById('arrearsTrendChart');
const listAreaUnitSummary = document.getElementById('listAreaUnitSummary');
const unitSummaryMeta = document.getElementById('unitSummaryMeta');
const unitSummaryDetailArea = document.getElementById('unitSummaryDetailArea');
const unitSummaryFromDate = document.getElementById('unitSummaryFromDate');
const unitSummaryToDate = document.getElementById('unitSummaryToDate');
const unitSummaryLoadRangeBtn = document.getElementById('unitSummaryLoadRangeBtn');
const unitSummaryLoadAllBtn = document.getElementById('unitSummaryLoadAllBtn');
const unitSummaryExportSummaryBtn = document.getElementById('unitSummaryExportSummaryBtn');
const unitSummaryExportDetailsBtn = document.getElementById('unitSummaryExportDetailsBtn');
const unitSummarySearch = document.getElementById('unitSummarySearch');
const databaseCountBtn = document.getElementById('databaseCountBtn');
const databaseCountValue = document.getElementById('databaseCountValue');
const databaseCountMeta = document.getElementById('databaseCountMeta');
const unitSummaryPreviewBtn = document.getElementById('unitSummaryPreviewBtn');
const unitSummaryReadEstimate = document.getElementById('unitSummaryReadEstimate');
const unitReportUnit = document.getElementById('unitReportUnit');
const unitReportCategory = document.getElementById('unitReportCategory');
const unitReportStatus = document.getElementById('unitReportStatus');
const unitReportKeyword = document.getElementById('unitReportKeyword');

// Water readings page elements
const waterDateEl = document.getElementById('waterDate');
const waterType1El = document.getElementById('waterType1');
const waterType2El = document.getElementById('waterType2');
const waterSaveBtn = document.getElementById('waterSaveBtn');
const waterListArea = document.getElementById('waterListArea');
let parkingSearchTimer = null;

// auto-refresh timer handle
let autoRefreshTimer = null;
const ENABLE_AUTO_REFRESH = false;
// live clock timer
let timeTicker = null;
// whether the user manually changed the date filter — prevents unwanted auto-reset
// track manual changes per-page so auto-sync doesn't override user's explicit selection
let filterDateUserChangedSummary = false;
let filterDateUserChangedCheckedIn = false;
let filterDateUserChangedParking = false;
let activeCategoryFilter = '';
// lightweight in-memory cache to reduce duplicate reads
// responseCache caches per-day query results (dateStr -> rows)
const responseCache = { date: null, rows: [] };
// weekCache keyed by week start date (yyyy-mm-dd) -> rows for that week
const weekResponseCache = Object.create(null);
let parkingLedgerRefreshTimer;
window.addEventListener('dashboard:parking-usage-corrected',()=>{Object.keys(weekResponseCache).forEach(key=>delete weekResponseCache[key]);clearTimeout(parkingLedgerRefreshTimer);parkingLedgerRefreshTimer=setTimeout(()=>{if(document.getElementById('pageParking')?.getClientRects().length)window.__renderParkingWeekCalendar?.();},200);});
const ARREARS_SNAPSHOT_TZ = 'Asia/Kuala_Lumpur';
const ARREARS_SNAPSHOT_LOCAL_KEY = 'dashboard:outstandingSnapshots:v1';
const arrearsTrendState = {
  monthKey: '',
  rowsByDay: Object.create(null),
  loaded: false,
  loading: false,
  source: 'remote',
  metaSuffix: ''
};
let arrearsTrendPermissionNoticeShown = false;
// track whether we've already performed the ETD supplemental query per-date to avoid repeated getDocs on every snapshot
const responsesEtSupplemented = Object.create(null);
const unitSummaryState = {
  loading: false,
  mode: '',
  docsRead: 0,
  generatedAt: null,
  rows: [],
  summaries: [],
  selectedUnit: ''
};
const REPORT_SAFE_READ_LIMIT = 20000;

// Preview is intentionally visual-only and must work even when Firebase is unavailable locally.
if (DASHBOARD_PREVIEW_MODE) {
  setTimeout(() => {
    loginBox.style.display = 'none';
    dashboardArea.style.display = 'block';
    who.textContent = 'Mod Pratonton — tiada sambungan data';
    logoutBtn.style.display = 'none';
    const now = new Date();
    todayLabel.textContent = formatDateOnly(now);
    todayTime.textContent = now.toLocaleTimeString('ms-MY');
    ['databaseCountBtn','unitSummaryPreviewBtn','unitSummaryLoadRangeBtn','unitSummaryExportSummaryBtn','unitSummaryExportDetailsBtn','exportAllCSVBtn','unitSummaryLoadAllBtn','purgeOldBtn'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) { el.disabled = true; el.title = 'Tidak tersedia dalam mod pratonton'; }
    });
    const spinner = document.getElementById('spinner'); if (spinner) spinner.style.display = 'none';
    const requestedPreviewPage = new URLSearchParams(window.location.search).get('page');
    const previewPage = requestedPreviewPage === 'checkedin' ? 'checkedin' : requestedPreviewPage === 'parking' ? 'parking' : (requestedPreviewPage === 'summary' ? 'summary' : 'unitsummary');
    const activePreviewNavId = previewPage === 'checkedin' ? 'navCheckedIn' : previewPage === 'parking' ? 'navParking' : (previewPage === 'summary' ? 'navSummary' : 'navUnitSummary');
    document.querySelectorAll('.head-nav .nav-item').forEach((button) => { button.disabled = button.id !== activePreviewNavId; });
    if (previewPage === 'parking') {
      document.body.dataset.dashboardPage = 'parking';
      ['pageSummary','pageCheckedIn','pageUnitSummary','pageUnitArrears','pageUnitAdmin','pageWater'].forEach((id) => { const el = document.getElementById(id); if (el) el.style.display = 'none'; });
      const parkingPage = document.getElementById('pageParking'); if (parkingPage) parkingPage.style.display = '';
      const staticCard = parkingPage?.querySelector('.card.card-tight'); if (staticCard) staticCard.style.display = 'none';
      setSelectedNav(navParking); navParking?.classList.add('active'); navUnitSummary?.classList.remove('active');
      const previewParkingDateLabel = document.getElementById('parkingDateLabel');
      if (previewParkingDateLabel) previewParkingDateLabel.textContent = formatDateOnly(now);
      if (typeof window.__renderParkingWeekCalendar === 'function') window.__renderParkingWeekCalendar(isoDateString(now));
    } else if (previewPage === 'checkedin') {
      showPage('checkedin');
      document.getElementById('counterToday').open = true;
    } else if (previewPage === 'summary') {
      showPage('summary');
      const previewStamp = (value) => new Date(value);
      const previewRows = [
        {id:'preview-1',createdAt:previewStamp('2026-09-19T08:12:00+08:00'),visitorName:'Ahmad Firdaus',visitorPhone:'012-345 6789',entryDetails:'Melawat keluarga',hostUnit:'B2-15-9',hostName:'Pn. Aisyah',hostPhone:'013-222 1188',eta:previewStamp('2026-09-19'),etd:previewStamp('2026-09-21'),vehicleNo:'VAA 2187',vehicleNumbers:['VAA 2187'],category:'Pelawat',stayOver:'Yes',status:'Pending',unitCategory:'Kategori 1',unitArrears:false,unitArrearsAmount:0,parkingQuote:{mainTotalSen:0}},
        {id:'preview-2',createdAt:previewStamp('2026-09-19T08:38:00+08:00'),visitorName:'Mei Ling',visitorPhone:'017-880 4412',hostUnit:'A-4-9',hostName:'Mr. Tan',hostPhone:'016-770 2211',eta:previewStamp('2026-09-19'),etd:previewStamp('2026-09-19'),vehicleNo:'BQN 9072',vehicleNumbers:['BQN 9072'],category:'Pelawat',stayOver:'No',status:'Checked In',unitCategory:'Kategori 2',unitArrears:true,unitArrearsAmount:185.50,parkingQuote:{mainTotalSen:0}},
        {id:'preview-3',createdAt:previewStamp('2026-09-19T09:05:00+08:00'),visitorName:'Ravi Kumar',visitorPhone:'019-334 7721',hostUnit:'B3-3-2',hostName:'En. Hafiz',hostPhone:'011-2988 7712',eta:previewStamp('2026-09-20'),etd:previewStamp('2026-09-22'),vehicleNo:'WXY 5521',vehicleNumbers:['WXY 5521','VCE 8830'],category:'Pelawat',stayOver:'Yes',status:'Pending Payment',unitCategory:'Kategori 3',unitArrears:true,unitArrearsAmount:520,parkingQuote:{mainTotalSen:4500}}
      ];
      responseCache.date = isoDateString(now);
      responseCache.rows = previewRows;
      renderSummaryWithSearch(previewRows);
      listAreaSummary?.querySelectorAll('button[data-action]').forEach((button)=>{button.disabled=true;button.title='Tindakan dimatikan dalam mod pratonton';});
      if (kpiWrap) kpiWrap.innerHTML = '<div class="chip kpi-total"><span class="chip-left"><span class="chip-label">Jumlah dipaparkan</span><span class="chip-meta">Data contoh</span></span><span class="chip-count">3</span></div>';
    } else {
      document.body.classList.add('preview-management');
      showPage('unitsummary');
      if (unitSummaryReadEstimate) unitSummaryReadEstimate.textContent = 'Mod pratonton aktif — tiada rekod Firebase dibaca. Log masuk untuk menggunakan fungsi kiraan dan laporan.';
      const reviewMessage = document.getElementById('parkingReviewMessage');
      const reviewCount = document.getElementById('parkingReviewPendingCount');
      const cooldownMessage = document.getElementById('cooldownMaintenanceMessage');
      if (reviewCount) reviewCount.textContent = '0';
      if (reviewMessage) reviewMessage.textContent = 'Tiada unit menunggu semakan dalam contoh pratonton.';
      if (cooldownMessage) cooldownMessage.textContent = 'Buka bahagian ini hanya untuk penyelenggaraan secara pukal.';
      document.getElementById('pageUnitSummary')?.querySelectorAll('button:not([role="tab"])').forEach((button)=>{button.disabled=true;button.title='Tidak tersedia dalam mod pratonton';});
    }
  }, 0);
}

function applyAdminPageAccess(isAdminClaim){
  dashboardHasAdminClaim = isAdminClaim === true;
  if (navUnitSummary) {
    navUnitSummary.hidden = !dashboardHasAdminClaim;
    navUnitSummary.disabled = !dashboardHasAdminClaim;
    navUnitSummary.setAttribute('aria-hidden', dashboardHasAdminClaim ? 'false' : 'true');
  }
  const page = document.getElementById('pageUnitSummary');
  if (!dashboardHasAdminClaim && page) page.style.display = 'none';
  if (!dashboardHasAdminClaim && document.body.dataset.dashboardPage === 'unitsummary') {
    showPage('summary');
  }
}

function filterRowsBySearch(rows, term){
  try {
    const q = (term || '').trim().toLowerCase();
    if (!q) return rows;
    return (rows || []).filter(r => {
      const plates = [];
      if (r && r.vehicleNo) plates.push(String(r.vehicleNo));
      if (r && Array.isArray(r.vehicleNumbers)) plates.push(...r.vehicleNumbers.map(String));
      else if (r && typeof r.vehicleNumbers === 'string') plates.push(String(r.vehicleNumbers));

      const parts = [
        r?.visitorName,
        r?.hostName,
        r?.hostUnit,
        r?.visitorPhone,
        r?.hostPhone,
        r?.category,
        r?.subCategory,
        r?.status,
        r?.entryDetails,
        plates.join(' '),
        r?.unitCategory,
      ];
      return parts.some(p => p && String(p).toLowerCase().includes(q));
    });
  } catch (e) {
    console.warn('[filterRowsBySearch] fallback (error)', e);
    return rows || [];
  }
}

function sortRowsBySubmitted(rows){
  const toMs = (val) => {
    try {
      if (!val) return Number.MAX_SAFE_INTEGER;
      const d = val.toDate ? val.toDate() : new Date(val);
      const ms = d instanceof Date ? d.getTime() : Number.MAX_SAFE_INTEGER;
      return isNaN(ms) ? Number.MAX_SAFE_INTEGER : ms;
    } catch(e){ return Number.MAX_SAFE_INTEGER; }
  };
  return [...(rows || [])].sort((a,b) => {
    const ca = toMs(a?.createdAt);
    const cb = toMs(b?.createdAt);
    if (ca !== cb) return ca - cb;
    // tie-breaker: ETA
    const ea = toMs(a?.eta);
    const eb = toMs(b?.eta);
    return ea - eb;
  });
}

function filterRowsByCategory(rows, category){
  const selected = String(category || '').trim();
  if (!selected) return rows || [];
  return (rows || []).filter(r => determineCategory(r) === selected);
}

function updateKpiFilterHint(){
  if (!kpiFilterHint) return;
  if (activeCategoryFilter) {
    kpiFilterHint.classList.add('active');
    kpiFilterHint.textContent = `Filter ON: ${activeCategoryFilter}. Klik kotak yang sama untuk OFF.`;
  } else {
    kpiFilterHint.classList.remove('active');
    kpiFilterHint.textContent = 'Klik kotak kategori untuk tapis senarai pendaftaran.';
  }
}

function toggleCategoryFilter(category){
  const selected = String(category || '').trim();
  if (!selected) return;
  activeCategoryFilter = (activeCategoryFilter === selected) ? '' : selected;
  updateKpiFilterHint();
  renderSummaryWithSearch(responseCache.rows || []);
  renderKPIs(responseCache.rows || []);
}

function renderSummaryWithSearch(rows){
  try {
    responseCache.rows = rows || [];
    const term = summarySearch ? summarySearch.value : '';
    const searched = filterRowsBySearch(responseCache.rows, term);
    const filtered = filterRowsByCategory(searched, activeCategoryFilter);
    updateKpiFilterHint();
    renderList(filtered, listAreaSummary, false);
  } catch (e) {
    console.warn('[renderSummaryWithSearch] error; showing unfiltered rows', e);
    updateKpiFilterHint();
    try { renderList(rows || [], listAreaSummary, false); } catch(err){ console.warn('[renderSummaryWithSearch] fallback failed', err); }
  }
}

function startAutoRefresh(intervalMs = 600_000){
  try{
    if (autoRefreshTimer) clearInterval(autoRefreshTimer);
    autoRefreshTimer = setInterval(()=>{
      console.info('[autoRefresh] running loadTodayList');
      loadTodayList();
    }, intervalMs);
    console.info('[autoRefresh] started interval', intervalMs);
    return autoRefreshTimer;
  } catch(e) { console.warn('startAutoRefresh err', e); }
}

/* ---------- Nav selection helpers (visual selected state + keyboard activation) ---------- */
function setSelectedNav(el){
  try{
    document.querySelectorAll('.nav-item').forEach(b=>b.classList.remove('selected'));
    if (el && el.classList) el.classList.add('selected');
  } catch(e) { /* ignore */ }
}

function getActivePageKey(){
  try{
    if (navSummary && navSummary.classList.contains('active')) return 'summary';
    if (navUnitArrears && navUnitArrears.classList.contains('active')) return 'unitarrears';
    if (navCheckedIn && navCheckedIn.classList.contains('active')) return 'checkedin';
    if (navUnitSummary && navUnitSummary.classList.contains('active')) return 'unitsummary';
    if (navParking && navParking.classList.contains('active')) return 'parking';
    if (navUnitAdmin && navUnitAdmin.classList.contains('active')) return 'unitadmin';

  } catch(e){}
  return 'summary';
}

function getParkingDate(){
  // parkingCurrentDate takes precedence (set via setParkingDate)
  if (parkingCurrentDate) return parkingCurrentDate;
  // otherwise fall back to the summary date (so parking defaults to the summary selection)
  if (filterDateSummary && filterDateSummary.value) return filterDateSummary.value;
  return isoDateString(new Date());
}

function getDatePartsForTimezone(date = new Date(), timeZone = ARREARS_SNAPSHOT_TZ){
  try {
    const formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    });
    const parts = formatter.formatToParts(date);
    const pick = (type) => {
      const item = parts.find((p) => p.type === type);
      return item ? item.value : '';
    };
    const year = pick('year');
    const month = pick('month');
    const day = pick('day');
    if (!year || !month || !day) throw new Error('Invalid timezone date parts');
    return {
      year,
      month,
      day,
      dateKey: `${year}-${month}-${day}`,
      monthKey: `${year}-${month}`
    };
  } catch (err) {
    const fallback = date instanceof Date ? date : new Date(date);
    const year = String(fallback.getFullYear());
    const month = String(fallback.getMonth() + 1).padStart(2, '0');
    const day = String(fallback.getDate()).padStart(2, '0');
    return {
      year,
      month,
      day,
      dateKey: `${year}-${month}-${day}`,
      monthKey: `${year}-${month}`
    };
  }
}

function parseTrendMonthInput(value){
  const str = String(value || '').trim();
  const matched = /^(\d{4})-(\d{2})$/.exec(str);
  if (matched) {
    const year = Number(matched[1]);
    const month = Number(matched[2]);
    if (Number.isFinite(year) && Number.isFinite(month) && month >= 1 && month <= 12) {
      return {
        year,
        month,
        monthKey: `${matched[1]}-${matched[2]}`
      };
    }
  }
  const now = getDatePartsForTimezone(new Date(), ARREARS_SNAPSHOT_TZ);
  return {
    year: Number(now.year),
    month: Number(now.month),
    monthKey: now.monthKey
  };
}

function getDaysInMonth(year, month){
  return new Date(year, month, 0).getDate();
}

function isPermissionDeniedError(err){
  const code = String(err && err.code ? err.code : '').toLowerCase();
  const msg = String(err && (err.message || err) ? (err.message || err) : '').toLowerCase();
  return code.includes('permission-denied') || msg.includes('insufficient permissions') || msg.includes('permission denied');
}

function readLocalArrearsSnapshotsStore(){
  try {
    const raw = localStorage.getItem(ARREARS_SNAPSHOT_LOCAL_KEY);
    if (!raw) return Object.create(null);
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return Object.create(null);
    return parsed;
  } catch (err) {
    return Object.create(null);
  }
}

function writeLocalArrearsSnapshotsStore(store){
  try {
    localStorage.setItem(ARREARS_SNAPSHOT_LOCAL_KEY, JSON.stringify(store || {}));
    return true;
  } catch (err) {
    return false;
  }
}

function saveArrearsSnapshotToLocal(payload){
  if (!payload || !payload.dateKey) return false;
  const store = readLocalArrearsSnapshotsStore();
  store[payload.dateKey] = Object.assign({}, store[payload.dateKey] || {}, payload);
  return writeLocalArrearsSnapshotsStore(store);
}

function getLocalArrearsRowsByMonth(monthKey){
  const out = Object.create(null);
  if (!monthKey) return out;
  const store = readLocalArrearsSnapshotsStore();
  Object.keys(store).forEach((dateKey) => {
    const item = store[dateKey] || {};
    if (String(item.monthKey || '') !== String(monthKey)) return;
    const day = Number(item.day || String(dateKey).slice(-2));
    if (!Number.isFinite(day) || day < 1 || day > 31) return;
    const amount = Number(item.totalOutstanding);
    out[day] = {
      day,
      totalOutstanding: Number.isFinite(amount) ? Math.max(0, amount) : 0,
      unitsWithArrears: Number(item.unitsWithArrears || 0),
      totalUnits: Number(item.totalUnits || 0),
      source: item.source || 'manual-local'
    };
  });
  return out;
}

function ensureArrearsTrendMonthValue(){
  if (!arrearsTrendMonth) return parseTrendMonthInput('');
  if (!arrearsTrendMonth.value) {
    arrearsTrendMonth.value = getDatePartsForTimezone(new Date(), ARREARS_SNAPSHOT_TZ).monthKey;
  }
  return parseTrendMonthInput(arrearsTrendMonth.value);
}

// Unit yang tidak termasuk dalam portfolio Senarai Unit & Tunggakan.
// Rekod pendaftaran lama dan dokumen Firestore dikekalkan untuk tujuan audit.
const UNIT_ARREARS_LIST_EXCLUSIONS = new Set(['B3-16-4', 'B2-9-5', 'B3-14-4']);

function computeCurrentOutstandingSummary(){
  const combined = getCombinedUnitsOrdered().filter((unitId) => !UNIT_ARREARS_LIST_EXCLUSIONS.has(String(unitId || '').trim().toUpperCase()));
  const rows = combined.map((unitId) => {
    const u = unitsCache[unitId] || {};
    const amount = (typeof u.arrearsAmount === 'number' && Number.isFinite(u.arrearsAmount)) ? Number(u.arrearsAmount) : null;
    const hasArrears = (u.arrears === true) || (typeof amount === 'number' && amount > 0);
    return {
      unitId,
      category: u.category || '—',
      amount,
      hasArrears
    };
  });

  const arrearsCount = rows.filter((r) => r.hasArrears).length;
  const totalAmount = rows.reduce((sum, r) => sum + ((typeof r.amount === 'number' && r.amount > 0) ? r.amount : 0), 0);
  return {
    rows,
    totalUnits: rows.length,
    arrearsCount,
    totalAmount
  };
}

function renderArrearsTrendChart(){
  if (!arrearsTrendChart) return;
  const monthInfo = ensureArrearsTrendMonthValue();
  const daysInMonth = getDaysInMonth(monthInfo.year, monthInfo.month);
  const rowsByDay = arrearsTrendState.rowsByDay || Object.create(null);

  let maxValue = 0;
  let filledDays = 0;
  let maxDay = null;
  for (let day = 1; day <= daysInMonth; day += 1) {
    const row = rowsByDay[day];
    if (!row || typeof row.totalOutstanding !== 'number') continue;
    filledDays += 1;
    if (row.totalOutstanding > maxValue) {
      maxValue = row.totalOutstanding;
      maxDay = day;
    }
  }

  let html = '<div class="arrears-trend-plot">';
  const monthLabel = String(monthInfo.month).padStart(2, '0');
  for (let day = 1; day <= daysInMonth; day += 1) {
    const row = rowsByDay[day];
    const hasData = !!row && typeof row.totalOutstanding === 'number';
    const totalOutstanding = hasData ? Math.max(0, Number(row.totalOutstanding) || 0) : null;
    const heightPercent = (hasData && maxValue > 0)
      ? Math.max(4, (totalOutstanding / maxValue) * 100)
      : 0;
    const dateLabel = `${String(day).padStart(2, '0')}/${monthLabel}/${monthInfo.year}`;
    const amountLabel = hasData ? `RM ${formatAmount(totalOutstanding)}` : 'Tiada snapshot';
    const title = escapeHtml(`${dateLabel}: ${amountLabel}`);
    html += `<div class="arrears-trend-col ${hasData ? 'has-data' : 'no-data'}" title="${title}"><div class="arrears-trend-bar-shell"><div class="arrears-trend-bar-fill" style="height:${heightPercent.toFixed(2)}%"></div></div><div class="arrears-trend-day">${day}</div></div>`;
  }
  html += '</div>';
  arrearsTrendChart.innerHTML = html;

  if (arrearsTrendMeta) {
    let meta = `${monthInfo.monthKey}: ${filledDays}/${daysInMonth} hari ada snapshot.`;
    if (maxValue > 0 && maxDay !== null) {
      meta += ` Tertinggi RM ${formatAmount(maxValue)} (hari ${maxDay}).`;
    }
    const today = getDatePartsForTimezone(new Date(), ARREARS_SNAPSHOT_TZ);
    if (today.monthKey === monthInfo.monthKey) {
      const todayDay = Number(today.day);
      const todayRow = rowsByDay[todayDay];
      if (todayRow && typeof todayRow.totalOutstanding === 'number') {
        meta += ` Hari ini RM ${formatAmount(todayRow.totalOutstanding)}.`;
      }
    }
    if (arrearsTrendState.metaSuffix) {
      meta += ` ${arrearsTrendState.metaSuffix}`;
    }
    arrearsTrendMeta.textContent = meta;
  }
}

async function loadArrearsTrendMonth(force = false){
  if (!arrearsTrendChart) return;
  const monthInfo = ensureArrearsTrendMonthValue();
  const localRowsByDay = getLocalArrearsRowsByMonth(monthInfo.monthKey);

  if (!window.__FIRESTORE) {
    arrearsTrendState.monthKey = monthInfo.monthKey;
    arrearsTrendState.rowsByDay = localRowsByDay;
    arrearsTrendState.loaded = true;
    arrearsTrendState.loading = false;
    arrearsTrendState.source = 'local';
    arrearsTrendState.metaSuffix = 'Sumber data: simpanan browser ini.';
    renderArrearsTrendChart();
    return;
  }

  if (!force && arrearsTrendState.loaded && arrearsTrendState.monthKey === monthInfo.monthKey) {
    renderArrearsTrendChart();
    return;
  }

  arrearsTrendState.loading = true;
  if (arrearsTrendMeta) arrearsTrendMeta.textContent = `Memuat snapshot bulan ${monthInfo.monthKey}...`;
  try {
    const colRef = collection(window.__FIRESTORE, 'outstandingSnapshots');
    const qRef = query(colRef, where('monthKey', '==', monthInfo.monthKey));
    const snap = await getDocs(qRef);

    const rowsByDay = Object.create(null);
    snap.forEach((d) => {
      const data = d.data() || {};
      const rawDay = (typeof data.day === 'number' && Number.isFinite(data.day))
        ? data.day
        : Number(String(d.id).slice(-2));
      if (!Number.isFinite(rawDay) || rawDay < 1 || rawDay > 31) return;
      const amountRaw = (typeof data.totalOutstanding === 'number') ? data.totalOutstanding : Number(data.totalOutstanding);
      const totalOutstanding = Number.isFinite(amountRaw) ? amountRaw : 0;
      rowsByDay[rawDay] = {
        day: rawDay,
        totalOutstanding,
        unitsWithArrears: Number(data.unitsWithArrears || 0),
        totalUnits: Number(data.totalUnits || 0),
        source: data.source || ''
      };
    });

    const localDays = Object.keys(localRowsByDay);
    localDays.forEach((d) => {
      const dayNum = Number(d);
      if (!rowsByDay[dayNum]) rowsByDay[dayNum] = localRowsByDay[dayNum];
    });

    arrearsTrendState.monthKey = monthInfo.monthKey;
    arrearsTrendState.rowsByDay = rowsByDay;
    arrearsTrendState.loaded = true;
    arrearsTrendState.loading = false;
    arrearsTrendState.source = localDays.length ? 'mixed' : 'remote';
    arrearsTrendState.metaSuffix = localDays.length ? 'Sebahagian data diambil dari simpanan browser.' : '';
    renderArrearsTrendChart();
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      if (!arrearsTrendPermissionNoticeShown) {
        toast('Graf tunggakan menggunakan snapshot browser untuk akaun ini.', true, { duration: 3000 });
        arrearsTrendPermissionNoticeShown = true;
      }
      arrearsTrendState.monthKey = monthInfo.monthKey;
      arrearsTrendState.rowsByDay = localRowsByDay;
      arrearsTrendState.loaded = true;
      arrearsTrendState.loading = false;
      arrearsTrendState.source = 'local';
      arrearsTrendState.metaSuffix = 'Sumber data: simpanan browser ini (akses Firestore ditolak).';
      renderArrearsTrendChart();
      return;
    }

    console.error('loadArrearsTrendMonth err', err);
    arrearsTrendState.monthKey = monthInfo.monthKey;
    arrearsTrendState.rowsByDay = localRowsByDay;
    arrearsTrendState.loaded = true;
    arrearsTrendState.loading = false;
    arrearsTrendState.source = 'local';
    arrearsTrendState.metaSuffix = 'Sumber data: simpanan browser ini.';
    renderArrearsTrendChart();
    if (arrearsTrendMeta) arrearsTrendMeta.textContent = `Gagal baca Firestore untuk bulan ${monthInfo.monthKey}. Paparan guna snapshot browser.`;
  }
}

async function saveTodayOutstandingSnapshot(){
  if (arrearsSnapshotSaveBtn) arrearsSnapshotSaveBtn.disabled = true;
  try {
    // Use cached units when available to avoid unnecessary read spikes on Spark plan.
    await loadAllUnitsToCache();
    const summary = computeCurrentOutstandingSummary();
    const parts = getDatePartsForTimezone(new Date(), ARREARS_SNAPSHOT_TZ);
    const capturedBy = (window.__AUTH && window.__AUTH.currentUser)
      ? (window.__AUTH.currentUser.email || window.__AUTH.currentUser.uid || 'unknown')
      : 'local-user';

    const localPayload = {
      dateKey: parts.dateKey,
      monthKey: parts.monthKey,
      day: Number(parts.day),
      totalOutstanding: Number(summary.totalAmount.toFixed(2)),
      unitsWithArrears: summary.arrearsCount,
      totalUnits: summary.totalUnits,
      source: 'manual-local',
      capturedBy,
      capturedAtMs: Date.now(),
      updatedAtMs: Date.now()
    };

    // Always persist to browser-local storage first so manual mode keeps working even without Firestore permissions.
    saveArrearsSnapshotToLocal(localPayload);

    let savedToFirestore = false;
    if (window.__FIRESTORE && window.__AUTH && window.__AUTH.currentUser) {
      try {
        const remotePayload = {
          dateKey: localPayload.dateKey,
          monthKey: localPayload.monthKey,
          day: localPayload.day,
          totalOutstanding: localPayload.totalOutstanding,
          unitsWithArrears: localPayload.unitsWithArrears,
          totalUnits: localPayload.totalUnits,
          source: 'manual-dashboard',
          capturedBy,
          capturedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        };
        await setDoc(doc(window.__FIRESTORE, 'outstandingSnapshots', parts.dateKey), remotePayload, { merge: true });
        savedToFirestore = true;
      } catch (remoteErr) {
        // Keep local snapshot even when remote sync is not available.
        if (!isPermissionDeniedError(remoteErr)) {
          console.info('saveTodayOutstandingSnapshot: remote sync unavailable, using local snapshot only');
        }
      }
    }

    if (arrearsTrendMonth) arrearsTrendMonth.value = parts.monthKey;
    arrearsTrendState.monthKey = parts.monthKey;
    arrearsTrendState.loaded = true;
    arrearsTrendState.rowsByDay = arrearsTrendState.rowsByDay || Object.create(null);
    arrearsTrendState.rowsByDay[Number(parts.day)] = {
      day: Number(parts.day),
      totalOutstanding: localPayload.totalOutstanding,
      unitsWithArrears: localPayload.unitsWithArrears,
      totalUnits: localPayload.totalUnits,
      source: savedToFirestore ? 'manual-dashboard' : 'manual-local'
    };
    arrearsTrendState.source = savedToFirestore ? 'remote' : 'local';
    arrearsTrendState.metaSuffix = savedToFirestore ? '' : 'Sumber data: simpanan browser ini.';
    renderArrearsTrendChart();
    if (savedToFirestore) {
      toast(`Snapshot ${parts.dateKey} disimpan. Jumlah outstanding: RM ${formatAmount(localPayload.totalOutstanding)}.`, true);
    } else {
      toast(`Snapshot ${parts.dateKey} disimpan di browser ini. Jumlah outstanding: RM ${formatAmount(localPayload.totalOutstanding)}.`, true);
    }
  } catch (err) {
    console.error('saveTodayOutstandingSnapshot err', err);
    toast('Gagal simpan snapshot harian outstanding.', false);
  } finally {
    if (arrearsSnapshotSaveBtn) arrearsSnapshotSaveBtn.disabled = false;
  }
}

// Ensure nav buttons support keyboard activation (Enter / Space) and toggle visual selection
[navSummary, navUnitArrears, navCheckedIn, navUnitSummary, navParking, navUnitAdmin, navWater].forEach(btn => {
  if (!btn) return;
  // toggle selection on click (keeps visual box outline)
  btn.addEventListener('click', (e) => {
    try { setSelectedNav(btn); } catch(err){}
  });
  // allow Enter / Space to activate the button for keyboard users
  btn.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      btn.click();
    }
  });
});


/* ---------- debug ---------- */
console.info('dashboard.js loaded. __AUTH?', !!window.__AUTH, '__FIRESTORE?', !!window.__FIRESTORE);

/* ---------- auth handlers ---------- */
loginBtn.addEventListener('click', async ()=>{
  if (!window.__AUTH) { showLoginMsg(loginMsg, 'Firebase auth belum tersedia — cuba semula sebentar lagi.', false); return; }
  const email = document.getElementById('loginEmail').value.trim();
  const pass = document.getElementById('loginPass').value;
  showLoginMsg(loginMsg, 'Log masuk...');
  try {
    // login
    const cred = await signInWithEmailAndPassword(window.__AUTH, email, pass);
    console.info('Login success:', cred.user && (cred.user.email || cred.user.uid));
    showLoginMsg(loginMsg, 'Berjaya log masuk.');
  } catch (err) {
    console.error('login err detailed', err);
    const code = err && err.code ? err.code : 'unknown_error';
    const msg = err && err.message ? err.message : String(err);
    showLoginMsg(loginMsg, `Gagal log masuk: ${code} — ${msg}`, false);
  }
});

logoutBtn.addEventListener('click', async ()=> {
  logoutBtn.disabled = true;
  try {
    await signOut(window.__AUTH);
    document.getElementById('loginPass').value = '';
    showLoginMsg(loginMsg, 'Anda telah log keluar. Masukkan e-mel akaun yang ingin digunakan.', true);
    loginBox.scrollIntoView({ block: 'center' });
    document.getElementById('loginEmail').focus();
  } catch (err) {
    console.error('logout err', err);
    showLoginMsg(loginMsg, 'Gagal log keluar', false);
    toast('Gagal log keluar. Sila cuba semula.', false);
  } finally {
    logoutBtn.disabled = false;
  }
});

function showVerificationResult(kind, html) {
  if (!verificationResult) return;
  verificationResult.hidden = false;
  verificationResult.className = `verification-result ${kind}`;
  verificationResult.innerHTML = html;
}

async function verifyRegistrationCode(rawCode) {
  const code = normalizeVerificationCode(rawCode);
  if (!isVerificationCode(code)) {
    showVerificationResult('bad', '<strong>Format kod tidak sah.</strong> Gunakan kod penuh seperti BC-30-26W38-XXXXXXXX.');
    return;
  }
  showVerificationResult('warn', 'Menyemak rekod sistem…');
  const snap = await getDocs(query(collection(window.__FIRESTORE, 'responses'), where('verificationCode', '==', code), limit(2)));
  if (snap.empty) {
    showVerificationResult('bad', '<strong>Kod tidak dijumpai.</strong> Jangan benarkan kemasukan berdasarkan mesej WhatsApp ini sahaja.');
    return;
  }
  if (snap.size !== 1) {
    showVerificationResult('bad', '<strong>Kod bertindih.</strong> Hubungi admin sebelum membenarkan kemasukan.');
    return;
  }
  const responseDoc = snap.docs[0];
  const data = responseDoc.data() || {};
  let paymentLabel = 'Tiada caj / belum ditetapkan';
  if (data.status === 'Pending Payment') paymentLabel = 'Menunggu bayaran';
  if (['Approved','Checked In','Checked Out'].includes(data.status) && Number(data?.parkingQuote?.mainTotalSen || 0) > 0) paymentLabel = 'Bayaran diterima';
  if (Number(data?.parkingQuote?.mainTotalSen || 0) > 0) {
    try {
      const chargeSnap = await getDoc(doc(window.__FIRESTORE, 'parkingCharges', responseDoc.id));
      if (chargeSnap.exists()) {
        const charge = chargeSnap.data() || {};
        const paid = Number(charge.paidSen || 0);
        const due = Number(charge.amountSen || 0);
        paymentLabel = paid >= due && due > 0
          ? `Bayaran diterima • RM ${(paid/100).toFixed(2)}`
          : paid > 0
            ? `Bayaran sebahagian • RM ${(paid/100).toFixed(2)} / RM ${(due/100).toFixed(2)}`
            : `Menunggu bayaran • RM ${(paid/100).toFixed(2)} / RM ${(due/100).toFixed(2)}`;
      }
    } catch (error) { console.warn('verification payment read failed', error); }
  }
  const expiry = data.verificationExpiresAt?.toDate ? data.verificationExpiresAt.toDate() : null;
  const cancelled = String(data.status || '').toLowerCase().includes('cancel');
  const expired = expiry && Date.now() >= expiry.getTime();
  const kind = cancelled ? 'bad' : (expired ? 'warn' : 'ok');
  const headline = cancelled ? 'Pendaftaran dibatalkan' : (expired ? 'Kod sah tetapi telah tamat tempoh' : 'Kod sah dan sepadan dengan sistem');
  const registrationStatusLabel = ({'Pending Payment':'Menunggu bayaran','Approved':'Diluluskan','Checked In':'Sudah masuk','Checked Out':'Sudah keluar','Cancelled Before Entry':'Dibatalkan sebelum masuk'})[data.status] || data.status || 'Pending';
  const vehicles = Array.isArray(data.vehicleNumbers) && data.vehicleNumbers.length ? data.vehicleNumbers.join(', ') : (data.vehicleNo || '-');
  showVerificationResult(kind, `<strong>${escapeHtml(headline)}</strong><div class="verification-grid"><div><b>Unit</b><span>${escapeHtml(data.hostUnit || '-')}</span></div><div><b>Kenderaan</b><span>${escapeHtml(vehicles)}</span></div><div><b>Masuk / Keluar</b><span>${escapeHtml(formatDateOnly(data.eta))} – ${escapeHtml(formatDateOnly(data.etd))}</span></div><div><b>Status</b><span>${escapeHtml(registrationStatusLabel)}</span></div><div><b>Bayaran</b><span>${escapeHtml(paymentLabel)}</span></div></div>`);
}

if (verificationForm) verificationForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  try { await verifyRegistrationCode(verificationCodeInput?.value || ''); }
  catch (error) {
    console.error('verify registration code failed', error);
    const denied = String(error?.code || '').includes('permission-denied');
    showVerificationResult('bad', denied ? '<strong>Akses ditolak.</strong> Sila log masuk semula sebagai admin atau pengawal.' : '<strong>Semakan gagal.</strong> Periksa sambungan dan cuba lagi.');
  }
});

/* ---------- auth state change ---------- */
onAuthStateChanged(window.__AUTH, user => {
  console.info('dashboard: onAuthStateChanged ->', user ? (user.email || user.uid) : 'signed out');
  if (user && !DASHBOARD_PREVIEW_MODE) {
    // Fail closed while the token is being checked. A prior admin session must
    // never leave the data-management navigation visible to the next account.
    applyAdminPageAccess(false);
    registrationDates.clear();
    selectedRegistrationDates.clear();
    setAdminLoggedIn(false);
    loginBox.style.display = 'none';
    dashboardArea.style.display = 'block';
    who.textContent = user.email || user.uid;
    logoutBtn.style.display = 'inline-block';

    // Load units cache for all signed-in users so arrears/category display is up-to-date
    try { loadAllUnitsToCache().catch(()=>{}); } catch(e) {}

    // Check for custom claim 'admin' and enable admin controls automatically
    try {
      readAdminClaim(user, false).then(isAdminClaim => {
        applyAdminPageAccess(isAdminClaim);
        if (isAdminClaim) {
          setAdminLoggedIn(true);
          try { const c = document.getElementById('adminControls'); if (c) c.style.display = 'block'; } catch(e){}
          try { const openBtn = document.getElementById('adminOpenLoginBtn'); if (openBtn) openBtn.style.display = 'none'; } catch(e){}
          try { const m = document.getElementById('adminLoginMsg'); if (m) m.textContent = 'Log masuk sebagai admin (claim).'; } catch(e){}
        }
      }).catch(()=>{ applyAdminPageAccess(false); });
    } catch(e) { /* ignore */ }


    const now = new Date();
    todayLabel.textContent = formatDateOnly(now);
    todayTime.textContent = now.toLocaleTimeString();
    // start a live clock that updates every second and keep date in sync if midnight passes
    try {
      if (timeTicker) clearInterval(timeTicker);
      timeTicker = setInterval(()=>{
        const n = new Date();
        todayTime.textContent = n.toLocaleTimeString();
        // if date changes (passed midnight) update label + reload data for new date
        const newDateStr = isoDateString(new Date());

        // determine active page and its currently selected date
        const active = (typeof getActivePageKey === 'function') ? getActivePageKey() : 'summary';
        let curDateStr = isoDateString(new Date());
        if (active === 'summary' && filterDateSummary) curDateStr = filterDateSummary.value || isoDateString(new Date());
        else if (active === 'checkedin' && filterDateCheckedIn) curDateStr = filterDateCheckedIn.value || isoDateString(new Date());
        else if (active === 'parking') curDateStr = getParkingDate();

        if (curDateStr !== newDateStr) {
          todayLabel.textContent = formatDateOnly(new Date());
          // leave the user's chosen date untouched unless they didn't change it manually
          let shouldAuto = false;
          if (active === 'summary' && !filterDateUserChangedSummary && responseCache.date === curDateStr) shouldAuto = true;
          if (active === 'checkedin' && !filterDateUserChangedCheckedIn && responseCache.date === curDateStr) shouldAuto = true;
          if (active === 'parking' && !filterDateUserChangedParking && responseCache.date === curDateStr) shouldAuto = true;
          if (shouldAuto) {
            if (active === 'summary' && filterDateSummary) { filterDateSummary.value = newDateStr; filterDateUserChangedSummary = false; }
            if (active === 'checkedin' && filterDateCheckedIn) { filterDateCheckedIn.value = newDateStr; filterDateUserChangedCheckedIn = false; }
            if (active === 'parking') { parkingCurrentDate = newDateStr; filterDateUserChangedParking = false; }
            loadTodayList();
          }
        }
      }, 1000);
    } catch(e) { console.warn('timeTicker start failed', e); }
    // initialize each per-page filterDate input with today if empty
    const todayKey = isoDateString(now);
    if (filterDateSummary && !filterDateSummary.value) filterDateSummary.value = todayKey;
    if (filterDateCheckedIn && !filterDateCheckedIn.value) filterDateCheckedIn.value = todayKey;
    if (purgeBeforeDate && !purgeBeforeDate.value) purgeBeforeDate.value = todayKey;
    if (!parkingCurrentDate) parkingCurrentDate = todayKey;
    try { ensureArrearsTrendMonthValue(); } catch(e) { /* ignore */ }
    loadTodayList();
    if (ENABLE_AUTO_REFRESH) startAutoRefresh();
  } else if (!DASHBOARD_PREVIEW_MODE) {
    applyAdminPageAccess(false);
    registrationDates.clear();
    selectedRegistrationDates.clear();
    setAdminLoggedIn(false);
    loginBox.style.display = 'block';
    dashboardArea.style.display = 'none';
    logoutBtn.style.display = 'none';
    if (autoRefreshTimer) clearInterval(autoRefreshTimer);
    if (timeTicker) { clearInterval(timeTicker); timeTicker = null; }
    // unsubscribe any active onSnapshot listener to avoid continued reads after sign-out
    try { if (typeof window.__RESPONSES_UNSUB === 'function') { window.__RESPONSES_UNSUB(); window.__RESPONSES_UNSUB = null; window.__RESPONSES_DATE = null; } } catch(e) { /* ignore */ }
    arrearsTrendState.monthKey = '';
    arrearsTrendState.rowsByDay = Object.create(null);
    arrearsTrendState.loaded = false;
    arrearsTrendState.loading = false;
    setAdminClaimIndicator(null);
  }
});

if (refreshAdminClaimBtn) {
  refreshAdminClaimBtn.addEventListener('click', async () => {
    const user = window.__AUTH && window.__AUTH.currentUser;
    if (!user) {
      setAdminClaimIndicator(null);
      toast('Tiada pengguna log masuk untuk semak claim.', false);
      return;
    }
    const isAdminClaim = await readAdminClaim(user, true);
    applyAdminPageAccess(isAdminClaim);
    if (isAdminClaim) toast('Claim admin dikemas kini: Ya', true, { duration: 2500 });
    else toast('Claim admin semasa: Tidak', false, { duration: 2500 });
  });
}

/* ---------- paging & fetch ---------- */
async function loadTodayList(){
  // load data for the currently active page using that page's date filter
  const active = (typeof getActivePageKey === 'function') ? getActivePageKey() : 'summary';
  if (active === 'parking') {
    const dateStr = getParkingDate();
    if (typeof window.loadParkingForDate === 'function') await window.loadParkingForDate(dateStr);
    return;
  }
  // summary / checked-in use the same loadListForDateStr function (snapshot-driven)
  const dateStr = (active === 'checkedin' && filterDateCheckedIn && filterDateCheckedIn.value) ? filterDateCheckedIn.value : ((filterDateSummary && filterDateSummary.value) ? filterDateSummary.value : isoDateString(new Date()));
  await loadListForDateStr(dateStr);
}

/* ---------- Admin: simple shared-password / units editor & CSV import ---------- */
// password is taken from window.__APP_CONFIG?.adminPassword or fallback to 'admin'
function adminPasswordIsCorrect(val){
  try {
    const cfg = window.__APP_CONFIG || {};
    const expected = cfg.adminPassword || 'admin';
    return String(val || '') === String(expected);
  } catch(e) { return false; }
}

function getCombinedUnitsOrdered(){
  const staticList = Array.isArray(window.UNITS_STATIC) ? window.UNITS_STATIC.slice() : [];
  const cacheKeys = Object.keys(unitsCache || {});
  return staticList.concat(cacheKeys.filter(k => !staticList.includes(k))).sort((a, b) => {
    const ia = staticList.indexOf(a);
    const ib = staticList.indexOf(b);
    if (ia >= 0 && ib >= 0) return ia - ib;
    if (ia >= 0) return -1;
    if (ib >= 0) return 1;
    return String(a).localeCompare(String(b));
  });
}

function renderUnitArrearsList(){
  const el = listAreaUnitArrears;
  if (!el) return;

  const summary = computeCurrentOutstandingSummary();
  const allRows = summary.rows;
  const arrearsCount = summary.arrearsCount;
  const totalAmount = summary.totalAmount;
  if (unitArrearsMeta) {
    const permissionNote = unitsLoadPermissionDenied ? ' (paparan mungkin tidak lengkap: semakan kebenaran diperlukan)' : '';
    unitArrearsMeta.textContent = `Jumlah unit: ${allRows.length} | Ada tunggakan: ${arrearsCount} | Jumlah amaun: RM ${formatAmount(totalAmount)}${permissionNote}`;
  }

  let rows = allRows.slice();
  const search = (unitArrearsSearch && unitArrearsSearch.value) ? unitArrearsSearch.value.trim().toLowerCase() : '';
  if (search) {
    rows = rows.filter((r) => {
      const parts = [
        r.unitId,
        r.category,
        r.hasArrears ? 'ada tunggakan' : 'tiada tunggakan',
        (typeof r.amount === 'number') ? String(r.amount) : ''
      ].map(v => String(v || '').toLowerCase());
      return parts.some(v => v.includes(search));
    });
  }

  rows.sort((a, b) => {
    if (a.hasArrears !== b.hasArrears) return a.hasArrears ? -1 : 1;
    const aAmt = (typeof a.amount === 'number') ? a.amount : -1;
    const bAmt = (typeof b.amount === 'number') ? b.amount : -1;
    if (aAmt !== bAmt) return bAmt - aAmt;
    return String(a.unitId).localeCompare(String(b.unitId));
  });

  if (!rows.length) {
    el.innerHTML = '<div class="small muted">Tiada rekod unit untuk dipaparkan.</div>';
    return;
  }

  let html = '<div class="table-wrap"><table class="table"><thead><tr><th style="width:56px">No.</th><th>Unit</th><th style="width:120px">Status</th><th style="width:170px">Amaun Tunggakan</th><th>Kategori Unit</th></tr></thead><tbody>';
  rows.forEach((r, idx) => {
    const status = r.hasArrears
      ? '<span class="small" style="font-weight:700;color:#9f1239;">Ada</span>'
      : '<span class="small" style="font-weight:700;color:#166534;">Tiada</span>';
    const amountText = (typeof r.amount === 'number') ? `RM ${formatAmount(r.amount)}` : '—';
    const rowStyle = r.hasArrears ? ' style="background: rgba(254,226,226,0.35);"' : '';
    html += `<tr${rowStyle}><td>${idx + 1}</td><td>${escapeHtml(r.unitId)}</td><td>${status}</td><td>${escapeHtml(amountText)}</td><td>${escapeHtml(r.category)}</td></tr>`;
  });
  html += '</tbody></table></div>';
  el.innerHTML = html;
}

function renderUnitsList(){
  const el = document.getElementById('unitsListArea');
  if (!el) return;
  const combined = getCombinedUnitsOrdered();
  if (!combined.length) { el.innerHTML = '<div class="small">Tiada unit dalam rekod.</div>'; return; }

  function fmtAmount(v){ if (typeof v !== 'number') return null; return 'RM'+Number(v).toFixed(2); }

  let html = '<table><thead><tr><th style="width:56px">No.</th><th>Unit</th><th style="width:220px">Tunggakan</th><th>Kategori Unit</th><th></th></tr></thead><tbody>';
  combined.forEach((unitId, idx) => {
    const u = unitsCache[unitId] || {};
    const amount = (typeof u.arrearsAmount === 'number') ? u.arrearsAmount : null;
    const arrearsDisplay = (u.arrears === true) ? `Ya${amount !== null ? ' ('+fmtAmount(amount)+')' : ''}` : `Tiada${amount !== null ? ' ('+fmtAmount(amount)+')' : ''}`;
    const category = u.category || '—';
    html += `<tr><td>${idx+1}</td><td>${escapeHtml(unitId)}</td><td>${escapeHtml(arrearsDisplay)}</td><td>${escapeHtml(category)}</td><td><div style="display:flex;gap:6px"><button class="btn-ghost small" data-unit-edit="${escapeHtml(unitId)}">Edit</button><button class="btn-ghost small" data-unit-view="${escapeHtml(unitId)}">View</button></div></td></tr>`;
  });
  html += '</tbody></table>';
  el.innerHTML = html;
  // wire up edit buttons
  el.querySelectorAll('button[data-unit-edit]').forEach(b => {
    b.addEventListener('click', (ev) => {
      const id = b.getAttribute('data-unit-edit');
      const u = unitsCache[id] || {};
      document.getElementById('unitEditArea').style.display = 'block';
      document.getElementById('unitEditId').value = id;
      document.getElementById('unitEditCategory').value = u.category || '';
      document.getElementById('unitEditArrears').value = u.arrears ? 'true' : 'false';
      document.getElementById('unitEditAmount').value = typeof u.arrearsAmount === 'number' ? u.arrearsAmount : '';
    });
  });
  // wire view buttons
  el.querySelectorAll('button[data-unit-view]').forEach(b => {
    b.addEventListener('click', (ev) => {
      const id = b.getAttribute('data-unit-view');
      const rawEl = document.getElementById('unitRawArea');
      if (!rawEl) return;
      const u = unitsCache[id];
      rawEl.style.display = 'block';
      rawEl.innerHTML = `<div style="font-weight:700;margin-bottom:6px">Raw document: ${escapeHtml(id)}</div><pre style="white-space:pre-wrap;word-break:break-word">${escapeHtml(JSON.stringify(u, null, 2) || '—')}</pre>`;
      // scroll into view
      try { rawEl.scrollIntoView({behavior:'smooth', block:'nearest'}); } catch(e){}
    });
  });

  try { renderUnitArrearsList(); } catch (err) { /* ignore */ }
}

// Unit Contacts page: renders a simple searchable list of Unit — Nama Penghuni — Nombor Telefon
function renderUnitContacts(){
  const el = document.getElementById('listAreaUnitContacts');
  if (!el) return;
  const search = (unitContactsSearch && unitContactsSearch.value) ? unitContactsSearch.value.trim().toLowerCase() : '';
  const staticList = Array.isArray(window.UNITS_STATIC) ? window.UNITS_STATIC.slice() : [];
  const keys = new Set([].concat(staticList, Object.keys(unitsCache || {}), (responseCache.rows || []).map(r => r.hostUnit).filter(Boolean)));
  const arr = Array.from(keys).filter(Boolean).sort((a,b) => a.localeCompare(b));
  if (!arr.length) { el.innerHTML = '<div class="small">Tiada unit dalam rekod.</div>'; return; }
  let html = '<table class="table"><thead><tr><th style="width:56px">No.</th><th>Unit</th><th>Nama Penghuni</th><th>Nombor Telefon</th></tr></thead><tbody>';
  let rowNum = 1;
  arr.forEach((unitId) => {
    const u = unitsCache[unitId] || {};
    const contacts = [];
    const seen = new Set();
    const normPhone = (p) => (p || '').replace(/[^0-9+]/g,'');
    const addContact = (n, p) => {
      const name = (n || '').trim();
      const phone = (p || '').trim();
      if (!name && !phone) return;
      const key = `${name.toLowerCase()}|${normPhone(phone)}`;
      if (seen.has(key)) return;
      seen.add(key);
      contacts.push({ name, phone });
    };

    // Prefer contact fields on unit doc if present (support multiple combos)
    addContact(u.ownerName || u.name || u.hostName, u.ownerPhone || u.phone || u.hostPhone);
    addContact(u.contactName, u.contactPhone);
    addContact(u.tenantName, u.tenantPhone);

    // Fallback: aggregate all registration rows for this unit (not just latest)
    if (Array.isArray(responseCache.rows)) {
      responseCache.rows
        .filter(r => String(r.hostUnit || '').trim().toLowerCase() === String(unitId).trim().toLowerCase() && (r.hostName || r.hostPhone))
        .forEach(r => addContact(r.hostName, r.hostPhone));
    }

    // Skip units that do not match search across any contact tokens
    const tokens = [String(unitId).toLowerCase()].concat(contacts.flatMap(c => [c.name, c.phone].filter(Boolean).map(v => String(v).toLowerCase())));
    const matches = !search || tokens.some(t => t.includes(search));
    if (!matches) return;

    const namesHtml = contacts.length ? contacts.map(c => `<div class="small">${escapeHtml(c.name || '-')}</div>`).join('') : '<div class="small muted">-</div>';
    const phonesHtml = contacts.length ? contacts.map(c => {
      if (!c.phone) return '<div class="small">-</div>';
      const href = normalizePhoneForWhatsapp(c.phone);
      return `<div class="small"><a class="tel-link" href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(c.phone)}</a></div>`;
    }).join('') : '<div class="small muted">-</div>';

    html += `<tr><td>${rowNum++}</td><td>${escapeHtml(unitId)}</td><td>${namesHtml}</td><td>${phonesHtml}</td></tr>`;
  });
  html += '</tbody></table>';
  el.innerHTML = html;
}

if (unitContactsSearch) unitContactsSearch.addEventListener('input', ()=>{ renderUnitContacts(); });
if (unitArrearsSearch) unitArrearsSearch.addEventListener('input', ()=>{ renderUnitArrearsList(); });
if (arrearsTrendMonth) arrearsTrendMonth.addEventListener('change', ()=>{ loadArrearsTrendMonth(true); });
if (arrearsTrendLoadBtn) arrearsTrendLoadBtn.addEventListener('click', ()=>{ loadArrearsTrendMonth(true); });
if (arrearsSnapshotSaveBtn) arrearsSnapshotSaveBtn.addEventListener('click', async ()=>{ await saveTodayOutstandingSnapshot(); });

async function adminLogin(password){
  if (!adminPasswordIsCorrect(password)) return false;
  setAdminLoggedIn(true);
  try { const a = document.getElementById('adminLoginWrap'); if (a) a.style.display = 'none'; } catch(e) {}
  try { const modal = document.getElementById('adminLoginModal'); if (modal) { modal.classList.add('hidden'); modal.setAttribute('aria-hidden','true'); } } catch(e) {}
  try { const openBtn = document.getElementById('adminOpenLoginBtn'); if (openBtn) openBtn.style.display = 'none'; } catch(e) {}
  try { const p = document.getElementById('parkingLoginPage'); if (p) p.style.display = 'none'; } catch(e) {}
  try { const c = document.getElementById('adminControls'); if (c) c.style.display = 'block'; } catch(e) {}
  try { const l = document.getElementById('adminLogoutBtn'); if (l) l.style.display = 'inline-block'; } catch(e) {}
  try { const m = document.getElementById('adminLoginMsg'); if (m) m.textContent = 'Log masuk sebagai admin.'; } catch(e) {}
  try { const pm = document.getElementById('parkingAdminMsg'); if (pm) pm.textContent = ''; } catch(e) {}
  // load units into cache
  await loadAllUnitsToCache();
  renderUnitsList();
  try {
    if (typeof getActivePageKey === 'function' && getActivePageKey() === 'water') {
      try { await loadWaterForDate((waterDateEl && waterDateEl.value) ? waterDateEl.value : isoDateString(new Date())); } catch(e) { /* ignore */ }
    }
  } catch(e) { /* ignore */ }
  return true;
}

function adminLogout(){
  setAdminLoggedIn(false);
  try { const a = document.getElementById('adminLoginWrap'); if (a) a.style.display = 'block'; } catch(e) {}
  try { const modal = document.getElementById('adminLoginModal'); if (modal) { modal.classList.add('hidden'); modal.setAttribute('aria-hidden','true'); } } catch(e) {}
  try { const openBtn = document.getElementById('adminOpenLoginBtn'); if (openBtn) openBtn.style.display = 'inline-block'; } catch(e) {}
  try { const p = document.getElementById('parkingLoginPage'); if (p) p.style.display = 'block'; } catch(e) {}
  try { const c = document.getElementById('adminControls'); if (c) c.style.display = 'none'; } catch(e) {}
  try { const l = document.getElementById('adminLogoutBtn'); if (l) l.style.display = 'none'; } catch(e) {}
  try { const m = document.getElementById('adminLoginMsg'); if (m) m.textContent = ''; } catch(e) {}
  try { const pm = document.getElementById('adminModalPassword'); if (pm) pm.value = ''; } catch(e) {}
  try { const pm = document.getElementById('parkingAdminMsg'); if (pm) pm.textContent = ''; } catch(e) {}
  // also sign out firebase auth if present (best-effort)
  try { if (window.__AUTH) signOut(window.__AUTH).catch(()=>{}); } catch(e) {}
}

// CSV parsing (RFC4180-friendly-ish) — returns array of objects using header row
// This parser normalizes header names and maps common localised headers
// -> Unit / unit / unitId  => 'unit'
// -> Amaun / amount / arrearsAmount => 'arrearsAmount'
// It also supports quoted fields containing commas and will trim whitespace.
function parseCSV(text){
  if (!text || !text.trim()) return [];
  // split lines, support both CRLF and LF
  const lines = text.replace(/\r\n/g,'\n').replace(/\r/g,'\n').split('\n').map((text, index) => ({text, number: index + 1})).filter(line => line.text.trim());

  // helper: parse a single CSV line into fields handling quotes
  function parseLine(line){
    const fields = [];
    let cur = '';
    let inQuotes = false;
    for (let i=0;i<line.length;i++){
      const ch = line[i];
      if (ch === '"'){
        // If double-quote inside quoted field, and next char is quote -> escaped quote
        if (inQuotes && line[i+1] === '"') { cur += '"'; i++; continue; }
        inQuotes = !inQuotes; continue;
      }
      if (ch === ',' && !inQuotes){
        fields.push(cur);
        cur = '';
        continue;
      }
      cur += ch;
    }
    fields.push(cur);
    return fields.map(f => f.trim());
  }

  // normalize header token to simplified key
  function normalizeHeader(h){
    if (!h) return '';
    const s = String(h).trim().toLowerCase();
    const compact = s.replace(/\s+/g,'').replace(/[^a-z0-9]/g,'');
    if (['unit','unitid','units','rumah'].includes(compact)) return 'unit';
    if (['amaun','amount','arrearsamount','amt','jumlah'].includes(compact)) return 'arrearsAmount';
    if (['category','kategori','kategoriunit'].includes(compact)) return 'category';
    if (['arrears','tunggakan'].includes(compact)) return 'arrears';
    // fallback to original trimmed header
    return h.trim();
  }

  const headerFields = parseLine(lines[0].text).map(normalizeHeader);
  const rows = [];
  for (let i=1;i<lines.length;i++){
    const parts = parseLine(lines[i].text);
    if (!parts.length) continue;
    // if header wasn't meaningful (eg first row of file was data like {"A-10-1":"981.60"})
    // we attempt to detect two-column simple files where first col looks like a unit id
    let obj = {};
    if (headerFields.length === 0 || headerFields.every(h => !h)){
      // fallback: assume first col = unit, second col = arrearsAmount
      if (parts.length >= 2) obj.unit = parts[0], obj.arrearsAmount = parts[1];
      else continue;
    } else {
      for (let j=0;j<headerFields.length;j++){
        const key = headerFields[j] || (`col${j}`);
        obj[key] = parts[j] || '';
      }
    }

    obj.csvLine = lines[i].number;
    // coerce types: arrearsAmount -> number when possible
    if (obj.arrearsAmount !== undefined && obj.arrearsAmount !== null && obj.arrearsAmount !== ''){
      const raw = String(obj.arrearsAmount).replace(/^RM\s*/i, '').replace(/,/g, '').trim();
      const n = Number(raw);
      obj.invalidAmount = raw === '' || !Number.isFinite(n);
      obj.arrearsAmount = obj.invalidAmount ? null : n;
    } else {
      obj.arrearsAmount = null;
    }

    // compute boolean arrears if not present: true when arrearsAmount > 0
    if (obj.arrears === undefined || obj.arrears === null || String(obj.arrears).trim() === ''){
      obj.arrears = (typeof obj.arrearsAmount === 'number') ? (obj.arrearsAmount > 0) : false;
    } else {
      // coerce explicit truthy values
      obj.arrears = String(obj.arrears).toLowerCase().trim() === 'true';
    }

    // ensure unit id trimming
    if (obj.unit) obj.unit = String(obj.unit).trim();

    rows.push(obj);
  }
  return rows;
}

async function repriceUnitParking(unitId, reportError){
  try {
    const sdk=await import('https://www.gstatic.com/firebasejs/9.23.0/firebase-firestore.js');
    const result=await createClearedUnitStore({db:window.__FIRESTORE,auth:window.__AUTH,sdk}).reprice(unitId);
    if(result.count){toast(`${unitId}: ${result.count} permohonan belum masuk dikira semula.`);window.dispatchEvent(new CustomEvent('dashboard:parking-usage-corrected',{detail:{unit:unitId}}));}
  } catch(error){console.error('Penyelarasan tunggakan:',error);reportError?.('Penyelarasan caj ' + unitId, error);toast(`${unitId}: tunggakan disimpan, tetapi caj belum diselaraskan. ${error.message}`,false,{duration:8000});}
}

function writeUnitAndPublicBalance(batch, unitId, payload) {
  const db = window.__FIRESTORE;
  batch.set(doc(db, 'units', unitId), payload, { merge: true });
  batch.set(doc(db, 'publicUnitArrears', unitId), { arrearsAmount: payload.arrearsAmount });
}

async function saveUnitToFirestore(unitId, data){
  if (!window.__FIRESTORE) throw new Error('firestore unavailable');
  const payload = Object.assign({}, data, { lastUpdatedAt: serverTimestamp(), lastUpdatedBy: who.textContent || 'admin' });
  try {
    const batch = writeBatch(window.__FIRESTORE);
    writeUnitAndPublicBalance(batch, unitId, payload);
    await batch.commit();
  } catch (e) {
    console.error('saveUnitToFirestore error', e);
    const code = e && e.code ? e.code : '';
    if (String(code).toLowerCase().includes('permission-denied') || String(e).toLowerCase().includes('missing or insufficient permissions')) {
      unitsLoadPermissionDenied = true; toast('Gagal simpan unit — kebenaran tidak mencukupi. Log masuk sebagai admin atau semak Firestore rules.', false);
    }
    throw e;
  }
  // update cache
  unitsCache[unitId] = Object.assign({}, unitsCache[unitId] || {}, data, { lastUpdatedAt: new Date() });
  persistUnitsCacheToStorage('manual-save');
  renderSummaryWithSearch(responseCache.rows || []);
  renderUnitsList();
  toast('Unit disimpan');
  if ([1,2,3].includes(unitBalanceCategory(data))) await repriceUnitParking(unitId);
}

async function importUnitsFromArray(rows, reportError){
  if (!window.__FIRESTORE) throw new Error('firestore unavailable');
  const repricingIds = new Set();
  // rows: array of objects with unitId, category, arrears, arrearsAmount
  const BATCH_SIZE = 10;
  const batches = [];
  let currentBatch = writeBatch(window.__FIRESTORE);
  let batchUnits = [];
  let skipped = 0;
  for (const r of rows){
    const id = (r.unitId || r.unit || r.Unit || '').trim();
    if (!id || id.includes('/') || r.invalidAmount) {
      skipped++;
      reportError('Baris ' + r.csvLine, !id ? 'Nombor unit kosong.' : id.includes('/') ? 'Nombor unit tidak sah.' : 'Amaun tunggakan tidak sah untuk ' + id + '.');
      continue;
    }
    const amount = (r.arrearsAmount !== undefined && r.arrearsAmount !== null && r.arrearsAmount !== '') ? Number(r.arrearsAmount) : null;
    const data = { category: (r.category || '').trim(), arrears: String(r.arrears || '').toLowerCase() === 'true', arrearsAmount: amount };
    const previousCategory = unitBalanceCategory(unitsCache[id]);
    const nextCategory = unitBalanceCategory(data);
    if (nextCategory !== previousCategory && [1,2,3].includes(nextCategory)
        && ([1,2,3].includes(previousCategory) || isClearedUnit(data))) repricingIds.add(id);
    writeUnitAndPublicBalance(currentBatch, id, { ...data, lastUpdatedAt: serverTimestamp(), lastUpdatedBy: who.textContent || 'admin' });
    batchUnits.push(id);
    if (batchUnits.length >= BATCH_SIZE) {
      batches.push({batch: currentBatch, units: batchUnits});
      currentBatch = writeBatch(window.__FIRESTORE);
      batchUnits = [];
    }
  }
  if (batchUnits.length) batches.push({batch: currentBatch, units: batchUnits});
  let success = 0;
  const savedUnits = new Set();
  for (const [index, {batch, units}] of batches.entries()) {
    try {
      await batch.commit();
      success++;
      units.forEach(id => savedUnits.add(id));
    } catch (error) {
      console.error('batch commit failed', error);
      reportError('Kumpulan ' + (index + 1) + ' (' + units.join(', ') + ')', error);
      if (handlePermissionDenied(error, 'Import dihentikan kerana akses tulis ditolak.')) {
        const remaining = batches.length - index - 1;
        if (remaining) reportError('Import dihentikan', remaining + ' kumpulan belum dicuba.');
        break;
      }
    }
  }
  // try reload cache — if reads are forbidden, update local cache from imported rows so UI still reflects changes
  const reloadRes = await loadAllUnitsToCache({ force: true });
  if (!reloadRes || reloadRes.source === 'error') {
    reportError('Muat semula senarai', 'Senarai dari pelayan tidak dapat dimuat semula selepas import.');
    console.warn('reload cache failed after import — applying local cache updates');
    rows.forEach(r => {
      const id = (r.unitId || r.unit || r.Unit || '').trim();
      if (!savedUnits.has(id) || r.invalidAmount) return;
      const udata = { category: (r.category || '').trim(), arrears: String(r.arrears || '').toLowerCase() === 'true', arrearsAmount: (r.arrearsAmount !== undefined && r.arrearsAmount !== null && r.arrearsAmount !== '') ? Number(r.arrearsAmount) : null, lastUpdatedAt: new Date() };
      unitsCache[id] = Object.assign({}, unitsCache[id] || {}, udata);
    });
    persistUnitsCacheToStorage('import-fallback');
  }
  renderUnitsList();
  renderSummaryWithSearch(responseCache.rows || []);
  for (const id of repricingIds) if (savedUnits.has(id)) await repriceUnitParking(id, reportError);
  return { batches: batches.length, committed: success, skipped };
}

async function setUnitsImportMeta({ fileName = '', totalRows = 0, source = 'csv' } = {}){
  const ref = doc(window.__FIRESTORE, 'unitMeta', 'import');
  await setDoc(ref, { importedAt: serverTimestamp(), fileName, totalRows, source }, { merge: true });
}

// wire admin UI when dashboard is initialized
document.addEventListener('DOMContentLoaded', ()=>{
  const loginBtnAdmin = document.getElementById('adminLoginBtn');
  const logoutBtnAdmin = document.getElementById('adminLogoutBtn');
  const adminOpenLoginBtn = document.getElementById('adminOpenLoginBtn');
  const adminModal = document.getElementById('adminLoginModal');
  const adminModalLoginBtn = document.getElementById('adminModalLoginBtn');
  const adminModalCancelBtn = document.getElementById('adminModalCancelBtn');
  const adminModalClose = document.getElementById('adminModalClose');
  const adminModalPassword = document.getElementById('adminModalPassword');
  const adminModalMsg = document.getElementById('adminModalMsg');
  const sidebarLoginBtn = document.getElementById('sidebarAdminLoginBtn');
  const sidebarLogoutBtn = document.getElementById('sidebarAdminLogoutBtn');
  const sidebarPwd = document.getElementById('sidebarAdminPassword');
  const sidebarMsg = document.getElementById('sidebarAdminLoginMsg');
  const parkingLoginBtnEl = document.getElementById('parkingAdminLoginBtn');
  const parkingLogoutBtnEl = document.getElementById('parkingAdminLogoutBtn');
  const adminMsg = document.getElementById('adminLoginMsg');
  const passwordEl = document.getElementById('adminPassword');
  const unitSearchEl = document.getElementById('unitSearch');
  const unitAddBtnEl = document.getElementById('unitAddBtn');
  const saveUnitBtn = document.getElementById('saveUnitBtn');
  const cancelUnitBtn = document.getElementById('cancelUnitBtn');
  const csvInput = document.getElementById('csvFileInput');
  const csvPreviewBtn = document.getElementById('csvPreviewBtn');
  const csvImportBtn = document.getElementById('csvImportBtn');
  const csvForceWriteBtn = document.getElementById('csvForceWriteBtn');
  const csvPreviewArea = document.getElementById('csvPreviewArea');
  const migratePreviewBtn = document.getElementById('migratePreviewBtn');
  const migrateApplyBtn = document.getElementById('migrateApplyBtn');
  const migrationPreviewArea = document.getElementById('migrationPreviewArea');
  const csvFileLabel = document.getElementById('csvFileLabel');

  // Load units cache early so arrears/category uses latest data even before admin login
  try { loadAllUnitsToCache().then(()=>{ try { if (getActivePageKey() === 'summary') renderUnitsList(); } catch(e){} }); } catch(e) {}

  // proceed if any admin-login control exists (sidebar, modal, or parking)
  if (!adminOpenLoginBtn && !loginBtnAdmin && !sidebarLoginBtn && !parkingLoginBtnEl) return;

  // restore admin session if present
  if (isAdminLoggedIn()) {
    try { const pLogin = document.getElementById('parkingLoginPage'); if (pLogin) pLogin.style.display = 'none'; } catch(e) {}
    try { const modal = document.getElementById('adminLoginModal'); if (modal) modal.style.display = 'none'; } catch(e) {}
    try { const openBtn = document.getElementById('adminOpenLoginBtn'); if (openBtn) openBtn.style.display = 'none'; } catch(e) {}
    try { const c = document.getElementById('adminControls'); if (c) c.style.display = 'block'; } catch(e) {}
    try { if (sidebarLoginBtn) sidebarLoginBtn.style.display = 'none'; if (sidebarLogoutBtn) sidebarLogoutBtn.style.display = 'inline-block'; } catch(e) {}
    try { if (parkingLogoutBtnEl) parkingLogoutBtnEl.style.display = 'inline-block'; } catch(e) {}
    try { if (document.getElementById('adminLogoutBtn')) document.getElementById('adminLogoutBtn').style.display = 'inline-block'; } catch(e) {}
    loadAllUnitsToCache().then(()=> renderUnitsList());
  }
  // ensure admin-only controls are disabled if not admin
  try { setAdminLoggedIn(isAdminLoggedIn()); } catch(e) {}

  // wire new modal-login open button (in-page) — opens login modal
  if (adminOpenLoginBtn) {
    adminOpenLoginBtn.addEventListener('click', () => {
      try {
        if (adminModal) { adminModal.classList.remove('hidden'); adminModal.setAttribute('aria-hidden','false'); }
        if (adminModalPassword) adminModalPassword.focus();
      } catch(e){}
    });
  }

  // wire admin logout buttons (modal/sidebar/parking) to clear admin session
  if (logoutBtnAdmin) logoutBtnAdmin.addEventListener('click', ()=>{ try { adminLogout(); toast('Anda telah log keluar dari mod pentadbir.'); } catch(e){} });
  if (sidebarLogoutBtn) sidebarLogoutBtn.addEventListener('click', ()=>{ try { adminLogout(); toast('Anda telah log keluar dari mod pentadbir.'); } catch(e){} });
  if (parkingLogoutBtnEl) parkingLogoutBtnEl.addEventListener('click', ()=>{ try { adminLogout(); toast('Anda telah log keluar dari mod pentadbir.'); } catch(e){} });

  // modal login handler
  if (adminModalLoginBtn) {
    adminModalLoginBtn.addEventListener('click', async ()=>{
      const ok = await adminLogin(adminModalPassword?.value || '');
      if (!ok) {
        if (adminModalMsg) adminModalMsg.textContent = 'Password salah.';
      } else {
        if (adminModalMsg) adminModalMsg.textContent = '';
        try { if (adminModal) { adminModal.classList.add('hidden'); adminModal.setAttribute('aria-hidden','true'); } } catch(e){}
        try { if (adminOpenLoginBtn) adminOpenLoginBtn.style.display = 'none'; } catch(e){}
      }
    });
  }

  // show chosen CSV file name (nicer UX) and support clicking label to open file dialog
  if (csvInput && csvFileLabel) {
    csvInput.addEventListener('change', ()=>{
      const f = csvInput.files && csvInput.files[0];
      csvFileLabel.textContent = f ? `${f.name}` : 'Choose File';
    });
    // clicking the label should focus the file input (it exists as <label for=> in HTML)
  }

  if (adminModalCancelBtn) adminModalCancelBtn.addEventListener('click', ()=>{ try{ if (adminModal) { adminModal.classList.add('hidden'); adminModal.setAttribute('aria-hidden','true'); } }catch(e){} });
  if (adminModalClose) adminModalClose.addEventListener('click', ()=>{ try{ if (adminModal) { adminModal.classList.add('hidden'); adminModal.setAttribute('aria-hidden','true'); } }catch(e){} });

  // Parking-specific login button (shown when navParking is clicked)
  const parkingLoginBtn = document.getElementById('parkingAdminLoginBtn');
  const parkingPwd = document.getElementById('parkingAdminPassword');
  const parkingMsg = document.getElementById('parkingAdminMsg');
  const parkingLoginPage = document.getElementById('parkingLoginPage');
  if (parkingLoginBtn) {
    parkingLoginBtn.addEventListener('click', async ()=>{
      const ok = await adminLogin(parkingPwd?.value || '');
      if (!ok) {
        if (parkingMsg) parkingMsg.textContent = 'Kata laluan salah';
      } else {
        if (parkingMsg) parkingMsg.textContent = '';
        // hide the login page and ensure parking view shows admin controls
        if (parkingLoginPage) parkingLoginPage.style.display = 'none';
        document.getElementById('adminControls').style.display = 'block';
      }
    });
  }
  const parkingCancelBtn = document.getElementById('parkingAdminCancelBtn');
  if (parkingCancelBtn) parkingCancelBtn.addEventListener('click', ()=>{ if (parkingLoginPage) parkingLoginPage.style.display = 'none'; });

  // parking/logout button inside adminControls
  if (parkingLogoutBtnEl) parkingLogoutBtnEl.addEventListener('click', ()=>{ adminLogout();
    try { if (sidebarLoginBtn) sidebarLoginBtn.style.display = 'inline-block'; if (sidebarLogoutBtn) sidebarLogoutBtn.style.display = 'none'; } catch(e) {}
  });

  // handle adminOpenLoginBtn presence if available — leave as a fallback to open modal
  if (adminOpenLoginBtn && !adminModalLoginBtn && loginBtnAdmin) {
    // legacy handler: keep old behavior (if modal not present)
    adminOpenLoginBtn.addEventListener('click', async ()=>{
      const ok = await adminLogin(passwordEl?.value || '');
      if (!ok) adminMsg.textContent = 'Password salah.';
      else adminMsg.textContent = '';
    });
  }

  unitAddBtnEl?.addEventListener('click', ()=>{
    const v = (unitSearchEl?.value || '').trim();
    if (!v) { document.getElementById('unitEditArea').style.display = 'block'; document.getElementById('unitEditId').value = ''; return; }
    document.getElementById('unitEditArea').style.display = 'block'; document.getElementById('unitEditId').value = v;
    const u = unitsCache[v] || {};
    document.getElementById('unitEditCategory').value = u.category || '';
    document.getElementById('unitEditArrears').value = u.arrears ? 'true' : 'false';
    document.getElementById('unitEditAmount').value = typeof u.arrearsAmount === 'number' ? u.arrearsAmount : '';
  });

  cancelUnitBtn?.addEventListener('click', ()=>{ document.getElementById('unitEditArea').style.display = 'none'; });

  saveUnitBtn?.addEventListener('click', async ()=>{
    const id = (document.getElementById('unitEditId').value || '').trim();
    if (!id) { alert('Unit ID kosong'); return; }
    const cat = (document.getElementById('unitEditCategory').value || '').trim();
    const arr = document.getElementById('unitEditArrears').value === 'true';
    const amount = document.getElementById('unitEditAmount').value ? Number(document.getElementById('unitEditAmount').value) : null;
    try { await saveUnitToFirestore(id, { category: cat, arrears: arr, arrearsAmount: amount }); document.getElementById('unitEditArea').style.display = 'none'; } catch(e) { console.error(e); toast('Gagal simpan unit', false); }
  });

  csvPreviewBtn?.addEventListener('click', ()=>{
    if (!csvInput || !csvInput.files || !csvInput.files[0]) { csvPreviewArea.style.display = 'block'; csvPreviewArea.textContent = 'Sila pilih fail CSV terlebih dahulu.'; return; }
    const f = csvInput.files[0];
    const reader = new FileReader();
    reader.onload = () => {
      const rows = parseCSV(reader.result || '');
      csvPreviewArea.style.display = 'block'; csvPreviewArea.innerHTML = '<div class="small">Pratonton (10 baris pertama)</div>';
      const preview = rows.slice(0,10).map(r=> JSON.stringify(r)).join('\n');
      const pre = document.createElement('pre'); pre.textContent = preview; csvPreviewArea.appendChild(pre);
      csvPreviewArea._rows = rows;
      csvPreviewArea._fileName = f.name;
    };
    reader.onerror = () => {
      csvPreviewArea._rows = [];
      csvPreviewArea.style.display = 'block';
      csvPreviewArea.textContent = 'Fail CSV tidak dapat dibaca. Pilih fail dan cuba lagi.';
    };
    reader.readAsText(f);
  });

  let csvImportRunning = false;
  async function runCsvImport(force = false) {
    if (csvImportRunning) return;
    const rows = csvPreviewArea?._rows;
    if (!rows?.length) { alert('Sila pratonton fail CSV terlebih dahulu'); return; }
    const fileName = csvPreviewArea._fileName || '';
    csvImportRunning = true;
    try {
      const confirmed = await showConfirm(force ? 'Sahkan tulis CSV (Force)?' : 'Sahkan import CSV?',
        'Ini akan mengemas kini baki unit berdasarkan fail CSV. Teruskan?');
      if (!confirmed) return;

      const log = document.getElementById('unitImportLog');
      const status = document.getElementById('unitImportLogStatus');
      const entries = document.getElementById('unitImportLogEntries');
      const spinner = document.getElementById('spinner');
      let errors = 0;
      const reportError = (stage, error) => {
        const row = document.createElement('li');
        const code = error?.code ? ' [' + error.code + ']' : '';
        row.textContent = stage + code + ' — ' + (error?.message || String(error));
        entries.append(row);
        errors++;
        log.open = true;
      };
      entries.replaceChildren();
      status.textContent = 'Import sedang berjalan…';
      spinner.style.display = 'flex';
      try {
        const importRows = force ? rows.map(row => ({
          ...row,
          category: row.category || row.Kategori || '',
          arrearsAmount: row.arrearsAmount ?? row.Amaun ?? row.amount ?? '',
        })) : rows;
        const result = await importUnitsFromArray(importRows, reportError);
        if (result.batches && result.committed === result.batches && !result.skipped) {
          try {
            await setUnitsImportMeta({fileName, totalRows: importRows.length, source: force ? 'csv-force' : 'csv-import'});
          } catch (error) {
            reportError('Status kemas kini unit', error);
          }
        }
        status.textContent = fileName + ' · ' + result.committed + '/' + result.batches +
          ' kumpulan disimpan · ' + errors + ' ralat';
        toast(status.textContent, errors === 0);
      } catch (error) {
        reportError('Import CSV', error);
        status.textContent = fileName + ' · Import tidak selesai. Semak log untuk butiran.';
        toast('Import tidak selesai. Semak Log Ralat Import CSV.', false);
      } finally {
        spinner.style.display = 'none';
      }
    } finally {
      csvImportRunning = false;
    }
  }
  csvImportBtn?.addEventListener('click', () => runCsvImport());
  csvForceWriteBtn?.addEventListener('click', () => runCsvImport(true));
  // --- Migration: preview & apply ---
  async function findMigrationCandidates(){
    if (!window.__FIRESTORE) throw new Error('firestore unavailable');
    const col = collection(window.__FIRESTORE, 'units');
    const snap = await getDocs(col);
    const rows = [];
    snap.forEach(d => {
      const id = d.id;
      const data = d.data() || {};
      // find possible legacy amount fields
      const keys = Object.keys(data || {});
      const amountKeys = keys.filter(k => /amaun|amount|jumlah|rm|arrearsamount/i.test(k));
      // ignore if already has 'arrearsAmount' and a proper numeric value
      const hasArrearsAmount = (typeof data.arrearsAmount === 'number');
      // choose best candidate value for amount (prefer existing arrearsAmount if numeric)
      let candidateVal = null;
      let usedKey = null;
      if (hasArrearsAmount) { candidateVal = data.arrearsAmount; usedKey = 'arrearsAmount'; }
      else if (amountKeys.length) {
        // prefer keys that exactly match 'amaun' or 'amount' ignoring case, otherwise first match
        const exact = amountKeys.find(k=>/^amaun$/i.test(k) || /^amount$/i.test(k) || /^arrearsamount$/i.test(k) || /^jumlah$/i.test(k));
        usedKey = exact || amountKeys[0];
        const raw = data[usedKey];
        if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
          const n = Number(String(raw).replace(/[^0-9\-\.]/g,''));
          candidateVal = Number.isFinite(n) ? n : null;
        }
      }

      // determine current arrears boolean
      const currentArrears = (data.arrears === true) || (data.arrears === 'true');
      // proposed values
      const proposed = { arrearsAmount: candidateVal, arrears: (typeof candidateVal === 'number') ? (candidateVal > 0) : Boolean(currentArrears) };

      // pick only if there is something to migrate (either candidateVal exists and differs from arrearsAmount OR arrears missing/mismatch)
      const needAmount = (candidateVal !== null) && (data.arrearsAmount !== candidateVal);
      const needArrearsBool = (typeof data.arrears !== 'boolean') || (Boolean(data.arrears) !== Boolean(proposed.arrears));
      if (needAmount || needArrearsBool) {
        rows.push({ id, data, usedKey, proposed });
      }
    });
    return rows;
  }

  migratePreviewBtn?.addEventListener('click', async ()=>{
    try {
      migrationPreviewArea.style.display = 'block';
      migrationPreviewArea.innerHTML = '<div class="small">Mencari dokumen ...</div>';
      let rows = [];
      try { rows = await findMigrationCandidates(); } catch(e) { console.warn('findMigrationCandidates failed, will fallback to CSV if available', e); rows = []; }
      // if no candidates in Firestore, try using the CSV that's currently loaded in the preview (if any)
      if ((!rows || !rows.length) && csvPreviewArea && csvPreviewArea._rows && csvPreviewArea._rows.length) {
        // use CSV rows as migration source
        const csvRows = csvPreviewArea._rows;
        rows = [];
        csvRows.forEach(r => {
          const id = (r.unit || r.unitId || r.Unit || r['Unit'] || r['unitId'] || '').trim();
          if (!id) return;
          // find amount in parsed row fields (parser normalizes 'amaun' -> arrearsAmount)
          let amount = null;
          if (typeof r.arrearsAmount === 'number') amount = r.arrearsAmount;
          else {
            const candidateKey = Object.keys(r).find(k => /amaun|amount|jumlah|rm|arrearsamount/i.test(k));
            if (candidateKey) {
              const raw = r[candidateKey];
              if (raw !== undefined && raw !== null && String(raw).trim() !== '') {
                const n = Number(String(raw).replace(/[^0-9\-\.]/g,''));
                amount = Number.isFinite(n) ? n : null;
              }
            }
          }
          const storeData = unitsCache[id] || {};
          const proposed = { arrearsAmount: amount, arrears: (typeof amount === 'number') ? (amount > 0) : (storeData.arrears === true) };
          // show candidate only if we have something to change or create
          const needAmount = (amount !== null) && (storeData.arrearsAmount !== amount);
          const needArrearsBool = (typeof storeData.arrears !== 'boolean') || (Boolean(storeData.arrears) !== Boolean(proposed.arrears));
          if (needAmount || needArrearsBool) {
            rows.push({ id, data: storeData, usedKey: 'csv', proposed, csvRow: r });
          }
        });
      }
      if (!rows || !rows.length) { migrationPreviewArea.innerHTML = '<div class="small">Tiada dokumen perlukan migrasi.</div>'; return; }
      let html = `<div class="small" style="font-weight:700;margin-bottom:6px">Dijangka dikemaskini ${rows.length} dokumen</div>`;
      html += '<table style="width:100%;border-collapse:collapse"><thead><tr><th>Unit</th><th>Hadapan</th><th>Cadangan</th></tr></thead><tbody>';
      rows.slice(0,200).forEach(r => {
        const oldAmt = r.data.arrearsAmount !== undefined ? r.data.arrearsAmount : (r.usedKey ? r.data[r.usedKey] : '-') ;
        html += `<tr><td style="padding:6px;border-bottom:1px solid var(--input-border)">${escapeHtml(r.id)}</td><td style="padding:6px;border-bottom:1px solid var(--input-border)">amount: ${escapeHtml(String(oldAmt))}<br>arrears:${escapeHtml(String(r.data.arrears||''))}</td><td style="padding:6px;border-bottom:1px solid var(--input-border)">arrearsAmount: ${r.proposed.arrearsAmount === null? '-' : 'RM'+Number(r.proposed.arrearsAmount).toFixed(2)}<br>arrears: ${r.proposed.arrears}</td></tr>`;
      });
      html += '</tbody></table>';
      if (rows.length > 200) html += `<div class="small muted" style="margin-top:6px">Paparan terhad kepada 200 baris — ${rows.length - 200} dokumen lagi</div>`;
      migrationPreviewArea.innerHTML = html;
      migrationPreviewArea._candidates = rows;
    } catch(e) {
      console.error('migratePreview err', e);
      migrationPreviewArea.innerHTML = '<div class="small err">Gagal cari dokumen untuk migrasi.</div>';
    }
  });

  migrateApplyBtn?.addEventListener('click', async ()=>{
    try {
      const rows = migrationPreviewArea && migrationPreviewArea._candidates ? migrationPreviewArea._candidates : null;
      if (!rows || !rows.length) { if (migrationPreviewArea) migrationPreviewArea.innerHTML = '<div class="small">Sila pratonton migrasi terlebih dahulu.</div>'; return; }
      if (!confirm(`Anda pasti mahu jalankan migrasi pada ${rows.length} dokumen? Ini akan mengemaskini medan 'arrearsAmount' dan 'arrears' pada dokumen units/*`)) return;
      document.getElementById('spinner').style.display = 'flex';
      // commit batched updates
      const BATCH_SIZE = 10;
      let batch = writeBatch(window.__FIRESTORE);
      let applied = 0, ops = 0;
      for (let i=0;i<rows.length;i++){
        const r = rows[i];
        const payload = { ...r.proposed, lastUpdatedAt: serverTimestamp(), lastUpdatedBy: who.textContent || 'admin' };
        writeUnitAndPublicBalance(batch, r.id, payload);
        applied++;
        ops++;
        if (ops >= BATCH_SIZE) {
          try {
            await batch.commit();
          } catch(e) {
            console.error('batch commit failed', e);
            if (handlePermissionDenied(e, 'Gagal tulis migrasi: kebenaran tidak mencukupi. Log masuk sebagai admin atau gunakan skrip lokal untuk import.') ) break;
          }
          batch = writeBatch(window.__FIRESTORE); ops = 0;
        }
      }
      if (ops > 0) {
        try {
          await batch.commit();
        } catch(e) {
          console.error('batch commit failed', e);
          if (handlePermissionDenied(e, 'Gagal tulis migrasi: kebenaran tidak mencukupi. Log masuk sebagai admin atau gunakan skrip lokal untuk import.') ) ;
        }
      }
      // reload cache and render; if reload fails due to permissions, update in-memory cache from applied rows
      const reloadRes = await loadAllUnitsToCache({ force: true });
      if (!reloadRes || reloadRes.source === 'error') {
        console.warn('reload cache failed after migration — applying local cache updates');
        rows.forEach(r => {
          try {
            const id = r.id;
            const udata = Object.assign({}, unitsCache[id] || {}, r.proposed || {} , { lastUpdatedAt: new Date() });
            unitsCache[id] = udata;
          } catch(e) {}
        });
        persistUnitsCacheToStorage('migration-fallback');
      }
      renderUnitsList();
      migrationPreviewArea.innerHTML = `<div class="small">Migrasi selesai — ${applied} dokumen dikemaskini.</div>`;
      toast(`Migrasi selesai — ${applied} dokumen dikemaskini`);
    } catch(e) {
      console.error('migrateApply err', e);
      if (!handlePermissionDenied(e, 'Migrasi gagal: kebenaran tidak mencukupi untuk menulis ke `units`. Sila gunakan skrip admin atau set klaim `admin`.')) {
        toast('Migrasi gagal', false);
      }
    } finally { document.getElementById('spinner').style.display = 'none'; }
  });

  // wire sidebar admin quick-login controls (if present)
  if (sidebarLoginBtn) {
    sidebarLoginBtn.addEventListener('click', async () => {
      const ok = await adminLogin(sidebarPwd?.value || '');
      if (!ok) {
        if (sidebarMsg) sidebarMsg.textContent = 'Password salah.';
      } else {
        if (sidebarMsg) sidebarMsg.textContent = '';
        // reflect login state to sidebar controls
        if (sidebarLoginBtn) sidebarLoginBtn.style.display = 'none';
        if (sidebarLogoutBtn) sidebarLogoutBtn.style.display = 'inline-block';
      }
    });
  }
  if (sidebarLogoutBtn) {
    sidebarLogoutBtn.addEventListener('click', () => {
      adminLogout();
      if (sidebarLoginBtn) sidebarLoginBtn.style.display = 'inline-block';
      if (sidebarLogoutBtn) sidebarLogoutBtn.style.display = 'none';
      if (sidebarMsg) sidebarMsg.textContent = '';
      try { if (sidebarPwd) sidebarPwd.value = ''; } catch(e){}
    });
  }
});


if (summarySearch) summarySearch.addEventListener('input', () => {
  renderSummaryWithSearch(responseCache.rows || []);
});
if (purgeOldBtn) purgeOldBtn.addEventListener('click', async ()=> {
  await deleteOldResponsesBeforeDate();
});
const selectedRegistrationDates = new Map();
const registrationDates = new Map();
const registrationDateControls = [];
let registrationDateLoading = false;

for (const input of [filterDateSummary, filterDateCheckedIn].filter(Boolean)) {
  const controls = document.createElement('div');
  controls.className = 'registration-date-actions';
  const show = document.createElement('button');
  const status = document.createElement('span');
  status.className = 'small registration-date-status';
  status.setAttribute('role', 'status');
  show.type = 'button';
  show.className = 'btn';
  show.textContent = 'Papar Tarikh';
  controls.append(show);
  input.after(controls, status);
  registrationDateControls.push({ show, status });
  show.onclick = () => showRegistrationDate(input);
}

async function showRegistrationDate(input) {
  if (registrationDateLoading || !input.value || DASHBOARD_PREVIEW_MODE) return;
  const date = input.value;
  if (input === filterDateSummary) filterDateUserChangedSummary = date !== isoDateString(new Date());
  else filterDateUserChangedCheckedIn = date !== isoDateString(new Date());
  registrationDateLoading = true;
  for (const control of registrationDateControls) {
    control.show.disabled = true;
    control.status.textContent = 'Memuatkan…';
  }
  try {
    await loadListForDateStr(date, { manual: true });
    selectedRegistrationDates.set(input, date);
    for (const control of registrationDateControls) control.status.textContent = 'Dipaparkan ' + date.split('-').reverse().join('/');
  } catch (error) {
    console.error('Gagal memuatkan tarikh', error);
    for (const control of registrationDateControls) control.status.textContent = 'Gagal memuatkan tarikh.';
  } finally {
    registrationDateLoading = false;
    for (const control of registrationDateControls) control.show.disabled = false;
  }
}

// parking search: debounce and re-render using cached data only (no extra reads)
if (parkingSearchInput) {
  parkingSearchInput.addEventListener('input', ()=>{
    if (parkingSearchTimer) clearTimeout(parkingSearchTimer);
    parkingSearchTimer = setTimeout(()=>{
      try { renderParkingWeekCalendar(getParkingDate(), { useCacheOnly: true }); } catch(e){ console.warn('[parkingSearch] render failed', e); }
    }, 250);
  });
}

// parking date is managed by the parking module's week navigator -> no DOM date input change handler
if (navSummary) navSummary.addEventListener('click', ()=> { showPage('summary'); });
if (navUnitArrears) navUnitArrears.addEventListener('click', ()=> { try { setSelectedNav(navUnitArrears); } catch(e){}; showPage('unitarrears'); });
if (navCheckedIn) navCheckedIn.addEventListener('click', ()=> { showPage('checkedin'); });
if (navUnitSummary) navUnitSummary.addEventListener('click', ()=> {
  if (!DASHBOARD_PREVIEW_MODE && !dashboardHasAdminClaim) {
    showPage('summary');
    toast('Pengurusan Data hanya boleh diakses oleh admin.', false);
    return;
  }
  try { setSelectedNav(navUnitSummary); } catch(e){}
  showPage('unitsummary');
});
if (navUnitAdmin) navUnitAdmin.addEventListener('click', ()=> { try { setSelectedNav(navUnitAdmin); } catch(e){}; showPage('unitadmin'); });
if (navWater) navWater.addEventListener('click', ()=> { try { setSelectedNav(navWater); } catch(e){}; showPage('water'); });

if (unitSummaryLoadRangeBtn) {
  unitSummaryLoadRangeBtn.addEventListener('click', async ()=> {
    await loadUnitSummaryByUnit({ mode: 'range' });
  });
}
if (databaseCountBtn) databaseCountBtn.addEventListener('click', countAllResponses);
if (unitSummaryPreviewBtn) unitSummaryPreviewBtn.addEventListener('click', previewUnitReportCount);
if (unitReportCategory) {
  ['Pelawat','Pelawat Khas','Kontraktor','Penghantaran Barang','Pindah Rumah'].forEach((category) => {
    const option = document.createElement('option');
    option.value = category;
    option.textContent = category;
    unitReportCategory.appendChild(option);
  });
}
[unitReportUnit, unitReportCategory, unitReportStatus, unitReportKeyword].forEach((control) => {
  if (!control) return;
  control.addEventListener('input', refreshUnitReportFromFilters);
  control.addEventListener('change', refreshUnitReportFromFilters);
});
if (unitSummaryFromDate && unitSummaryToDate) {
  const today = new Date();
  const firstDay = new Date(today.getFullYear(), today.getMonth(), 1);
  unitSummaryFromDate.value = isoDateString(firstDay);
  unitSummaryToDate.value = isoDateString(today);
}
if (unitSummaryLoadAllBtn) {
  unitSummaryLoadAllBtn.addEventListener('click', async ()=> {
    const ok = await showConfirm('Sahkan muat semua rekod?', 'Ini akan membaca semua dokumen responses untuk bina summary unit. Teruskan?');
    if (!ok) return;
    await loadUnitSummaryByUnit({ mode: 'all' });
  });
}
if (unitSummaryExportSummaryBtn) {
  unitSummaryExportSummaryBtn.addEventListener('click', ()=> {
    exportUnitSummaryCSV();
  });
}
if (unitSummaryExportDetailsBtn) {
  unitSummaryExportDetailsBtn.addEventListener('click', ()=> {
    exportUnitSummaryDetailsCSV();
  });
}
if (unitSummarySearch) {
  unitSummarySearch.addEventListener('input', ()=> {
    renderUnitSummaryTable();
  });
}

if (waterDateEl) {
  waterDateEl.value = isoDateString(new Date());
  waterDateEl.addEventListener('change', ()=> { loadWaterForDate(waterDateEl.value || isoDateString(new Date())); });
}
if (waterSaveBtn) waterSaveBtn.addEventListener('click', async ()=> { await saveWaterReading(); });

if (exportCSVBtn) exportCSVBtn.addEventListener('click', ()=> { exportCSVForToday(); });
if (exportAllCSVBtn) exportAllCSVBtn.addEventListener('click', async ()=> { 
  try {
    const ok = await showConfirm('Sahkan eksport semua rekod ke CSV?', 'Ini akan memuat turun semua dokumen responses. Teruskan?');
    if (!ok) return;
    exportCSVAll();
  } catch(e){ /* ignore */ }
});

/* ---------- core fetch ---------- */
async function loadListForDateStr(yyyymmdd, { manual = false } = {}){
  console.info('[loadListForDateStr] called', yyyymmdd);
  // Preview pages must remain visual-only: never attach Firestore listeners or consume reads.
  if (DASHBOARD_PREVIEW_MODE) return;
  const d = yyyymmdd.split('-');
  if (d.length !== 3) { listAreaSummary.innerHTML = '<div class="small">Tarikh tidak sah</div>'; return; }
  const from = new Date(parseInt(d[0],10), parseInt(d[1],10)-1, parseInt(d[2],10), 0,0,0,0);
  const to = new Date(from); to.setDate(to.getDate()+1);

  // Helper: safely coerce Firestore Timestamp / Date / string to Date (or null)
  const toJsDate = (v) => {
    try {
      let x = v;
      if (!x) return null;
      if (x.toDate) x = x.toDate();
      if (typeof x === 'string') x = new Date(x);
      if (!(x instanceof Date) || isNaN(x.getTime())) return null;
      return x;
    } catch(e){ return null; }
  };

  // Helper: keep rows whose ETA/ETD overlaps the target day, and also include
  // rows created on that day so newly submitted records are visible immediately.
  const filterRowsForDay = (rows) => {
    const startMs = from.getTime();
    const endMs = to.getTime();
    return rows.filter(r => {
      const eta = toJsDate(r.eta);
      const etd = toJsDate(r.etd);
      const created = toJsDate(r.createdAt);
      const createdInDay = !!(created && created.getTime() >= startMs && created.getTime() < endMs);
      // Multi-day stay: include if the interval [eta, etd] overlaps the target day
      if (eta && etd) return (eta.getTime() < endMs && etd.getTime() >= startMs) || createdInDay;
      // Single-day: include if ETA falls on the target day
      if (eta) return (eta.getTime() >= startMs && eta.getTime() < endMs) || createdInDay;
      // Fallback: use createdAt when ETA missing
      if (created) return createdInDay;
      return false;
    });
  };

  if (manual) {
    const useServer = yyyymmdd >= isoDateString(new Date());
    let rows = useServer ? undefined : registrationDates.get(yyyymmdd);
    if (!rows) {
      const col = collection(window.__FIRESTORE, 'responses');
      const start = Timestamp.fromDate(from);
      const end = Timestamp.fromDate(to);
      const snapshots = await Promise.all([
        getDocsFromServer(query(col, where('eta', '>=', start), where('eta', '<', end))),
        getDocsFromServer(query(col, where('createdAt', '>=', start), where('createdAt', '<', end))),
        getDocsFromServer(query(col, where('etd', '>=', start))),
      ]);
      const records = new Map();
      for (const snapshot of snapshots) snapshot.forEach(doc => records.set(doc.id, { ...doc.data(), id: doc.id }));
      rows = sortRowsBySubmitted(filterRowsForDay([...records.values()]));
      registrationDates.set(yyyymmdd, rows);
      if (registrationDates.size > 8) registrationDates.delete(registrationDates.keys().next().value);
    }
    window.__RESPONSES_UNSUB?.();
    window.__RESPONSES_UNSUB = null;
    window.__RESPONSES_DATE = null;
    responseCache.date = yyyymmdd;
    renderKPIs(rows);
    renderSummaryWithSearch(rows.slice());
    renderCheckedInList(rows.filter(row => row.status === 'Checked In'));
    return;
  }

  const spinner = document.getElementById('spinner');
  if (spinner) spinner.style.display = 'flex';
  listAreaSummary.innerHTML = '<div class="small">Memuat...</div>';
  listAreaCheckedIn.innerHTML = '<div class="small">Memuat...</div>';
  // KPIs are computed from cached/snapshot rows (avoid remote count APIs to reduce reads)

  try {
    // If we have cached rows for this date, render them immediately so the UI is responsive.
    // Then continue and fetch fresh data in the background so the UI eventually reconciles.
    if (responseCache.date === yyyymmdd && Array.isArray(responseCache.rows) && responseCache.rows.length) {
      const rows = sortRowsBySubmitted(responseCache.rows);
      responseCache.rows = rows;
      // KPIs: category counters for the selected day
      renderKPIs(rows);

      // render pages from cached rows
      renderSummaryWithSearch(rows);
      renderCheckedInList(rows.filter(r => r.status === 'Checked In'));
      console.info('[loadListForDateStr] used cache for instant render', yyyymmdd, 'rows:', rows.length);
      // continue — we will set up a snapshot listener below (or reuse existing) to get real-time updates
    }

    // try to reuse the cached rows for this date when available
    let rows = [];
    if (responseCache.date === yyyymmdd && Array.isArray(responseCache.rows) && responseCache.rows.length) {
      rows = sortRowsBySubmitted(responseCache.rows);
      responseCache.rows = rows;
    } else {
      // We'll rely on snapshot / local rows for KPI computation to reduce remote count reads on Spark.
      const col = collection(window.__FIRESTORE, 'responses');
      const q = query(col, where('eta', '>=', Timestamp.fromDate(from)), where('eta', '<', Timestamp.fromDate(to)), orderBy('eta','asc'));

      // Use onSnapshot (real-time) for this date range — this reduces repeated full-fetch reads and
      // ensures clients stay in sync with server changes. If we already have a snapshot for this date
      // we'll reuse it; otherwise we install a new listener and let it drive updates.
      try {
        // unsubscribe previous snapshot if it's for another date
        if (typeof window.__RESPONSES_UNSUB === 'function' && window.__RESPONSES_DATE !== yyyymmdd) {
          try { window.__RESPONSES_UNSUB(); } catch(e) { /* ignore */ }
          window.__RESPONSES_UNSUB = null;
          window.__RESPONSES_DATE = null;
        }

        if (!window.__RESPONSES_UNSUB || window.__RESPONSES_DATE !== yyyymmdd) {
          console.info('[loadListForDateStr] attaching onSnapshot for', yyyymmdd);
          window.__RESPONSES_DATE = yyyymmdd;
          window.__RESPONSES_UNSUB = onSnapshot(q, snap => {
            const freshRows = [];
            snap.forEach(d => freshRows.push({ id: d.id, ...d.data() }));

            // Supplemental: include any multi-day stays whose ETD >= from and whose ETA < to
            (async () => {
              try {
                // run supplemental ETD query at most once per date to avoid multiple getDocs for each snapshot event
                if (!responsesEtSupplemented[yyyymmdd]) {
                  responsesEtSupplemented[yyyymmdd] = true;
                  const qEt = query(col, where('etd', '>=', Timestamp.fromDate(from)), orderBy('etd','asc'));
                  const snap2 = await getDocs(qEt);
                  console.info('[loadListForDateStr] etd supplemental fetched', yyyymmdd, (snap2 && snap2.docs) ? snap2.docs.length : (snap2 && snap2.size) ? snap2.size : 0);
                  snap2.forEach(d => {
                    // skip if already present
                    if (freshRows.some(fr => fr.id === d.id)) return;
                    const data = d.data() || {};
                    // ensure ETA exists and started before 'to' (i.e., the stay spans into the requested day)
                    const etaVal = data.eta && data.eta.toDate ? data.eta.toDate() : (data.eta ? new Date(data.eta) : null);
                    if (etaVal && etaVal.getTime() < to.getTime()) {
                      freshRows.push({ id: d.id, ...data });
                    }
                  });
                } else {
                  console.info('[loadListForDateStr] skipping repeated etd supplemental for', yyyymmdd);
                }
              } catch (e) {
                // non-fatal — we already have main eta-based rows
                console.warn('[loadListForDateStr] etd supplemental query failed', e);
              }

              // Strictly filter rows to the requested day to avoid cross-day bleed (e.g., ETA on a different date)
              if (window.__RESPONSES_DATE !== yyyymmdd || registrationDateLoading) return;
              const filtered = filterRowsForDay(freshRows);
              // update cache + UI
              responseCache.date = yyyymmdd;
              const sorted = sortRowsBySubmitted(filtered);
              responseCache.rows = sorted;

              // recompute KPIs and render (category counters)
              renderKPIs(sorted);
              renderSummaryWithSearch(sorted);
              renderCheckedInList(sorted.filter(r => r.status === 'Checked In'));
            })();

            console.info('[onSnapshot] freshRows length', freshRows.length, 'for', yyyymmdd);

          }, err => console.error('[onSnapshot] error', err));
        }
        // let the snapshot handler populate rows — use cached rows for now
      } catch(snapshotErr) {
        console.warn('[loadListForDateStr] snapshot failed, falling back to getDocs', snapshotErr);
        const snap = await getDocs(q);
        snap.forEach(d => rows.push({ id: d.id, ...d.data() }));

        // Supplemental: include any multi-day stays whose ETD >= from and whose ETA < to
        try {
          if (!responsesEtSupplemented[yyyymmdd]) {
            responsesEtSupplemented[yyyymmdd] = true;
            const qEt = query(col, where('etd', '>=', Timestamp.fromDate(from)), orderBy('etd','asc'));
            const snap2 = await getDocs(qEt);
            console.info('[loadListForDateStr] etd supplemental fetched (fallback)', yyyymmdd, (snap2 && snap2.docs) ? snap2.docs.length : (snap2 && snap2.size) ? snap2.size : 0);
            snap2.forEach(d => {
              if (rows.some(r => r.id === d.id)) return;
              const data = d.data() || {};
              const etaVal = data.eta && data.eta.toDate ? data.eta.toDate() : (data.eta ? new Date(data.eta) : null);
              if (etaVal && etaVal.getTime() < to.getTime()) {
                rows.push({ id: d.id, ...data });
              }
            });
          } else {
            console.info('[loadListForDateStr] skipping repeated etd supplemental (fallback) for', yyyymmdd);
          }
        } catch (e) {
          console.warn('[loadListForDateStr] etd supplemental fetch failed', e);
        }
      }
      // cache for reuse
      responseCache.date = yyyymmdd;
      responseCache.rows = rows;

      // compute KPIs from rows (category counters only)
      renderKPIs(rows);
    }

    // store in cache for reuse by other functions (export, parking summary)
    responseCache.date = yyyymmdd;
    responseCache.rows = rows;

    // KPIs already computed earlier in this function (from cache or snapshot fallback)

    // If we don't have rows from the primary eta query, try a safe fallback:
    // some older/migrated documents may not have 'eta' as a Timestamp (or may be missing),
    // but were created on the date the user expects; attempt to include those via createdAt.
    if ((!rows || rows.length === 0)) {
      try {
        console.info('[loadListForDateStr] no results for eta range — attempting fallback query using createdAt');
        const fallbackRows = [];
        const col2 = collection(window.__FIRESTORE, 'responses');
        const q2 = query(col2, where('createdAt', '>=', Timestamp.fromDate(from)), where('createdAt', '<', Timestamp.fromDate(to)), orderBy('createdAt','asc'));
        const snap2 = await getDocs(q2);
        snap2.forEach(d => fallbackRows.push({ id: d.id, ...d.data() }));
        if (fallbackRows.length) {
          // merge fallback rows into rows (avoid duplicates when both present)
          const ids = new Set(rows.map(r => r.id));
          fallbackRows.forEach(fr => { if (!ids.has(fr.id)) rows.push(fr); });
          responseCache.rows = rows;
          console.info('[loadListForDateStr] fallback found rows for createdAt:', fallbackRows.length);
          // Surface a brief UX hint so users know a fallback was used
          try { toast(`Menunjukkan ${fallbackRows.length} rekod yang dijumpai berdasarkan tarikh pembuatan (createdAt).`, true); } catch(e) {}
        }
      } catch (fbErr) {
        console.warn('[loadListForDateStr] fallback createdAt query failed', fbErr);
      }
      // If still nothing, attempt a limited, lenient client-side search for older documents
      if ((!rows || rows.length === 0)) {
        try {
          console.info('[loadListForDateStr] attempting lenient client-side fallback (limited fetch)');
          const looseRows = [];
          // limit the read to a reasonable number to avoid scanning entire collection
          // keep the read bounded — limit to 500 most recent documents to avoid scanning whole collection
          const q3 = query(col2, orderBy('createdAt','desc'), limit(500));
          // Try to get a limited snapshot — use getDocs and slice client-side
          const snap3 = await getDocs(q3);
          snap3.forEach(d => looseRows.push({ id: d.id, ...d.data() }));

          // Helper to get the date-only key (yyyy-mm-dd) from potential timestamp/string
          const toDateKey = (v) => {
            if (!v) return null;
            try {
              if (v && v.toDate) v = v.toDate();
              // if it's a string, parse it
              if (typeof v === 'string') v = new Date(v);
              if (!(v instanceof Date) || isNaN(v.getTime())) return null;
              return `${v.getFullYear()}-${String(v.getMonth()+1).padStart(2,'0')}-${String(v.getDate()).padStart(2,'0')}`;
            } catch(e){ return null; }
          };

          const targetKey = yyyymmdd;
          const matched = looseRows.filter(r => {
            const etaKey = toDateKey(r.eta);
            const createdKey = toDateKey(r.createdAt);
            // if either eta or createdAt match the requested date, include
            return etaKey === targetKey || createdKey === targetKey;
          });
          if (matched.length) {
            // merge without duplicates
            const ids = new Set(rows.map(r => r.id));
            matched.forEach(m => { if (!ids.has(m.id)) rows.push(m); });
            responseCache.rows = rows;
            console.info('[loadListForDateStr] lenient fallback found rows:', matched.length);
            try { toast(`Menunjukkan ${matched.length} rekod (carian longgar) untuk tarikh ini.`, true); } catch(e){}
          }
        } catch (lenErr) {
          console.warn('[loadListForDateStr] lenient fallback failed', lenErr);
        }
      }
    }

    // Final safety: filter rows strictly to the requested day (handles any residual cross-day items)
    const filteredRows = filterRowsForDay(rows);
    responseCache.rows = filteredRows;

    // recompute KPIs from filtered rows
    try { renderKPIs(filteredRows); } catch(e){ console.warn('renderKPIs (filtered) failed', e); }

    // render pages (snapshot listener will keep the UI fresh). Show the current filtered rows we have.
    renderSummaryWithSearch(filteredRows);
    renderCheckedInList(filteredRows.filter(r => r.status === 'Checked In'));
    console.info('[loadListForDateStr] rendered summary + checked-in lists, rows:', filteredRows.length);
  } catch (err) {
    console.error('loadList err', err);
    listAreaSummary.innerHTML = '<div class="small">Gagal muat. Semak konsol.</div>';
    listAreaCheckedIn.innerHTML = '<div class="small">Gagal muat. Semak konsol.</div>';
  } finally {
    if (spinner) spinner.style.display = 'none';
  }
}

/* ---------- KPIs ---------- */
function renderKPIs(rowsInput){
  if (!kpiWrap) return;
  const rows = Array.isArray(rowsInput) ? rowsInput : (Array.isArray(responseCache.rows) ? responseCache.rows : []);
  kpiWrap.innerHTML = '';

  // Keep KPI category colors aligned with the registration-list category pills.
  const categoryChipPalette = {
    'cat-pelawat': { background: '#2563eb', color: '#fff' },
    'cat-kontraktor': { background: '#f59e0b', color: '#000' },
    'cat-pindah': { background: '#ef4444', color: '#fff' },
    'cat-pelawat-khas': { background: '#6d28d9', color: '#fff' },
    'cat-penghantaran': { background: '#10b981', color: '#fff' },
    'cat-dropoff': { background: '#0ea5e9', color: '#fff' },
    'cat-lain': { background: '#6b7280', color: '#fff' }
  };

  const chip = (label, val, cls = '', meta = '', options = {}) => {
    const interactive = !!options.interactive;
    const pressed = !!options.pressed;
    const d = document.createElement('div');
    d.className = `chip ${cls}`.trim();
    d.innerHTML = `<span class="chip-left"><span class="chip-label">${escapeHtml(label)}</span>${meta ? `<span class="chip-meta">${escapeHtml(meta)}</span>` : ''}</span><span class="chip-count">${val}</span>`;
    if (interactive) {
      d.setAttribute('role', 'button');
      d.setAttribute('tabindex', '0');
      d.setAttribute('aria-pressed', pressed ? 'true' : 'false');
    } else {
      d.setAttribute('role','status');
      d.setAttribute('aria-live','polite');
    }
    return d;
  };

  const counts = new Map();
  const units = new Set();
  (rows || []).forEach(r => {
    const unitRaw = r && (r.hostUnit || r.unit || r.unitId || r.unitNo || r.unit_number || '');
    const unitKey = String(unitRaw || '').trim().toUpperCase();
    if (unitKey) units.add(unitKey);

    const raw = determineCategory(r);
    const label = (raw ? String(raw).trim() : '') || 'Lain-lain';
    counts.set(label, (counts.get(label) || 0) + 1);
  });

  const counterOrder = ['Homestay','Pelawat','Kontraktor','Drop-off','Penghantaran Barang','Pindah Rumah','Pelawat Khas'];
  const entries = counterOrder.map(label => [label, counts.get(label) || 0]);

  const totalChip = chip('Jumlah Unit Hari Ini', units.size, units.size ? 'kpi-total' : 'kpi-empty');
  totalChip.classList.add('kpi-main');
  kpiWrap.appendChild(totalChip);
  entries.forEach(([label, value]) => {
    const categoryClass = categoryClassMap[label] || 'cat-lain';
    const isActive = activeCategoryFilter === label;
    const node = chip(label, value, categoryClass, '', { interactive: true, pressed: isActive });
    node.classList.add('kpi-category-filter');
    if (isActive) node.classList.add('filter-active');
    node.addEventListener('click', () => toggleCategoryFilter(label));
    node.addEventListener('keydown', (evt) => {
      if (evt.key === 'Enter' || evt.key === ' ') {
        evt.preventDefault();
        toggleCategoryFilter(label);
      }
    });
    const palette = categoryChipPalette[categoryClass] || categoryChipPalette['cat-lain'];
    node.style.background = palette.background;
    node.style.color = palette.color;
    node.style.borderColor = 'rgba(0,0,0,0.06)';
    kpiWrap.appendChild(node);
  });
}

/* ---------- Category ---------- */
function normalizeVisitorFormCategory(raw){
  const key = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[()\[\],.]/g, '')
    .replace(/\s+/g, ' ');

  if (!key) return '';
  if (key === 'homestay') return 'Homestay';
  if (key === 'pelawat') return 'Pelawat';
  if (key === 'kontraktor' || key === 'contractor' || key === 'contract') return 'Kontraktor';
  if (key === 'penghantaran barang' || key === 'penghantaran' || key === 'delivery') return 'Penghantaran Barang';
  if (key === 'pindah rumah' || key === 'pindah barang' || key === 'pindah') return 'Pindah Rumah';
  if (key === 'pelawat khas' || key === 'vip' || key === 'v i p' || key === 'special') return 'Pelawat Khas';
  if (key === 'drop-off' || key === 'drop off' || key === 'dropoff') return 'Drop-off';
  return '';
}

function determineCategory(r){
  const normalized = normalizeVisitorFormCategory(r && r.category ? r.category : '');
  if (normalized) return normalized;
  return 'Lain-lain';
}

/* ---------- Render summary ---------- */
function expandRowsByVehicleForSummary(rows){
  const toVehicleKey = (raw) => String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '').trim();
  const out = [];
  (rows || []).forEach((r) => {
    const detailsByPlate = new Map();
    if (Array.isArray(r.vehicleRowsDetailed)) {
      r.vehicleRowsDetailed.forEach((item) => {
        const key = toVehicleKey(item && item.plate ? item.plate : '');
        if (!key || detailsByPlate.has(key)) return;
        detailsByPlate.set(key, {
          visitorName: (item && item.visitorName ? String(item.visitorName).trim() : '') || '',
          visitorPhone: (item && item.visitorPhone ? String(item.visitorPhone).trim() : '') || ''
        });
      });
    }

    const fromArray = Array.isArray(r.vehicleNumbers)
      ? r.vehicleNumbers.map(v => String(v || '').trim()).filter(Boolean)
      : [];
    const fromSingle = r.vehicleNo ? [String(r.vehicleNo).trim()] : [];
    const vehicles = Array.from(new Set([...fromArray, ...fromSingle].filter(Boolean)));

    const attachPerVehicleVisitor = (baseRow, plate) => {
      const detail = detailsByPlate.get(toVehicleKey(plate));
      const isPelawatKhas = String(baseRow && baseRow.category ? baseRow.category : '').trim() === 'Pelawat Khas';
      return Object.assign({}, baseRow, {
        _summaryVehicle: plate,
        _summaryVisitorName: isPelawatKhas
          ? ((detail && typeof detail.visitorName === 'string') ? detail.visitorName : '')
          : ((detail && detail.visitorName) ? detail.visitorName : (baseRow.visitorName || '')),
        _summaryVisitorPhone: isPelawatKhas
          ? ((detail && typeof detail.visitorPhone === 'string') ? detail.visitorPhone : '')
          : ((detail && detail.visitorPhone) ? detail.visitorPhone : (baseRow.visitorPhone || ''))
      });
    };

    if (!vehicles.length) {
      out.push(attachPerVehicleVisitor(r, '-'));
      return;
    }

    vehicles.forEach((plate) => {
      out.push(attachPerVehicleVisitor(r, plate));
    });
  });
  return out;
}

function renderList(rows, containerEl, compact=false, highlightIds = new Set()){
  if (!rows || !rows.length) { containerEl.innerHTML = '<div class="small">Tiada rekod</div>'; return; }
  const displayRows = expandRowsByVehicleForSummary(rows);
  if (!displayRows.length) { containerEl.innerHTML = '<div class="small">Tiada rekod</div>'; return; }
  const wrap = document.createElement('div');
  wrap.className = 'table-wrap';
  const table = document.createElement('table');
  table.className = 'table registration-table';
    wrap.classList.add('registration-table-wrap');
    const thead = document.createElement('thead');
    thead.innerHTML = `<tr>
      <th>Dihantar</th>
      <th>Pelawat</th>
      <th>Unit</th>
      <th>Lawatan &amp; Kenderaan</th>
      <th>Kategori &amp; Kewangan</th>
      <th>Status</th>
      <th>Tindakan</th>
    </tr>`;
  table.appendChild(thead);
  const tbody = document.createElement('tbody');

  displayRows.forEach(r => {
    const vehicleDisplay = r._summaryVehicle || '-';
    const visitorNameDisplay = r._summaryVisitorName || r.visitorName || '';
    const visitorPhoneDisplay = r._summaryVisitorPhone || r.visitorPhone || '';

    let hostContactHtml = '';
    if (r.hostName || r.hostPhone) {
      const phone = (r.hostPhone || '').trim();
      if (phone) {
        const normalized = normalizePhoneForWhatsapp(phone);
        hostContactHtml = `<span>${escapeHtml(r.hostName || '')}</span><a class="tel-link reg-owner-phone" href="${normalized}" target="_blank" rel="noopener noreferrer">${escapeHtml(phone)}</a>`;
      } else {
        hostContactHtml = escapeHtml(r.hostName || '');
      }
    }

    const categoryDisplay = determineCategory(r);
    const catClass = categoryClassMap[categoryDisplay] || 'cat-lain';
    let subCategoryDisplay = (r.subCategory || '').trim();
    if (!subCategoryDisplay && categoryDisplay === 'Pelawat') {
      subCategoryDisplay = r.stayOver === 'Yes' ? 'Bermalam' : 'Tidak Bermalam';
    }
    const subCategoryHtml = subCategoryDisplay ? `<span class="subcat-badge" style="background:#e0f2fe;color:#075985;border:1px solid #bfdbfe;font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(9,30,66,0.12);text-align:center;">${escapeHtml(subCategoryDisplay)}</span>` : '';
    // inline style map ensures pill visible even if CSS is stale or not yet applied
    const catStyleMap = {
      'cat-pelawat': 'background:#2563eb;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
      'cat-kontraktor': 'background:#f59e0b;color:#000; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
      'cat-pindah': 'background:#ef4444;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
      'cat-pelawat-khas': 'background:#6d28d9;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
      'cat-penghantaran': 'background:#10b981;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
      'cat-lain': 'background:#6b7280;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;'
    };
    const inlineStyle = catStyleMap[catClass] || 'background:#e5e7eb;color:#0f172a; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;';
    const categoryPillHtml = `<div class="cat-stack"><span class="cat-badge ${catClass}" style="${inlineStyle}">${escapeHtml(categoryDisplay)}</span>${subCategoryHtml}</div>`;
    const statusClass = ['Checked In','Approved'].includes(r.status) ? 'pill-in' : (r.status === 'Checked Out' ? 'pill-out' : 'pill-pending');
    const registrationStatusLabel = r.parkingUnused ? 'Tidak menggunakan parkir' : ({'Pending Payment':'Menunggu bayaran','Approved':'Diluluskan','Checked In':'Sudah masuk','Checked Out':'Sudah keluar','Cancelled Before Entry':'Dibatalkan sebelum masuk'})[r.status] || r.status || 'Pending';

    // Unit category + arrears/payment computation (used by two columns)
    const live = unitsCache[r.hostUnit] || {};
    // A submitted registration keeps the category and charge snapshot that the
    // user accepted. Later arrears imports apply only to new registrations.
    const uc = (r.unitCategory && String(r.unitCategory).trim()) ? String(r.unitCategory).trim() : ((live.category && String(live.category).trim()) ? String(live.category).trim() : '—');
    const arrears = (typeof r.unitArrears === 'boolean') ? r.unitArrears : (live.arrears === true);
    const amount = (typeof r.unitArrearsAmount === 'number') ? r.unitArrearsAmount : ((typeof live.arrearsAmount === 'number') ? live.arrearsAmount : null);
    let badgeLabel = uc;
    let badgeClassExtra = '';
    try {
      if (arrears && amount !== null) {
        const aCat = computeArrearsCategory(amount);
        if (aCat) {
          badgeLabel = `Kategori ${aCat}`;
          badgeClassExtra = ` unit-cat-arrears-${aCat}`;
        }
      }
    } catch (e) { /* ignore */ }
    try {
      if ((!uc || uc === '—') && !arrears) {
        badgeLabel = 'Kategori 1';
        badgeClassExtra = ' unit-cat-kategori-1';
      }
    } catch (e) { /* ignore */ }
    const badge = `<span class="unit-cat-badge${badgeClassExtra}">${escapeHtml(String(badgeLabel))}</span>`;

    let paymentHtml = '';
    let arrearsAmountDisplay = null;
    let paymentAmountDisplay = null;
    try {
      if (arrears && amount !== null) {
        const visitorCat = (r.category || '').trim();
        if (visitorCat === 'Pelawat' || visitorCat === 'Kontraktor') {
          const cat = computeArrearsCategory(amount);
          const quotedTotal = r.parkingUnused ? 0 : r.parkingQuote && Number.isFinite(Number(r.parkingQuote.mainTotalSen)) ? Number(r.parkingQuote.mainTotalSen) / 100 : null;
          const charge = Number.isFinite(quotedTotal) ? {total:quotedTotal} : computeChargeForDates(cat, r.eta, r.etd);
          if (charge && typeof charge.total === 'number') {
            paymentHtml = `<div class="payment-block"><div class="line-strong">Jumlah pembayaran :</div><div class="line-strong">RM ${formatAmount(charge.total)}</div></div>`;
            paymentAmountDisplay = charge.total;
          }
        } else {
          paymentHtml = `<div class="small muted" style="margin-top:4px">—</div>`;
        }
        arrearsAmountDisplay = amount;
      }
    } catch(e) { /* ignore */ }
    const unitCategoryHtml = `${badge}${paymentHtml}`;

    const quotedMainSen = r.parkingUnused ? 0 : r.parkingQuote && Number.isFinite(Number(r.parkingQuote.mainTotalSen))
      ? Number(r.parkingQuote.mainTotalSen)
      : null;
    if (!arrears && arrearsAmountDisplay === null) arrearsAmountDisplay = 0;
    if (paymentAmountDisplay === null && Number.isFinite(quotedMainSen)) paymentAmountDisplay = quotedMainSen / 100;
    const hasParkingCharge = Number.isFinite(quotedMainSen) && quotedMainSen > 0;
    let paymentStatusLabel = '—';
    let paymentStatusClass = 'payment-status-none';
    if(r.category==='Homestay'){paymentStatusLabel=hasParkingCharge?(r.status==='Pending Payment'?'Menunggu bayaran':'Bayaran diterima'):'Tiada caj';paymentStatusClass=hasParkingCharge?(r.status==='Pending Payment'?'payment-status-pending':'payment-status-paid'):'payment-status-free';}
    else if(isParkingExempt(r)){paymentStatusLabel=hasParkingCharge?'Semak pengecualian':'Tidak dikenakan caj';paymentStatusClass=hasParkingCharge?'payment-status-review':'payment-status-free';}
    else if(r.parkingReviewReason==='vehicle_type_exempt'){paymentStatusLabel='Menunggu kiraan';paymentStatusClass='payment-status-review';}
    else if (r.parkingReviewRequired === true) {
      paymentStatusLabel = Number.isFinite(quotedMainSen) ? 'Anggaran caj semasa' : (r.parkingReviewReason==='automatic_ledger_pending'?'Menunggu kiraan':'Perlu semakan');
      paymentStatusClass = 'payment-status-review';
    } else if (r.status === 'Pending Payment') {
      paymentStatusLabel = 'Menunggu bayaran';
      paymentStatusClass = 'payment-status-pending';
    } else if (['Approved','Checked In','Checked Out'].includes(r.status) && hasParkingCharge) {
      paymentStatusLabel = 'Bayaran diterima';
      paymentStatusClass = 'payment-status-paid';
    } else if (Number.isFinite(quotedMainSen) && quotedMainSen === 0) {
      paymentStatusLabel = 'Tiada caj';
      paymentStatusClass = 'payment-status-free';
    }

    const tr = document.createElement('tr');
    if (highlightIds && highlightIds.has(r.id)) tr.classList.add('conflict');
    const visitorPhoneHtml = visitorPhoneDisplay ? (()=>{ const waHref=normalizePhoneForWhatsapp(visitorPhoneDisplay); return `<a class="tel-link" href="${waHref}" target="_blank" rel="noopener noreferrer">${escapeHtml(visitorPhoneDisplay)}</a>`; })() : '—';
    arrearsAmountDisplay = currentUnitArrears(live,r);
    const arrearsValueHtml = arrearsAmountDisplay === null ? '—' : (arrearsAmountDisplay > 0 ? `<strong>RM ${formatAmount(arrearsAmountDisplay)}</strong>` : '<strong>Tiada</strong>');
    const chargeValueHtml = paymentAmountDisplay === null ? '—' : `<strong>RM ${formatAmount(paymentAmountDisplay)}</strong>`;
    const arrearsFinanceClass = arrearsAmountDisplay === null ? 'finance-unknown' : (arrearsAmountDisplay > 0 ? 'finance-due' : 'finance-clear');
    const chargeFinanceClass = paymentAmountDisplay === null ? 'finance-unknown' : (paymentAmountDisplay > 0 ? 'finance-due' : 'finance-clear');
    tr.innerHTML = `
      <td class="timestamp-cell"><div class="ts-date">${formatDateOnly(r.createdAt)}</div><div class="ts-time">${formatTime(r.createdAt)}</div></td>
      <td><div class="reg-primary">${escapeHtml(visitorNameDisplay || '—')}</div><div class="reg-secondary">${visitorPhoneHtml}</div>${r.entryDetails ? `<div class="reg-entry-details">${escapeHtml(r.entryDetails)}</div>` : ''}</td>
      <td><span class="reg-unit">${escapeHtml(r.hostUnit || '—')}</span><div class="reg-secondary">${hostContactHtml || 'Maklumat penghuni tidak direkod'}</div></td>
      <td><div class="reg-visit-grid"><span class="label">Masuk</span><span class="value in">${formatDateOnly(r.eta)}</span><span class="label">Keluar</span><span class="value out">${formatDateOnly(r.etd)}</span><span class="label">Kenderaan</span><span class="value vehicle">${escapeHtml(vehicleDisplay)}</span></div>${r.category==='Homestay'?`<div class="reg-secondary">${(r.vehicleRowsDetailed||[]).filter(v=>String(v.plate||'').replace(/\s/g,'').toUpperCase()===String(vehicleDisplay).replace(/\s/g,'').toUpperCase()).map(v=>`${escapeHtml(v.plate||'')} → ${v.parkingType==='visitor'?'Parkir pelawat · RM5/hari':'Petak '+escapeHtml(v.parkingLot||'—')}`).join('<br>')||'Tiada kenderaan'}</div>`:''}</td>
      <td><div class="reg-category-layout">${categoryPillHtml}<div class="reg-finance-grid"><div class="reg-finance-item ${arrearsFinanceClass}"><span class="label">Tunggakan</span><span class="value">${arrearsValueHtml}</span></div><div class="reg-finance-item ${chargeFinanceClass}"><span class="label">Caj parkir</span><span class="value">${chargeValueHtml}</span></div></div></div></td>
      <td><div class="reg-status-stack"><span class="status-pill ${statusClass}">${escapeHtml(registrationStatusLabel)}</span><span class="payment-status-pill ${paymentStatusClass}">${escapeHtml(paymentStatusLabel)}</span>${badge}</div></td>
      <td><div class="actions registration-actions">
        ${dashboardHasAdminClaim && !DASHBOARD_PREVIEW_MODE && r.category==='Pelawat' && String(r.stayOver).toLowerCase()==='yes' && ['Pending','Pending Payment','Approved'].includes(r.status) && !r.parkingUnused && !isParkingExempt(r) ? `<button class="btn btn-ghost" data-action="unused" data-id="${escapeHtml(r.id)}">Tidak menggunakan parkir</button>` : ''}
        <button class="btn btn-ghost" data-action="payment" data-id="${r.id}" title="Semak atau rekod bayaran">💳 Bayaran</button>
        <button class="btn btn-ghost" data-action="edit" data-id="${r.id}" title="Edit tarikh atau status">✏️ Edit</button>
        <button class="btn" data-action="in" data-id="${r.id}" ${['Pending Payment','Cancelled Before Entry','Checked Out'].includes(r.status)?'disabled':''}>✓ Masuk</button>
        <button class="btn btn-ghost" data-action="out" data-id="${r.id}" ${r.status!=='Checked In'?'disabled':''}>↗ Keluar</button>
      </div></td>
    `;
    tbody.appendChild(tr);
  });

  table.appendChild(tbody);
  wrap.appendChild(table);
  containerEl.innerHTML = '';
  containerEl.appendChild(wrap);

  containerEl.querySelectorAll('button[data-action]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      const action = btn.getAttribute('data-action');
      if (action === 'payment') {
        window.dispatchEvent(new CustomEvent('dashboard:open-payment', { detail: { registrationId: id } }));
        return;
      }
      if (action === 'unused') { window.dispatchEvent(new CustomEvent('dashboard:open-payment', {detail:{registrationId:id,mode:'unused'}})); return; }
      if (action === 'edit') { openEditModalFor(id); return; }
      await doStatusUpdate(id, action === 'in' ? 'Checked In' : 'Checked Out');
    });
  });

  // No generic 'Isi Butiran' handlers here (checked-in edit removed)
}

/* ---------- Checked-In list (grouped by category) ---------- */
function renderCheckedInList(rows){
  const containerEl = listAreaCheckedIn;
  if (!rows || rows.length === 0) { containerEl.innerHTML = '<div class="small">Tiada rekod</div>'; return; }
  const displayRows = expandRowsByVehicleForSummary(rows);
  if (!displayRows.length) { containerEl.innerHTML = '<div class="small">Tiada rekod</div>'; return; }

  // group rows by category
  const groups = {};
  displayRows.forEach(r => {
    const c = determineCategory(r);
    groups[c] = groups[c] || [];
    groups[c].push(r);
  });

  // preferred order of categories
  const order = VISITOR_FORM_CATEGORIES;
  const keys = Object.keys(groups).sort((a,b) => {
    const ia = order.indexOf(a); const ib = order.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1; if (ib === -1) return -1; return ia - ib;
  });

  // build grouped card
  const wrap = document.createElement('div');
  wrap.className = 'card card-tight';
  keys.forEach(k => {
    const list = groups[k];
    const catClass = categoryClassMap[k] || 'cat-lain';
    const groupEl = document.createElement('div');
    groupEl.className = `parking-summary-group ${catClass}`;

    // header (coloured by category via catClass)
    const header = document.createElement('div');
    header.className = 'parking-summary-header';

    // create accessible toggle id for tbody
    const tidyKey = String(k).toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/(^-|-$)/g,'') || 'group';
    const tbodyId = `group-${tidyKey}-${Math.random().toString(36).slice(2,6)}`;

    header.innerHTML = `
      <div style="font-weight:700; display:flex; align-items:center; gap:12px">
        <button aria-controls="${tbodyId}" aria-expanded="true" class="group-toggle" title="Togol kumpulan ${escapeHtml(k)}">▾</button>
        <span class="group-title ${catClass}">${escapeHtml(k)}</span>
        <span class="small muted" style="margin-left:8px">(${list.length})</span>
      </div>`;
    groupEl.appendChild(header);

    const table = document.createElement('table');
    table.className = 'table';
    table.innerHTML = `<thead><tr>
      <th>Kategori</th>
      <th>Unit / Tuan Rumah</th>
      <th>Tarikh masuk</th>
      <th>Tarikh keluar</th>
      <th>Kenderaan</th>
      <th>Status</th>
      <th>Aksi</th>
    </tr></thead>`;
    const tbody = document.createElement('tbody');
    tbody.id = tbodyId;

    list.forEach(r => {
      const vehicleDisplay = r._summaryVehicle || '-';
      let subCategoryDisplay = (r.subCategory || '').trim();
      if (!subCategoryDisplay && k === 'Pelawat') {
        subCategoryDisplay = r.stayOver === 'Yes' ? 'Bermalam' : 'Tidak Bermalam';
      }
      const subCategoryHtml = subCategoryDisplay ? `<span class="subcat-badge" style="background:#e0f2fe;color:#075985;border:1px solid #bfdbfe;font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(9,30,66,0.12);text-align:center;">${escapeHtml(subCategoryDisplay)}</span>` : '';
      const catStyleMap = {
        'cat-pelawat': 'background:#2563eb;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
        'cat-kontraktor': 'background:#f59e0b;color:#000; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
        'cat-pindah': 'background:#ef4444;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
        'cat-pelawat-khas': 'background:#6d28d9;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
        'cat-penghantaran': 'background:#10b981;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;',
        'cat-lain': 'background:#6b7280;color:#fff; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;'
      };
      const inlineStyle = catStyleMap[catClass] || 'background:#e5e7eb;color:#0f172a; border:1px solid rgba(0,0,0,0.06);font-size:10px;padding:6px 8px;border-radius:8px;min-height:28px;min-width:96px;max-width:110px;display:inline-flex;align-items:center;justify-content:center;line-height:1.2;box-shadow:0 1px 3px rgba(15,23,42,0.12);text-align:center;';
      const catPillHtml = `<div class="cat-stack"><span class="cat-badge ${catClass}" style="${inlineStyle}">${escapeHtml(k)}</span>${subCategoryHtml}</div>`;
      const tr = document.createElement('tr');
      tr.innerHTML = `
        <td>${catPillHtml}</td>
        <td>${escapeHtml(r.hostUnit || '')}${r.hostName ? '<div class="small">'+escapeHtml(r.hostName)+'</div>' : ''}</td>
        <td>${formatDateOnly(r.eta)}</td>
        <td>${formatDateOnly(r.etd)}</td>
        <td>${escapeHtml(vehicleDisplay)}</td>
        <td><span class="status-pill ${r.status === 'Checked In' ? 'pill-in' : (r.status === 'Checked Out' ? 'pill-out' : 'pill-pending')}">${escapeHtml(r.status || 'Pending')}</span></td>
        <td>
          <div class="actions">
            <button class="btn btn-ghost" data-action="edit" data-id="${r.id}" title="Edit tarikh / status">✏️ Edit</button>
            <button class="btn" data-action="in" data-id="${r.id}">Check In</button>
            <button class="btn btn-ghost" data-action="out" data-id="${r.id}">Check Out</button>
          </div>
        </td>
      `;
      tbody.appendChild(tr);
    });

      // attach toggle handler to header button
      setTimeout(()=>{
        const btn = header.querySelector('.group-toggle');
        if (!btn) return;
        btn.addEventListener('click', ()=>{
          const expanded = btn.getAttribute('aria-expanded') === 'true';
          btn.setAttribute('aria-expanded', String(!expanded));
          if (!expanded) {
            // expand
            tbody.style.display = '';
            groupEl.classList.remove('collapsed');
            btn.textContent = '▾';
          } else {
            // collapse
            tbody.style.display = 'none';
            groupEl.classList.add('collapsed');
            btn.textContent = '▸';
          }
        });
      }, 0);

    table.appendChild(tbody);
    groupEl.appendChild(table);
    wrap.appendChild(groupEl);
  });

  containerEl.innerHTML = '';
  containerEl.appendChild(wrap);

  // attach button handlers
  containerEl.querySelectorAll('button[data-action]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-id');
      const action = btn.getAttribute('data-action');
      await doStatusUpdate(id, action === 'in' ? 'Checked In' : 'Checked Out');
    });
  });
}

/* ---------- Checked-In list ---------- */

/* ---------- status update & audit ---------- */
async function doStatusUpdate(docId, newStatus){
  // Optimistic update: update in-memory cache and UI immediately so the user perceives instant response.
  // Then perform the Firestore writes in the background and reconcile (reload) when the writes complete.
  const ref = doc(window.__FIRESTORE, 'responses', docId);
  let originalRow = null;
  try {
    // If we have cached rows, patch the cached entry and re-render immediately
    if (responseCache.date && Array.isArray(responseCache.rows)) {
      const idx = responseCache.rows.findIndex(r => r.id === docId);
      if (idx !== -1) {
        originalRow = Object.assign({}, responseCache.rows[idx]);
        responseCache.rows[idx] = Object.assign({}, responseCache.rows[idx], { status: newStatus, updatedAt: new Date() });
        // KPIs: update category counters quickly using the cache
        const rows = responseCache.rows;
        // re-render immediately
        renderKPIs(rows);
        renderSummaryWithSearch(rows);
        renderCheckedInList(rows.filter(r => r.status === 'Checked In'));
      }
    }

    // perform write (don't block UI) — we'll still await the write so we can report failures,
    // but we will not block with a full reload; instead run a background reconciliation afterward.
    let snap = null;
    try {
      snap = await getDoc(ref);
      if (!snap.exists()) {
        await setDoc(ref, { status: newStatus, updatedAt: serverTimestamp() }, { merge: true });
      } else {
        await updateDoc(ref, { status: newStatus, updatedAt: serverTimestamp() });
      }
    } catch (writeErr) {
      // on write error revert the optimistic change
      console.error('[status] write failed', writeErr);
      toast('Gagal kemaskini status ke server. Cuba lagi', false);
      if (originalRow && responseCache.date && Array.isArray(responseCache.rows)) {
        const i2 = responseCache.rows.findIndex(r => r.id === docId);
        if (i2 !== -1) { responseCache.rows[i2] = originalRow; renderSummaryWithSearch(responseCache.rows); renderCheckedInList(responseCache.rows.filter(r => r.status === 'Checked In')); }
      }
      return;
    }

    // audit write: do not block UI — write audit in background
    (async () => {
      try {
        const auditCol = collection(window.__FIRESTORE, 'audit');
        await addDoc(auditCol, {
          ts: serverTimestamp(),
          userId: window.__AUTH.currentUser ? window.__AUTH.currentUser.uid : 'unknown',
          rowId: docId,
          field: 'status',
          old: snap && snap.exists() ? JSON.stringify(snap.data()) : '',
          new: newStatus,
          actionId: String(Date.now()),
          notes: 'Status change from dashboard'
        });
      } catch (auditErr) {
        console.error('[status] audit write failed', auditErr);
      }
    })();

    toast('Status dikemaskini');

    // rely on onSnapshot listeners (installed for the current date) to reconcile server-side changes
    // (avoids an extra full fetch/read after every status change)

  } catch (err) {
    console.error('[status] doStatusUpdate err', err);
    toast('Gagal kemaskini status. Semak konsol untuk butiran penuh.', false);
    // revert optimistic update if we previously set it
    if (originalRow && responseCache.date && Array.isArray(responseCache.rows)) {
      const i2 = responseCache.rows.findIndex(r => r.id === docId);
      if (i2 !== -1) { responseCache.rows[i2] = originalRow; renderSummaryWithSearch(responseCache.rows); renderCheckedInList(responseCache.rows.filter(r => r.status === 'Checked In')); }
    }
  }
}

/* overlap detection removed per user request */

/* ---------- CSV export ---------- */
async function exportCSVForToday(){
  // Export uses the summary's selected date
  const dateStr = (filterDateSummary && filterDateSummary.value) ? filterDateSummary.value : isoDateString(new Date());
  const d = dateStr.split('-');
  const from = new Date(parseInt(d[0],10), parseInt(d[1],10)-1, parseInt(d[2],10), 0,0,0,0);
  const to = new Date(from); to.setDate(to.getDate()+1);

  try {
    const col = collection(window.__FIRESTORE, 'responses');
    const q = query(col, where('eta', '>=', Timestamp.fromDate(from)), where('eta', '<', Timestamp.fromDate(to)), orderBy('eta','asc'));
    const snap = await getDocs(q);
    const rows = [];
    snap.forEach(d => rows.push({ id: d.id, ...d.data() }));

    if (!rows.length) { toast('Tiada rekod untuk eksport'); return; }

    const header = ['id','hostUnit','hostName','hostPhone','visitorName','visitorPhone','category','eta','etd','vehicleNo','vehicleNumbers','status'];
    const csv = [header.join(',')];
    rows.forEach(r => {
      const line = [
        r.id || '',
        (r.hostUnit||'').replace(/,/g,''),
        (r.hostName||'').replace(/,/g,''),
        (r.hostPhone||'').replace(/,/g,''),
        (r.visitorName||'').replace(/,/g,''),
        (r.visitorPhone||'').replace(/,/g,''),
        (r.category||'').replace(/,/g,''),
        (r.eta && r.eta.toDate) ? r.eta.toDate().toISOString() : '',
        (r.etd && r.etd.toDate) ? r.etd.toDate().toISOString() : '',
        (r.vehicleNo||'').replace(/,/g,''),
        (Array.isArray(r.vehicleNumbers) ? r.vehicleNumbers.join(';') : '').replace(/,/g,''),
        (r.status||'')
      ];
      csv.push(line.map(v => `"${String(v||'').replace(/"/g,'""')}"`).join(','));
    });
    const blob = new Blob([csv.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `visitors_${dateStr}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  } catch (err) {
    console.error('export csv err', err);
    toast('Gagal eksport CSV. Semak konsol.');
  }
}

/* Export all responses (no date filter) and include repeated-submission counts (dupGroupSize)
   This exports every document in `responses` collection and keeps duplicate docs as-is.
*/
async function exportCSVAll(){
  try {
    if (!window.__FIRESTORE) { toast('Firestore belum tersedia', false); return; }
    const col = collection(window.__FIRESTORE, 'responses');
    const snap = await getDocs(col);
    const rows = [];
    snap.forEach(d => rows.push({ id: d.id, ...d.data() }));

    if (!rows.length) { toast('Tiada rekod untuk eksport'); return; }

    // Build fingerprint groups (same logic as UI duplicate detection)
    const fingerprintGroups = {};
    function mkNameKey(name) { if (!name) return ''; return String(name).trim().toLowerCase().replace(/\s+/g,'_').slice(0,64); }
    function normalizePhoneLocal(p) { return (p || '').replace(/[^0-9+]/g,''); }
    function getDateKeyFromEta(eta) {
      if (!eta) return 'null';
      const d = eta && eta.toDate ? eta.toDate() : (typeof eta === 'string' ? new Date(eta) : new Date(eta));
      if (!d || isNaN(d.getTime())) return 'null';
      const yy = d.getFullYear(); const mm = String(d.getMonth()+1).padStart(2,'0'); const dd = String(d.getDate()).padStart(2,'0');
      return `${yy}-${mm}-${dd}`;
    }

    rows.forEach(r => {
      try {
        const fpDate = getDateKeyFromEta(r.eta);
        const hostUnit = (r.hostUnit || '').replace(/\s+/g,'') || 'null';
        const phone = normalizePhoneLocal(r.visitorPhone || '');
        const nameK = mkNameKey(r.visitorName || '');
        const idKey = phone || nameK || 'noid';
        const fp = `${fpDate}|${hostUnit}|${idKey}`;
        fingerprintGroups[fp] = fingerprintGroups[fp] || [];
        fingerprintGroups[fp].push(r.id);
      } catch(e) { /* ignore individual err */ }
    });

    const idDupCounts = {};
    Object.keys(fingerprintGroups).forEach(fp => { const arr = fingerprintGroups[fp] || []; arr.forEach(id => idDupCounts[id] = arr.length); });

    const header = ['id','hostUnit','hostName','hostPhone','visitorName','visitorPhone','category','eta','etd','vehicleNo','vehicleNumbers','status','dupGroupSize','createdAt','updatedAt'];
    const csv = [header.join(',')];
    rows.forEach(r => {
      const created = (r.createdAt && r.createdAt.toDate) ? r.createdAt.toDate().toISOString() : (r.createdAt ? new Date(r.createdAt).toISOString() : '');
      const updated = (r.updatedAt && r.updatedAt.toDate) ? r.updatedAt.toDate().toISOString() : (r.updatedAt ? new Date(r.updatedAt).toISOString() : '');
      const line = [
        r.id || '',
        (r.hostUnit||'').replace(/,/g,''),
        (r.hostName||'').replace(/,/g,''),
        (r.hostPhone||'').replace(/,/g,''),
        (r.visitorName||'').replace(/,/g,''),
        (r.visitorPhone||'').replace(/,/g,''),
        (r.category||'').replace(/,/g,''),
        (r.eta && r.eta.toDate) ? r.eta.toDate().toISOString() : (r.eta ? new Date(r.eta).toISOString() : ''),
        (r.etd && r.etd.toDate) ? r.etd.toDate().toISOString() : (r.etd ? new Date(r.etd).toISOString() : ''),
        (r.vehicleNo||'').replace(/,/g,''),
        (Array.isArray(r.vehicleNumbers) ? r.vehicleNumbers.join(';') : (r.vehicleNumbers||'')).replace(/,/g,''),
        (r.status||'').replace(/,/g,''),
        String(idDupCounts[r.id] || 0),
        created,
        updated
      ];
      csv.push(line.map(v => `"${String(v||'').replace(/"/g,'""')}"`).join(','));
    });

    const blob = new Blob([csv.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `responses_all_${isoDateString(new Date())}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

  } catch (err) {
    console.error('export csv all err', err);
    toast('Gagal eksport CSV. Semak konsol.', false);
  }
}

function toJsDateSafe(val){
  try {
    if (!val) return null;
    const d = val.toDate ? val.toDate() : new Date(val);
    if (!(d instanceof Date) || isNaN(d.getTime())) return null;
    return d;
  } catch(e) {
    return null;
  }
}

function toIsoSafe(val){
  const d = toJsDateSafe(val);
  return d ? d.toISOString() : '';
}

function quoteCsv(val){
  return `"${String(val == null ? '' : val).replace(/"/g,'""')}"`;
}

function collectVehiclesFromResponse(r){
  const out = [];
  const seen = new Set();
  const add = (raw) => {
    const v = String(raw || '').trim();
    if (!v) return;
    const key = v.toUpperCase().replace(/\s+/g, '');
    if (seen.has(key)) return;
    seen.add(key);
    out.push(v);
  };

  if (r && r.vehicleNo) add(r.vehicleNo);
  if (r && Array.isArray(r.vehicleNumbers)) r.vehicleNumbers.forEach(add);
  else if (r && typeof r.vehicleNumbers === 'string') add(r.vehicleNumbers);
  if (r && Array.isArray(r.vehicleRowsDetailed)) {
    r.vehicleRowsDetailed.forEach((item) => {
      if (!item || typeof item !== 'object') return;
      if (item.plate) add(item.plate);
    });
  }

  return out;
}

function triggerCsvDownload(filename, csvLines){
  const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function buildUnitReportRangeQuery(){
  if (!unitSummaryFromDate?.value || !unitSummaryToDate?.value) throw new Error('Sila pilih tarikh mula dan tarikh akhir dahulu.');
  const from = new Date(`${unitSummaryFromDate.value}T00:00:00`);
  const toEnd = new Date(`${unitSummaryToDate.value}T00:00:00`);
  if (isNaN(from.getTime()) || isNaN(toEnd.getTime()) || toEnd.getTime() < from.getTime()) throw new Error('Julat tarikh tidak sah.');
  const toExclusive = new Date(toEnd);
  toExclusive.setDate(toExclusive.getDate() + 1);
  return query(
    collection(window.__FIRESTORE, 'responses'),
    where('eta', '>=', Timestamp.fromDate(from)),
    where('eta', '<', Timestamp.fromDate(toExclusive)),
    orderBy('eta', 'asc')
  );
}

async function countAllResponses(){
  if (!window.__FIRESTORE) return toast('Firestore belum tersedia.', false);
  if (databaseCountBtn) databaseCountBtn.disabled = true;
  if (databaseCountMeta) databaseCountMeta.textContent = 'Sedang mengira...';
  try {
    const snapshot = await getCountFromServer(collection(window.__FIRESTORE, 'responses'));
    const count = snapshot.data().count || 0;
    if (databaseCountValue) databaseCountValue.textContent = Number(count).toLocaleString('ms-MY');
    if (databaseCountMeta) databaseCountMeta.textContent = `Disemak ${new Date().toLocaleString('ms-MY')} • anggaran kiraan: ${Math.max(1, Math.ceil(count / 1000))} read`;
  } catch (err) {
    console.error('countAllResponses err', err);
    if (databaseCountMeta) databaseCountMeta.textContent = 'Kiraan gagal. Pastikan anda masih log masuk.';
    toast('Gagal menyemak jumlah rekod.', false);
  } finally {
    if (databaseCountBtn) databaseCountBtn.disabled = false;
  }
}

async function previewUnitReportCount({ quiet = false } = {}){
  if (!window.__FIRESTORE) { toast('Firestore belum tersedia.', false); return null; }
  try {
    const queryRef = buildUnitReportRangeQuery();
    if (unitSummaryReadEstimate) unitSummaryReadEstimate.textContent = 'Sedang mengira rekod dalam julat...';
    const snapshot = await getCountFromServer(queryRef);
    const count = snapshot.data().count || 0;
    const countReads = Math.max(1, Math.ceil(count / 1000));
    const warning = count > REPORT_SAFE_READ_LIMIT
      ? ` Melebihi had keselamatan ${REPORT_SAFE_READ_LIMIT.toLocaleString('ms-MY')}; kecilkan julat tarikh.`
      : ' Dalam had laporan; baki kuota harian Firebase belum disemak.';
    if (unitSummaryReadEstimate) unitSummaryReadEstimate.textContent = `${count.toLocaleString('ms-MY')} rekod dalam julat • kiraan ≈ ${countReads} read • muat data ≈ ${count.toLocaleString('ms-MY')} reads.${warning}`;
    if (!quiet) toast(`Julat mengandungi ${count.toLocaleString('ms-MY')} rekod.`, count <= REPORT_SAFE_READ_LIMIT);
    return count;
  } catch (err) {
    const message = err && err.message ? err.message : 'Gagal menyemak jumlah julat.';
    if (unitSummaryReadEstimate) unitSummaryReadEstimate.textContent = message;
    if (!quiet) toast(message, false);
    return null;
  }
}

function getReportFilteredRows(){
  const unit = String(unitReportUnit?.value || '').trim().toLowerCase();
  const category = String(unitReportCategory?.value || '').trim().toLowerCase();
  const status = String(unitReportStatus?.value || '').trim().toLowerCase();
  const keyword = String(unitReportKeyword?.value || '').trim().toLowerCase();
  return (unitSummaryState.rows || []).filter((row) => {
    if (unit && !String(row.hostUnit || '').toLowerCase().includes(unit)) return false;
    if (category && String(row.category || '').trim().toLowerCase() !== category) return false;
    if (status && String(row.status || 'Pending').trim().toLowerCase() !== status) return false;
    if (keyword) {
      const haystack = [row.visitorName, row.visitorPhone, row.hostName, row.hostPhone, ...collectVehiclesFromResponse(row)].join(' ').toLowerCase();
      if (!haystack.includes(keyword)) return false;
    }
    return true;
  });
}

function refreshUnitReportFromFilters(){
  if (!unitSummaryState.generatedAt) return;
  const filteredRows = getReportFilteredRows();
  unitSummaryState.summaries = buildUnitSummary(filteredRows);
  if (!unitSummaryState.summaries.some((item) => item.unit.toLowerCase() === String(unitSummaryState.selectedUnit || '').toLowerCase())) {
    unitSummaryState.selectedUnit = unitSummaryState.summaries[0]?.unit || '';
  }
  renderUnitSummaryMeta();
  renderUnitSummaryTable();
  renderUnitSummaryDetail(unitSummaryState.selectedUnit);
}

function buildUnitSummary(rows){
  const map = Object.create(null);
  (rows || []).forEach((r) => {
    const unit = String(r.hostUnit || '').trim().toUpperCase();
    if (!unit) return;

    if (!map[unit]) {
      map[unit] = {
        unit,
        totalApplications: 0,
        firstEta: null,
        lastEta: null,
        lastEtd: null,
        vehicleSet: new Set()
      };
    }

    const bucket = map[unit];
    const eta = toJsDateSafe(r.eta);
    const etd = toJsDateSafe(r.etd);

    bucket.totalApplications += 1;
    if (eta && (!bucket.firstEta || eta.getTime() < bucket.firstEta.getTime())) bucket.firstEta = eta;
    if (eta && (!bucket.lastEta || eta.getTime() > bucket.lastEta.getTime())) bucket.lastEta = eta;
    if (etd && (!bucket.lastEtd || etd.getTime() > bucket.lastEtd.getTime())) bucket.lastEtd = etd;

    collectVehiclesFromResponse(r).forEach((plate) => {
      bucket.vehicleSet.add(plate);
    });
  });

  return Object.values(map)
    .map((item) => {
      const vehicles = Array.from(item.vehicleSet.values()).sort((a,b) => a.localeCompare(b));
      return {
        unit: item.unit,
        totalApplications: item.totalApplications,
        firstEta: item.firstEta,
        lastEta: item.lastEta,
        lastEtd: item.lastEtd,
        uniqueVehicles: vehicles
      };
    })
    .sort((a, b) => {
      if (b.totalApplications !== a.totalApplications) return b.totalApplications - a.totalApplications;
      return a.unit.localeCompare(b.unit);
    });
}

function getFilteredUnitSummaries(){
  const search = (unitSummarySearch && unitSummarySearch.value) ? unitSummarySearch.value.trim().toLowerCase() : '';
  if (!search) return unitSummaryState.summaries.slice();
  return unitSummaryState.summaries.filter((item) => String(item.unit || '').toLowerCase().includes(search));
}

function renderUnitSummaryMeta(){
  if (!unitSummaryMeta) return;
  if (!unitSummaryState.generatedAt) {
    unitSummaryMeta.textContent = 'Belum ada data. Pilih julat tarikh atau muat semua rekod untuk jana summary.';
    return;
  }

  const genTime = unitSummaryState.generatedAt.toLocaleString();
  const filteredCount = getReportFilteredRows().length;
  unitSummaryMeta.textContent = `${unitSummaryState.mode} • ${unitSummaryState.rows.length} rekod dibaca • ${filteredCount} rekod sepadan • ${unitSummaryState.summaries.length} unit • Dijana: ${genTime}`;
}

function renderUnitSummaryDetail(unitId){
  if (!unitSummaryDetailArea) return;
  const unit = String(unitId || '').trim();
  if (!unit) {
    unitSummaryDetailArea.innerHTML = '<div class="small muted">Pilih unit dari jadual summary untuk lihat butiran.</div>';
    return;
  }

  const rows = getReportFilteredRows()
    .filter((r) => String(r.hostUnit || '').trim().toLowerCase() === unit.toLowerCase())
    .sort((a, b) => {
      const ta = toJsDateSafe(a.eta)?.getTime() || Number.MAX_SAFE_INTEGER;
      const tb = toJsDateSafe(b.eta)?.getTime() || Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      const ca = toJsDateSafe(a.createdAt)?.getTime() || Number.MAX_SAFE_INTEGER;
      const cb = toJsDateSafe(b.createdAt)?.getTime() || Number.MAX_SAFE_INTEGER;
      return ca - cb;
    });

  if (!rows.length) {
    unitSummaryDetailArea.innerHTML = `<div class="small muted">Tiada butiran untuk unit ${escapeHtml(unit)}.</div>`;
    return;
  }

  let html = `<div class="small" style="margin-bottom:8px">Unit <strong>${escapeHtml(unit)}</strong> • ${rows.length} rekod</div>`;
  html += '<div class="table-wrap"><table class="table"><thead><tr><th>No.</th><th>Pelawat</th><th>Telefon</th><th>ETA</th><th>ETD</th><th>Kenderaan</th><th>Kategori</th><th>Status</th><th>Tarikh Isi</th></tr></thead><tbody>';
  rows.forEach((r, idx) => {
    const vehicles = collectVehiclesFromResponse(r);
    html += `<tr><td>${idx+1}</td><td>${escapeHtml(String(r.visitorName || '-'))}</td><td>${escapeHtml(String(r.visitorPhone || '-'))}</td><td>${escapeHtml(formatDateOnly(r.eta))}</td><td>${escapeHtml(formatDateOnly(r.etd))}</td><td>${escapeHtml(vehicles.length ? vehicles.join(', ') : '-')}</td><td>${escapeHtml(String(r.category || '-'))}</td><td>${escapeHtml(String(r.status || 'Pending'))}</td><td>${escapeHtml(formatDateTime(r.createdAt))}</td></tr>`;
  });
  html += '</tbody></table></div>';
  unitSummaryDetailArea.innerHTML = html;
}

function renderUnitSummaryTable(){
  if (!listAreaUnitSummary) return;
  if (!unitSummaryState.generatedAt) {
    listAreaUnitSummary.innerHTML = '<div class="small muted">Belum ada data untuk dipaparkan.</div>';
    return;
  }

  const summaries = getFilteredUnitSummaries();
  if (!summaries.length) {
    listAreaUnitSummary.innerHTML = '<div class="small muted">Tiada unit sepadan dengan carian semasa.</div>';
    return;
  }

  let html = '<div class="table-wrap"><table class="table"><thead><tr><th>No.</th><th>Unit</th><th>Kekerapan Permohonan</th><th>ETA Pertama</th><th>ETA Terakhir</th><th>ETD Terakhir</th><th>Kenderaan Unik</th><th>Aksi</th></tr></thead><tbody>';
  summaries.forEach((item, idx) => {
    const isSelected = unitSummaryState.selectedUnit && item.unit.toLowerCase() === unitSummaryState.selectedUnit.toLowerCase();
    const selectedStyle = isSelected ? ' style="background:rgba(16,185,129,0.08);"' : '';
    html += `<tr${selectedStyle}><td>${idx+1}</td><td>${escapeHtml(item.unit)}</td><td>${item.totalApplications}</td><td>${escapeHtml(formatDateOnly(item.firstEta))}</td><td>${escapeHtml(formatDateOnly(item.lastEta))}</td><td>${escapeHtml(formatDateOnly(item.lastEtd))}</td><td>${item.uniqueVehicles.length}</td><td><button type="button" class="btn-ghost small" data-unit-summary-view="${escapeHtml(item.unit)}">Lihat Butiran</button></td></tr>`;
  });
  html += '</tbody></table></div>';
  listAreaUnitSummary.innerHTML = html;

  listAreaUnitSummary.querySelectorAll('button[data-unit-summary-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const unit = btn.getAttribute('data-unit-summary-view') || '';
      unitSummaryState.selectedUnit = unit;
      renderUnitSummaryTable();
      renderUnitSummaryDetail(unit);
    });
  });
}

async function loadUnitSummaryByUnit({ mode = 'all' } = {}){
  if (unitSummaryState.loading) return;
  if (!window.__FIRESTORE) {
    toast('Firestore belum tersedia', false);
    return;
  }

  let queryRef = null;
  let modeLabel = '';
  if (mode === 'range') {
    try { queryRef = buildUnitReportRangeQuery(); }
    catch (err) { toast(err.message || 'Julat tarikh tidak sah.', false); return; }
    const estimatedCount = await previewUnitReportCount({ quiet: true });
    if (estimatedCount == null) return;
    if (estimatedCount > REPORT_SAFE_READ_LIMIT) {
      toast(`Operasi dihentikan: ${estimatedCount.toLocaleString('ms-MY')} rekod melebihi had keselamatan. Kecilkan julat tarikh.`, false, { duration: 6000 });
      return;
    }
    modeLabel = `Julat ETA ${unitSummaryFromDate.value} hingga ${unitSummaryToDate.value}`;
  } else {
    queryRef = query(collection(window.__FIRESTORE, 'responses'), orderBy('eta', 'asc'));
    modeLabel = 'Semua data (sejak mula)';
  }

  unitSummaryState.loading = true;
  const spinner = document.getElementById('spinner');
  if (spinner) spinner.style.display = 'flex';
  if (listAreaUnitSummary) listAreaUnitSummary.innerHTML = '<div class="small">Memuat summary unit...</div>';

  try {
    const snap = await getDocs(query(queryRef, limit(REPORT_SAFE_READ_LIMIT + 1)));
    if (snap.size > REPORT_SAFE_READ_LIMIT) {
      throw new Error('Jumlah rekod melebihi had laporan. Kecilkan julat tarikh.');
    }
    const rows = [];
    snap.forEach((d) => rows.push({ id: d.id, ...d.data() }));

    const validRows = rows.filter((r) => String(r.hostUnit || '').trim().length > 0);

    unitSummaryState.mode = modeLabel;
    unitSummaryState.docsRead = snap.size;
    unitSummaryState.generatedAt = new Date();
    unitSummaryState.rows = validRows;
    unitSummaryState.summaries = buildUnitSummary(getReportFilteredRows());
    const summaries = unitSummaryState.summaries;

    if (!unitSummaryState.selectedUnit || !summaries.some((s) => s.unit.toLowerCase() === unitSummaryState.selectedUnit.toLowerCase())) {
      unitSummaryState.selectedUnit = summaries.length ? summaries[0].unit : '';
    }

    renderUnitSummaryMeta();
    renderUnitSummaryTable();
    renderUnitSummaryDetail(unitSummaryState.selectedUnit);

    toast(`Summary unit berjaya dijana: ${summaries.length} unit, ${validRows.length} rekod.`);
  } catch (err) {
    console.error('loadUnitSummaryByUnit err', err);
    if (listAreaUnitSummary) listAreaUnitSummary.innerHTML = '<div class="small err">Gagal memuat summary unit.</div>';
    toast(err?.message || 'Gagal memuat summary unit. Sila cuba semula.', false);
  } finally {
    unitSummaryState.loading = false;
    if (spinner) spinner.style.display = 'none';
  }
}

function exportUnitSummaryCSV(){
  if (!unitSummaryState.summaries.length) {
    toast('Tiada summary untuk dieksport.', false);
    return;
  }

  const summaries = getFilteredUnitSummaries();
  if (!summaries.length) {
    toast('Tiada baris sepadan untuk dieksport.', false);
    return;
  }

  const lines = [];
  lines.push('unit,totalPermohonan,etaPertama,etaTerakhir,etdTerakhir,bilKenderaanUnik,senaraiKenderaanUnik');
  summaries.forEach((item) => {
    lines.push([
      quoteCsv(item.unit),
      quoteCsv(item.totalApplications),
      quoteCsv(toIsoSafe(item.firstEta)),
      quoteCsv(toIsoSafe(item.lastEta)),
      quoteCsv(toIsoSafe(item.lastEtd)),
      quoteCsv(item.uniqueVehicles.length),
      quoteCsv(item.uniqueVehicles.join(';'))
    ].join(','));
  });

  triggerCsvDownload(`unit_summary_${isoDateString(new Date())}.csv`, lines);
}

function exportUnitSummaryDetailsCSV(){
  if (!unitSummaryState.rows.length) {
    toast('Tiada butiran untuk dieksport.', false);
    return;
  }

  const selected = String(unitSummaryState.selectedUnit || '').trim();
  const filteredRows = getReportFilteredRows();
  const rows = selected
    ? filteredRows.filter((r) => String(r.hostUnit || '').trim().toLowerCase() === selected.toLowerCase())
    : filteredRows;

  if (!rows.length) {
    toast('Tiada butiran sepadan untuk dieksport.', false);
    return;
  }

  const lines = [];
  lines.push('id,hostUnit,namaPelawat,telefonPelawat,namaPenghuni,telefonPenghuni,kategori,subKategori,namaSyarikat,eta,etd,nomborKenderaan,jenisKenderaan,status,bermalam,createdAt');
  rows.forEach((r) => {
    const vehicles = collectVehiclesFromResponse(r);
    lines.push([
      quoteCsv(r.id || ''),
      quoteCsv(r.hostUnit || ''),
      quoteCsv(r.visitorName || ''),
      quoteCsv(r.visitorPhone || ''),
      quoteCsv(r.hostName || ''),
      quoteCsv(r.hostPhone || ''),
      quoteCsv(r.category || ''),
      quoteCsv(r.subCategory || ''),
      quoteCsv(r.companyName || ''),
      quoteCsv(toIsoSafe(r.eta)),
      quoteCsv(toIsoSafe(r.etd)),
      quoteCsv(vehicles.join(';')),
      quoteCsv(r.vehicleType || ''),
      quoteCsv(r.status || 'Pending'),
      quoteCsv(r.stayOver || 'No'),
      quoteCsv(toIsoSafe(r.createdAt))
    ].join(','));
  });

  const suffix = selected ? `_unit_${selected.replace(/[^a-zA-Z0-9_-]/g,'_')}` : '_all_units';
  triggerCsvDownload(`unit_summary_details${suffix}_${isoDateString(new Date())}.csv`, lines);
}

/* ---------- Water readings (daily) ---------- */
async function loadWaterForDate(dateStr){
  try {
    if (!dateStr) dateStr = isoDateString(new Date());
    const col = collection(window.__FIRESTORE, 'waterReadings');
    const q = query(col, where('date', '==', dateStr), orderBy('createdAt','desc'));
    const snap = await getDocs(q);
    const rows = [];
    snap.forEach(d => rows.push({ id: d.id, ...d.data() }));
    renderWaterList(rows);
  } catch (err) {
    console.error('loadWaterForDate err', err);
    // Show clearer message when the error is due to Firestore permission rules
    const code = err && err.code ? String(err.code).toLowerCase() : '';
    const msg = String(err || '').toLowerCase();
    if (code.includes('permission-denied') || msg.includes('missing or insufficient permissions')) {
      if (waterListArea) {
        waterListArea.innerHTML = '<div class="small err">Tiada kebenaran baca bacaan air. Sila log masuk sebagai admin atau semak Firestore rules. <button id="waterAdminLoginBtn" class="btn" style="margin-left:8px">Log Masuk (Admin)</button></div>';
        try {
          const b = document.getElementById('waterAdminLoginBtn');
          if (b) b.addEventListener('click', ()=>{
            try {
              // Open the admin login modal directly and ensure the login button is enabled
              const modal = document.getElementById('adminLoginModal');
              const pw = document.getElementById('adminModalPassword');
              const loginBtn = document.getElementById('adminModalLoginBtn');
              const loginMsg = document.getElementById('adminModalMsg');
              if (modal) {
                modal.classList.remove('hidden');
                modal.setAttribute('aria-hidden','false');
                try { modal.style.display = 'flex'; } catch(e){}
              }
              if (pw) { try { pw.value = ''; pw.focus(); } catch(e){} }
              if (loginBtn) { try { loginBtn.disabled = false; } catch(e){} }
              if (loginMsg) { try { loginMsg.textContent = ''; } catch(e){} }
              // as a fallback, trigger the existing open button
              try { const open = document.getElementById('adminOpenLoginBtn'); if (open) open.click(); } catch(e){}
            } catch(e) {/* ignore */}
          });
        } catch(e) {/* ignore */}
      }
      toast('Tiada kebenaran baca bacaan air — log masuk sebagai admin', false);
    } else {
      toast('Gagal muatkan bacaan air', false);
    }
  }
}

function renderWaterList(rows){
  if (!waterListArea) return;
  if (!rows || !rows.length) { waterListArea.innerHTML = '<div class="small muted">Tiada bacaan untuk tarikh ini.</div>'; return; }
  const html = rows.map(r => `<div style="display:flex;gap:8px;align-items:center;justify-content:space-between;padding:6px 0;border-bottom:1px solid rgba(0,0,0,0.04)"><div><div style="font-weight:700">${r.date} • ${r.createdAt && r.createdAt.toDate ? formatDateOnly(r.createdAt) : ''}</div><div class="muted-small">Jenis1: ${r.type1 || ''} — Jenis2: ${r.type2 || ''}${r.note ? ' — '+ (r.note||'') : ''}</div></div><div style="font-size:12px;color:#666">${r.createdBy || ''}</div></div>`).join('');
  waterListArea.innerHTML = html;
}

async function saveWaterReading(){
  try {
    if (!window.__FIRESTORE) { toast('Firestore belum tersedia', false); return; }
    const dateStr = (waterDateEl && waterDateEl.value) ? waterDateEl.value : isoDateString(new Date());
    const t1 = waterType1El ? parseFloat(waterType1El.value) : NaN;
    const t2 = waterType2El ? parseFloat(waterType2El.value) : NaN;
    if (isNaN(t1) && isNaN(t2)) { toast('Sila masukkan sekurang-kurangnya satu bacaan', false); return; }
    const payload = { date: dateStr, type1: isNaN(t1) ? null : t1, type2: isNaN(t2) ? null : t2, note: '', createdAt: serverTimestamp(), createdBy: (window.__AUTH && (window.__AUTH.email||window.__AUTH.uid)) || '' };
    const col = collection(window.__FIRESTORE, 'waterReadings');
    await addDoc(col, payload);
    toast('Bacaan disimpan');
    // clear inputs (optional)
    try { if (waterType1El) waterType1El.value = ''; if (waterType2El) waterType2El.value = ''; } catch(e){}
    await loadWaterForDate(dateStr);
  } catch (err) {
    console.error('saveWaterReading err', err);
    const code = err && err.code ? String(err.code).toLowerCase() : '';
    const msg = String(err || '').toLowerCase();
    if (code.includes('permission-denied') || msg.includes('missing or insufficient permissions')) {
      toast('Kebenaran tidak mencukupi untuk menyimpan bacaan air — log masuk sebagai admin', false);
    } else {
      toast('Gagal simpan bacaan', false);
    }
  }
}



/* ---------- modal edit ---------- */
async function openEditModalFor(docId){
  try {
    const ref = doc(window.__FIRESTORE, 'responses', docId);
    const snap = await getDoc(ref);
    if (!snap.exists()) { toast('Rekod tidak ditemui'); return; }
    const data = snap.data();
    document.getElementById('editDocId').value = docId;
    document.getElementById('editUnit').value = data.hostUnit || '';
    document.getElementById('editETA').value = data.eta && data.eta.toDate ? isoDateString(data.eta.toDate()) : '';
    document.getElementById('editETD').value = data.etd && data.etd.toDate ? isoDateString(data.etd.toDate()) : '';
    const veh = Array.isArray(data.vehicleNumbers) && data.vehicleNumbers.length ? data.vehicleNumbers.join(';') : (data.vehicleNo || '');
    document.getElementById('editVehicle').value = veh;
    let lotsField=document.getElementById('editHomestayLots');
    if(!lotsField){const label=document.createElement('label');label.id='editHomestayLotsWrap';label.textContent='Homestay: PETAK | PLAT; parkir pelawat: PELAWAT | PLAT | MULA | AKHIR';lotsField=document.createElement('textarea');lotsField.id='editHomestayLots';lotsField.rows=4;lotsField.style.width='100%';label.append(lotsField);document.getElementById('editVehicle').parentElement.after(label);}
    document.getElementById('editHomestayLotsWrap').hidden=data.category!=='Homestay';
    document.getElementById('editVehicle').disabled=data.category==='Homestay';
    lotsField.value=(data.vehicleRowsDetailed||[]).map(row=>row.parkingType==='visitor'?`PELAWAT | ${row.plate||''} | ${row.startDate||''} | ${row.endDate||''}`:`${row.parkingLot||''} | ${row.plate||''}`).join('\n');
    lotsField.placeholder='A-123 | ABC123\nA-124 | DEF456\nKosongkan jika tiada kenderaan';
    document.getElementById('editStatus').value = data.status || 'Pending';
    openModal(document.getElementById('editModal'), '#saveEditBtn');
  } catch (err) {
    console.error('openEditModalFor err', err);
    toast('Gagal muatkan data. Semak konsol');
  }
}
// Modal helper: open, close, focus trap and restore focus
// Use 'var' here so the binding is hoisted and not subject to TDZ when modal helpers are invoked
var _lastFocusedElement = null;
function _getFocusable(modal){
  const sel = 'a[href], area[href], input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])';
  return Array.from(modal.querySelectorAll(sel)).filter(el => el.offsetParent !== null);
}
function openModal(modal, initialFocusSelector){
  if (!modal) return;
  _lastFocusedElement = document.activeElement;
  modal.classList.remove('hidden');
  modal.setAttribute('aria-hidden','false');
  // focus
  const focusBase = initialFocusSelector ? modal.querySelector(initialFocusSelector) : modal.querySelector('button, input, select, textarea');
  (focusBase || modal).focus();
  // trap
  const focusables = _getFocusable(modal);
  if (focusables.length) {
    const first = focusables[0]; const last = focusables[focusables.length-1];
    modal._trapListener = (e) => {
      if (e.key !== 'Tab') return;
      if (e.shiftKey) { if (document.activeElement === first) { e.preventDefault(); last.focus(); } }
      else { if (document.activeElement === last) { e.preventDefault(); first.focus(); } }
    };
    modal.addEventListener('keydown', modal._trapListener);
  }
}
function closeModal(modal){
  if (!modal) return;
  modal.classList.add('hidden');
  modal.setAttribute('aria-hidden','true');
  if (modal._trapListener) { modal.removeEventListener('keydown', modal._trapListener); modal._trapListener = null; }
  if (_lastFocusedElement && typeof _lastFocusedElement.focus === 'function') _lastFocusedElement.focus();
  _lastFocusedElement = null;
}
document.getElementById('closeEditModal').addEventListener('click', ()=> closeModal(document.getElementById('editModal')));
document.getElementById('cancelEditBtn').addEventListener('click', ()=> closeModal(document.getElementById('editModal')));
document.getElementById('saveEditBtn').addEventListener('click', async (ev) => {
  ev.preventDefault();
  const id = document.getElementById('editDocId').value;
  if (!id) { toast('ID dokumen hilang'); return; }
  const unit = document.getElementById('editUnit').value.trim();
  const etaVal = document.getElementById('editETA').value || '';
  const etdVal = document.getElementById('editETD').value || '';
  const vehicleRaw = document.getElementById('editVehicle').value.trim();
  const status = document.getElementById('editStatus').value;

  const payload = {};
  if (unit) payload.hostUnit = unit;
  if (etaVal) payload.eta = Timestamp.fromDate(new Date(etaVal));
  if (etdVal) payload.etd = Timestamp.fromDate(new Date(etdVal));
  if (vehicleRaw) {
    const parts = vehicleRaw.split(/[,;]+/).map(s => s.trim()).filter(Boolean);
    if (parts.length > 1) { payload.vehicleNumbers = parts; payload.vehicleNo = ''; }
    else { payload.vehicleNo = parts[0] || ''; payload.vehicleNumbers = []; }
  }
  payload.status = status;
  payload.updatedAt = serverTimestamp();

  try {
    const ref = doc(window.__FIRESTORE, 'responses', id);
    const oldSnap = await getDoc(ref);
    const oldData = oldSnap.exists() ? oldSnap.data() : null;
    if(oldData?.category==='Homestay'){
      try{const raw=(document.getElementById('editHomestayLots')?.value||'').trim();const rows=raw?validateHomestayLots(raw.split('\n').map(line=>{const [parkingLot,plate,startDate,endDate,...extra]=line.split('|').map(s=>s.trim());if(extra.length)throw Error('Format: PETAK | PLAT atau PELAWAT | PLAT | MULA | AKHIR');return {parkingLot,plate,parkingType:parkingLot.toUpperCase()==='PELAWAT'?'visitor':'own',startDate,endDate};}),{startDate:etaVal,endDate:etdVal}):[];
      const quote=quoteHomestayParking(rows,{startDate:etaVal,endDate:etdVal});if(quote.totalSen!==(oldData.parkingQuote?.mainTotalSen||0))throw Error('Amaun caj berubah. Sila selesaikan pelarasan melalui Bayaran sebelum menyimpan perubahan parkir.');
      payload.vehicleRowsDetailed=rows.map(row=>({...row,visitorName:oldData.visitorName||'',visitorPhone:oldData.visitorPhone||'',startDate:row.startDate||etaVal,endDate:row.endDate||etdVal}));payload.vehicleNumbers=rows.map(row=>row.plate);payload.vehicleNo=rows[0]?.plate||'TIADA KENDERAAN';
      if(!etaVal||!etdVal||etdVal<etaVal)throw Error('Tarikh keluar mesti sama atau selepas tarikh masuk.');
      }catch(err){toast(err.message);return;}
    }
    await updateDoc(ref, payload);

    const auditCol = collection(window.__FIRESTORE, 'audit');
    await addDoc(auditCol, {
      ts: serverTimestamp(),
      userId: window.__AUTH.currentUser ? window.__AUTH.currentUser.uid : 'unknown',
      rowId: id,
      field: 'manual_update',
      old: oldData ? JSON.stringify(oldData) : '',
      new: JSON.stringify(payload),
      actionId: String(Date.now()),
      notes: 'Manual edit from dashboard'
    });

    toast('Maklumat disimpan');
    closeModal(document.getElementById('editModal'));
    // update in-memory cache so UI reflects the manual edit immediately (no full reload)
    if (responseCache.date && Array.isArray(responseCache.rows)) {
      const idx = responseCache.rows.findIndex(r => r.id === id);
      if (idx !== -1) {
        const existing = responseCache.rows[idx] || {};
        responseCache.rows[idx] = Object.assign({}, existing, payload);
        renderSummaryWithSearch(responseCache.rows);
        renderCheckedInList(responseCache.rows.filter(r => r.status === 'Checked In'));
      }
    }
  } catch (err) {
    console.error('saveEdit err', err);
    if (err && err.code === 'permission-denied') {
      toast('Gagal simpan: akaun tiada kebenaran admin atau token belum dikemas kini.');
    } else {
      toast('Gagal simpan. Semak konsol.');
    }
  }
});

/* ---------- page switching ---------- */
function showPage(key){
  if (key === 'unitsummary' && !DASHBOARD_PREVIEW_MODE && !dashboardHasAdminClaim) {
    key = 'summary';
  }
  document.body.dataset.dashboardPage = key;
  if (key === 'summary') {
    document.getElementById('pageSummary').style.display = '';
    document.getElementById('pageCheckedIn').style.display = 'none';
    try { const unitSummaryPage = document.getElementById('pageUnitSummary'); if (unitSummaryPage) unitSummaryPage.style.display = 'none'; } catch(e) {}
    document.getElementById('pageParking').style.display = 'none';
    navSummary.classList.add('active');
    if (navUnitArrears) navUnitArrears.classList.remove('active');
    navCheckedIn.classList.remove('active');
    if (navUnitSummary) navUnitSummary.classList.remove('active');
    if (navParking) navParking.classList.remove('active');
    if (navUnitAdmin) navUnitAdmin.classList.remove('active');
    if (navWater) navWater.classList.remove('active');
    // keep visual selection in sync with the active page
    try { setSelectedNav(navSummary); } catch(e) {}
    // show the per-page date control for summary
    try { if (summaryDateWrap) summaryDateWrap.style.display = ''; if (checkedInDateWrap) checkedInDateWrap.style.display = 'none'; } catch(e) {}
  } else if (key === 'unitarrears') {
    document.getElementById('pageSummary').style.display = 'none';
    document.getElementById('pageCheckedIn').style.display = 'none';
    try { const unitSummaryPage = document.getElementById('pageUnitSummary'); if (unitSummaryPage) unitSummaryPage.style.display = 'none'; } catch(e) {}
    document.getElementById('pageParking').style.display = 'none';
    const page = document.getElementById('pageUnitArrears');
    if (page) {
      page.style.display = '';
      try { page.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch(e) {}
    }
    try {
      navSummary.classList.remove('active');
      if (navUnitArrears) navUnitArrears.classList.add('active');
      navCheckedIn.classList.remove('active');
      if (navUnitSummary) navUnitSummary.classList.remove('active');
      if (navParking) navParking.classList.remove('active');
      if (navUnitAdmin) navUnitAdmin.classList.remove('active');
      if (navWater) navWater.classList.remove('active');
    } catch(e) {}
    try { setSelectedNav(navUnitArrears); } catch(e) {}
    try { kpiWrap.style.display = 'none'; } catch(e) {}
    try { if (summaryDateWrap) summaryDateWrap.style.display = 'none'; if (checkedInDateWrap) checkedInDateWrap.style.display = 'none'; } catch(e) {}
    try { if (typeof window.__RESPONSES_UNSUB === 'function') { window.__RESPONSES_UNSUB(); window.__RESPONSES_UNSUB = null; window.__RESPONSES_DATE = null; } } catch(e) { /* ignore */ }
    if (!Object.keys(unitsCache || {}).length) {
      try { loadAllUnitsToCache().catch(()=>{}); } catch(e) { /* ignore */ }
    }
    renderUnitArrearsList();
    try { ensureArrearsTrendMonthValue(); } catch(e) { /* ignore */ }
    try { loadArrearsTrendMonth(false); } catch(e) { /* ignore */ }
  } else if (key === 'checkedin') {
    document.getElementById('pageSummary').style.display = 'none';
    document.getElementById('pageCheckedIn').style.display = '';
    try { const unitSummaryPage = document.getElementById('pageUnitSummary'); if (unitSummaryPage) unitSummaryPage.style.display = 'none'; } catch(e) {}
    document.getElementById('pageParking').style.display = 'none';
    navSummary.classList.remove('active');
    if (navUnitArrears) navUnitArrears.classList.remove('active');
    navCheckedIn.classList.add('active');
    if (navUnitSummary) navUnitSummary.classList.remove('active');
    if (navUnitAdmin) navUnitAdmin.classList.remove('active');
    if (navWater) navWater.classList.remove('active');
    try { setSelectedNav(navCheckedIn); } catch(e) {}
    try { if (summaryDateWrap) summaryDateWrap.style.display = 'none'; if (checkedInDateWrap) checkedInDateWrap.style.display = ''; } catch(e) {}
    if (navParking) navParking.classList.remove('active');
  }
  else if (key === 'unitsummary') {
    document.getElementById('pageSummary').style.display = 'none';
    document.getElementById('pageCheckedIn').style.display = 'none';
    document.getElementById('pageParking').style.display = 'none';
    const page = document.getElementById('pageUnitSummary');
    if (page) {
      page.style.display = '';
      try { page.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch(e) {}
    }
    try {
      navSummary.classList.remove('active');
      if (navUnitArrears) navUnitArrears.classList.remove('active');
      navCheckedIn.classList.remove('active');
      if (navParking) navParking.classList.remove('active');
      if (navUnitAdmin) navUnitAdmin.classList.remove('active');
      if (navWater) navWater.classList.remove('active');
      if (navUnitSummary) navUnitSummary.classList.add('active');
    } catch(e) {}
    try { setSelectedNav(navUnitSummary); } catch(e) {}
    try { kpiWrap.style.display = 'none'; } catch(e) {}
    try { if (summaryDateWrap) summaryDateWrap.style.display = 'none'; if (checkedInDateWrap) checkedInDateWrap.style.display = 'none'; } catch(e) {}
    try { if (typeof window.__RESPONSES_UNSUB === 'function') { window.__RESPONSES_UNSUB(); window.__RESPONSES_UNSUB = null; window.__RESPONSES_DATE = null; } } catch(e) { /* ignore */ }
    renderUnitSummaryMeta();
    renderUnitSummaryTable();
    renderUnitSummaryDetail(unitSummaryState.selectedUnit);
  }
  else if (key === 'unitadmin') {
    document.getElementById('pageSummary').style.display = 'none';
    document.getElementById('pageCheckedIn').style.display = 'none';
    try { const unitSummaryPage = document.getElementById('pageUnitSummary'); if (unitSummaryPage) unitSummaryPage.style.display = 'none'; } catch(e) {}
    document.getElementById('pageParking').style.display = 'none';
    // show the main Unit Admin page
    const page = document.getElementById('pageUnitAdmin'); if (page) {
      page.style.display = '';
      // ensure the Unit Admin page is scrolled into view so it is not hidden below other content
      try { page.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch(e) { window.scrollTo({ top: 0, behavior: 'smooth' }); }
    }
    // update nav active states
    try { navSummary.classList.remove('active'); if (navUnitArrears) navUnitArrears.classList.remove('active'); navCheckedIn.classList.remove('active'); if (navUnitSummary) navUnitSummary.classList.remove('active'); if (navParking) navParking.classList.remove('active'); if (navUnitAdmin) navUnitAdmin.classList.add('active'); if (navWater) navWater.classList.remove('active'); } catch(e){}
    // hide KPIs
    try { kpiWrap.style.display = 'none'; } catch(e) {}
    try { if (summaryDateWrap) summaryDateWrap.style.display = 'none'; if (checkedInDateWrap) checkedInDateWrap.style.display = 'none'; } catch(e) {}
    // ensure snapshot unsubscribed
    try { if (typeof window.__RESPONSES_UNSUB === 'function') { window.__RESPONSES_UNSUB(); window.__RESPONSES_UNSUB = null; window.__RESPONSES_DATE = null; } } catch(e) { /* ignore */ }
  }
  else if (key === 'unitcontacts') {
    document.getElementById('pageSummary').style.display = 'none';
    document.getElementById('pageCheckedIn').style.display = 'none';
    try { const unitSummaryPage = document.getElementById('pageUnitSummary'); if (unitSummaryPage) unitSummaryPage.style.display = 'none'; } catch(e) {}
    document.getElementById('pageParking').style.display = 'none';
    const page = document.getElementById('pageUnitContacts'); if (page) {
      page.style.display = '';
      try { page.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch(e) { /* ignore */ }
    }
    try { navSummary.classList.remove('active'); if (navUnitArrears) navUnitArrears.classList.remove('active'); navCheckedIn.classList.remove('active'); if (navUnitSummary) navUnitSummary.classList.remove('active'); if (navParking) navParking.classList.remove('active'); if (navUnitAdmin) navUnitAdmin.classList.remove('active'); if (navWater) navWater.classList.remove('active'); } catch(e){}
    try { kpiWrap.style.display = 'none'; } catch(e) {}
    try { if (summaryDateWrap) summaryDateWrap.style.display = 'none'; if (checkedInDateWrap) checkedInDateWrap.style.display = 'none'; } catch(e) {}
    try { if (typeof window.__RESPONSES_UNSUB === 'function') { window.__RESPONSES_UNSUB(); window.__RESPONSES_UNSUB = null; window.__RESPONSES_DATE = null; } } catch(e) { /* ignore */ }
  }
  else if (key === 'water') {
    document.getElementById('pageSummary').style.display = 'none';
    document.getElementById('pageCheckedIn').style.display = 'none';
    try { const unitSummaryPage = document.getElementById('pageUnitSummary'); if (unitSummaryPage) unitSummaryPage.style.display = 'none'; } catch(e) {}
    document.getElementById('pageParking').style.display = 'none';
    const page = document.getElementById('pageWater'); if (page) {
      page.style.display = '';
      try { page.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch(e) {}
    }
    try { navSummary.classList.remove('active'); if (navUnitArrears) navUnitArrears.classList.remove('active'); navCheckedIn.classList.remove('active'); if (navUnitSummary) navUnitSummary.classList.remove('active'); if (navParking) navParking.classList.remove('active'); if (navUnitAdmin) navUnitAdmin.classList.remove('active'); if (navWater) navWater.classList.add('active'); } catch(e){}
    try { kpiWrap.style.display = 'none'; } catch(e) {}
    try { if (summaryDateWrap) summaryDateWrap.style.display = 'none'; if (checkedInDateWrap) checkedInDateWrap.style.display = 'none'; } catch(e) {}
    try { if (waterDateEl) loadWaterForDate(waterDateEl.value || isoDateString(new Date())); } catch(e) {}
  }
  // If user navigates away from registration views (eg. parking) unsubscribe snapshot listeners
  if (key !== 'summary' && key !== 'checkedin') {
    try { if (typeof window.__RESPONSES_UNSUB === 'function') { window.__RESPONSES_UNSUB(); window.__RESPONSES_UNSUB = null; window.__RESPONSES_DATE = null; } } catch(e) { /* ignore */ }
  } else {
    // When returning to summary/checkedin, ensure we have the latest snapshot for the current date
    try {
      // When returning to summary/checkedin, ensure we have the latest snapshot for the current date
      if (!registrationDateLoading) {
        const input = key === 'summary' ? filterDateSummary : filterDateCheckedIn;
        const date = selectedRegistrationDates.get(input);
        loadListForDateStr(date || isoDateString(new Date()), { manual: Boolean(date) }).catch(console.error);
      }
    } catch(e) { /* ignore */ }
  }
  // KPIs are only relevant for the registration summary view
  try {
    const showKpi = (key === 'summary');
    kpiWrap.style.display = showKpi ? '' : 'none';
    if (kpiFilterHint) kpiFilterHint.style.display = showKpi ? '' : 'none';
  } catch(e) { /* ignore if missing */ }
  // hide Unit Admin page for other pages
  try { const page = document.getElementById('pageUnitAdmin'); if (page && key !== 'unitadmin') page.style.display = 'none'; } catch(e) {}
  // hide Unit Summary page for other pages
  try { const page4 = document.getElementById('pageUnitSummary'); if (page4 && key !== 'unitsummary') page4.style.display = 'none'; } catch(e) {}
  // hide Unit Arrears page for other pages
  try { const page5 = document.getElementById('pageUnitArrears'); if (page5 && key !== 'unitarrears') page5.style.display = 'none'; } catch(e) {}
  // hide Unit Contacts page for other pages
  try { const page2 = document.getElementById('pageUnitContacts'); if (page2 && key !== 'unitcontacts') page2.style.display = 'none'; } catch(e) {}
  // hide Water page for other pages
  try { const page3 = document.getElementById('pageWater'); if (page3 && key !== 'water') page3.style.display = 'none'; } catch(e) {}
  // Show/hide the right per-page date input already handled above
}

/* per-page date inputs are initialised when auth state becomes active */
document.addEventListener('DOMContentLoaded', ()=>{
  // ensure the initial nav 'active' has the visual selected state
  try { const initial = document.querySelector('.nav-item.active'); if (initial) setSelectedNav(initial); } catch(e) { /* ignore */ }
});

/* ---------- Parking report module (patched) ---------- */
(function initParkingModule(){
  const pageParking = document.getElementById('pageParking');
  const parkingDateLabel = document.getElementById('parkingDateLabel');
  const parkingPKName = document.getElementById('parkingPKName');
  const parkingMasuk = document.getElementById('parkingMasuk');
  const parkingLuar = document.getElementById('parkingLuar');
  const parkingSaveAll = document.getElementById('parkingSaveAll');

  const modal = document.getElementById('parkingSlotModal');
  const closeParkingModal = document.getElementById('closeParkingModal');
  const cancelSlotBtn = document.getElementById('cancelSlotBtn');
  const saveSlotBtn = document.getElementById('saveSlotBtn');
  const clearSlotBtn = document.getElementById('clearSlotBtn');
  const slotNumberEl = document.getElementById('slotNumber');
  const slotVehicleEl = document.getElementById('slotVehicle');
  const slotUnitEl = document.getElementById('slotUnit');
  const slotETAEl = document.getElementById('slotETA');
  const slotETDEl = document.getElementById('slotETD');
  const slotDocIdEl = document.getElementById('slotDocId');

  const masukSlots = Array.from({length:19}, (_,i)=> String(i+1).padStart(2,'0')); // 01..19
  const luarSlots = Array.from({length:19}, (_,i)=> String(40 + i)); // 40..58

  // in-memory cache: { slotId: { vehicle, unit, eta, etd, docId } }
  let slotCache = {};

  function setParkingDate(dateStr){
    // dateStr may be undefined -> default to today
    const d = dateStr ? new Date(dateStr) : new Date();
    parkingCurrentDate = dateStr ? dateStr : isoDateString(new Date());
    parkingDateLabel.textContent = formatDateOnly(d);
  }

  // deterministic doc id helper
  function parkingDocIdFor(dateStr, slotId){
    const safeDate = dateStr || isoDateString(new Date());
    return `parking-${safeDate}-${slotId}`;
  }

  // load parking for date
  async function loadParkingForDate(dateStr){
    console.info('[parking] loadParkingForDate', dateStr);
    try {
      slotCache = {};
      const col = collection(window.__FIRESTORE, 'parkingSlots');
      const q = query(col, where('date', '==', dateStr), orderBy('slot','asc'));
      const snap = await getDocs(q);
      snap.forEach(d => {
        const data = d.data();
        const slotId = data.slot || '';
        slotCache[slotId] = Object.assign({}, data, { docId: d.id });
      });
      renderAllSlots();
    } catch (err) {
      console.error('[parking] loadParkingForDate err', err);
      toast('Gagal muat data parkir. Semak konsol.');
    }
  }

  // render single slot row
  function renderSlotRow(slotId, container){
    // console.debug to help trace rendering
    //console.debug('[parking] renderSlotRow', slotId);
    const data = slotCache[slotId] || {};
    const div = document.createElement('div');
    div.className = 'parking-slot' + (data.vehicle ? ' filled' : '');
    div.dataset.slot = slotId;
    div.innerHTML = `
      <div class="meta">
        <div class="slot-num">${escapeHtml(slotId)}</div>
        <div class="slot-info">
          <div class="small">${data.vehicle ? escapeHtml(data.vehicle) : '<span class="parking-empty">Kosong</span>'}</div>
          <div class="small">${data.unit ? escapeHtml(data.unit) : ''}${data.eta ? ' • '+escapeHtml(data.eta) : ''}${data.etd ? ' • '+escapeHtml(data.etd) : ''}</div>
        </div>
      </div>
      <div class="actions">
        <button class="btn btn-edit" data-slot="${escapeHtml(slotId)}">Edit</button>
      </div>
    `;
    const btn = div.querySelector('.btn-edit');
    btn.addEventListener('click', ()=> openSlotModal(slotId));
    container.appendChild(div);
  }

  // render all slots (defensive: make sure containers exist)
  function renderAllSlots(){
    try {
      // Ensure containers exist. Some page variants don't include separate Masuk/Luar
      // slots DOM nodes; fall back to the single compact list area (`parkingListArea`).
      let masukEl = document.getElementById('parkingMasuk');
      let luarEl = document.getElementById('parkingLuar');
      const fallback = document.getElementById('parkingListArea');

      if (!masukEl && !luarEl && !fallback) {
        // No Masuk/Luar containers and no existing parkingListArea — create a fallback
        try {
          const created = document.createElement('div');
          created.id = 'parkingListArea';
          created.style.marginTop = '8px';
          // append into pageParking if available, otherwise fallback to body
          if (pageParking) pageParking.appendChild(created);
          else document.body.appendChild(created);
          // update variables so subsequent code uses the created element
          masukEl = document.getElementById('parkingMasuk');
          luarEl = document.getElementById('parkingLuar');
          // ensure we reference the newly created fallback
          fallback = document.getElementById('parkingListArea');
        } catch (err) {
          console.warn('[parking] could not create fallback slot container', err);
          return;
        }
      }

      // If both Masuk/Luar present use the original layout
      if (masukEl && luarEl) {
        masukEl.innerHTML = '';
        luarEl.innerHTML = '';
        masukSlots.forEach(s => renderSlotRow(s, masukEl));
        luarSlots.forEach(s => renderSlotRow(s, luarEl));
        // also render compact lot list for quick overview
        try { renderParkingLotList(); } catch(e) { /* ignore if not present */ }
        return;
      }

      // Fallback: render all slots into a single compact list area
      try {
        const container = fallback || masukEl || luarEl;
        if (!container) return;
        container.innerHTML = '';
        const single = document.createElement('div'); single.className = 'lot-list';
        const allSlots = masukSlots.concat(luarSlots);
        allSlots.forEach(slotId => renderSlotRow(slotId, single));
        container.appendChild(single);
        // ensure fallback container is visible (some pages initially hide it)
        try { container.style.display = ''; } catch(e) {}
      } catch (err) { console.error('[parking] fallback renderAllSlots err', err); }

      // also render compact lot list for quick overview
      try { renderParkingLotList(); } catch(e) { /* ignore if not present */ }
    } catch (err) {
      console.error('[parking] renderAllSlots err', err);
    }
  }

  // open modal for slot
  function openSlotModal(slotId){
    const data = slotCache[slotId] || {};
    slotNumberEl.value = slotId;
    slotVehicleEl.value = data.vehicle || '';
    slotUnitEl.value = data.unit || '';
    slotETAEl.value = data.eta || '';
    slotETDEl.value = data.etd || '';
    slotDocIdEl.value = data.docId || '';
    openModal(modal, '#slotVehicle');
  }

  // NOTE: the top-of-page compact lot list `#parkingLotListWrap` was removed
  // per user request. We keep renderParkingLotList() safe (it returns early
  // if the wrapper is not present) and rely on either the Masuk/Luar columns
  // or the `#parkingListArea` fallback for slot rendering.

  // render a compact list / grid view of all lots with status
  function renderParkingLotList(){
    try {
      const wrapper = document.getElementById('parkingLotListWrap');
      if (!wrapper) return;
      wrapper.innerHTML = '';

      const title = document.createElement('div');
      title.style.display = 'flex';
      title.style.justifyContent = 'space-between';
      title.style.alignItems = 'center';
      title.style.gap = '8px';
      title.innerHTML = `<div style="font-weight:700;margin-bottom:6px">Senarai Lot Parkir</div><div class="small muted">(Klik lot untuk edit)</div>`;
      wrapper.appendChild(title);

      const cols = document.createElement('div');
      cols.className = 'lot-columns';

      // Create separate containers for Masuk / Luar quick-list + a combined compact list
      const leftGrid = document.createElement('div'); leftGrid.className = 'lot-list left-grid';
      const rightGrid = document.createElement('div'); rightGrid.className = 'lot-list right-grid';
      // Render a single compact lot list (no separate Masuk / Luar columns)
      const singleList = document.createElement('div');
      singleList.className = 'lot-list';
      masukSlots.forEach(slotId => {
        const data = slotCache[slotId] || {};
        const chip = document.createElement('button');
        chip.className = 'lot-chip' + (data.vehicle ? ' filled' : '');
        chip.type = 'button';
        chip.textContent = slotId + (data.vehicle ? ` • ${data.vehicle}` : ' • Kosong');
        chip.dataset.slot = slotId;
        chip.addEventListener('click', ()=> openSlotModal(slotId));
        leftGrid.appendChild(chip);
      });
      luarSlots.forEach(slotId => {
        const data = slotCache[slotId] || {};
        const chip = document.createElement('button');
        chip.className = 'lot-chip' + (data.vehicle ? ' filled' : '');
        chip.type = 'button';
        chip.textContent = slotId + (data.vehicle ? ` • ${data.vehicle}` : ' • Kosong');
        chip.dataset.slot = slotId;
        chip.addEventListener('click', ()=> openSlotModal(slotId));
        rightGrid.appendChild(chip);
      });
      // combine both masuk and luar into a single list (ordered)
      const allSlots = masukSlots.concat(luarSlots);
      allSlots.forEach(slotId => {
        const data = slotCache[slotId] || {};
        const chip = document.createElement('button');
        chip.className = 'lot-chip' + (data.vehicle ? ' filled' : '');
        chip.type = 'button';
        chip.textContent = slotId + (data.vehicle ? ` • ${data.vehicle}` : ' • Kosong');
        chip.dataset.slot = slotId;
        chip.addEventListener('click', ()=> openSlotModal(slotId));
        singleList.appendChild(chip);
      });

      cols.appendChild(leftGrid);
      cols.appendChild(rightGrid);
      cols.appendChild(singleList);
      wrapper.appendChild(cols);
    } catch (err) {
      console.error('[parking] renderParkingLotList err', err);
    }
  }

  // save single slot (create or merge) using deterministic doc id
  async function saveSlot(slotId, payload, applyToResponses = false){
    try {
      const dateKey = getParkingDate();
      const docId = parkingDocIdFor(dateKey, slotId);
      const ref = doc(window.__FIRESTORE, 'parkingSlots', docId);
      await setDoc(ref, Object.assign({ slot: slotId, date: dateKey }, payload, { updatedAt: serverTimestamp() }), { merge: true });
      slotCache[slotId] = Object.assign(slotCache[slotId] || {}, payload, { docId });
      renderAllSlots();
      toast('Slot disimpan');
      // if user opted to apply the slot change to registration
      if (applyToResponses) {
        try {
          const dateKey = getParkingDate();
          const result = await applySlotToResponses(dateKey, slotId, payload);
          if (result && result.updated) toast(`Kemas kini pendaftaran: ${result.updated} rekod`);
          else if (result && result.matched === 0) toast('Tiada pendaftaran sepadan ditemui', false);
        } catch (err) {
          console.error('[parking] applySlotToResponses err', err);
          toast('Gagal kemaskini pendaftaran. Semak konsol.', false);
        }
      }
    } catch (err) {
      console.error('[parking] saveSlot err', err);
      toast('Gagal simpan slot. Semak konsol untuk butiran.');
    }
  }

  // clear single slot
  async function clearSlot(slotId){
    try {
      const dateKey = getParkingDate();
      const docId = parkingDocIdFor(dateKey, slotId);
      const ref = doc(window.__FIRESTORE, 'parkingSlots', docId);
      await setDoc(ref, { slot: slotId, date: dateKey, vehicle:'', unit:'', eta:'', etd:'', updatedAt: serverTimestamp() }, { merge: true });
      slotCache[slotId] = { vehicle:'', unit:'', eta:'', etd:'', docId };
      renderAllSlots();
      toast('Slot dikosongkan');
    } catch (err) {
      console.error('[parking] clearSlot err', err);
      toast('Gagal kosongkan slot. Semak konsol.');
    }
  }

  // save parking meta (PK name)
  async function saveParkingMeta(){
    try {
      const pkName = parkingPKName.value.trim();
      const dateKey = getParkingDate();
      const metaId = `meta-${dateKey}`;
      const ref = doc(window.__FIRESTORE, 'parkingMeta', metaId);
      await setDoc(ref, { date: dateKey, pkName, updatedAt: serverTimestamp() }, { merge: true });
      toast('Maklumat ringkasan disimpan');
    } catch (err) {
      console.error('[parking] saveParkingMeta err', err);
      toast('Gagal simpan ringkasan. Semak konsol.');
    }
  }

  // attach listeners for modal buttons
  if (saveSlotBtn) {
    saveSlotBtn.addEventListener('click', async () => {
      const slotId = slotNumberEl.value;
      const payload = {
        vehicle: slotVehicleEl.value.trim() || '',
        unit: slotUnitEl.value.trim() || '',
        eta: slotETAEl.value || '',
        etd: slotETDEl.value || ''
      };
      const applyToResponses = (document.getElementById('applyToRegistration') && document.getElementById('applyToRegistration').checked) || false;
      await saveSlot(slotId, payload, applyToResponses);
      closeModal(modal);
    });
  }
  if (clearSlotBtn) {
    clearSlotBtn.addEventListener('click', async () => {
      const slotId = slotNumberEl.value;
      await clearSlot(slotId);
      closeModal(modal);
    });
  }
  if (parkingSaveAll) {
    parkingSaveAll.addEventListener('click', async () => {
      await saveParkingMeta();
    });
  }

  // nav: activate parking page
  if (navParking) {
    navParking.addEventListener('click', ()=> {
      try { setSelectedNav(navParking); } catch(e) {}
      console.info('[navParking] clicked');
      document.getElementById('pageSummary').style.display = 'none';
      document.getElementById('pageCheckedIn').style.display = 'none';
      try { const unitSummaryPage = document.getElementById('pageUnitSummary'); if (unitSummaryPage) unitSummaryPage.style.display = 'none'; } catch(e) {}
      try { const unitArrearsPage = document.getElementById('pageUnitArrears'); if (unitArrearsPage) unitArrearsPage.style.display = 'none'; } catch(e) {}
      // ensure Unit Admin page is hidden when switching to Parking view
      try { const p = document.getElementById('pageUnitAdmin'); if (p) p.style.display = 'none'; } catch(e) {}
      pageParking.style.display = '';

      navSummary.classList.remove('active');
      if (navUnitArrears) navUnitArrears.classList.remove('active');
      navCheckedIn.classList.remove('active');
      if (navUnitSummary) navUnitSummary.classList.remove('active');
      if (navUnitAdmin) navUnitAdmin.classList.remove('active');
      if (navWater) navWater.classList.remove('active');
      navParking.classList.add('active');

      // KPIs are only shown on 'Senarai pendaftaran'
      try { kpiWrap.style.display = 'none'; } catch(e) {}

      const ds = getParkingDate();
      // hide per-page summary/checked-in date controls since we're on parking view
      try { if (summaryDateWrap) summaryDateWrap.style.display = 'none'; if (checkedInDateWrap) checkedInDateWrap.style.display = 'none'; } catch(e) {}
      console.info('[navParking] loading parking for date', ds);
      // unsubscribe summary/checked-in snapshot while viewing parking to avoid unnecessary reads
      try { if (typeof window.__RESPONSES_UNSUB === 'function') { window.__RESPONSES_UNSUB(); window.__RESPONSES_UNSUB = null; window.__RESPONSES_DATE = null; } } catch(e) { /* ignore */ }
      setParkingDate(ds);
      // hide the old static parking card (clean the page for calendar + lot list)
      try {
        const staticCard = document.getElementById('pageParking').querySelector('.card.card-tight');
        if (staticCard) staticCard.style.display = 'none';
      } catch (e) { /* ignore */ }
      // load parking slots then render week calendar + summary
      loadParkingForDate(ds).then(()=>{
        try { console.info('[navParking] renderParkingWeekCalendar after load'); renderParkingWeekCalendar(ds); } catch(e){ console.warn('[navParking] calendar render failed', e); }
        if (typeof renderParkingLotSummary === 'function') { console.info('[navParking] scheduling renderParkingLotSummary'); setTimeout(()=>renderParkingLotSummary(ds), 100); }
      }).catch(err=>{ console.warn('[navParking] loadParkingForDate error', err); });
      // if admin not logged in, show dedicated parking login page
      try {
        const pLogin = document.getElementById('parkingLoginPage');
        const controls = document.getElementById('adminControls');
        if (!isAdminLoggedIn()) {
          if (pLogin) pLogin.style.display = 'block';
          if (controls) controls.style.display = 'none';
        } else {
          if (pLogin) pLogin.style.display = 'none';
          if (controls) controls.style.display = 'block';
        }
      } catch(e) { /* ignore */ }
    });
  }

  // close modal handlers
  [closeParkingModal, cancelSlotBtn].forEach(b => b && b.addEventListener('click', ()=> { closeModal(modal); }));

  // expose loader for external calls (used when filterDate changes)
  window.loadParkingForDate = loadParkingForDate;

  // ensure we unsubscribe snapshot listeners when the page unloads
  try { window.addEventListener('beforeunload', ()=>{ if (typeof window.__RESPONSES_UNSUB === 'function') { try { window.__RESPONSES_UNSUB(); } catch(e){} window.__RESPONSES_UNSUB = null; window.__RESPONSES_DATE = null; } if (timeTicker) { try { clearInterval(timeTicker); } catch(e){} timeTicker = null; } }); } catch(e) { /* ignore */ }

  // Apply slot update to matching responses for the same date (manual-confirmation flow)
  async function applySlotToResponses(dateKey, slotId, payload){
    if (!dateKey) return { matched: 0, updated: 0 };
    try {
      const from = new Date(dateKey + 'T00:00:00');
      const to = new Date(from); to.setDate(to.getDate()+1);

      const colRef = collection(window.__FIRESTORE, 'responses');
      let rows = [];
      // reuse cached rows for this date when available
      if (responseCache.date === dateKey && Array.isArray(responseCache.rows) && responseCache.rows.length) {
        rows = responseCache.rows;
      } else {
        const q = query(colRef, where('eta','>=', Timestamp.fromDate(from)), where('eta','<', Timestamp.fromDate(to)), orderBy('eta','asc'));
        const snap = await getDocs(q);
        snap.forEach(d => rows.push({ id: d.id, ...d.data() }));
        // cache for reuse
        responseCache.date = dateKey;
        responseCache.rows = rows;
      }

      // find matches — match by vehicleNo or vehicleNumbers array or hostUnit
      const needle = String(payload.vehicle || '').trim().toLowerCase();
      const matches = rows.filter(r => {
        try{
          if (!needle) return false;
          if (r.vehicleNo && String(r.vehicleNo).trim().toLowerCase() === needle) return true;
          if (Array.isArray(r.vehicleNumbers) && r.vehicleNumbers.map(x=>String(x).toLowerCase()).includes(needle)) return true;
          if (r.hostUnit && String(r.hostUnit).trim().toLowerCase() === String(payload.unit || '').trim().toLowerCase()) return true;
          return false;
        } catch(e){ return false; }
      });

      if (!matches.length) {
        return { matched: 0, updated: 0 };
      }

      // if multiple matches, confirm with the user before updating all
      if (matches.length > 1) {
        const ok = confirm(`Ditemui ${matches.length} pendaftaran yang sepadan. Kemaskini semua?`);
        if (!ok) return { matched: matches.length, updated: 0 };
      }

      // perform batch update (vehicleNo, hostUnit and parkingLot)
      const batch = writeBatch(window.__FIRESTORE);
      matches.forEach(m => {
        const ref = doc(window.__FIRESTORE, 'responses', m.id);
        const upd = { updatedAt: serverTimestamp() };
        if (payload.vehicle) upd.vehicleNo = payload.vehicle;
        if (payload.unit) upd.hostUnit = payload.unit;
        // also set parkingLot to the slot id so registration stays in sync
        upd.parkingLot = slotId;
        batch.update(ref, upd);
      });
      await batch.commit();

      // write audit entry
      try{
        const auditCol = collection(window.__FIRESTORE, 'audit');
        await addDoc(auditCol, { ts: serverTimestamp(), userId: window.__AUTH && window.__AUTH.currentUser ? (window.__AUTH.currentUser.uid || window.__AUTH.currentUser.email) : 'unknown', action: 'apply_slot_to_responses', slotId, date: dateKey, matched: matches.length });
      } catch(e){ console.warn('audit write failed', e); }

      return { matched: matches.length, updated: matches.length };
    } catch(err){ console.error('[parking] applySlotToResponses err', err); throw err; }
  }

  /* ---------- Parking report summary (only include category 'Pelawat') ---------- */
  async function renderParkingLotSummary(dateStr){
    console.info('[parking] renderParkingLotSummary called', dateStr);
    try {
      const ds = dateStr || getParkingDate();
      // record the current parking date and treat this as a user-driven change when a specific date is requested
      parkingCurrentDate = ds;
      filterDateUserChangedParking = true;
      const d = ds.split('-');
      if (d.length !== 3) return;
      const from = new Date(parseInt(d[0],10), parseInt(d[1],10)-1, parseInt(d[2],10), 0,0,0,0);
      const to = new Date(from); to.setDate(to.getDate()+1);

      // try to use cached rows for the date if available
      const colRef = collection(window.__FIRESTORE, 'responses');
      let rows = [];
      if (responseCache.date === ds && Array.isArray(responseCache.rows) && responseCache.rows.length) {
        rows = responseCache.rows;
      } else {
        const q = query(colRef, where('eta','>=', Timestamp.fromDate(from)), where('eta','<', Timestamp.fromDate(to)), orderBy('eta','asc'));
        const snap = await getDocs(q);
        snap.forEach(d => rows.push({ id: d.id, ...d.data() }));
        // cache for reuse
        responseCache.date = ds;
        responseCache.rows = rows;
      }

      // filter only Pelawat category who are staying over (Bermalam)
      const pelawatRows = rows.filter(r => r.status!=='Cancelled Before Entry' && !r.parkingUnused && determineCategory(r) === 'Pelawat' && String((r.stayOver || '').toLowerCase()) === 'yes');

      const total = pelawatRows.length;
      const assigned = pelawatRows.filter(r => r.parkingLot && String(r.parkingLot).trim()).length;
      const unassigned = total - assigned;
      console.info('[parking] pelawatRows', total, 'assigned', assigned, 'unassigned', unassigned);

      // build small summary card
      const page = document.getElementById('pageParking');
      if (!page) return;

      let existing = document.getElementById('parkingReportSummary');
      const wrap = existing || document.createElement('div');
      wrap.id = 'parkingReportSummary';
      // add a parking-report class so we can style it like the main registration table
      wrap.className = 'card small parking-report';
      wrap.style.marginBottom = '12px';
      let listHtml = '';
      if (pelawatRows.length) {
        // show a tiny list of unassigned items for quick action
        const sample = pelawatRows.slice(0,5);
        listHtml += '<div style="margin-top:8px">';
        sample.forEach(r => {
          const phone = r.visitorPhone ? escapeHtml(r.visitorPhone) : '-';
          const slot = r.parkingLot ? `<strong>Lot ${escapeHtml(r.parkingLot)}</strong>` : '<em>Belum assigned</em>';
          listHtml += `<div class="small">${escapeHtml(r.visitorName || '-') } — ${escapeHtml(r.hostUnit || '-') } • ${phone} • ${slot}</div>`;
        });
        if (pelawatRows.length > sample.length) listHtml += `<div class="small muted" style="margin-top:6px">+${pelawatRows.length - sample.length} lagi...</div>`;
        listHtml += '</div>';
      } else {
        listHtml = '<div class="small muted" style="margin-top:8px">Tiada pelawat bermalam.</div>';
      }
      wrap.innerHTML = `
        <div style="display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap">
          <div style="display:flex;gap:10px;align-items:center">
            <div style="font-weight:700">Laporan Parkir — Pelawat Bermalam</div>
            <div class="small muted">(${formatDateOnly(from)})</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center">
            <div class="chip chip-pending">Jumlah: ${total}</div>
            <div class="chip chip-in">Assigned: ${assigned}</div>
            <div class="chip chip-out">Unassigned: ${unassigned}</div>
          </div>
        </div>
        ${listHtml}
      `;

      if (!existing) {
        const header = page.querySelector('.card.card-tight');
        if (header) header.parentNode.insertBefore(wrap, header);
        else page.insertAdjacentElement('afterbegin', wrap);
      }

      // render the weekly parking calendar view (fresh view for Pelawat)
      try { renderParkingWeekCalendar(dateStr || ds); } catch(e){ console.warn('[parking] calendar render failed', e); }
    } catch (err) {
      console.error('[parking] renderParkingLotSummary err', err);
    }
  }

  /* ---------- Weekly calendar view (Pelawat-only) ---------- */
  function dayStart(d){ const x = new Date(d); x.setHours(0,0,0,0); return x; }
  function dayKey(d){ const x = dayStart(d); return `${x.getFullYear()}-${String(x.getMonth()+1).padStart(2,'0')}-${String(x.getDate()).padStart(2,'0')}`; }

  function weekRangeFromDate(dateStr){
    const d = dateStr ? new Date(dateStr) : new Date();
    // find Monday of week (or Sunday start if you prefer). We'll use Monday.
    const day = d.getDay(); // 0=Sun,1=Mon
    const diff = (day === 0 ? -6 : 1) - day; // how many days to subtract to get Monday
    const monday = new Date(d); monday.setDate(d.getDate() + diff); monday.setHours(0,0,0,0);
    const days = [];
    for (let i=0;i<7;i++){ const dd = new Date(monday); dd.setDate(monday.getDate()+i); days.push(dd); }
    return { start: days[0], days };
  }

  let parkingWeekRenderSequence = 0;
  async function renderParkingWeekCalendar(dateStr, opts = {}){
    const renderSequence = ++parkingWeekRenderSequence;
    const useCacheOnly = !!opts.useCacheOnly;
    console.info('[parking] renderParkingWeekCalendar called', dateStr, 'useCacheOnly?', useCacheOnly);
    try{
      const page = document.getElementById('pageParking');
      if (!page) return;

      const ds = dateStr || getParkingDate();
      // ensure parkingCurrentDate reflects the rendered calendar (user navigation)
      parkingCurrentDate = ds;
      filterDateUserChangedParking = true;
      const wr = weekRangeFromDate(ds);
      const from = new Date(wr.start); const to = new Date(wr.start); to.setDate(to.getDate()+7);

      // Query responses for the week
      const weekKey = isoDateString(wr.start);
      const col = collection(window.__FIRESTORE, 'responses');
      // reuse cached week rows when possible; on cache-only mode, skip fetching when missing
      let rows = weekResponseCache[weekKey];
      if (!Array.isArray(rows)) {
        if (DASHBOARD_PREVIEW_MODE) {
          const makeDate = (offset) => { const d = new Date(wr.start); d.setDate(d.getDate() + offset); return d; };
          rows = [
            { id:'preview-a', hostUnit:'A-10-01', category:'Pelawat', stayOver:'Yes', vehicleNo:'VBC 1288', eta:makeDate(0), etd:makeDate(3) },
            { id:'preview-b', hostUnit:'B-03-02', category:'Pelawat', stayOver:'Yes', vehicleNo:'WXY 5510', eta:makeDate(1), etd:makeDate(2) },
            { id:'preview-c', hostUnit:'C-08-06', category:'Pelawat', stayOver:'Yes', vehicleNumbers:['ABC 9081','QRS 72'], eta:makeDate(4), etd:makeDate(4) },
            { id:'preview-e', hostUnit:'E-02-06', category:'Pelawat', stayOver:'Yes', vehicleNo:'VM 4200', eta:makeDate(1), etd:makeDate(2) },
            { id:'preview-f', hostUnit:'E-02-06', category:'Pelawat', stayOver:'Yes', vehicleNo:'VM4200', eta:makeDate(2), etd:makeDate(3) },
            { id:'preview-d', hostUnit:'D-12-03', category:'Pelawat', stayOver:'Yes', vehicleNo:'JTU 3309', eta:makeDate(2), etd:makeDate(6) }
          ];
          weekResponseCache[weekKey] = rows;
        } else if (useCacheOnly) {
          rows = [];
        } else {
          // Include long stays regardless of their arrival date. Separate single-field
          // queries retain compatibility with the deployed SDK and existing indexes.
          // The arrival query also preserves legacy records without an exit date.
          const maxRows = 2000;
          const requests = [
            query(col, where('eta','>=', Timestamp.fromDate(from)), where('eta','<', Timestamp.fromDate(to)), orderBy('eta','asc'), limit(maxRows + 1)),
            query(col, where('etd','>=', Timestamp.fromDate(from)), orderBy('etd','asc'), limit(maxRows + 1)),
            query(col, where('parkingUsageEnd','>=', Timestamp.fromDate(from)), orderBy('parkingUsageEnd','asc'), limit(maxRows + 1))
          ];
          const snapshots = await Promise.all(requests.map(q => getDocs(q)));
          if (renderSequence !== parkingWeekRenderSequence) return;
          if (snapshots.some(snap => snap.size > maxRows)) {
            throw new Error('Laporan melebihi had bacaan. Data tidak dipaparkan untuk mengelakkan laporan tidak lengkap.');
          }
          const uniqueRows = new Map();
          snapshots.forEach(snap => snap.forEach(d => uniqueRows.set(d.id, { id: d.id, ...d.data() })));
          rows = Array.from(uniqueRows.values());
          weekResponseCache[weekKey] = rows;
        }
      }

      const searchTerm = (parkingSearchInput?.value || '').trim().toLowerCase();

      // Only Pelawat category AND staying over (Bermalam) AND overlaps the rendered week window
      const pelawatAll = rows.filter(r => {
        if(r.status==='Cancelled Before Entry'||r.parkingUnused)return false;
        if (!['Pelawat','Homestay'].includes(determineCategory(r))) return false;
        if (String((r.stayOver || '').toLowerCase()) !== 'yes') return false;
        return registrationVehicles(r).some(v=>new Date(v.start+'T00:00:00')<to&&new Date(v.end+'T00:00:00')>=from);
      });

      // Filter by plate/unit search term (case-insensitive). Matches vehicleNo or any vehicleNumbers.
      const matchedRows = searchTerm ? pelawatAll.filter(r => {
        const vals = [];
        vals.push(...collectVehiclesFromResponse(r));
        if (Array.isArray(r.vehicleNumbers)) vals.push(...r.vehicleNumbers.map(String));
        else if (typeof r.vehicleNumbers === 'string' && !r.vehicleNo) vals.push(String(r.vehicleNumbers));
        const unitVal = r.hostUnit ? String(r.hostUnit) : '';
        return vals.some(v => v.toLowerCase().includes(searchTerm)) || (unitVal && unitVal.toLowerCase().includes(searchTerm));
      }) : pelawatAll;
      // Search selects units, not individual registrations: retain their full
      // weekly usage so searching one plate cannot reduce the unit's day count.
      const matchedUnits = new Set(matchedRows.map(r => String(r.hostUnit || '').trim().toUpperCase()));
      const pelawat = pelawatAll.filter(r => matchedUnits.has(String(r.hostUnit || '').trim().toUpperCase()));

      // build calendar container
      // Build off-screen: overlapping requests must never append to a shared node.
      const calWrap = document.createElement('div');
      calWrap.id = 'parkingWeekCalendar'; calWrap.className = 'card parking-monitor'; calWrap.style.marginTop = '12px';

      const dayKeys = wr.days.map(dayKey);
      const unitMap = new Map();
      pelawat.forEach((registration) => {
        const unit = String(registration.hostUnit || 'Unit tidak dinyatakan').trim().toUpperCase();
        if (!unitMap.has(unit)) unitMap.set(unit, { unit, days: new Map(), daySet: new Set(), registrations: new Set() });
        const bucket = unitMap.get(unit);
        for(const vehicle of registrationVehicles(registration)){
          const cursor=dayStart(new Date(vehicle.start+'T00:00:00')),lastDay=dayStart(new Date(vehicle.end+'T00:00:00'));
          while(cursor<=lastDay&&cursor<to){const key=dayKey(cursor);if(dayKeys.includes(key)){if(!bucket.days.has(key))bucket.days.set(key,{plates:new Set(),ids:new Set()});const dayBucket=bucket.days.get(key);dayBucket.plates.add(vehicle.plate);if(registration.id)dayBucket.ids.add(registration.id);bucket.daySet.add(key);if(registration.id)bucket.registrations.add(registration.id);}cursor.setDate(cursor.getDate()+1);}
        }
      });

      const allUnits = Array.from(unitMap.values()).sort((a,b) => {
        const alertDiff = Number(b.daySet.size > 3) - Number(a.daySet.size > 3);
        if (alertDiff) return alertDiff;
        if (b.daySet.size !== a.daySet.size) return b.daySet.size - a.daySet.size;
        return a.unit.localeCompare(b.unit, undefined, { numeric:true, sensitivity:'base' });
      });
      const pageSize = 20;
      const currentFilter = renderParkingWeekCalendar.unitFilter || 'all';
      const filteredUnits = currentFilter === 'over3' ? allUnits.filter((item) => item.daySet.size > 3) : allUnits;
      const totalPages = Math.max(1, Math.ceil(filteredUnits.length / pageSize));
      let pageNumber = Math.min(Math.max(1, renderParkingWeekCalendar.page || 1), totalPages);
      renderParkingWeekCalendar.page = pageNumber;
      const visibleUnits = filteredUnits.slice((pageNumber - 1) * pageSize, pageNumber * pageSize);
      const overLimitCount = allUnits.filter((item) => item.daySet.size > 3).length;
      // Read only registrations on this page, once each per render. No global charge scan.
      const weekPaymentStates = new Map();
      const visibleIds = Array.from(new Set(visibleUnits.flatMap(item => Array.from(item.registrations))));
      const recordsById = new Map(pelawat.map(record => [record.id, record]));
      if (DASHBOARD_PREVIEW_MODE) {
        const demoCharges = new Map([
          ['preview-a', {amountSen:3000, paidSen:3000}],
          ['preview-b', {amountSen:3000, paidSen:1000}],
          ['preview-c', {amountSen:0, paidSen:0}],
          ['preview-e', {amountSen:500,paidSen:0}],['preview-f', {amountSen:500,paidSen:0}]
        ]);
        visibleIds.forEach(id => weekPaymentStates.set(id, weeklyParkingPayment(recordsById.get(id), demoCharges.get(id) || null)));
      }
      if (!DASHBOARD_PREVIEW_MODE && visibleIds.length <= 200) {
        let nextPaymentIndex = 0;
        await Promise.all(Array.from({length:Math.min(6, visibleIds.length)}, async () => {
          while (nextPaymentIndex < visibleIds.length && renderSequence === parkingWeekRenderSequence) {
            const id = visibleIds[nextPaymentIndex++];
            try {
              const charge = await getDoc(doc(window.__FIRESTORE, 'parkingCharges', id));
              weekPaymentStates.set(id, weeklyParkingPayment(recordsById.get(id), charge.exists() ? charge.data() : null));
            } catch (error) {
              weekPaymentStates.set(id, weeklyParkingPayment(recordsById.get(id), null, false));
            }
          }
        }));
      }

      if (renderSequence !== parkingWeekRenderSequence) return;

      const header = document.createElement('div');
      header.style.display = 'flex'; header.style.justifyContent='space-between'; header.style.alignItems='center'; header.style.gap='8px';
      // left: title + prev/next controls, right: week range
      const left = document.createElement('div'); left.style.display='flex'; left.style.alignItems='center'; left.style.gap='8px';
      const title = document.createElement('div'); title.className = 'parking-monitor-title'; title.innerHTML = '<strong>Pemantauan Mingguan Parkir</strong><span>Pelawat bermalam mengikut unit</span>';
      const navWrap = document.createElement('div'); navWrap.className = 'pw-week-nav';
      const prevBtn = document.createElement('button'); prevBtn.type='button'; prevBtn.className='btn-ghost'; prevBtn.textContent = '‹'; prevBtn.title = 'Minggu sebelumnya';
      const nextBtn = document.createElement('button'); nextBtn.type='button'; nextBtn.className='btn-ghost'; nextBtn.textContent = '›'; nextBtn.title = 'Minggu seterusnya';
      navWrap.appendChild(prevBtn); navWrap.appendChild(nextBtn);
      left.appendChild(title); left.appendChild(navWrap);
      const right = document.createElement('div'); right.className = 'small muted'; right.textContent = `Minggu bermula ${formatDateOnly(wr.days[0])} — ${formatDateOnly(wr.days[6])}`;
      header.appendChild(left); header.appendChild(right);
      // wire navigation
      prevBtn.addEventListener('click', ()=>{
        try{
          const base = new Date(wr.start); base.setDate(base.getDate() - 7);
          renderParkingWeekCalendar(isoDateString(base));
        } catch(e){ console.warn('[parking] prev week failed', e); }
      });
      nextBtn.addEventListener('click', ()=>{
        try{
          const base = new Date(wr.start); base.setDate(base.getDate() + 7);
          renderParkingWeekCalendar(isoDateString(base));
        } catch(e){ console.warn('[parking] next week failed', e); }
      });
      calWrap.appendChild(header);
      const refreshWeek = document.createElement('button');
      refreshWeek.type = 'button';
      refreshWeek.className = 'btn-ghost';
      refreshWeek.textContent = 'Muat semula minggu';
      refreshWeek.title = 'Membaca semula rekod minggu ini daripada Firebase';
      refreshWeek.addEventListener('click', async () => {
        refreshWeek.disabled = true;
        delete weekResponseCache[weekKey];
        await renderParkingWeekCalendar(ds);
      });
      header.appendChild(refreshWeek);
      const stats = document.createElement('div');
      stats.className = 'parking-monitor-stats';
      stats.innerHTML = `<div><span>Unit bermalam</span><strong>${allUnits.length}</strong></div><div><span>Kenderaan berdaftar</span><strong>${new Set(pelawat.flatMap(r=>registrationVehicles(r).map(v=>v.plate))).size}</strong></div><div><span>Penggunaan lebih 3 hari</span><strong>${overLimitCount}</strong></div>`;
      calWrap.appendChild(stats);
      const usageNote = document.createElement('p');
      usageNote.className = 'small muted';
      usageNote.style.padding = '0 16px';
      usageNote.textContent = (DASHBOARD_PREVIEW_MODE ? 'PRATONTON — data contoh. ' : '') + 'Jumlah hari berdasarkan pendaftaran, bukan pengesahan kehadiran. Lebih 3 hari bukan semestinya pelanggaran SOP. Hijau: selesai atau percuma. Merah jambu: berbaki. Kelabu: belum disahkan. Status bayaran bagi keseluruhan pendaftaran, bukan pengesahan kehadiran.';
      calWrap.appendChild(usageNote);
      const toolbar = document.createElement('div');
      toolbar.className = 'parking-monitor-toolbar';
      toolbar.innerHTML = `<div class="parking-monitor-tabs"><button type="button" data-filter="all" class="${currentFilter === 'all' ? 'active' : ''}">Semua unit</button><button type="button" data-filter="over3" class="${currentFilter === 'over3' ? 'active' : ''}">Melebihi 3 hari <span>${overLimitCount}</span></button></div><div class="small muted">${filteredUnits.length} unit • Halaman ${pageNumber}/${totalPages}</div>`;
      toolbar.querySelectorAll('[data-filter]').forEach((button) => button.addEventListener('click', () => {
        renderParkingWeekCalendar.unitFilter = button.dataset.filter;
        renderParkingWeekCalendar.page = 1;
        renderParkingWeekCalendar(dateStr, { useCacheOnly:true });
      }));
      calWrap.appendChild(toolbar);

      const table = document.createElement('table');
      table.className = 'parking-unit-matrix';
      const thead = document.createElement('thead');
      const headerRow = document.createElement('tr');
      headerRow.innerHTML = '<th>Unit</th>' + wr.days.map((day) => `<th><span>${['Aha','Isn','Sel','Rab','Kha','Jum','Sab'][day.getDay()]}</span><strong>${day.getDate()}</strong></th>`).join('') + '<th>Jumlah</th>';
      thead.appendChild(headerRow);
      table.appendChild(thead);
      const tbody = document.createElement('tbody');
      visibleUnits.forEach((unitItem) => {
        const tr = document.createElement('tr');
        const unitCell = document.createElement('td');
        unitCell.className = 'parking-unit-cell';
        unitCell.innerHTML = `<strong>${escapeHtml(unitItem.unit)}</strong><span>${unitItem.registrations.size} pendaftaran</span>`;
        tr.appendChild(unitCell);
        dayKeys.forEach((key) => {
          const td = document.createElement('td');
          const dayData = unitItem.days.get(key);
          if (!dayData) {
            td.innerHTML = '<span class="parking-empty-day">—</span>';
          } else {
            td.className = 'has-parking';
            const dayGroups=groupParkingDay(Array.from(dayData.ids).map(id=>{const record=recordsById.get(id);return {id,record,plates:record?registrationVehicles(record).filter(v=>v.start<=key&&v.end>=key).map(v=>v.plate):[],payment:weekPaymentStates.get(id)||{state:'unknown',label:'Belum disahkan'}};}));
            dayGroups.forEach(item=>{
              const group=document.createElement('div'),payment=item.payment;group.className='parking-registration-payment';
              const chip=document.createElement('span');chip.className='parking-plate-chip parking-payment-'+payment.state;chip.textContent=item.plate;group.append(chip);
              const details=document.createElement('details');details.className='parking-payment-details parking-payment-text-'+payment.state;
              const summary=document.createElement('summary');summary.textContent=payment.label;details.append(summary);
              if(item.items.length>1){const count=document.createElement('small');count.textContent=item.items.length+' permohonan · tarikh dikira sekali';details.append(count);}
              for(const source of item.items){const button=document.createElement('button');button.type='button';button.className='btn-ghost';button.textContent=source.record?(source.record.visitorName||'Pelawat'):source.id;if(!DASHBOARD_PREVIEW_MODE)button.addEventListener('click',()=>openEditModalFor(source.id));else button.disabled=true;details.append(button);}
              group.append(details);td.append(group);
            });
          }
          tr.appendChild(td);
        });
        const totalCell = document.createElement('td');
        totalCell.className = 'parking-days-total';
        totalCell.innerHTML = `<strong>${unitItem.daySet.size} hari</strong><span>Penggunaan minggu ini</span>`;
        tr.appendChild(totalCell);
        tbody.appendChild(tr);
      });

      if (!visibleUnits.length) {
        const tr = document.createElement('tr');
        tr.innerHTML = `<td colspan="9" class="parking-matrix-empty">${currentFilter === 'over3' ? 'Tiada unit melebihi tiga hari dalam minggu ini.' : 'Tiada pendaftaran pelawat bermalam dalam minggu ini.'}</td>`;
        tbody.appendChild(tr);
      }

      table.appendChild(tbody);
      const tableWrap = document.createElement('div'); tableWrap.className = 'parking-matrix-wrap'; tableWrap.appendChild(table); calWrap.appendChild(tableWrap);
      if (totalPages > 1) {
        const pager = document.createElement('div'); pager.className = 'parking-monitor-pager';
        pager.innerHTML = `<button type="button" class="btn-ghost" ${pageNumber <= 1 ? 'disabled' : ''}>← Sebelumnya</button><span>Halaman ${pageNumber} daripada ${totalPages}</span><button type="button" class="btn-ghost" ${pageNumber >= totalPages ? 'disabled' : ''}>Seterusnya →</button>`;
        const pagerButtons = pager.querySelectorAll('button');
        pagerButtons[0].addEventListener('click', () => { renderParkingWeekCalendar.page = pageNumber - 1; renderParkingWeekCalendar(dateStr, {useCacheOnly:true}); });
        pagerButtons[1].addEventListener('click', () => { renderParkingWeekCalendar.page = pageNumber + 1; renderParkingWeekCalendar(dateStr, {useCacheOnly:true}); });
        calWrap.appendChild(pager);
      }

      // insert calendar after summary or top of page
      if (renderSequence !== parkingWeekRenderSequence) return;
      const existingCal = document.getElementById('parkingWeekCalendar');
      if (existingCal) existingCal.replaceWith(calWrap);
      else {
        const header = page.querySelector('.card.card-tight');
        if (header) header.parentNode.insertBefore(calWrap, header.nextSibling);
        else page.appendChild(calWrap);
      }

    } catch(err){
      if (renderSequence !== parkingWeekRenderSequence) return;
      console.error('[parking] renderParkingWeekCalendar err', err);
      const staleCalendar = document.getElementById('parkingWeekCalendar');
      if (staleCalendar) staleCalendar.remove();
      toast(err?.message || 'Laporan mingguan gagal dimuat. Sila cuba semula.', false);
    }
  }
  window.__renderParkingWeekCalendar = renderParkingWeekCalendar;

  /* ---------- Assign Lot transaction helpers ---------- */

  // helper: get yyyy-mm-dd from Timestamp or Date/string
  function dateKeyFromEta(eta) {
    if (!eta) return null;
    let d;
    if (eta.toDate) d = eta.toDate();
    else if (typeof eta === 'string') d = new Date(eta);
    else d = new Date(eta);
    if (isNaN(d.getTime())) return null;
    const yy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    return `${yy}-${mm}-${dd}`;
  }

  /**
   * Assign lot atomically using Firestore transaction.
   * Ensures no two responses get same lot for same date.
   */
  async function assignLotTransaction(responseId, lotId) {
    if (!responseId || !lotId) throw new Error('responseId dan lotId diperlukan');

    const responsesCol = collection(window.__FIRESTORE, 'responses');
    const respRef = doc(window.__FIRESTORE, 'responses', responseId);
    const auditCol = collection(window.__FIRESTORE, 'audit');

    try {
      const auditPayload = await runTransaction(window.__FIRESTORE, async (tx) => {
        // read response
        const respSnap = await tx.get(respRef);
        if (!respSnap.exists()) throw new Error('Rekod pendaftaran tidak ditemui');

        const respData = respSnap.data();
        const eta = respData.eta;
        const dateKey = dateKeyFromEta(eta);
        if (!dateKey) throw new Error('Tarikh masuk tidak sah pada rekod ini');

        // build range for that date
        const from = new Date(dateKey + 'T00:00:00');
        const to = new Date(from); to.setDate(to.getDate() + 1);

        // query other responses for same date with same lot
        const colRef = collection(window.__FIRESTORE, 'responses');
        const q = query(
          colRef,
          where('eta', '>=', Timestamp.fromDate(from)),
          where('eta', '<', Timestamp.fromDate(to)),
          where('parkingLot', '==', lotId)
        );

        const qSnap = await getDocs(q);
        const conflict = qSnap.docs.some(d => d.id !== responseId);
        if (conflict) throw new Error(`Lot ${lotId} sudah diambil untuk tarikh ${dateKey}`);

        // perform update
        const assignedBy = window.__AUTH && window.__AUTH.currentUser ? (window.__AUTH.currentUser.uid || window.__AUTH.currentUser.email) : 'unknown';
        tx.update(respRef, {
          parkingLot: lotId,
          assignedBy,
          assignedAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        });

        // prepare audit payload to write after tx
        return {
          ts: serverTimestamp(),
          userId: assignedBy,
          rowId: responseId,
          action: 'assign_parking_lot',
          details: {
            lot: lotId,
            eta: dateKey,
            hostUnit: respData.hostUnit || null,
            visitorName: respData.visitorName || null
          }
        };
      });

      // write audit after successful transaction
      try {
        await addDoc(auditCol, auditPayload);
      } catch (ae) {
        console.error('Gagal tulis audit selepas assign', ae);
      }
    } catch (err) {
      console.error('[assignLot] err', err);
      throw err;
    }
  }

  // UI handler wrapper
  async function onAssignButtonClicked(responseId, selectedLotId) {
    try {
      // optional: disable UI
      await assignLotTransaction(responseId, selectedLotId);
      toast(`Lot ${selectedLotId} berjaya diassign`);
      // update cache to reflect assigned lot immediately (snapshot will also sync)
      if (responseCache.date && Array.isArray(responseCache.rows)) {
        const idx = responseCache.rows.findIndex(r => r.id === responseId);
        if (idx !== -1) {
          responseCache.rows[idx] = Object.assign({}, responseCache.rows[idx], { parkingLot: selectedLotId, assignedAt: new Date() });
          renderSummaryWithSearch(responseCache.rows);
          renderCheckedInList(responseCache.rows.filter(r => r.status === 'Checked In'));
        }
      }
    } catch (err) {
      const msg = err && err.message ? err.message : 'Gagal assign lot';
      toast(`Gagal assign lot: ${msg}`);
    } finally {
      // optional: re-enable UI
    }
  }

  // expose assign function for UI usage
  window.assignLotTransaction = assignLotTransaction;
  window.onAssignButtonClicked = onAssignButtonClicked;

})();
