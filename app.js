/* Inventario de equipos — app instalable, funciona sin señal */
(() => {
'use strict';
const API = (window.INVENTARIO_API || '').trim();
const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ESTADOS = ['Operativo','Prestado / en uso','En reparación','Dañado','Dado de baja'];
const CATS = ['Cámaras trampa','GPS','Radios','Baterías y paneles solares','Trampas','Herramientas','Campamento','Computación','Óptica (binoculares)','Vehículos y motores','Seguridad','Otro'];
const F = ['codigo','nombre','marca','modelo','serie','categoria','estado','ubicacion','responsable','cantidad','fecha','notas'];
const estCls = e => e==='Operativo'?'e-ok':e==='Prestado / en uso'?'e-uso':(e==='En reparación'||e==='Dañado')?'e-rep':'e-baja';
const foto = id => 'https://drive.google.com/thumbnail?id=' + encodeURIComponent(id) + '&sz=w600';

/* ---------- almacenamiento local ---------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem('inv.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('inv.' + k, JSON.stringify(v)); } catch {} }
};
let deviceId = LS.get('deviceId', '');
if (!deviceId) {
  deviceId = (crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2,'0')).join('')).replace(/-/g,'');
  LS.set('deviceId', deviceId);
}
const codigoCorto = deviceId.slice(0, 6).toUpperCase();
let me = LS.get('nombre', '');
let estado = LS.get('estado', '');           // '', pendiente, aprobado, admin, bloqueado
let server = LS.get('items', []);            // última copia del inventario (para ver sin señal)
let items = [], ops = [];
const opUrls = new Map();

let idb = null, memOnly = false;
function openIdb() { return new Promise(ok => { try { const r = indexedDB.open('inventario', 1); r.onupgradeneeded = () => r.result.createObjectStore('ops', { keyPath: 'opId' }); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); } catch { ok(null); } }); }
function tx(mode, fn) { return new Promise((ok, ko) => { if (!idb) { ok(); return; } try { const t = idb.transaction('ops', mode); const r = fn(t.objectStore('ops')); t.oncomplete = () => ok(r && r.result); t.onerror = () => ko(t.error); } catch (e) { ko(e); } }); }
async function loadOps() { idb = await openIdb(); if (!idb) { memOnly = true; return; } try { ops = ((await tx('readonly', s => s.getAll())) || []).sort((a, b) => a.t - b.t); } catch { memOnly = true; } }
async function putOp(op) { const i = ops.findIndex(o => o.opId === op.opId); if (i < 0) ops.push(op); else ops[i] = op; if (!memOnly) { try { await tx('readwrite', s => s.put(op)); } catch { memOnly = true; } } }
async function dropOp(id) { ops = ops.filter(o => o.opId !== id); const u = opUrls.get(id); if (u) { URL.revokeObjectURL(u); opUrls.delete(id); } if (!memOnly) { try { await tx('readwrite', s => s.delete(id)); } catch {} } }
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

/* ---------- servidor ---------- */
async function api(action, extra, ms) {
  if (!API) throw { message: 'falta configurar el servidor' };
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms || 45000);
  try {
    const r = await fetch(API, { method: 'POST', body: JSON.stringify(Object.assign({ action, deviceId }, extra || {})), signal: ctl.signal, redirect: 'follow' });
    const j = await r.json();
    if (!j.ok) { if (j.estado) setEstado(j.estado); throw { message: j.error || 'error', code: j.error }; }
    return j;
  } catch (e) {
    if (e && e.name === 'AbortError') throw { message: 'la conexión tardó demasiado' };
    if (e instanceof TypeError) throw { message: 'sin conexión' };
    throw e;
  } finally { clearTimeout(t); }
}
function setEstado(e) { if (e && e !== estado) { estado = e; LS.set('estado', e); route(); } }

/* ---------- pantalla de acceso ---------- */
const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let skipInstall = LS.get('skipInstall', false);
let pollT = null;

function route() {
  const ok = estado === 'aprobado' || estado === 'admin';
  $('gate').hidden = ok; $('app').hidden = !ok;
  ['gInstall','gNew','gWait','gBlock','gConfig'].forEach(k => $(k).hidden = true);
  clearInterval(pollT);
  if (ok) { $('admBtn').hidden = estado !== 'admin'; $('who').textContent = 'Registrando como ' + me + (estado === 'admin' ? ' · administrador' : ''); render(); syncUI(); return; }
  if (!API) { $('gConfig').hidden = false; return; }
  if (estado === 'bloqueado') { $('gBlock').hidden = false; return; }
  if (estado === 'pendiente') {
    $('gWait').hidden = false; $('gWho').textContent = me; $('gCode').textContent = codigoCorto;
    pollT = setInterval(check, 20000); return;
  }
  if (isIOS && !standalone && !skipInstall) { $('gInstall').hidden = false; return; }
  $('gNew').hidden = false; $('gName').value = me;
}
$('gSkip').addEventListener('click', () => { skipInstall = true; LS.set('skipInstall', true); route(); });
$('gNew').addEventListener('submit', async e => {
  e.preventDefault();
  const n = $('gName').value.trim().replace(/\s+/g, ' ');
  if (n.length < 3) { $('gErr').textContent = 'Escribe tu nombre completo.'; return; }
  $('gSend').disabled = true; $('gErr').textContent = '';
  try {
    const tel = (navigator.userAgentData && navigator.userAgentData.platform) || (isIOS ? 'iPhone' : /android/i.test(navigator.userAgent) ? 'Android' : 'Otro');
    const r = await api('register', { nombre: n, telefono: tel + (standalone ? ' (app)' : ' (navegador)') });
    me = r.nombre; LS.set('nombre', me); setEstado(r.estado); route();
    if (estado === 'aprobado' || estado === 'admin') refresh();
  } catch (err) { $('gErr').textContent = 'No se pudo enviar: ' + err.message + '. Necesitas señal para registrarte.'; }
  finally { $('gSend').disabled = false; }
});
async function check() {
  $('gWErr').textContent = '';
  try { const r = await api('status', {}, 20000); if (r.nombre) { me = r.nombre; LS.set('nombre', me); } setEstado(r.estado); if (estado === 'aprobado' || estado === 'admin') refresh(); }
  catch (err) { if (err.code === 'desconocido') { setEstado(''); LS.set('estado', ''); estado = ''; route(); } else $('gWErr').textContent = 'No se pudo revisar: ' + err.message; }
}
$('gCheck').addEventListener('click', check);
$('gRecheck').addEventListener('click', check);

/* Instalar en Android */
let installEvt = null;
addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; $('a2hs').hidden = false; $('gA2hs').hidden = false; });
async function doInstall() { if (!installEvt) return; installEvt.prompt(); try { await installEvt.userChoice; } catch {} installEvt = null; $('a2hs').hidden = true; $('gA2hs').hidden = true; }
$('a2hs').addEventListener('click', doInstall); $('gA2hs').addEventListener('click', doInstall);

/* ---------- unir servidor + pendientes ---------- */
function merge() {
  const map = new Map(server.filter(i => i.eliminado !== 'SI').map(i => [i.id, Object.assign({}, i)]));
  for (const o of ops) {
    if (o.kind === 'delete') { map.delete(o.id); continue; }
    const base = map.get(o.id) || Object.assign({ id: o.id }, o.full || {});
    Object.assign(base, o.data, { _pend: true });
    if (o.photo) { if (!opUrls.has(o.opId)) opUrls.set(o.opId, URL.createObjectURL(o.photo)); base._img = opUrls.get(o.opId); }
    map.set(o.id, base);
  }
  items = [...map.values()];
}

/* ---------- sincronización ---------- */
let syncing = false, lastErr = '', online = navigator.onLine !== false, justSynced = false;
function syncUI() {
  const n = ops.length, s = $('sync');
  let t = '', c = '';
  if (n && !online) { t = `Sin señal · ${n} cambio${n>1?'s':''} guardado${n>1?'s':''} en este teléfono. Se subirán solos al volver la conexión.`; c = 'off'; }
  else if (n && syncing) { t = `Subiendo ${n} cambio${n>1?'s':''}…`; c = 'busy'; }
  else if (n && lastErr) { t = `${n} cambio${n>1?'s':''} pendiente${n>1?'s':''}. No se pudo subir (${lastErr}). Se reintenta solo; tus datos siguen guardados en el teléfono.`; c = 'bad'; }
  else if (n) { t = `${n} cambio${n>1?'s':''} pendiente${n>1?'s':''} de subir.`; c = 'busy'; }
  else if (!online) { t = 'Sin señal · estás viendo la última copia guardada. Puedes seguir agregando.'; c = 'off'; }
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
  if (syncing || !ops.length || !API) return;
  if (!(estado === 'aprobado' || estado === 'admin')) return;
  syncing = true; lastErr = ''; syncUI();
  const avisos = [];
  try {
    // 1) fotos, una por una (cada una con nombre único: reintentar no duplica)
    for (const op of [...ops]) {
      if (op.photo && !op.data.fotoId) {
        const r = await api('photo', { opId: op.opId, data: await toBase64(op.photo) }, 90000);
        op.data.fotoId = r.fotoId; op.photo = null; await putOp(op);
      }
    }
    // 2) cambios en tandas; el servidor los aplica en orden y bajo candado
    while (ops.length) {
      const lote = ops.slice(0, 20).map(o => ({ opId: o.opId, kind: o.kind, id: o.id, data: o.data, prev: o.prev, full: o.full }));
      const r = await api('push', { ops: lote }, 90000);
      for (const x of r.results || []) { if (x.ok) { await dropOp(x.opId); if (x.aviso) avisos.push(x.aviso); } else { lastErr = x.error; } }
      if (r.items) { server = r.items; LS.set('items', server); }
      merge(); render(); syncUI();
      if (lastErr) break;
    }
    if (!lastErr) { justSynced = true; setTimeout(() => { justSynced = false; syncUI(); }, 5000); }
  } catch (err) { lastErr = err.message || 'error'; if (err.code === 'no_autorizado') lastErr = 'este teléfono ya no tiene acceso'; }
  finally { syncing = false; syncUI(); if (avisos.length) note(avisos.join(' ')); }
}
async function refresh(quiet) {
  if (!API || syncing || !(estado === 'aprobado' || estado === 'admin')) return;
  try { const r = await api('list', {}, 30000); server = r.items || []; LS.set('items', server); LS.set('sincro', Date.now()); setEstado(r.estado); merge(); render(); online = true; if (!quiet) { justSynced = true; syncUI(); setTimeout(() => { justSynced = false; syncUI(); }, 4000); } }
  catch (err) { if (!quiet) { lastErr = ops.length ? err.message : ''; syncUI(); } }
  if (ops.length) sync();
}
let nt; function note(t) { const m = $('msg'); m.textContent = t; m.className = 'err'; clearTimeout(nt); nt = setTimeout(() => { m.className = ''; m.textContent = ''; }, 15000); }

/* ---------- lista ---------- */
function opts(sel, vals, label) { const cur = sel.value; sel.innerHTML = `<option value="">${esc(label)}</option>` + vals.map(v => `<option>${esc(v)}</option>`).join(''); sel.value = vals.includes(cur) ? cur : ''; }
const uniq = k => [...new Set(items.map(i => String(i[k] || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'es'));
$('fEst').innerHTML = '<option value="">Todos los estados</option>' + ESTADOS.map(e => `<option>${esc(e)}</option>`).join('');
$('estado').innerHTML = ESTADOS.map(e => `<option>${esc(e)}</option>`).join('');

function render() {
  merge();
  const q = $('q').value.trim().toLowerCase(), c = $('fCat').value, e = $('fEst').value, u = $('fUbi').value;
  opts($('fCat'), uniq('categoria'), 'Todas las categorías');
  opts($('fUbi'), uniq('ubicacion'), 'Todas las ubicaciones');
  $('catList').innerHTML = [...new Set([...CATS, ...uniq('categoria')])].map(v => `<option value="${esc(v)}">`).join('');
  $('ubiList').innerHTML = uniq('ubicacion').map(v => `<option value="${esc(v)}">`).join('');
  $('nomList').innerHTML = uniq('nombre').map(v => `<option value="${esc(v)}">`).join('');
  $('marList').innerHTML = uniq('marca').map(v => `<option value="${esc(v)}">`).join('');
  $('modList').innerHTML = uniq('modelo').map(v => `<option value="${esc(v)}">`).join('');
  $('resList').innerHTML = uniq('responsable').map(v => `<option value="${esc(v)}">`).join('');
  const qty = i => Number(i.cantidad) || 1, sum = f => items.filter(f).reduce((a, i) => a + qty(i), 0);
  $('sTot').textContent = sum(() => true);
  $('sOk').textContent = sum(i => i.estado === 'Operativo');
  $('sUso').textContent = sum(i => i.estado === 'Prestado / en uso');
  $('sRep').textContent = sum(i => i.estado === 'En reparación' || i.estado === 'Dañado');
  const codes = {}; for (const i of items) { const k = String(i.codigo || '').trim().toUpperCase(); if (k) codes[k] = (codes[k] || 0) + 1; }
  const vis = items.filter(i => (!c || i.categoria === c) && (!e || i.estado === e) && (!u || i.ubicacion === u) &&
    (!q || [i.nombre, i.marca, i.modelo, i.codigo, i.serie, i.responsable, i.ubicacion, i.notas].join(' ').toLowerCase().includes(q)))
    .sort((a, b) => String(a.codigo || '').localeCompare(String(b.codigo || ''), 'es', { numeric: true }) || String(a.nombre || '').localeCompare(String(b.nombre || ''), 'es'));
  if (!items.length) { $('list').innerHTML = `<div class="empty"><h3 style="margin-bottom:6px">Aún no hay equipos</h3>Pulsa «Agregar equipo» y toma una foto.</div>`; return; }
  if (!vis.length) { $('list').innerHTML = `<div class="empty">Ningún equipo coincide con la búsqueda.</div>`; return; }
  $('list').innerHTML = vis.map(i => {
    const src = i._img || (i.fotoId ? foto(i.fotoId) : '');
    const dup = i.codigo && codes[String(i.codigo).trim().toUpperCase()] > 1;
    return `<button class="it" data-id="${esc(i.id)}">
      ${src ? `<img src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.replaceWith(Object.assign(document.createElement('span'),{className:'ph',textContent:'Foto sin cargar'}))">` : `<span class="ph">Sin foto</span>`}
      <span><h3>${esc(i.nombre || 'Sin nombre')}</h3>
      <span class="sub">${esc([i.marca, i.modelo].filter(Boolean).join(' · ') || i.categoria || '')}</span>
      <span class="meta">
        ${i._pend ? `<span class="chip pend">⏳ por subir</span>` : ''}
        <span class="chip ${estCls(i.estado)}">${esc(i.estado || '—')}</span>
        ${i.codigo ? `<span class="chip ${dup ? 'dup' : ''}">${esc(i.codigo)}${dup ? ' · repetido' : ''}</span>` : ''}
        ${qty(i) > 1 ? `<span class="chip">×${esc(i.cantidad)}</span>` : ''}
        ${i.ubicacion ? `<span class="chip">📍 ${esc(i.ubicacion)}</span>` : ''}
        ${i.responsable ? `<span class="chip">👤 ${esc(i.responsable)}</span>` : ''}
      </span></span></button>`;
  }).join('');
}
['q','fCat','fEst','fUbi'].forEach(k => $(k).addEventListener(k === 'q' ? 'input' : 'change', render));

/* Código con iniciales de quien registra: dos personas sin señal no generan el mismo */
function nextCode() {
  const ini = (me || '').normalize('NFD').replace(/[^A-Za-z\s]/g, '').split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
  const pre = 'EQ-' + (ini ? ini + '-' : '');
  let max = 0; for (const i of items) { const s = String(i.codigo || ''); const m = s.match(/(\d+)$/); if (s.startsWith(pre) && m) max = Math.max(max, +m[1]); }
  return pre + String(max + 1).padStart(3, '0');
}

/* ---------- formulario ---------- */
let editing = null, photoBlob = null, photoUrl = null;
function updLink() {
  const t = [$('marca').value, $('modelo').value, $('nombre').value].map(s => s.trim()).filter(Boolean).join(' ');
  $('gLink').href = 'https://www.google.com/search?q=' + encodeURIComponent(t || 'equipo');
}
['nombre','marca','modelo'].forEach(k => $(k).addEventListener('input', updLink));
function setPrev(src) {
  const p = $('prev'); let n;
  if (src) { n = document.createElement('img'); n.src = src; n.alt = 'Foto del equipo'; n.referrerPolicy = 'no-referrer'; }
  else { n = document.createElement('div'); n.className = 'ph'; n.textContent = 'Sin foto'; }
  n.id = 'prev'; p.replaceWith(n);
}
/* Recordar datos para no volver a escribirlos */
const KEEP = ['nombre','marca','modelo','categoria','estado','ubicacion','responsable','fecha','notas']; // no se repiten: código, serie, foto
$('keep').checked = LS.get('keep', true);
$('keep').addEventListener('change', () => { LS.set('keep', $('keep').checked); if (!editing) fillNew($('keep').checked ? LS.get('ultimo', null) : null); });
function fillNew(src) {
  for (const k of F) { $(k).value = ''; $(k).classList.remove('filled'); }
  $('estado').value = 'Operativo'; $('cantidad').value = 1; $('codigo').value = nextCode();
  if (src) for (const k of KEEP) if (src[k]) { $(k).value = src[k]; $(k).classList.add('filled'); }
  updLink();
}
F.forEach(k => $(k).addEventListener('input', () => $(k).classList.remove('filled')));
$('clearF').addEventListener('click', () => { if (!editing) { fillNew(null); $('nombre').focus(); } });
function openForm(it, copyFrom) {
  editing = it ? Object.assign({}, it) : null; photoBlob = null; if (photoUrl) { URL.revokeObjectURL(photoUrl); photoUrl = null; }
  $('dTitle').textContent = it ? 'Editar equipo' : 'Nuevo equipo';
  $('keepRow').hidden = !!it;
  if (it) { for (const k of F) { $(k).value = it[k] ?? ''; $(k).classList.remove('filled'); } }
  else fillNew(copyFrom || ($('keep').checked ? LS.get('ultimo', null) : null));
  if (copyFrom) { $('dTitle').textContent = 'Nuevo equipo (copia)'; if (copyFrom.cantidad) $('cantidad').value = copyFrom.cantidad; }
  setPrev(it ? (it._img || (it.fotoId ? foto(it.fotoId) : null)) : null);
  $('delBtn').hidden = !it; $('dupBtn').hidden = !it; $('confirm').hidden = true; $('fMsg').textContent = '';
  $('stamp').textContent = !it ? '' : it._pend ? 'Tiene cambios guardados en este teléfono que aún no se suben.' :
    it.actualizadoEn ? `Última actualización: ${it.actualizadoEn} por ${it.actualizadoPor || '—'}` + (it.creadoPor ? ` · registrado por ${it.creadoPor}` : '') : '';
  updLink();
  $('ov').hidden = false; document.body.style.overflow = 'hidden';
}
function closeForm() { closeCam(); $('ov').hidden = true; document.body.style.overflow = ''; editing = null; }
$('addBtn').addEventListener('click', () => openForm(null));
$('fab').addEventListener('click', () => openForm(null));
$('cancel').addEventListener('click', closeForm);
$('ov').addEventListener('click', e => { if (e.target === $('ov')) closeForm(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape') { if (!$('ov').hidden) closeForm(); if (!$('adm').hidden) $('adm').hidden = true; } });
$('list').addEventListener('click', e => { const b = e.target.closest('.it'); if (!b) return; const it = items.find(i => i.id === b.dataset.id); if (it) openForm(it); });

async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((ok, ko) => { const i = new Image(); i.onload = () => ok(i); i.onerror = ko; i.src = url; });
    const s = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(ok => c.toBlob(b => ok(b || file), 'image/jpeg', 0.8));
  } catch { return file; } finally { URL.revokeObjectURL(url); }
}
async function onPick(e) {
  const f = e.target.files && e.target.files[0]; e.target.value = ''; if (!f) return;
  photoBlob = await shrink(f);
  if (photoUrl) URL.revokeObjectURL(photoUrl); photoUrl = URL.createObjectURL(photoBlob); setPrev(photoUrl);
}
/* Cámara propia dentro de la app (no depende del selector del teléfono) */
let stream = null, facing = 'environment';
async function startCam() {
  stopCam(); $('camErr').textContent = '';
  stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: facing }, width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false });
  $('vid').srcObject = stream; await $('vid').play().catch(() => {});
}
function stopCam() { if (stream) { stream.getTracks().forEach(t => t.stop()); stream = null; } $('vid').srcObject = null; }
function closeCam() { stopCam(); $('camV').hidden = true; }
$('camBtn').addEventListener('click', async () => {
  if (!(navigator.mediaDevices && navigator.mediaDevices.getUserMedia)) { $('cam').click(); return; }
  $('camV').hidden = false;
  try { await startCam(); }
  catch (err) { closeCam(); $('cam').click(); }   // sin permiso de cámara: usa la cámara del sistema
});
$('camFlip').addEventListener('click', async () => { facing = facing === 'environment' ? 'user' : 'environment'; try { await startCam(); } catch { $('camErr').textContent = 'No se pudo cambiar de cámara.'; } });
$('camX').addEventListener('click', closeCam);
$('shot').addEventListener('click', async () => {
  const v = $('vid'); if (!v.videoWidth) return;
  const s = Math.min(1, 1280 / Math.max(v.videoWidth, v.videoHeight));
  const c = document.createElement('canvas'); c.width = Math.round(v.videoWidth * s); c.height = Math.round(v.videoHeight * s);
  c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
  const blob = await new Promise(ok => c.toBlob(ok, 'image/jpeg', 0.8));
  closeCam(); if (!blob) return;
  photoBlob = blob; if (photoUrl) URL.revokeObjectURL(photoUrl); photoUrl = URL.createObjectURL(blob); setPrev(photoUrl);
});
document.addEventListener('visibilitychange', () => { if (document.hidden && stream) closeCam(); });
$('cam').addEventListener('change', onPick); $('gal').addEventListener('change', onPick);

/* Google Lens: comparte la foto con la app de Google (Android e iPhone) */
$('lens').addEventListener('click', async () => {
  let blob = photoBlob;
  if (!blob && editing && editing._img) { try { blob = await (await fetch(editing._img)).blob(); } catch {} }
  if (blob) {
    const file = new File([blob], 'equipo.jpg', { type: 'image/jpeg' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file] }); $('fMsg').textContent = ''; return; }
      catch (err) { if (err && err.name === 'AbortError') return; }
    }
  }
  $('fMsg').textContent = blob ? 'Este teléfono no permite compartir la foto. Abre la app de Google → ícono de cámara (Lens) y elige la foto de tu galería.' : 'Primero toma la foto. Luego elige «Google» en el menú para buscarla con Lens.';
});

$('form').addEventListener('submit', async e => {
  e.preventDefault();
  const data = {}; for (const k of F) data[k] = String($(k).value).trim();
  data.cantidad = String(Math.max(0, parseInt(data.cantidad, 10) || 1));
  if (!data.nombre) { $('fMsg').textContent = 'Falta el nombre.'; return; }
  const ult = {}; for (const k of KEEP) ult[k] = data[k]; LS.set('ultimo', ult);
  const now = Date.now(); let op;
  if (!editing) {
    data.fotoId = '';
    op = { opId: uid('op_'), t: now, kind: 'set', id: uid('eq_'), data, photo: photoBlob || null };
  } else {
    const changed = {}; for (const k of F) if (String(data[k] ?? '') !== String(editing[k] ?? '')) changed[k] = data[k];
    if (photoBlob) changed.fotoId = '';
    if (!Object.keys(changed).length) { closeForm(); return; }
    const prev = {}; for (const k of Object.keys(changed)) prev[k] = editing[k] ?? '';
    const full = {}; for (const k of [...F, 'fotoId']) full[k] = editing[k] ?? '';
    op = { opId: uid('op_'), t: now, kind: 'update', id: editing.id, data: changed, prev, full, photo: photoBlob || null };
  }
  try { await putOp(op); } catch (err) { $('fMsg').textContent = 'No se pudo guardar en el teléfono: ' + (err && err.message || ''); return; }
  photoBlob = null; closeForm(); render(); syncUI(); sync();
});
$('dupBtn').addEventListener('click', () => { if (!editing) return; const src = Object.assign({}, editing); closeForm(); openForm(null, src); });
$('delBtn').addEventListener('click', () => $('confirm').hidden = false);
$('delNo').addEventListener('click', () => $('confirm').hidden = true);
$('delYes').addEventListener('click', async () => {
  if (!editing) return;
  const id = editing.id, enServidor = server.some(i => i.id === id);
  for (const o of ops.filter(o => o.id === id)) await dropOp(o.opId);
  if (enServidor) await putOp({ opId: uid('op_'), t: Date.now(), kind: 'delete', id, data: {} });
  closeForm(); render(); syncUI(); sync();
});

$('copyCsv').addEventListener('click', async () => {
  const cols = ['codigo','nombre','marca','modelo','serie','categoria','estado','ubicacion','responsable','cantidad','fecha','notas'];
  const clean = v => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
  const txt = [cols.join('\t'), ...items.map(i => cols.map(c => clean(i[c])).join('\t'))].join('\n');
  try { await navigator.clipboard.writeText(txt); $('copyMsg').textContent = `Copiados ${items.length} equipos. Pega en Excel o Google Sheets.`; }
  catch { $('copyMsg').textContent = 'No se pudo copiar. Los datos también están en tu Google Sheet.'; }
});

/* ---------- administración de dispositivos ---------- */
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
    const mine = d.deviceId === deviceId;
    const b = [];
    if (d.estado !== 'aprobado' && d.estado !== 'admin') b.push(`<button class="pri" data-t="${esc(d.deviceId)}" data-e="aprobado">Aprobar</button>`);
    if (!mine && d.estado !== 'bloqueado') b.push(`<button class="del" data-t="${esc(d.deviceId)}" data-e="bloqueado">Bloquear</button>`);
    if (!mine && d.estado === 'aprobado') b.push(`<button data-t="${esc(d.deviceId)}" data-e="admin">Hacer admin</button>`);
    if (!mine && d.estado === 'admin') b.push(`<button data-t="${esc(d.deviceId)}" data-e="aprobado">Quitar admin</button>`);
    return `<div class="dev"><div><b>${esc(d.nombre)}</b>${mine ? ' (este teléfono)' : ''}<br>
      <span class="hint">Código ${esc(d.corto)} · ${esc(d.telefono)} · ${esc(ESTXT[d.estado] || d.estado)}<br>Pidió: ${esc(d.solicitado)}${d.ultimoUso ? ' · último uso: ' + esc(d.ultimoUso) : ''}</span></div>
      <div class="b">${b.join('')}</div></div>`;
  }).join('') || '<p class="hint">No hay dispositivos.</p>';
}
$('admBtn').addEventListener('click', () => { $('adm').hidden = false; loadDevices(); });
$('admClose').addEventListener('click', () => $('adm').hidden = true);
$('adm').addEventListener('click', e => { if (e.target === $('adm')) $('adm').hidden = true; });
$('admList').addEventListener('click', async e => {
  const b = e.target.closest('button[data-t]'); if (!b) return;
  b.disabled = true;
  try { const r = await api('setDevice', { target: b.dataset.t, estado: b.dataset.e }, 30000); showDevices(r.devices); }
  catch (err) { $('admMsg').textContent = 'No se pudo cambiar: ' + err.message; b.disabled = false; }
});

/* ---------- inicio ---------- */
if ('serviceWorker' in navigator) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
(async () => {
  await loadOps();
  route();
  if (estado === 'aprobado' || estado === 'admin') {
    render(); syncUI();
    await refresh(true);
    if (estado === 'admin') api('devices', {}, 30000).then(r => showDevices(r.devices)).catch(() => {});
  } else if (estado === 'pendiente') check();
})();
})();
