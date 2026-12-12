/* Inventario de equipos — Kardex instalable, funciona sin señal */
(() => {
'use strict';
const API = (window.INVENTARIO_API || '').trim();
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ESTADOS = ['Operativo','Prestado / en uso','En reparación','Dañado','Dado de baja'];
const MOTIVOS = {
  entrada: ['Ingreso adicional','Compra','Donación','Encontrado / recuperado','Devolución de préstamo','Ajuste de inventario'],
  salida: ['Préstamo','Entrega definitiva','Uso / consumo','Baja (daño o pérdida)','Ajuste de inventario'],
  cambio: ['Se dañó','Reparado','Revisión técnica','Enviado a reparación','Corrección']
};
const DEF_OPS = { categoria: ['Tecnología','Herramientas','Equipos dañados'], estado: ESTADOS };
const DEF_CAMPOS = [
  { k: 'categoria', l: 'Categoría' }, { k: 'marca', l: 'Marca' }, { k: 'modelo', l: 'Modelo' },
  { k: 'serie', l: 'Números de serie (uno por línea)' }, { k: 'codigo', l: 'Código de inventario' },
  { k: 'estado', l: 'Estado' }, { k: 'ubicacion', l: 'Ubicación' }, { k: 'responsable', l: 'Responsable' },
  { k: 'unidad', l: 'Unidad (unidades, cajas, rollos…)' }, { k: 'fecha', l: 'Fecha de adquisición' }, { k: 'notas', l: 'Notas' }
].map(c => Object.assign({ show: true, alta: false, tipo: DEF_OPS[c.k] ? 'lista' : 'texto', ops: (DEF_OPS[c.k] || []).slice() }, c));
const signo = t => t === 'salida' ? -1 : t === 'cambio' ? 0 : 1;
const estados = () => { const c = campos().find(x => x.k === 'estado'); return (c && c.ops && c.ops.length) ? c.ops : ESTADOS; };
const estCls = e => e==='Operativo'?'e-ok':e==='Prestado / en uso'?'e-uso':(e==='En reparación'||e==='Dañado')?'e-rep':'e-baja';
const foto = id => 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w600';
const imgTag = (src, cls) => src ? `<img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" ${cls ? `class="${cls}"` : ''} onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ph',id:this.id,textContent:'Foto sin cargar'}))">` : `<span class="ph">Sin foto</span>`;
/* fotos livianas: suficientes para reconocer el equipo (~40–80 KB) */
const FOTO_MAX = 800, FOTO_Q = 0.6;
const pad = n => String(n).padStart(2, '0');
const nowLocal = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };
const fmtF = s => { const m = String(s || '').match(/^(\d{4})-(\d\d)-(\d\d)[ T]?(\d\d:\d\d)?/); return m ? `${m[3]}/${m[2]}/${m[1]}${m[4] ? ' ' + m[4] : ''}` : String(s || ''); };
const norm = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/* ---------- almacenamiento local ---------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem('inv.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('inv.' + k, JSON.stringify(v)); } catch {} }
};
let idb = null, memOnly = false;
function openIdb() { return new Promise(ok => { try { const r = indexedDB.open('inventario', 2); r.onupgradeneeded = () => { const d = r.result; if (!d.objectStoreNames.contains('ops')) d.createObjectStore('ops', { keyPath: 'opId' }); if (!d.objectStoreNames.contains('meta')) d.createObjectStore('meta'); }; r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); } catch { ok(null); } }); }
function tx(store, mode, fn) { return new Promise((ok, ko) => { if (!idb) { ok(); return; } try { const t = idb.transaction(store, mode); const r = fn(t.objectStore(store)); t.oncomplete = () => ok(r && r.result); t.onerror = () => ko(t.error); } catch (e) { ko(e); } }); }
const cookie = k => (document.cookie.match('(?:^|; )' + k + '=([^;]*)') || [])[1] || '';

/* Identidad del teléfono: se guarda en 3 lugares para que la aprobación sea de una sola vez */
let deviceId = '', me = '', estado = '';
async function cargarIdentidad() {
  const meta = {};
  try { const v = await tx('meta', 'readonly', s => s.get('ident')); if (v) Object.assign(meta, v); } catch {}
  deviceId = LS.get('deviceId', '') || meta.deviceId || decodeURIComponent(cookie('invdev'));
  me = LS.get('nombre', '') || meta.nombre || '';
  estado = LS.get('estado', '') || meta.estado || '';
  if (!deviceId) deviceId = (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('')).replace(/-/g, '');
  guardarIdentidad();
}
function guardarIdentidad() {
  LS.set('deviceId', deviceId); LS.set('nombre', me); LS.set('estado', estado);
  try { document.cookie = 'invdev=' + encodeURIComponent(deviceId) + ';max-age=315360000;path=/;SameSite=Lax;Secure'; } catch {}
  tx('meta', 'readwrite', s => s.put({ deviceId, nombre: me, estado }, 'ident')).catch(() => {});
}
const corto = () => deviceId.slice(0, 6).toUpperCase();

let server = { items: LS.get('items', []), movs: LS.get('movs', []), config: LS.get('config', {}) };
let items = [], movs = [], ops = [];
const opUrls = new Map();
async function loadOps() { if (!idb) { memOnly = true; return; } try { ops = ((await tx('ops', 'readonly', s => s.getAll())) || []).sort((a, b) => a.t - b.t); } catch { memOnly = true; } }
async function putOp(op) { const i = ops.findIndex(o => o.opId === op.opId); if (i < 0) ops.push(op); else ops[i] = op; if (!memOnly) { try { await tx('ops', 'readwrite', s => s.put(op)); } catch { memOnly = true; } } }
async function dropOp(id) { ops = ops.filter(o => o.opId !== id); const u = opUrls.get(id); if (u) { URL.revokeObjectURL(u); opUrls.delete(id); } if (!memOnly) { try { await tx('ops', 'readwrite', s => s.delete(id)); } catch {} } }
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ---------- servidor ---------- */
async function api(action, extra, ms) {
  if (!API) throw { message: 'falta configurar el servidor' };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms || 45000);
  try {
    const r = await fetch(API, { method: 'POST', body: JSON.stringify(Object.assign({ action, deviceId }, extra || {})), signal: ctl.signal, redirect: 'follow' });
    const j = await r.json();
    if (!j.ok) {
      if (j.error === 'desconocido' && action !== 'register') expulsar('');
      else if (j.estado) { setEstado(j.estado); if (j.estado === 'bloqueado') expulsar('bloqueado'); }
      throw { message: j.error || 'error', code: j.error };
    }
    return j;
  } catch (e) {
    if (e && e.name === 'AbortError') throw { message: 'la conexión tardó demasiado' };
    if (e instanceof TypeError) throw { message: 'sin conexión' };
    throw e;
  } finally { clearTimeout(t); }
}
/* el administrador quitó o bloqueó este teléfono: se borra la copia local del inventario */
function expulsar(nuevo) {
  server = { items: [], movs: [], config: {} };
  ['items','movs','config'].forEach(k => LS.set(k, k === 'config' ? {} : []));
  estado = nuevo; guardarIdentidad(); route();
}
const okUser = () => estado === 'aprobado' || estado === 'admin';
function setEstado(e) { if (e && e !== estado) { estado = e; guardarIdentidad(); route(); } }
function guardarCopia() { tx('meta', 'readwrite', st => st.put({ items: server.items, movs: server.movs, config: server.config }, 'snap')).catch(() => {}); }
async function cargarCopia() {
  try { const v = await tx('meta', 'readonly', st => st.get('snap'));
    if (v) { if (!server.items.length && v.items) server.items = v.items; if (!server.movs.length && v.movs) server.movs = v.movs; if (!Object.keys(server.config).length && v.config) server.config = v.config; } } catch {}
}
function recibir(r) {
  if (r.items) { server.items = r.items; LS.set('items', r.items); }
  if (r.movs) { server.movs = r.movs; LS.set('movs', r.movs); }
  if (r.config && !LS.get('cfgDirty', false)) { server.config = r.config; LS.set('config', r.config); }
  guardarCopia();
}

/* ---------- pantalla de acceso ---------- */
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let pollT = null;
function route() {
  const ok = okUser();
  $('gate').hidden = ok; $('app').hidden = !ok;
  ['gInstall','gNew','gWait','gBlock','gConfig'].forEach(k => $(k).hidden = true);
  clearInterval(pollT);
  if (ok) { $('admBtn').hidden = $('cfgBtn').hidden = estado !== 'admin'; $('who').textContent = 'Registrando como ' + me + (estado === 'admin' ? ' · administrador' : ''); render(); syncUI(); return; }
  if (!API) { $('gConfig').hidden = false; return; }
  if (estado === 'bloqueado') { $('gBlock').hidden = false; return; }
  if (estado === 'pendiente') { $('gWait').hidden = false; $('gWho').textContent = me; $('gCode').textContent = corto(); pollT = setInterval(check, 20000); return; }
  if (isIOS && !standalone && !LS.get('skipInstall', false)) { $('gInstall').hidden = false; return; }
  $('gNew').hidden = false; $('gName').value = me;
}
$('gSkip').addEventListener('click', () => { LS.set('skipInstall', true); route(); });
$('gNew').addEventListener('submit', async e => {
  e.preventDefault();
  const n = $('gName').value.trim().replace(/\s+/g, ' ');
  if (n.length < 3) { $('gErr').textContent = 'Escribe tu nombre completo.'; return; }
  $('gSend').disabled = true; $('gErr').textContent = '';
  try {
    const tel = isIOS ? 'iPhone' : /android/i.test(navigator.userAgent) ? 'Android' : 'Otro';
    const r = await api('register', { nombre: n, telefono: tel + (standalone ? ' (app)' : ' (navegador)') });
    me = r.nombre; estado = r.estado; guardarIdentidad(); route();
    if (okUser()) refresh();
  } catch (err) { $('gErr').textContent = 'No se pudo enviar: ' + err.message + '. Necesitas señal para registrarte.'; }
  finally { $('gSend').disabled = false; }
});
async function check() {
  $('gWErr').textContent = '';
  try { const r = await api('status', {}, 20000); if (r.nombre) me = r.nombre; estado = r.estado; guardarIdentidad(); route(); if (okUser()) refresh(); }
  catch (err) { if (err.code === 'desconocido') { estado = ''; guardarIdentidad(); route(); } else $('gWErr').textContent = 'No se pudo revisar: ' + err.message; }
}
$('gCheck').addEventListener('click', check);
$('gRecheck').addEventListener('click', check);
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('a2hs').hidden = false; $('gA2hs').hidden = false; });
async function doInstall() { if (!installEvt) return; installEvt.prompt(); try { await installEvt.userChoice; } catch {} installEvt = null; $('a2hs').hidden = true; $('gA2hs').hidden = true; }
$('a2hs').addEventListener('click', doInstall); $('gA2hs').addEventListener('click', doInstall);

/* ---------- campos configurables ---------- */
function campos() {
  const cfg = Array.isArray(server.config.campos) ? server.config.campos : [];
  const out = [], seen = new Set();
  for (const c of cfg) { if (!c || !c.k || seen.has(c.k)) continue; seen.add(c.k); const d = DEF_CAMPOS.find(x => x.k === c.k) || {}; out.push(Object.assign({}, d, c)); }
  for (const d of DEF_CAMPOS) if (!seen.has(d.k)) out.push(Object.assign({}, d));
  return out;
}
const esExtra = k => k.startsWith('x_');
function getVal(it, k) { if (!it) return ''; if (esExtra(k)) { try { return (JSON.parse(it.extras || '{}') || {})[k] || ''; } catch { return ''; } } return it[k] ?? ''; }
function campoHTML(c) {
  const id = 'f_' + c.k, lab = `<label for="${id}">${esc(c.l)}</label>`;
  let inp;
  if (c.tipo === 'lista') {
    inp = (estado === 'admin' ? `<div class="selwrap"><select id="${id}" data-lista="${esc(c.k)}">${opcionesHTML(c, '')}</select><button type="button" class="addbtn" data-showadd="${esc(c.k)}" aria-label="Agregar opción a ${esc(c.l)}" title="Agregar opción">＋</button></div>` : `<select id="${id}" data-lista="${esc(c.k)}">${opcionesHTML(c, '')}</select>`) +
      (estado === 'admin' ? `<div class="addop" id="add_${esc(c.k)}" hidden><input placeholder="Nueva opción" aria-label="Nueva opción para ${esc(c.l)}"><button type="button" data-addop="${esc(c.k)}">Agregar</button></div>` : '');
  }
  else if (c.k === 'fecha') inp = `<input id="${id}" type="date">`;
  else if (c.k === 'serie' || c.k === 'notas') inp = `<textarea id="${id}"></textarea>`;
  else inp = `<input id="${id}" ${['categoria','marca','modelo','ubicacion','responsable','unidad'].includes(c.k) ? `list="dl_${c.k}"` : ''} autocomplete="off">`;
  return `<div class="f ${c.k === 'serie' || c.k === 'notas' ? 'full' : ''}">${lab}${inp}</div>`;
}

function opcionesHTML(c, actual) {
  const ops = (c.ops || []).filter(Boolean);
  const extra = actual && !ops.includes(actual) ? [actual] : [];
  return `<option value="">— Elegir —</option>` + [...ops, ...extra].map(o => `<option${o === actual ? ' selected' : ''}>${esc(o)}</option>`).join('') +
    (estado === 'admin' ? `<option value="__add">＋ Agregar opción…</option>` : '');
}
function setCampoVal(c, v) {
  const el = $('f_' + c.k); if (!el) return;
  if (c.tipo === 'lista') el.innerHTML = opcionesHTML(c, v);
  el.value = v || '';
}
/* el administrador agrega opciones desde el mismo formulario */
document.addEventListener('change', e => {
  const sel = e.target.closest && e.target.closest('select[data-lista]'); if (!sel) return;
  const box = $('add_' + sel.dataset.lista); if (!box) return;
  if (sel.value === '__add') { sel.value = ''; box.hidden = false; box.querySelector('input').focus(); }
});
document.addEventListener('click', e => {
  const sb = e.target.closest && e.target.closest('[data-showadd]');
  if (sb) { const box = $('add_' + sb.dataset.showadd); if (box) { box.hidden = false; box.querySelector('input').focus(); } return; }
  const b = e.target.closest && e.target.closest('[data-addop]'); if (!b) return;
  const k = b.dataset.addop, box = $('add_' + k), v = box.querySelector('input').value.trim(); if (!v) return;
  const cs = campos(), c = cs.find(x => x.k === k); if (!c) return;
  if (!c.ops.includes(v)) c.ops.push(v);
  guardarCampos(cs);
  setCampoVal(c, v); box.querySelector('input').value = ''; box.hidden = true;
});
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.closest || !e.target.closest('.addop')) return;
  e.preventDefault(); const btn = e.target.closest('.addop').querySelector('[data-addop]'); if (btn) btn.click();
});
function guardarCampos(cs) {
  const valor = cs.map(c => ({ k: c.k, l: c.l, show: !!c.show, alta: !!c.alta, tipo: c.tipo || 'texto', ops: c.tipo === 'lista' ? (c.ops || []).filter(Boolean) : [] }));
  server.config = Object.assign({}, server.config, { campos: valor }); LS.set('config', server.config); LS.set('cfgDirty', true);
  subirConfig();
}
async function subirConfig() {
  if (!LS.get('cfgDirty', false) || estado !== 'admin') return true;
  try { const r = await api('setConfig', { clave: 'campos', valor: server.config.campos }, 30000); LS.set('cfgDirty', false); recibir({ config: r.config }); return true; }
  catch { return false; }
}

/* ---------- unir servidor + pendientes ---------- */
function merge() {
  const map = new Map(server.items.filter(i => i.eliminado !== 'SI').map(i => [i.id, Object.assign({}, i)]));
  const mv = server.movs.filter(m => m.anulado !== 'SI').map(m => Object.assign({}, m));
  for (const o of ops) {
    if (o.kind === 'delete') { map.delete(o.id); continue; }
    if (o.kind === 'movEdit') { const m = mv.find(x => x.id === o.id); if (m) Object.assign(m, o.data, { _pend: true }); continue; }
    if (o.kind === 'mov') {
      const m = Object.assign({ id: o.id, registradoPor: me, registradoDev: deviceId, _pend: true }, o.data);
      if (o.photo) { if (!opUrls.has(o.opId)) opUrls.set(o.opId, URL.createObjectURL(o.photo)); m._firma = opUrls.get(o.opId); }
      mv.push(m); continue;
    }
    const base = map.get(o.id) || Object.assign({ id: o.id }, o.full || {});
    Object.assign(base, o.data, { _pend: true });
    if (o.photo) { if (!opUrls.has(o.opId)) opUrls.set(o.opId, URL.createObjectURL(o.photo)); base._img = opUrls.get(o.opId); }
    map.set(o.id, base);
  }
  movs = mv.filter(m => m.anulado !== 'SI').sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || String(a.registradoEn || '').localeCompare(String(b.registradoEn || '')));
  const st = {}, hay = new Set();
  for (const m of movs) { hay.add(m.equipoId); st[m.equipoId] = (st[m.equipoId] || 0) + signo(m.tipo) * (Number(m.cantidad) || 0); }
  items = [...map.values()].map(i => Object.assign(i, { _stock: hay.has(i.id) ? st[i.id] : (Number(i.cantidad) || 0) }));
}
const byId = id => items.find(i => i.id === id);

/* ---------- sincronización ---------- */
let syncing = false, lastErr = '', online = navigator.onLine !== false, justSynced = false;
function syncUI() {
  const n = ops.length, s = $('sync');
  let t = '', c = '';
  if (n && !online) { t = `Sin señal · ${n} cambio${n>1?'s':''} guardado${n>1?'s':''} en este teléfono. Se subirán solos al volver la conexión.`; c = 'off'; }
  else if (n && syncing) { t = `Subiendo ${n} cambio${n>1?'s':''}…`; c = 'busy'; }
  else if (n && lastErr) { t = `${n} cambio${n>1?'s':''} pendiente${n>1?'s':''}. No se pudo subir (${lastErr}). Se reintenta solo; tus datos siguen guardados en el teléfono.`; c = 'bad'; }
  else if (n) { t = `${n} cambio${n>1?'s':''} pendiente${n>1?'s':''} de subir.`; c = 'busy'; }
  else if (!online) { t = 'Sin señal · estás viendo la última copia guardada. Puedes seguir registrando.'; c = 'off'; }
  else if (justSynced) { t = 'Todo sincronizado ✓'; c = 'okk'; }
  if (n && memOnly) t += ' Este navegador no guarda en el teléfono: no cierres la app hasta que suba.';
  s.hidden = !t; s.className = c; $('syncTxt').textContent = t; $('syncNow').hidden = !n;
}
addEventListener('online', () => { online = true; syncUI(); sync(); });
addEventListener('offline', () => { online = false; syncUI(); });
$('syncNow').addEventListener('click', () => { online = navigator.onLine !== false; sync(); });
setInterval(() => { if (ops.length) sync(); else if (!document.hidden) refresh(true); }, 45000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) { ops.length ? sync() : refresh(true); } });
function toBase64(blob) { return new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1]); r.onerror = ko; r.readAsDataURL(blob); }); }

async function sync() {
  if (syncing || !ops.length || !API || !okUser()) return;
  syncing = true; lastErr = ''; syncUI();
  const avisos = [];
  try {
    for (const op of [...ops]) {
      const fld = op.photoField || 'fotoId';
      if (op.photo && !op.data[fld]) {
        const r = await api('photo', { opId: op.opId, data: await toBase64(op.photo) }, 90000);
        op.data[fld] = r.fotoId; op.photo = null; await putOp(op);
      }
    }
    while (ops.length) {
      const lote = ops.slice(0, 20).map(o => ({ opId: o.opId, kind: o.kind, id: o.id, data: o.data, prev: o.prev, full: o.full }));
      const r = await api('push', { ops: lote }, 90000);
      for (const x of r.results || []) { if (x.ok) { await dropOp(x.opId); if (x.aviso) avisos.push(x.aviso); } else { lastErr = x.error; } }
      recibir(r); render(); syncUI();
      if (lastErr) break;
    }
    if (!lastErr) { justSynced = true; setTimeout(() => { justSynced = false; syncUI(); }, 5000); }
  } catch (err) { lastErr = err.message || 'error'; if (err.code === 'no_autorizado') lastErr = 'este teléfono ya no tiene acceso'; }
  finally { syncing = false; syncUI(); if (avisos.length) note(avisos.join(' ')); subirConfig(); }
}
async function refresh(quiet) {
  if (!API || syncing || !okUser()) return;
  if (LS.get('cfgDirty', false)) await subirConfig();
  try { const r = await api('list', {}, 30000); recibir(r); setEstado(r.estado); render(); online = true; if (!quiet) { justSynced = true; syncUI(); setTimeout(() => { justSynced = false; syncUI(); }, 4000); } }
  catch (err) { if (!quiet) { lastErr = ops.length ? err.message : ''; syncUI(); } }
  if (ops.length) sync();
}
let nt; function note(t) { const m = $('msg'); m.textContent = t; m.className = 'err'; clearTimeout(nt); nt = setTimeout(() => { m.className = ''; m.textContent = ''; }, 15000); }

/* ---------- pestañas y listas ---------- */
let tab = 'eq';
function setTab(t) {
  tab = t; $('tabEq').setAttribute('aria-selected', t === 'eq'); $('tabKx').setAttribute('aria-selected', t === 'kx');
  $('toolsEq').hidden = $('list').hidden = t !== 'eq'; $('toolsKx').hidden = $('klist').hidden = t !== 'kx';
  render();
}
$('tabEq').addEventListener('click', () => setTab('eq')); $('tabKx').addEventListener('click', () => setTab('kx'));
function opts(sel, vals, label) { const cur = sel.value; sel.innerHTML = `<option value="">${esc(label)}</option>` + vals.map(v => `<option>${esc(v)}</option>`).join(''); sel.value = vals.includes(cur) ? cur : ''; }
const uniq = (arr, k) => [...new Set(arr.map(i => String(i[k] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
const dl = (id, vals) => { const e = $(id); if (e) e.innerHTML = vals.map(v => `<option value="${esc(v)}">`).join(''); };

function render() {
  merge();
  opts($('fCat'), uniq(items, 'categoria'), 'Todas las categorías');
  opts($('fUbi'), uniq(items, 'ubicacion'), 'Todas las ubicaciones');
  dl('nomList', uniq(items, 'nombre'));
  ['categoria','marca','modelo','ubicacion','responsable','unidad'].forEach(k => dl('dl_' + k, uniq(items, k)));
  dl('dl_contraparte', uniq(movs, 'contraparte')); dl('dl_destino', uniq(movs, 'destino'));
  const mes = nowLocal().slice(0, 7);
  $('sTot').textContent = items.length;
  $('sUni').textContent = items.reduce((a, i) => a + Math.max(0, i._stock), 0);
  $('sMes').textContent = movs.filter(m => String(m.fecha).slice(0, 7) === mes).length;
  $('sCero').textContent = items.filter(i => i._stock <= 0).length;
  if (tab === 'eq') renderEq(); else renderKx();
  if (!$('det').hidden && detId) showDet(detId);
}
function renderEq() {
  const q = norm($('q').value), c = $('fCat').value, u = $('fUbi').value;
  const codes = {}; for (const i of items) { const k = String(i.codigo || '').trim().toUpperCase(); if (k) codes[k] = (codes[k] || 0) + 1; }
  const vis = items.filter(i => (!c || i.categoria === c) && (!u || i.ubicacion === u) &&
    (!q || norm([i.nombre, i.marca, i.modelo, i.codigo, i.serie, i.responsable, i.ubicacion, i.notas, i.extras, idsEnStock(i.id).join(' ')].join(' ')).includes(q)))
    .sort((a, b) => String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es') || String(a.codigo || '').localeCompare(String(b.codigo || ''), 'es', { numeric: true }));
  if (!items.length) { $('list').innerHTML = `<div class="empty"><h3 style="margin-bottom:6px">Aún no hay equipos</h3>Pulsa «Agregar equipo»: solo nombre y cantidad.</div>`; return; }
  if (!vis.length) { $('list').innerHTML = `<div class="empty">Ningún equipo coincide con la búsqueda.</div>`; return; }
  $('list').innerHTML = vis.map(i => {
    const dup = i.codigo && codes[String(i.codigo).trim().toUpperCase()] > 1;
    return `<button class="it" data-id="${esc(i.id)}">
      ${imgTag(i._img || (i.fotoId ? foto(i.fotoId) : ''))}
      <span><h3>${esc(i.nombre || 'Sin nombre')}</h3>
      <span class="sub">${esc([i.marca, i.modelo].filter(Boolean).join(' · ') || i.categoria || '')}</span>
      <span class="meta">
        ${i._pend ? `<span class="chip pend">⏳ por subir</span>` : ''}
        ${chipsEstado(i.id)}
        ${i.codigo ? `<span class="chip ${dup ? 'dup' : ''}">${esc(i.codigo)}${dup ? ' · repetido' : ''}</span>` : ''}
        ${i.ubicacion ? `<span class="chip">📍 ${esc(i.ubicacion)}</span>` : ''}
      </span></span>
      <span class="stk ${i._stock <= 0 ? 'cero' : ''}"><b>${esc(i._stock)}</b>${esc(i.unidad || 'en stock')}</span></button>`;
  }).join('');
}
function mvHTML(m, conNombre, saldo) {
  const sal = m.tipo === 'salida', cam = m.tipo === 'cambio';
  const titulo = cam ? '⇄ ' + (m.motivo || 'Cambio de estado') : (sal ? '－ ' : '＋ ') + (m.motivo || (sal ? 'Salida' : 'Entrada'));
  const quien = m.contraparte ? (sal ? 'Para: ' : 'De: ') + m.contraparte : '';
  const est = cam ? `${m.estadoDe || '?'} → ${m.estado || '?'}` : (m.estado ? 'Estado: ' + m.estado : '');
  return `<button class="mv" data-mv="${esc(m.id)}">
    <span><span class="t ${cam ? '' : sal ? 'outc' : 'in'}">${esc(titulo)}</span>${m._pend ? ' <span class="chip pend">⏳</span>' : ''}${m.motivo === 'Entrega definitiva' ? ' <span class="chip">📄 constancia</span>' : ''}
      ${conNombre ? `<span class="sub" style="color:var(--ink);font-weight:600">${esc(m.nombre || (byId(m.equipoId) || {}).nombre || '')}</span>` : ''}
      <span class="sub">${esc([fmtF(m.fecha), quien, m.destino].filter(Boolean).join(' · '))}</span>
      ${est ? `<span class="sub" style="color:var(--ink)">${esc(est)}</span>` : ''}
      ${m.ids ? `<span class="sub">ID: ${esc(splitIds(m.ids).join(', ').slice(0, 160))}</span>` : ''}
      <span class="sub">Registró: ${esc(m.registradoPor || '—')}</span></span>
    <span class="q ${cam ? '' : sal ? 'outc' : 'in'}">${cam ? '⇄' : sal ? '−' : '+'}${esc(m.cantidad)}${saldo != null ? `<small>saldo ${esc(saldo)}</small>` : ''}</span></button>`;
}
function renderKx() {
  const q = norm($('kq').value), t = $('kTipo').value;
  const vis = movs.filter(m => (!t || m.tipo === t || m.motivo === t) &&
    (!q || norm([m.nombre, (byId(m.equipoId) || {}).nombre, m.contraparte, m.destino, m.notas, m.registradoPor, m.motivo, m.ids].join(' ')).includes(q))).slice().reverse();
  $('klist').innerHTML = vis.length ? vis.map(m => mvHTML(m, true)).join('') : `<div class="empty">No hay movimientos${q || t ? ' con ese filtro' : ' todavía'}.</div>`;
}
['q','fCat','fUbi','kq','kTipo'].forEach(k => $(k).addEventListener(k === 'q' || k === 'kq' ? 'input' : 'change', render));
$('list').addEventListener('click', e => { const b = e.target.closest('.it'); if (b) openDet(b.dataset.id); });
$('klist').addEventListener('click', e => { const b = e.target.closest('.mv'); if (b) openMv(b.dataset.mv); });

/* ---------- detalle del equipo ---------- */
let detId = null;
function openDet(id) { detId = id; showDet(id); $('det').hidden = false; document.body.style.overflow = 'hidden'; }
function closeDet() { $('det').hidden = true; detId = null; document.body.style.overflow = ''; }
function showDet(id) {
  const it = byId(id); if (!it) { closeDet(); return; }
  const src = it._img || (it.fotoId ? foto(it.fotoId) : '');
  const w = document.createElement('div'); w.innerHTML = imgTag(src); const el = w.firstElementChild; el.id = 'detImg'; const old = $('detImg') || document.querySelector('.dhead > :first-child'); if (old) old.replaceWith(el);
  $('detT').textContent = it.nombre || 'Sin nombre';
  $('detSub').textContent = [it.marca, it.modelo].filter(Boolean).join(' · ');
  $('detStk').textContent = it._stock; $('detStk').style.color = it._stock <= 0 ? 'var(--bad)' : '';
  $('detUni').textContent = (it.unidad || 'unidades') + ' en stock';
  $('detChips').innerHTML = [it._pend ? '<span class="chip pend">⏳ por subir</span>' : '', chipsEstado(id), it.codigo ? `<span class="chip">${esc(it.codigo)}</span>` : ''].join('');
  $('detKv').innerHTML = campos().filter(c => c.show && !['estado','codigo','marca','modelo'].includes(c.k)).map(c => { const v = getVal(it, c.k); return v ? `<dt>${esc(c.l)}</dt><dd>${esc(c.k === 'fecha' ? fmtF(v) : v)}</dd>` : ''; }).join('') +
    (it.creadoPor ? `<dt>Registrado por</dt><dd>${esc(it.creadoPor)} · ${esc(fmtF(it.creadoEn))}</dd>` : '');
  const { idEst } = desglose(id), enSt = Object.keys(idEst);
  $('detIds').innerHTML = enSt.length ? `<h3 class="sec">Unidades en bodega con ID (${enSt.length})</h3><div class="idchips">${enSt.map(v => `<span class="${estCls(idEst[v])}">${esc(v)}${idEst[v] !== 'Operativo' ? ' · ' + esc(idEst[v]) : ''}</span>`).join('')}</div>${it._stock > enSt.length ? `<div class="hint">${it._stock - enSt.length} unidad(es) sin ID</div>` : ''}` : '';
  const lista = movs.filter(m => m.equipoId === id);
  let s = 0; const saldos = lista.map(m => (s += signo(m.tipo) * (Number(m.cantidad) || 0)));
  $('detKx').innerHTML = lista.length ? lista.map((m, i) => mvHTML(m, false, saldos[i])).reverse().join('') : '<p class="hint">Sin movimientos todavía.</p>';
}
$('detClose').addEventListener('click', closeDet);
$('det').addEventListener('click', e => { if (e.target === $('det')) closeDet(); });
$('detIn').addEventListener('click', () => openMovForm(detId, 'entrada'));
$('detOut').addEventListener('click', () => openMovForm(detId, 'salida'));
$('detCam').addEventListener('click', () => openMovForm(detId, 'cambio'));
$('detEdit').addEventListener('click', () => { const it = byId(detId); if (it) openForm(it); });
$('detDup').addEventListener('click', () => { const it = byId(detId); if (it) { closeDet(); openForm(null, it); } });
$('detKx').addEventListener('click', e => { const b = e.target.closest('.mv'); if (b) openMv(b.dataset.mv); });

/* ---------- unidades con ID: ＋ agrega una fila y la cantidad se suma sola ---------- */
const splitIds = v => String(v || '').split(/\n/).map(x => x.trim()).filter(Boolean);
function udsRender(box, ids) {
  box.innerHTML = `<div class="uh"><b>ID de cada unidad</b><span class="hint"></span></div><div class="ul"></div><button type="button" class="uadd">＋ Agregar unidad</button>`;
  (ids || []).forEach(v => udsAddRow(box, v, false));
  udsCount(box);
}
function udsAddRow(box, v, focus) {
  const ul = box.querySelector('.ul'), n = ul.children.length + 1;
  const r = document.createElement('div'); r.className = 'ur';
  r.innerHTML = `<span>${n}.</span><input placeholder="ID, código o n.º de serie" autocomplete="off" autocapitalize="characters" aria-label="ID de la unidad ${n}"><button type="button" aria-label="Quitar unidad ${n}">✕</button>`;
  r.querySelector('input').value = v || '';
  ul.appendChild(r); if (focus) r.querySelector('input').focus(); udsCount(box);
}
function udsGet(box) { return [...new Set([...box.querySelectorAll('.ur input')].map(i => i.value.trim()).filter(Boolean))]; }
function udsCount(box) {
  box.querySelectorAll('.ur span').forEach((sp, i) => sp.textContent = (i + 1) + '.');
  const seen = {}; box.querySelectorAll('.ur input').forEach(i => { const v = i.value.trim(); i.classList.toggle('dupid', !!v && !!seen[v]); if (v) seen[v] = 1; });
  const cant = $(box.dataset.cant), ids = udsGet(box);
  if (ids.length) { cant.value = ids.length; cant.readOnly = true; } else cant.readOnly = false;
  box.querySelector('.uh .hint').textContent = ids.length ? `${ids.length} unidad${ids.length > 1 ? 'es' : ''} → cantidad ${ids.length}` : 'opcional · la cantidad se suma sola';
}
document.addEventListener('click', e => {
  if (!e.target.closest) return;
  const add = e.target.closest('.uds .uadd');
  if (add) { const box = add.closest('.uds'), rows = box.querySelectorAll('.ur input'); const last = rows[rows.length - 1]; if (last && !last.value.trim()) last.focus(); else udsAddRow(box, '', true); return; }
  const rm = e.target.closest('.uds .ur button');
  if (rm) { const box = rm.closest('.uds'); rm.closest('.ur').remove(); udsCount(box); }
});
document.addEventListener('input', e => { const box = e.target.closest && e.target.closest('.uds'); if (box) udsCount(box); });
document.addEventListener('keydown', e => {
  if (e.key !== 'Enter' || !e.target.closest || !e.target.closest('.uds .ur')) return;
  e.preventDefault(); const box = e.target.closest('.uds'), rows = [...box.querySelectorAll('.ur input')], i = rows.indexOf(e.target);
  if (i === rows.length - 1) { if (e.target.value.trim()) udsAddRow(box, '', true); } else rows[i + 1].focus();
});
/* IDs que están en bodega: entradas suman, salidas restan */
/* stock separado por estado (Operativo, Dañado…) y estado de cada ID */
function desglose(eqId) {
  const it = byId(eqId) || {}, base = it.estado || 'Operativo';
  const b = {}, idEst = {};
  const add = (e, n) => { e = e || base; b[e] = (b[e] || 0) + n; };
  for (const m of movs) {
    if (m.equipoId !== eqId) continue;
    const ids = splitIds(m.ids), n = Number(m.cantidad) || 0, sinId = Math.max(0, n - ids.length);
    if (m.tipo === 'salida') { ids.forEach(x => { add(idEst[x] || m.estado, -1); delete idEst[x]; }); add(m.estado, -sinId); }
    else if (m.tipo === 'cambio') { ids.forEach(x => { add(idEst[x] || m.estadoDe, -1); add(m.estado, 1); idEst[x] = m.estado || base; }); add(m.estadoDe, -sinId); add(m.estado, sinId); }
    else { ids.forEach(x => idEst[x] = m.estado || base); add(m.estado, n); }
  }
  Object.keys(b).forEach(k => { if (!b[k]) delete b[k]; });
  return { b, idEst };
}
function idsEnStock(eqId) { return Object.keys(desglose(eqId).idEst); }
const chipsEstado = (eqId) => { const { b } = desglose(eqId); return Object.keys(b).filter(k => b[k] > 0).map(k => `<span class="chip ${estCls(k)}">${esc(b[k])} ${esc(k)}</span>`).join(''); };
function idsRepetidos(ids, exceptoEq) {
  const out = [];
  for (const it of items) { const st = new Set(idsEnStock(it.id)); for (const v of ids) if (st.has(v)) out.push(`${v} (ya está en «${it.nombre}»)`); }
  return out;
}

/* ---------- formulario de equipo ---------- */
let editing = null, photoBlob = null, photoUrl = null;
function nextCode() {
  const ini = norm(me).replace(/[^a-z\s]/g, '').split(' ').filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const pre = 'EQ-' + (ini ? ini + '-' : '');
  let max = 0; for (const i of items) { const s = String(i.codigo || ''); const m = s.match(/(\d+)$/); if (s.startsWith(pre) && m) max = Math.max(max, +m[1]); }
  return pre + String(max + 1).padStart(3, '0');
}
function construirCampos(nuevo) {
  const cs = campos().filter(c => c.show);
  const alta = nuevo ? cs.filter(c => c.alta) : [];
  const resto = nuevo ? cs.filter(c => !c.alta) : cs;
  $('altaFields').innerHTML = alta.map(campoHTML).join('');
  $('altaFields').hidden = !alta.length;
  $('moreFields').innerHTML = resto.map(campoHTML).join('');
  $('moreSum').textContent = nuevo ? 'Más datos (opcional): serie, marca, ubicación…' : 'Datos del equipo';
  $('moreBox').open = !nuevo;
  cs.forEach(c => { const el = $('f_' + c.k); if (el) el.addEventListener('input', () => el.classList.remove('filled')); });
  ['marca','modelo'].forEach(k => { const el = $('f_' + k); if (el) el.addEventListener('input', updLink); });
}
const KEEP_NO = ['codigo','serie','fotoId'];
$('keep').checked = LS.get('keep', false);
$('keep').addEventListener('change', () => { LS.set('keep', $('keep').checked); if (!editing) fillNew($('keep').checked ? LS.get('ultimo', null) : null); });
function fillNew(src) {
  $('nombre').value = ''; $('nombre').classList.remove('filled'); $('cantidad').value = 1;
  for (const c of campos()) { setCampoVal(c, ''); const el = $('f_' + c.k); if (el) el.classList.remove('filled'); }
  if ($('f_estado')) setCampoVal(campos().find(c => c.k === 'estado'), 'Operativo');
  if ($('f_codigo')) $('f_codigo').value = nextCode();
  if (src) {
    if (src.nombre) { $('nombre').value = src.nombre; $('nombre').classList.add('filled'); }
    for (const c of campos()) { if (KEEP_NO.includes(c.k)) continue; const el = $('f_' + c.k), v = getVal(src, c.k); if (el && v) { setCampoVal(c, v); el.classList.add('filled'); } }
  }
  updLink(); showMatches();
}
$('clearF').addEventListener('click', () => { if (!editing) { fillNew(null); $('nombre').focus(); } });
function updLink() {
  const t = [$('f_marca') && $('f_marca').value, $('f_modelo') && $('f_modelo').value, $('nombre').value].map(s => String(s || '').trim()).filter(Boolean).join(' ');
  $('gLink').href = 'https://www.google.com/search?q=' + encodeURIComponent(t || 'equipo');
}
function showMatches() {
  const box = $('matchBox'); const q = norm($('nombre').value);
  if (editing || q.length < 3) { box.hidden = true; return; }
  const ms = items.filter(i => { const n = norm(i.nombre); return n === q || n.includes(q) || q.includes(n); }).slice(0, 4);
  if (!ms.length) { box.hidden = true; return; }
  box.hidden = false;
  box.innerHTML = `<div class="match"><span class="hint">¿Ya existe? Toca para <b>sumar</b> la cantidad a ese equipo en vez de crear uno nuevo:</span>` +
    ms.map(i => `<button type="button" data-sum="${esc(i.id)}">＋ Sumar a «${esc(i.nombre)}»${i.marca || i.modelo ? ' · ' + esc([i.marca, i.modelo].filter(Boolean).join(' ')) : ''} — stock ${esc(i._stock)}</button>`).join('') + `</div>`;
}
$('nombre').addEventListener('input', () => { $('nombre').classList.remove('filled'); updLink(); showMatches(); });
$('matchBox').addEventListener('click', e => {
  const b = e.target.closest('[data-sum]'); if (!b) return;
  const ids = udsGet($('fUds')), cant = ids.length || Math.max(1, parseInt($('cantidad').value, 10) || 1);
  const est = $('fEstU').value; closeForm(); openMovForm(b.dataset.sum, 'entrada', cant, null, ids); estOpts($('mEst'), estados(), est);
});
function setPrev(src) {
  const p = $('prev'); let n;
  if (src) { n = document.createElement('img'); n.src = src; n.alt = 'Foto del equipo'; n.referrerPolicy = 'no-referrer'; }
  else { n = document.createElement('div'); n.className = 'ph'; n.textContent = 'Sin foto'; }
  n.id = 'prev'; p.replaceWith(n);
}
function openForm(it, copyFrom) {
  editing = it ? Object.assign({}, it) : null; photoBlob = null; if (photoUrl) { URL.revokeObjectURL(photoUrl); photoUrl = null; }
  construirCampos(!it);
  $('dTitle').textContent = it ? 'Editar equipo' : copyFrom ? 'Nuevo equipo (copia)' : 'Nuevo equipo';
  $('cantWrap').hidden = !!it; $('keepRow').hidden = !!it; $('matchBox').hidden = true;
  $('fUds').hidden = $('fEstUW').hidden = !!it; if (!it) { udsRender($('fUds'), []); estOpts($('fEstU'), estados(), 'Operativo'); } delete $('fMsg').dataset.ok;
  if (it) {
    $('nombre').value = it.nombre || '';
    for (const c of campos()) { setCampoVal(c, getVal(it, c.k)); const el = $('f_' + c.k); if (el) el.classList.remove('filled'); }
  } else fillNew(copyFrom || ($('keep').checked ? LS.get('ultimo', null) : null));
  if (copyFrom) $('cantidad').value = 1;
  setPrev(it ? (it._img || (it.fotoId ? foto(it.fotoId) : null)) : null);
  $('delBtn').hidden = !it; $('confirm').hidden = true; $('fMsg').textContent = '';
  $('stamp').textContent = it && it.actualizadoEn ? `Última actualización: ${fmtF(it.actualizadoEn)} por ${it.actualizadoPor || '—'}` : '';
  updLink();
  $('ov').hidden = false; document.body.style.overflow = 'hidden';
  if (!it) setTimeout(() => $('nombre').focus(), 50);
}
function closeForm() { closeCam(); $('ov').hidden = true; editing = null; document.body.style.overflow = $('det').hidden ? '' : 'hidden'; }
$('addBtn').addEventListener('click', () => openForm(null));
$('fab').addEventListener('click', () => openForm(null));
$('cancel').addEventListener('click', closeForm);
$('ov').addEventListener('click', e => { if (e.target === $('ov')) closeForm(); });

async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
    const s = Math.min(1, FOTO_MAX / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(ok => c.toBlob(b => ok(b || file), 'image/jpeg', FOTO_Q));
  } catch { return file; } finally { URL.revokeObjectURL(url); }
}
function setPhoto(blob) { photoBlob = blob; if (photoUrl) URL.revokeObjectURL(photoUrl); photoUrl = URL.createObjectURL(blob); setPrev(photoUrl); }
async function onPick(e) { const f = e.target.files && e.target.files[0]; e.target.value = ''; if (f) setPhoto(await shrink(f)); }
$('gal').addEventListener('change', onPick); $('cam').addEventListener('change', onPick);

/* Cámara propia */
let stream = null, facing = 'environment';
async function startCam() {
  stopCam();
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
  $('vid').srcObject = stream; await $('vid').play().catch(() => {});
}
function stopCam() { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } $('vid').srcObject = null; }
function closeCam() { stopCam(); $('camV').hidden = true; }
$('camBtn').addEventListener('click', async () => {
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { $('cam').click(); return; }
  $('camV').hidden = false;
  try { await startCam(); } catch { closeCam(); $('cam').click(); }
});
$('camFlip').addEventListener('click', async () => { facing = facing === 'environment' ? 'user' : 'environment'; try { await startCam(); } catch {} });
$('camX').addEventListener('click', closeCam);
$('shot').addEventListener('click', async () => {
  const v = $('vid'); if (!v.videoWidth) return;
  const s = Math.min(1, FOTO_MAX / Math.max(v.videoWidth, v.videoHeight));
  const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * s); c.height = Math.round(v.videoHeight * s);
  c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
  const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', FOTO_Q));
  closeCam(); if (blob) setPhoto(blob);
});
document.addEventListener('visibilitychange', () => { if (document.hidden && stream) closeCam(); });
$('lens').addEventListener('click', async () => {
  let blob = photoBlob;
  if (!blob && editing && editing._img) { try { blob = await (await fetch(editing._img)).blob(); } catch {} }
  if (blob) {
    const file = new File([blob], 'equipo.jpg', { type: 'image/jpeg' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file] }); return; } catch (err) { if (err && err.name === 'AbortError') return; } }
  }
  $('fMsg').textContent = blob ? 'Este teléfono no permite compartir la foto: abre la app de Google → Lens y elige la foto.' : 'Primero toma la foto. Luego elige «Google» en el menú para buscarla con Lens.';
});

$('form').addEventListener('submit', async e => {
  e.preventDefault();
  const nombre = $('nombre').value.trim().replace(/\s+/g, ' ');
  if (!nombre) { $('fMsg').textContent = 'Falta el nombre.'; $('nombre').focus(); return; }
  const data = { nombre }, extras = {};
  for (const c of campos()) { const el = $('f_' + c.k); if (!el) continue; const v = el.value === '__add' ? '' : String(el.value).trim(); if (esExtra(c.k)) { if (v) extras[c.k] = v; } else data[c.k] = v; }
  const now = Date.now(); const nuevas = [];
  if (!editing) {
    const rep = idsRepetidos(udsGet($('fUds')));
    if (rep.length && !$('fMsg').dataset.ok) { $('fMsg').textContent = 'Estos ID ya están registrados: ' + rep.join(', ') + '. Toca Guardar otra vez para registrar igual.'; $('fMsg').dataset.ok = '1'; return; }
    if (Object.keys(extras).length) data.extras = JSON.stringify(extras);
    if (!data.codigo) data.codigo = nextCode();
    data.fotoId = '';
    const id = uid('eq_');
    nuevas.push({ opId: uid('op_'), t: now, kind: 'set', id, data, photo: photoBlob || null });
    const ids = udsGet($('fUds'));
    const cant = ids.length || Math.max(0, parseInt($('cantidad').value, 10) || 0);
    if (cant > 0) nuevas.push({ opId: uid('op_'), t: now + 1, kind: 'mov', id: uid('mv_'), data: { equipoId: id, tipo: 'entrada', motivo: 'Inventario inicial', cantidad: String(cant), ids: ids.join('\n'), estado: $('fEstU').value || 'Operativo', fecha: nowLocal().replace('T', ' ') } });
    const ult = Object.assign({}, data); if (Object.keys(extras).length) ult.extras = JSON.stringify(extras); LS.set('ultimo', ult);
  } else if (ops.find(o => o.kind === 'set' && o.id === editing.id)) {
    /* equipo que todavía no se sube: se corrige el mismo registro pendiente */
    const op = ops.find(o => o.kind === 'set' && o.id === editing.id);
    let oldEx = {}; try { oldEx = JSON.parse(op.data.extras || '{}') || {}; } catch {}
    Object.assign(op.data, data);
    const ex = Object.assign({}, oldEx, extras); if (Object.keys(ex).length) op.data.extras = JSON.stringify(ex);
    if (photoBlob) { op.photo = photoBlob; op.data.fotoId = ''; }
    try { await putOp(op); } catch (err) { $('fMsg').textContent = 'No se pudo guardar en el teléfono: ' + (err && err.message || ''); return; }
    photoBlob = null; closeForm(); render(); syncUI(); sync(); return;
  } else {
    let oldEx = {}; try { oldEx = JSON.parse(editing.extras || '{}') || {}; } catch {}
    const exStr = JSON.stringify(Object.assign({}, oldEx, extras));
    const changed = {};
    for (const k of Object.keys(data)) if (String(data[k] ?? '') !== String(editing[k] ?? '')) changed[k] = data[k];
    if (exStr !== JSON.stringify(oldEx) && (Object.keys(extras).length || Object.keys(oldEx).length)) changed.extras = exStr;
    if (photoBlob) changed.fotoId = '';
    if (!Object.keys(changed).length) { closeForm(); return; }
    const prev = {}; for (const k of Object.keys(changed)) prev[k] = editing[k] ?? '';
    const full = {}; for (const k of ['codigo','nombre','categoria','marca','modelo','serie','estado','ubicacion','responsable','unidad','fecha','notas','fotoId','extras']) full[k] = editing[k] ?? '';
    nuevas.push({ opId: uid('op_'), t: now, kind: 'update', id: editing.id, data: changed, prev, full, photo: photoBlob || null });
  }
  try { for (const o of nuevas) await putOp(o); } catch (err) { $('fMsg').textContent = 'No se pudo guardar en el teléfono: ' + (err && err.message || ''); return; }
  photoBlob = null; closeForm(); render(); syncUI(); sync();
});
$('delBtn').addEventListener('click', () => $('confirm').hidden = false);
$('delNo').addEventListener('click', () => $('confirm').hidden = true);
$('delYes').addEventListener('click', async () => {
  if (!editing) return;
  const id = editing.id, enServidor = server.items.some(i => i.id === id);
  for (const o of ops.filter(o => o.id === id || (o.kind === 'mov' && o.data.equipoId === id))) if (!enServidor) await dropOp(o.opId);
  if (enServidor) await putOp({ opId: uid('op_'), t: Date.now(), kind: 'delete', id, data: {} });
  closeForm(); closeDet(); render(); syncUI(); sync();
});

/* ---------- entradas y salidas ---------- */
let movEq = null, movTipo = 'entrada', firmaOk = false, movEdit = null;
function openMovForm(eqId, tipo, cant, editM, ids) {
  const it = byId(eqId); if (!it) return;
  movEq = eqId; movEdit = editM || null; $('mMsg').textContent = ''; delete $('mMsg').dataset.ok;
  udsRender($('mUds'), ids || (editM ? splitIds(editM.ids) : []));
  $('mCant').value = cant || 1; $('mCon').value = ''; $('mDes').value = ''; $('mNotas').value = ''; $('mFecha').value = nowLocal();
  setTipo(tipo || 'entrada');
  if (movEdit) {
    const m = movEdit;
    if (!MOTIVOS[m.tipo].includes(m.motivo) && m.motivo) $('mMot').insertAdjacentHTML('afterbegin', `<option>${esc(m.motivo)}</option>`);
    $('mMot').value = m.motivo || ''; $('mCant').value = m.cantidad; $('mCon').value = m.contraparte || ''; $('mDes').value = m.destino || ''; $('mNotas').value = m.notas || '';
    $('mFecha').value = String(m.fecha || '').replace(' ', 'T').slice(0, 16);
    if (m.estado) estOpts($('mEst'), estados(), m.estado); if (m.estadoDe) estOpts($('mEstDe'), estados(), m.estadoDe);
    $('mT').textContent = 'Editar movimiento · ' + (it.nombre || ''); $('firmaBox').hidden = true; $('mSave').textContent = 'Guardar cambios';
  }
  $('mov').hidden = false; document.body.style.overflow = 'hidden';
}
function estOpts(sel, lista, val) { sel.innerHTML = lista.map(e => `<option>${esc(e)}</option>`).join(''); if (val && !lista.includes(val)) sel.insertAdjacentHTML('beforeend', `<option>${esc(val)}</option>`); sel.value = val || lista[0] || ''; }
function setTipo(t) {
  movTipo = t; const it = byId(movEq) || {};
  $('mIn').setAttribute('aria-pressed', t === 'entrada'); $('mOut').setAttribute('aria-pressed', t === 'salida'); $('mCam').setAttribute('aria-pressed', t === 'cambio');
  $('mT').textContent = (movEdit ? 'Editar movimiento · ' : t === 'entrada' ? 'Entrada · ' : t === 'salida' ? 'Salida · ' : 'Cambiar estado · ') + (it.nombre || '');
  const { b } = desglose(movEq), conStock = estados().filter(e => b[e] > 0).concat(Object.keys(b).filter(e => b[e] > 0 && !estados().includes(e)));
  $('mEstDeW').hidden = t !== 'cambio';
  $('mEstL').textContent = t === 'entrada' ? 'Estado de estas unidades' : t === 'salida' ? 'Estado de lo que sale' : 'Pasa a estado';
  if (t === 'cambio') { estOpts($('mEstDe'), conStock.length ? conStock : estados(), conStock[0]); estOpts($('mEst'), estados(), estados().find(e => e !== $('mEstDe').value)); }
  else estOpts($('mEst'), t === 'salida' && conStock.length ? conStock : estados(), t === 'salida' ? conStock[0] : 'Operativo');
  $('mConW').hidden = $('mDesW').hidden = t === 'cambio';
  $('mMot').innerHTML = MOTIVOS[t].map(m => `<option>${esc(m)}</option>`).join('');
  $('mConL').textContent = t === 'entrada' ? 'Recibido de (persona o proveedor)' : 'Entregado a (quién recibe)';
  $('mDesL').textContent = t === 'entrada' ? 'Lugar donde se guarda' : 'Destino / proyecto';
  $('mStk').textContent = `Stock actual: ${it._stock ?? 0} ${it.unidad || 'unidades'}`;
  const { idEst } = desglose(movEq);
  const disp = ((t === 'salida' || t === 'cambio') && !movEdit) ? Object.keys(idEst) : [];
  $('mDisp').hidden = !disp.length; $('mUds').hidden = !!disp.length;
  if (disp.length) {
    $('mDisp').innerHTML = `<div class="uh"><b>${t === 'cambio' ? '¿Cuáles cambian de estado?' : '¿Cuáles salen?'}</b> <span class="hint">marca los ID · la cantidad se cuenta sola</span></div><div class="dl">${disp.map(v => `<label><input type="checkbox" value="${esc(v)}" data-est="${esc(idEst[v])}"> ${esc(v)}${idEst[v] !== 'Operativo' ? ` <small class="${estCls(idEst[v])}">${esc(idEst[v])}</small>` : ''}</label>`).join('')}</div><button type="button" id="mAll" style="min-height:36px;font-size:14px">Marcar todos</button>`;
    $('mCant').readOnly = false;
  } else udsCount($('mUds'));
  $('mSave').textContent = t === 'entrada' ? 'Registrar entrada' : t === 'salida' ? 'Registrar salida' : 'Cambiar estado';
  motivoUI();
}
function motivoUI() {
  if (movTipo === 'cambio' && !movEdit) { const dest = { 'Se dañó': 'Dañado', 'Reparado': 'Operativo', 'Enviado a reparación': 'En reparación' }[$('mMot').value]; if (dest && dest !== $('mEstDe').value) estOpts($('mEst'), estados(), dest); }
  if (movEdit) { $('firmaBox').hidden = true; $('mSave').textContent = 'Guardar cambios'; return; }
  const ent = $('mMot').value === 'Entrega definitiva';
  $('firmaBox').hidden = !ent;
  if (ent) { setTimeout(initFirma, 30); $('mSave').textContent = 'Registrar entrega y generar constancia'; }
  else $('mSave').textContent = movTipo === 'entrada' ? 'Registrar entrada' : movTipo === 'salida' ? 'Registrar salida' : 'Cambiar estado';
}
$('mDisp').addEventListener('change', () => { const ch = $('mDisp').querySelectorAll('input:checked'), n = ch.length;
  if (n) { const e = ch[0].dataset.est; if (movTipo === 'cambio') { estOpts($('mEstDe'), [...new Set([e, ...estados()])], e); } else if (movTipo === 'salida') estOpts($('mEst'), [...new Set([e, ...estados()])], e); } if (n) { $('mCant').value = n; $('mCant').readOnly = true; } else $('mCant').readOnly = false; });
$('mDisp').addEventListener('click', e => { if (e.target.id !== 'mAll') return; const cb = $('mDisp').querySelectorAll('input'); const todos = [...cb].every(c => c.checked); cb.forEach(c => c.checked = !todos); $('mDisp').dispatchEvent(new Event('change')); });
$('mIn').addEventListener('click', () => setTipo('entrada'));
$('mOut').addEventListener('click', () => setTipo('salida'));
$('mCam').addEventListener('click', () => setTipo('cambio'));
$('mMot').addEventListener('change', motivoUI);
function closeMov() { $('mov').hidden = true; document.body.style.overflow = $('det').hidden ? '' : 'hidden'; }
$('mCancel').addEventListener('click', closeMov);
$('mov').addEventListener('click', e => { if (e.target === $('mov')) closeMov(); });

/* firma */
let fctx = null, drawing = false;
function initFirma() {
  const c = $('firma'); const r = c.getBoundingClientRect(); const dpr = window.devicePixelRatio || 1;
  c.width = Math.round(r.width * dpr); c.height = Math.round(r.height * dpr);
  fctx = c.getContext('2d'); fctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  fctx.fillStyle = '#fff'; fctx.fillRect(0, 0, r.width, r.height);
  fctx.strokeStyle = '#111'; fctx.lineWidth = 2.4; fctx.lineCap = 'round'; fctx.lineJoin = 'round';
  firmaOk = false;
}
const pos = (e) => { const r = $('firma').getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
$('firma').addEventListener('pointerdown', e => { if (!fctx) return; drawing = true; $('firma').setPointerCapture(e.pointerId); const [x, y] = pos(e); fctx.beginPath(); fctx.moveTo(x, y); });
$('firma').addEventListener('pointermove', e => { if (!drawing) return; const [x, y] = pos(e); fctx.lineTo(x, y); fctx.stroke(); firmaOk = true; });
['pointerup','pointercancel','pointerleave'].forEach(ev => $('firma').addEventListener(ev, () => { drawing = false; }));
$('firmaClr').addEventListener('click', initFirma);

$('mForm').addEventListener('submit', async e => {
  e.preventDefault();
  const it = byId(movEq); if (!it) return;
  const cant = parseInt($('mCant').value, 10);
  if (!(cant > 0)) { $('mMsg').textContent = 'Escribe una cantidad mayor que 0.'; return; }
  const motivo = $('mMot').value, con = $('mCon').value.trim();
  const ids = !$('mDisp').hidden ? [...$('mDisp').querySelectorAll('input:checked')].map(c => c.value) : udsGet($('mUds'));
  if (movTipo === 'entrada' && !movEdit && ids.length && !$('mMsg').dataset.ok) {
    const rep = idsRepetidos(ids);
    if (rep.length) { $('mMsg').textContent = 'Estos ID ya están en bodega: ' + rep.join(', ') + '. Toca de nuevo para registrar igual.'; $('mMsg').dataset.ok = '1'; return; }
  }
  const est = $('mEst').value, estDe = movTipo === 'cambio' ? $('mEstDe').value : '';
  if (movTipo === 'cambio' && est === estDe) { $('mMsg').textContent = 'Elige un estado distinto al actual.'; return; }
  if (movTipo === 'salida' && motivo === 'Entrega definitiva' && !con) { $('mMsg').textContent = 'Para la constancia escribe a quién se entrega.'; $('mCon').focus(); return; }
  if (movEdit) {
    const m = movEdit, nuevo = { fecha: ($('mFecha').value || '').replace('T', ' '), tipo: movTipo, motivo, cantidad: String(cant), contraparte: con, destino: $('mDes').value.trim(), notas: $('mNotas').value.trim(), ids: ids.join('\n'), estado: est, estadoDe: estDe };
    const data = {}; for (const k of Object.keys(nuevo)) if (String(nuevo[k]) !== String(m[k] ?? '')) data[k] = nuevo[k];
    const pend = ops.find(o => o.kind === 'mov' && o.id === m.id);
    if (pend) { Object.assign(pend.data, nuevo); await putOp(pend); render(); syncUI(); sync(); }
    else if (Object.keys(data).length) { await putOp({ opId: uid('op_'), t: Date.now(), kind: 'movEdit', id: m.id, data }); render(); syncUI(); sync(); }
    movEdit = null; closeMov(); return;
  }
  { const { b } = desglose(it.id), origen = movTipo === 'cambio' ? estDe : est, hay = b[origen] || 0;
    if ((movTipo === 'salida' || movTipo === 'cambio') && !ids.length && cant > hay && !$('mMsg').dataset.ok) { $('mMsg').textContent = `Solo hay ${hay} en estado «${origen}». Toca de nuevo para registrar igual.`; $('mMsg').dataset.ok = '1'; return; } }
  delete $('mMsg').dataset.ok;
  let firma = null;
  if (!$('firmaBox').hidden && firmaOk) firma = await new Promise(ok => $('firma').toBlob(ok, 'image/jpeg', 0.85));
  const id = uid('mv_');
  const op = { opId: uid('op_'), t: Date.now(), kind: 'mov', id, photo: firma, photoField: 'firmaId',
    data: { equipoId: it.id, tipo: movTipo, motivo, cantidad: String(cant), ids: ids.join('\n'), estado: est, estadoDe: estDe, contraparte: con, destino: $('mDes').value.trim(), notas: $('mNotas').value.trim(), fecha: ($('mFecha').value || nowLocal()).replace('T', ' '), firmaId: '' } };
  await putOp(op);
  closeMov(); render(); syncUI(); sync();
  if (motivo === 'Entrega definitiva') openMv(id);
});

/* ---------- constancia / detalle de movimiento ---------- */
let consMv = null;
function openMv(id) {
  merge(); const m = movs.find(x => x.id === id); if (!m) return;
  consMv = m; const it = byId(m.equipoId) || {};
  const sal = m.tipo === 'salida', ent = m.motivo === 'Entrega definitiva';
  const firmaSrc = m._firma || (m.firmaId ? foto(m.firmaId) : '');
  $('cons').innerHTML = `<h2 id="consT">${ent ? 'Constancia de entrega' : sal ? 'Salida de equipo' : m.tipo === 'cambio' ? 'Cambio de estado' : 'Entrada de equipo'}</h2>
    <div style="font-size:13px;color:#555">N.º ${esc(String(m.id).replace(/^mv_/, '').toUpperCase())}</div>
    <dl class="kv">
      <dt>Fecha</dt><dd>${esc(fmtF(m.fecha))}</dd>
      <dt>Equipo</dt><dd>${esc(it.nombre || m.nombre || '')}${it.marca || it.modelo ? ' — ' + esc([it.marca, it.modelo].filter(Boolean).join(' ')) : ''}</dd>
      ${it.codigo || m.codigo ? `<dt>Código</dt><dd>${esc(it.codigo || m.codigo)}</dd>` : ''}
      ${it.serie ? `<dt>N.º de serie</dt><dd>${esc(it.serie)}</dd>` : ''}
      <dt>Cantidad</dt><dd><b>${esc(m.cantidad)}</b> ${esc(it.unidad || '')}</dd>
      ${m.tipo === 'cambio' ? `<dt>Estado</dt><dd>${esc(m.estadoDe || '')} → ${esc(m.estado || '')}</dd>` : m.estado ? `<dt>Estado</dt><dd>${esc(m.estado)}</dd>` : ''}
      ${m.ids ? `<dt>ID de las unidades</dt><dd>${esc(splitIds(m.ids).join(', '))}</dd>` : ''}
      <dt>Motivo</dt><dd>${esc(m.motivo || (sal ? 'Salida' : 'Entrada'))}</dd>
      <dt>${sal ? 'Entregado por' : 'Recibido por'}</dt><dd>${esc(m.registradoPor || me)}</dd>
      ${m.contraparte ? `<dt>${sal ? 'Recibido por' : 'Entregado por'}</dt><dd>${esc(m.contraparte)}</dd>` : ''}
      ${m.destino ? `<dt>${sal ? 'Destino' : 'Lugar'}</dt><dd>${esc(m.destino)}</dd>` : ''}
      ${m.notas ? `<dt>Observaciones</dt><dd>${esc(m.notas)}</dd>` : ''}
    </dl>
    ${firmaSrc ? `<div style="font-size:13px;color:#555">Firma de quien recibe</div><img class="sig" src="${esc(firmaSrc)}" alt="Firma" referrerpolicy="no-referrer">` : ent ? '<div style="font-size:13px;color:#555;margin-top:14px">Firma: ______________________</div>' : ''}`;
  $('consPend').textContent = m._pend ? '⏳ Guardada en el teléfono, se sube al sincronizar' : '';
  const propio = m._pend || (m.registradoDev ? m.registradoDev === deviceId : m.registradoPor === me);
  $('consAdm').hidden = !(estado === 'admin' || propio); $('anuConf').hidden = true;
  $('consShare').textContent = ent ? 'Compartir constancia' : 'Compartir';
  $('consMsg').textContent = '';
  $('consOv').hidden = false; document.body.style.overflow = 'hidden';
}
function consTexto() {
  const m = consMv, it = byId(m.equipoId) || {}, sal = m.tipo === 'salida';
  return [m.motivo === 'Entrega definitiva' ? 'CONSTANCIA DE ENTREGA' : (sal ? 'SALIDA DE EQUIPO' : 'ENTRADA DE EQUIPO'),
    'N.º ' + String(m.id).replace(/^mv_/, '').toUpperCase(), 'Fecha: ' + fmtF(m.fecha),
    'Equipo: ' + (it.nombre || m.nombre || '') + (it.marca || it.modelo ? ' — ' + [it.marca, it.modelo].filter(Boolean).join(' ') : ''),
    it.codigo ? 'Código: ' + it.codigo : '', it.serie ? 'Serie: ' + it.serie.replace(/\n/g, ', ') : '',
    'Cantidad: ' + m.cantidad + ' ' + (it.unidad || ''), m.ids ? 'ID: ' + splitIds(m.ids).join(', ') : '', 'Motivo: ' + (m.motivo || ''),
    (sal ? 'Entregado por: ' : 'Recibido por: ') + (m.registradoPor || me),
    m.contraparte ? (sal ? 'Recibido por: ' : 'Entregado por: ') + m.contraparte : '',
    m.destino ? 'Destino: ' + m.destino : '', m.notas ? 'Observaciones: ' + m.notas : ''].filter(Boolean).join('\n');
}
$('consShare').addEventListener('click', async () => {
  const text = consTexto();
  try {
    const files = [];
    if (consMv._firma) { try { const b = await (await fetch(consMv._firma)).blob(); files.push(new File([b], 'firma.jpg', { type: 'image/jpeg' })); } catch {} }
    if (navigator.share) { const d = { title: 'Constancia', text }; if (files.length && navigator.canShare && navigator.canShare({ files })) d.files = files; await navigator.share(d); return; }
  } catch (err) { if (err && err.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); $('consMsg').textContent = 'Constancia copiada. Pégala en WhatsApp o correo.'; }
  catch { $('consMsg').textContent = 'Haz una captura de pantalla para compartirla.'; }
});
$('consEdit').addEventListener('click', () => { const m = consMv; if (!m) return; $('consOv').hidden = true; openMovForm(m.equipoId, m.tipo, null, Object.assign({}, m)); });
$('consAnu').addEventListener('click', () => { $('anuConf').hidden = false; });
$('anuNo').addEventListener('click', () => { $('anuConf').hidden = true; });
$('anuYes').addEventListener('click', async () => {
  const m = consMv; if (!m) return;
  const pend = ops.find(o => o.kind === 'mov' && o.id === m.id);
  if (pend) await dropOp(pend.opId); else await putOp({ opId: uid('op_'), t: Date.now(), kind: 'movEdit', id: m.id, data: { anulado: 'SI' } });
  $('consOv').hidden = true; document.body.style.overflow = $('det').hidden ? '' : 'hidden'; render(); syncUI(); sync();
});
$('consClose').addEventListener('click', () => { $('consOv').hidden = true; document.body.style.overflow = $('det').hidden ? '' : 'hidden'; });
$('consOv').addEventListener('click', e => { if (e.target === $('consOv')) $('consClose').click(); });

/* ---------- copiar tablas ---------- */
$('copyCsv').addEventListener('click', async () => {
  const clean = v => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
  let txt;
  if (tab === 'eq') {
    const cs = campos().filter(c => c.show);
    txt = [['Nombre','Stock','Por estado','ID en bodega', ...cs.map(c => c.l)].join('\t'), ...items.map(i => [i.nombre, i._stock, Object.entries(desglose(i.id).b).filter(x => x[1] > 0).map(x => x[1] + ' ' + x[0]).join(', '), idsEnStock(i.id).join(', '), ...cs.map(c => getVal(i, c.k))].map(clean).join('\t'))].join('\n');
  } else {
    const cols = [['fecha','Fecha'],['nombre','Equipo'],['tipo','Tipo'],['motivo','Motivo'],['cantidad','Cantidad'],['contraparte','Entregado a / Recibido de'],['destino','Destino'],['estado','Estado'],['ids','ID'],['registradoPor','Registró'],['notas','Observaciones']];
    txt = [cols.map(c => c[1]).join('\t'), ...movs.slice().reverse().map(m => cols.map(([k]) => clean(k === 'nombre' ? (m.nombre || (byId(m.equipoId) || {}).nombre) : m[k])).join('\t'))].join('\n');
  }
  try { await navigator.clipboard.writeText(txt); $('copyMsg').textContent = 'Copiado. Pega en Excel o Google Sheets.'; }
  catch { $('copyMsg').textContent = 'No se pudo copiar. Los datos también están en tu Google Sheet.'; }
});

/* ---------- campos (administrador) ---------- */
let cfgDraft = [];
function openCfg() { cfgDraft = campos().map(c => Object.assign({}, c, { ops: (c.ops || []).slice() })); drawCfg(); $('cfgMsg').textContent = ''; $('cfg').hidden = false; document.body.style.overflow = 'hidden'; }
function drawCfg() {
  $('cfgList').innerHTML = `<div class="cf"><span></span><b>Nombre del equipo · Cantidad</b><span class="hint">siempre</span></div>` +
    cfgDraft.map((c, i) => `<div class="cf" data-i="${i}">
      <div class="ud"><button type="button" data-up="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Subir">↑</button><button type="button" data-dn="${i}" ${i === cfgDraft.length - 1 ? 'disabled' : ''} aria-label="Bajar">↓</button></div>
      <div><input type="text" data-l="${i}" value="${esc(c.l)}" aria-label="Nombre del campo">${esExtra(c.k) ? `<button type="button" class="del" data-rm="${i}" style="min-height:30px;font-size:13px;margin-top:4px">Quitar campo</button>` : ''}</div>
      <div class="tg"><label><input type="checkbox" data-sh="${i}" ${c.show ? 'checked' : ''}> Mostrar</label><label><input type="checkbox" data-al="${i}" ${c.alta ? 'checked' : ''}> Pedir al crear</label>${['fecha','serie','notas','codigo'].includes(c.k) ? '' : `<label><input type="checkbox" data-li="${i}" ${c.tipo === 'lista' ? 'checked' : ''}> Lista desplegable</label>`}</div>
      ${c.tipo === 'lista' ? `<div class="full lista"><label class="hint" for="ops_${i}">Opciones de «${esc(c.l)}» (una por línea, en el orden que quieras)</label><textarea id="ops_${i}" data-op="${i}">${esc((c.ops || []).join('\n'))}</textarea>
        <div class="addop"><input id="nop_${i}" placeholder="Nueva opción para ${esc(c.l)}" aria-label="Nueva opción para ${esc(c.l)}"><button type="button" data-cfgadd="${i}">＋ Agregar</button></div>${usoHTML(c, i)}</div>` : ''}</div>`).join('');
}
function usoHTML(c, i) {
  const ops = c.ops || [], cnt = {};
  for (const it of items) { const v = String(getVal(it, c.k) || '').trim(); if (v && !ops.includes(v)) cnt[v] = (cnt[v] || 0) + 1; }
  const vs = Object.keys(cnt); if (!vs.length) return '';
  return `<div class="uso"><span class="hint">Textos escritos por el equipo que no están en la lista:</span>` + vs.map(v => `<div class="usorow"><span>«${esc(v)}» · ${cnt[v]} equipo${cnt[v] > 1 ? 's' : ''}</span>
    <select data-rv="${i}" data-old="${esc(v)}" aria-label="Cambiar «${esc(v)}» por"><option value="">Cambiar por…</option>${ops.map(o => `<option>${esc(o)}</option>`).join('')}<option value="__keep">Agregarlo a la lista</option></select></div>`).join('') + `</div>`;
}
$('cfgList').addEventListener('click', e => {
  const t = e.target, mv = (a, b) => { [cfgDraft[a], cfgDraft[b]] = [cfgDraft[b], cfgDraft[a]]; drawCfg(); };
  if (t.dataset.up) mv(+t.dataset.up, +t.dataset.up - 1);
  else if (t.dataset.dn) mv(+t.dataset.dn, +t.dataset.dn + 1);
  else if (t.dataset.rm) { cfgDraft.splice(+t.dataset.rm, 1); drawCfg(); }
  else if (t.dataset.cfgadd) { const i = +t.dataset.cfgadd, v = $('nop_' + i).value.trim(); if (!v) { $('nop_' + i).focus(); return; } const c = cfgDraft[i]; c.ops = [...(c.ops || []).filter(x => x !== v), v]; drawCfg(); $('cfgMsg').textContent = `«${v}» agregada. Toca «Guardar para todos».`; }
});
$('cfgList').addEventListener('change', async e => {
  const t = e.target;
  if (t.dataset.li) { const c = cfgDraft[+t.dataset.li]; c.tipo = t.checked ? 'lista' : 'texto'; if (t.checked && !(c.ops || []).length) c.ops = uniq(items, c.k).length ? uniq(items, c.k) : (DEF_OPS[c.k] || []).slice(); drawCfg(); return; }
  if (t.dataset.rv && t.value) {
    const c = cfgDraft[+t.dataset.rv], viejo = t.dataset.old;
    if (t.value === '__keep') { c.ops = [...(c.ops || []), viejo]; drawCfg(); return; }
    const nuevo = t.value, lista = items.filter(it => String(getVal(it, c.k) || '').trim() === viejo);
    for (const it of lista) await reemplazar(it, c.k, nuevo);
    $('cfgMsg').textContent = `✓ «${viejo}» cambiado por «${nuevo}» en ${lista.length} equipo${lista.length > 1 ? 's' : ''}.`;
    render(); syncUI(); sync(); drawCfg(); return;
  }
  if (t.dataset.sh) cfgDraft[+t.dataset.sh].show = t.checked;
  if (t.dataset.al) { cfgDraft[+t.dataset.al].alta = t.checked; if (t.checked) cfgDraft[+t.dataset.al].show = true; drawCfg(); }
});
$('cfgList').addEventListener('input', e => { const t = e.target; if (t.dataset.l) cfgDraft[+t.dataset.l].l = t.value.slice(0, 60); if (t.dataset.op) cfgDraft[+t.dataset.op].ops = t.value.split('\n').map(x => x.trim()).filter(Boolean); });
async function reemplazar(it, k, nuevo) {
  const data = {}, prev = {};
  if (esExtra(k)) { let ex = {}; try { ex = JSON.parse(it.extras || '{}') || {}; } catch {} prev.extras = it.extras || ''; ex[k] = nuevo; data.extras = JSON.stringify(ex); }
  else { prev[k] = it[k] || ''; data[k] = nuevo; }
  const full = {}; for (const f of ['codigo','nombre','categoria','marca','modelo','serie','estado','ubicacion','responsable','unidad','fecha','notas','fotoId','extras']) full[f] = it[f] ?? '';
  await putOp({ opId: uid('op_'), t: Date.now(), kind: 'update', id: it.id, data, prev, full });
}
$('cfgAdd').addEventListener('click', () => {
  const l = $('cfgNew').value.trim(); if (!l) { $('cfgNew').focus(); return; }
  cfgDraft.push({ k: 'x_' + Date.now().toString(36), l: l.slice(0, 60), show: true, alta: false, tipo: 'texto', ops: [] }); $('cfgNew').value = ''; drawCfg();
});
$('cfgReset').addEventListener('click', () => { cfgDraft = DEF_CAMPOS.map(c => Object.assign({}, c)).concat(cfgDraft.filter(c => esExtra(c.k))); drawCfg(); });
$('cfgSave').addEventListener('click', async () => {
  const valor = cfgDraft.map(c => ({ k: c.k, l: c.l.trim() || (DEF_CAMPOS.find(d => d.k === c.k) || {}).l || c.k, show: !!c.show, alta: !!c.alta, tipo: c.tipo || 'texto', ops: c.tipo === 'lista' ? (c.ops || []).filter(Boolean) : [] }));
  $('cfgSave').disabled = true; $('cfgMsg').textContent = 'Guardando…';
  server.config = Object.assign({}, server.config, { campos: valor }); LS.set('config', server.config); LS.set('cfgDirty', true); render();
  $('cfgMsg').textContent = (await subirConfig()) ? '✓ Guardado. Los demás teléfonos lo verán al sincronizar.' : 'Guardado en este teléfono. Se enviará a todos cuando haya señal.';
  $('cfgSave').disabled = false;
});
$('cfgBtn').addEventListener('click', openCfg);
$('cfgClose').addEventListener('click', () => { $('cfg').hidden = true; document.body.style.overflow = ''; });

/* ---------- dispositivos (administrador) ---------- */
const ESTXT = { pendiente: 'Pendiente', aprobado: 'Aprobado', admin: 'Administrador', bloqueado: 'Bloqueado' };
async function loadDevices() {
  $('admMsg').textContent = 'Cargando…';
  try { const r = await api('devices', {}, 30000); showDevices(r.devices); $('admMsg').textContent = ''; }
  catch (err) { $('admMsg').textContent = 'No se pudo cargar (necesitas señal): ' + err.message; }
}
function showDevices(list) {
  const ord = { pendiente: 0, admin: 1, aprobado: 2, bloqueado: 3 };
  list.sort((a, b) => (ord[a.estado] ?? 9) - (ord[b.estado] ?? 9) || String(b.solicitado).localeCompare(String(a.solicitado)));
  const pend = list.filter(d => d.estado === 'pendiente').length;
  $('admBtn').textContent = pend ? `Dispositivos (${pend} por aprobar)` : 'Dispositivos';
  $('admList').innerHTML = list.map(d => {
    const mine = d.deviceId === deviceId, b = [];
    if (d.estado !== 'aprobado' && d.estado !== 'admin') b.push(`<button class="pri" data-t="${esc(d.deviceId)}" data-e="aprobado">Aprobar</button>`);
    if (!mine && d.estado !== 'bloqueado') b.push(`<button class="del" data-t="${esc(d.deviceId)}" data-e="bloqueado">Bloquear</button>`);
    if (!mine && d.estado === 'aprobado') b.push(`<button data-t="${esc(d.deviceId)}" data-e="admin">Hacer admin</button>`);
    if (!mine && d.estado === 'admin') b.push(`<button data-t="${esc(d.deviceId)}" data-e="aprobado">Quitar admin</button>`);
    if (!mine) b.push(`<button class="del xdev" data-x="${esc(d.deviceId)}" aria-label="Eliminar dispositivo de ${esc(d.nombre)}" title="Eliminar dispositivo">✕</button>`);
    return `<div class="dev"><div><b>${esc(d.nombre)}</b>${mine ? ' (este teléfono)' : ''}<br>
      <span class="hint">Código ${esc(d.corto)} · ${esc(d.telefono)} · ${esc(ESTXT[d.estado] || d.estado)}<br>Pidió: ${esc(fmtF(d.solicitado))}${d.ultimoUso ? ' · último uso: ' + esc(fmtF(d.ultimoUso)) : ''}</span></div>
      <div class="b">${b.join('')}</div></div>`;
  }).join('') || '<p class="hint">No hay dispositivos.</p>';
}
$('admBtn').addEventListener('click', () => { $('adm').hidden = false; loadDevices(); });
$('admClose').addEventListener('click', () => $('adm').hidden = true);
$('admList').addEventListener('click', async e => {
  const x = e.target.closest('button[data-x]');
  if (x) {
    if (!x.dataset.ok) { x.dataset.ok = '1'; x.textContent = '¿Eliminar? Toca otra vez'; setTimeout(() => { if (x.isConnected) { delete x.dataset.ok; x.textContent = '✕'; } }, 4000); return; }
    x.disabled = true;
    try { const r = await api('removeDevice', { target: x.dataset.x }, 30000); showDevices(r.devices); $('admMsg').textContent = 'Dispositivo eliminado. Ya no puede ver ni registrar nada.'; }
    catch (err) { $('admMsg').textContent = 'No se pudo eliminar: ' + err.message; x.disabled = false; }
    return;
  }
  const b = e.target.closest('button[data-t]'); if (!b) return;
  b.disabled = true;
  try { const r = await api('setDevice', { target: b.dataset.t, estado: b.dataset.e }, 30000); showDevices(r.devices); }
  catch (err) { $('admMsg').textContent = 'No se pudo cambiar: ' + err.message; b.disabled = false; }
});

document.addEventListener('keydown', e => { if (e.key !== 'Escape') return; for (const id of ['camV','consOv','mov','ov','cfg','adm','det']) if (!$(id).hidden) { if (id === 'camV') closeCam(); else if (id === 'det') closeDet(); else if (id === 'ov') closeForm(); else if (id === 'mov') closeMov(); else { $(id).hidden = true; document.body.style.overflow = ''; } break; } });

/* ---------- inicio ---------- */
if ('serviceWorker' in navigator) {
  addEventListener('load', () => navigator.serviceWorker.register('sw.js').then(r => r.update()).catch(() => {}));
  let recargado = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (recargado || ops.length && syncing) return; recargado = true; location.reload(); });
}
(async () => {
  idb = await openIdb(); if (!idb) memOnly = true;
  await cargarIdentidad();
  await cargarCopia();
  await loadOps();
  route();
  if (okUser()) {
    await refresh(true);
    if (estado === 'admin') api('devices', {}, 30000).then(r => showDevices(r.devices)).catch(() => {});
  } else if (estado === 'pendiente') check();
})();
})();
