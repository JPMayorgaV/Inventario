/**
 * Inventario de equipos (Kardex) — servidor en Google Sheets (Apps Script)
 *
 * Hojas:
 *   Equipos       — un equipo por fila (el stock se calcula con los movimientos)
 *   Movimientos   — Kardex: cada entrada y salida, con saldo, quién entrega/recibe y firma
 *   Dispositivos  — teléfonos que pidieron acceso (pendiente / aprobado / admin / bloqueado)
 *   Config        — orden y nombres de los campos (lo edita el administrador desde la app)
 *   Historial     — cada cambio, quién lo hizo y cuándo
 *
 * Para no perder datos cuando varios suben a la vez:
 *   - Todas las escrituras pasan por un candado (LockService): se aplican una por una.
 *   - Cada cambio trae un opId único; si llega dos veces (reintento), se ignora.
 *   - En ediciones solo se escriben los campos que la persona cambió.
 *   - Nada se borra de verdad: "eliminado" = SI, y todo queda en Historial.
 * Las columnas se leen por su nombre: puedes reordenarlas en la hoja sin romper nada.
 */

const T = {
  Equipos: ['id','codigo','nombre','categoria','marca','modelo','serie','estado','ubicacion','responsable',
    'unidad','fecha','notas','fotoId','stock','extras','creadoEn','creadoPor','actualizadoEn','actualizadoPor','rev','eliminado','cantidad'],
  Movimientos: ['id','fecha','equipoId','codigo','nombre','tipo','motivo','cantidad','saldo','contraparte',
    'destino','notas','firmaId','registradoPor','registradoEn','anulado','registradoDev','ids','estado','estadoDe'],
  Dispositivos: ['deviceId','nombre','telefono','estado','solicitado','ultimoUso'],
  Config: ['clave','valor'],
  Historial: ['fecha','opId','persona','accion','equipoId','codigo','nombre','detalle']
};
const EDITABLES = ['codigo','nombre','categoria','marca','modelo','serie','estado','ubicacion','responsable',
  'unidad','fecha','notas','fotoId','extras'];
const ESTADOS_DISP = ['pendiente','aprobado','admin','bloqueado'];

/* ============ Ejecutar desde el editor: setup (se puede repetir sin perder datos) ============ */
function setup() {
  Object.keys(T).forEach(n => tabla(n));
  const d = hoja('Dispositivos');
  const col = head(d).indexOf('estado') + 1;
  d.getRange(2, col, d.getMaxRows() - 1, 1).setDataValidation(
    SpreadsheetApp.newDataValidation().requireValueInList(ESTADOS_DISP, true).build());
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const s1 = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
  if (s1 && ss.getSheets().length > 1 && s1.getLastRow() === 0) ss.deleteSheet(s1);
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('FOLDER_ID')) props.setProperty('FOLDER_ID', DriveApp.createFolder('Inventario de equipos — fotos').getId());
  migrarCantidades();
  Logger.log('Listo.');
}

/* Equipos creados antes del Kardex: su "cantidad" pasa a ser una entrada inicial */
function migrarCantidades() {
  const eq = leer('Equipos'), mv = leer('Movimientos');
  const con = new Set(mv.rows.map(m => m.equipoId));
  eq.rows.forEach(e => {
    if (!e.id || e.eliminado === 'SI' || con.has(e.id)) return;
    const n = Number(e.cantidad) || 0;
    if (n <= 0) return;
    agregar(mv, { id: 'mv_mig_' + e.id, fecha: e.creadoEn || ahora(), equipoId: e.id, codigo: e.codigo, nombre: e.nombre,
      tipo: 'entrada', motivo: 'Inventario inicial', cantidad: String(n), saldo: String(n), registradoPor: e.creadoPor || '', registradoEn: ahora() });
    escribir(eq, e, { stock: String(n) });
  });
}

/* ============ Entrada ============ */
function doGet() { return out({ ok: true, app: 'inventario', version: 2, hora: ahora() }); }

function doPost(e) {
  let req;
  try { req = JSON.parse(e.postData.contents); } catch (err) { return out({ ok: false, error: 'json' }); }
  try {
    const a = req.action;
    if (a === 'register') return out(register(req));
    const dev = auth(req.deviceId);
    if (!dev) return out({ ok: false, error: 'desconocido' });
    if (a === 'status') return out({ ok: true, estado: dev.estado, nombre: dev.nombre });
    if (dev.estado !== 'aprobado' && dev.estado !== 'admin') return out({ ok: false, error: 'no_autorizado', estado: dev.estado });
    touch(dev);
    if (a === 'list') return out(Object.assign({ ok: true, estado: dev.estado }, todo()));
    if (a === 'photo') return out(foto(req, dev));
    if (a === 'push') return out(push(req, dev));
    if (dev.estado !== 'admin') return out({ ok: false, error: 'solo_admin' });
    if (a === 'devices') return out({ ok: true, devices: dispositivos() });
    if (a === 'setDevice') return out(setDevice(req, dev));
    if (a === 'setConfig') return out(setConfig(req, dev));
    if (a === 'removeDevice') return out(removeDevice(req, dev));
    return out({ ok: false, error: 'accion' });
  } catch (err) {
    return out({ ok: false, error: String(err && err.message || err) });
  }
}

/* ============ Hojas por nombre de columna ============ */
function hoja(n) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(n); }
function head(sh) { const c = sh.getLastColumn(); return c ? sh.getRange(1, 1, 1, c).getValues()[0].map(String) : []; }
function tabla(n) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(n);
  if (!sh) { sh = ss.insertSheet(n); sh.setFrozenRows(1); }
  const h = head(sh);
  const falta = T[n].filter(c => h.indexOf(c) < 0);
  if (falta.length) {
    sh.getRange(1, h.length + 1, 1, falta.length).setValues([falta]).setFontWeight('bold');
    sh.getRange(1, h.length + 1, sh.getMaxRows(), falta.length).setNumberFormat('@');
  }
  return sh;
}
function leer(n) {
  const sh = tabla(n);
  const v = sh.getDataRange().getValues();
  const h = v[0].map(String);
  const tz = Session.getScriptTimeZone();
  const rows = [];
  for (let i = 1; i < v.length; i++) {
    const o = { _row: i + 1 };
    h.forEach((c, j) => { if (c) o[c] = v[i][j] instanceof Date ? Utilities.formatDate(v[i][j], tz, 'yyyy-MM-dd HH:mm') : String(v[i][j]); });
    rows.push(o);
  }
  return { sh: sh, h: h, rows: rows };
}
function fila(t, o) { return t.h.map(c => o[c] == null ? '' : o[c]); }
function agregar(t, o) {
  const r = t.sh.getLastRow() + 1;
  t.sh.getRange(r, 1, 1, t.h.length).setNumberFormat('@').setValues([fila(t, o)]);
  o._row = r; t.rows.push(o); return o;
}
function escribir(t, o, cambios) {
  Object.assign(o, cambios || {});
  t.sh.getRange(o._row, 1, 1, t.h.length).setValues([fila(t, o)]);
}
function sinRow(o) { const c = Object.assign({}, o); delete c._row; return c; }

function ahora() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss'); }
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function limpio(v, n) { return String(v == null ? '' : v).replace(/^=/, "'=").slice(0, n || 2000); }

/* ============ Dispositivos ============ */
function auth(id) {
  if (!id || String(id).length < 20) return null;
  return leer('Dispositivos').rows.find(d => d.deviceId === id) || null;
}
function touch(dev) {
  const sh = hoja('Dispositivos');
  sh.getRange(dev._row, head(sh).indexOf('ultimoUso') + 1).setValue(ahora());
}
function register(req) {
  const id = String(req.deviceId || '');
  const nombre = limpio(req.nombre, 60).trim();
  if (id.length < 20 || !nombre) return { ok: false, error: 'datos' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const t = leer('Dispositivos');
    const ya = t.rows.find(d => d.deviceId === id);
    if (ya) return { ok: true, estado: ya.estado, nombre: ya.nombre };
    const estado = t.rows.filter(d => d.deviceId).length === 0 ? 'admin' : 'pendiente'; // el primer teléfono es el administrador
    agregar(t, { deviceId: id, nombre: nombre, telefono: limpio(req.telefono, 80), estado: estado, solicitado: ahora() });
    return { ok: true, estado: estado, nombre: nombre };
  } finally { lock.releaseLock(); }
}
function dispositivos() {
  return leer('Dispositivos').rows.filter(d => d.deviceId).map(d => ({
    deviceId: d.deviceId, corto: d.deviceId.slice(0, 6).toUpperCase(), nombre: d.nombre,
    telefono: d.telefono, estado: d.estado, solicitado: d.solicitado, ultimoUso: d.ultimoUso
  }));
}
function setDevice(req, admin) {
  if (ESTADOS_DISP.indexOf(req.estado) < 0) return { ok: false, error: 'estado' };
  if (req.target === admin.deviceId && req.estado !== 'admin') return { ok: false, error: 'No puedes quitarte el acceso de administrador a ti mismo.' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const t = leer('Dispositivos');
    const d = t.rows.find(x => x.deviceId === req.target);
    if (!d) return { ok: false, error: 'no existe' };
    escribir(t, d, { estado: req.estado });
    return { ok: true, devices: dispositivos() };
  } finally { lock.releaseLock(); }
}

function removeDevice(req, admin) {
  if (req.target === admin.deviceId) return { ok: false, error: 'No puedes eliminar tu propio dispositivo.' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const t = leer('Dispositivos');
    const d = t.rows.find(x => x.deviceId === req.target);
    if (d) {
      t.sh.deleteRow(d._row);
      agregar(leer('Historial'), { fecha: ahora(), opId: 'dev_' + Date.now(), persona: admin.nombre, accion: 'eliminar dispositivo', detalle: d.nombre + ' · ' + d.telefono });
    }
    return { ok: true, devices: dispositivos() };
  } finally { lock.releaseLock(); }
}

/* ============ Config (campos) ============ */
function config() {
  const o = {};
  leer('Config').rows.forEach(r => { if (r.clave) { try { o[r.clave] = JSON.parse(r.valor); } catch (e) { o[r.clave] = r.valor; } } });
  return o;
}
function setConfig(req, dev) {
  if (!req.clave || req.valor == null) return { ok: false, error: 'datos' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const t = leer('Config');
    const v = JSON.stringify(req.valor).slice(0, 40000);
    const r = t.rows.find(x => x.clave === req.clave);
    if (r) escribir(t, r, { valor: v }); else agregar(t, { clave: req.clave, valor: v });
    agregar(leer('Historial'), { fecha: ahora(), opId: 'cfg_' + Date.now(), persona: dev.nombre, accion: 'configurar', detalle: req.clave });
    return { ok: true, config: config() };
  } finally { lock.releaseLock(); }
}

/* ============ Datos ============ */
function todo() {
  return {
    items: leer('Equipos').rows.filter(r => r.id).map(sinRow),
    movs: leer('Movimientos').rows.filter(r => r.id).map(sinRow),
    config: config()
  };
}

function foto(req, dev) {
  const opId = String(req.opId || '').replace(/[^\w-]/g, '');
  if (!opId || !req.data) return { ok: false, error: 'datos' };
  const folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('FOLDER_ID'));
  const nombre = opId + '.jpg';
  const ex = folder.getFilesByName(nombre);
  if (ex.hasNext()) return { ok: true, fotoId: ex.next().getId() };
  const f = folder.createFile(Utilities.newBlob(Utilities.base64Decode(req.data), 'image/jpeg', nombre));
  f.setDescription('Subida por ' + dev.nombre + ' — ' + ahora());
  try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { }
  return { ok: true, fotoId: f.getId() };
}

function stockDe(mv, id) {
  return mv.rows.filter(m => m.equipoId === id && m.anulado !== 'SI')
    .reduce((s, m) => s + signo(m.tipo) * (Number(m.cantidad) || 0), 0);
}

/* Recalcula los saldos del Kardex de un equipo (después de editar o anular un movimiento) */
function recalcular(mv, eq, e) {
  const lista = mv.rows.filter(m => m.equipoId === e.id)
    .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha)) || String(a.registradoEn).localeCompare(String(b.registradoEn)));
  let s = 0;
  lista.forEach(m => {
    if (m.anulado !== 'SI') s += signo(m.tipo) * (Number(m.cantidad) || 0);
    const nuevo = m.anulado === 'SI' ? '' : String(s);
    if (String(m.saldo) !== nuevo) escribir(mv, m, { saldo: nuevo });
  });
  escribir(eq, e, { stock: String(s) });
}
const MOV_EDIT = ['fecha','tipo','motivo','cantidad','contraparte','destino','notas','anulado','ids','estado','estadoDe'];
const signo = t => t === 'salida' ? -1 : t === 'cambio' ? 0 : 1;

function push(req, dev) {
  const ops = Array.isArray(req.ops) ? req.ops.slice(0, 50) : [];
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  const res = [];
  try {
    const eq = leer('Equipos'), mv = leer('Movimientos'), hi = leer('Historial');
    const hechos = new Set(hi.rows.map(r => r.opId));
    const byId = {}; eq.rows.forEach(r => byId[r.id] = r);
    const log = (opId, acc, e, det) => agregar(hi, { fecha: ahora(), opId: opId, persona: dev.nombre, accion: acc, equipoId: e ? e.id : '', codigo: e ? e.codigo : '', nombre: e ? e.nombre : '', detalle: String(det || '').slice(0, 1000) });
    for (const op of ops) {
      const opId = String(op.opId || '');
      if (!opId) { res.push({ opId: opId, ok: false, error: 'sin opId' }); continue; }
      if (hechos.has(opId)) { res.push({ opId: opId, ok: true, repetido: true }); continue; }
      const id = String(op.id || '').replace(/[^\w-]/g, '');
      const data = op.data || {};
      let cur = byId[id], aviso = '';

      if (op.kind === 'movEdit') {
        const m = mv.rows.find(x => x.id === id);
        if (!m) { res.push({ opId: opId, ok: false, error: 'movimiento no existe' }); continue; }
        const propio = m.registradoDev ? m.registradoDev === dev.deviceId : m.registradoPor === dev.nombre;
        if (dev.estado !== 'admin' && !propio) { res.push({ opId: opId, ok: false, error: 'solo puedes editar los movimientos que tú registraste' }); continue; }
        const c2 = {}, cambios = [];
        MOV_EDIT.forEach(c => {
          if (!(c in data)) return;
          let v = limpio(data[c], c === 'notas' ? 1000 : c === 'ids' ? 8000 : 200);
          if (c === 'tipo') v = ['salida','cambio'].indexOf(v) >= 0 ? v : 'entrada';
          if (c === 'cantidad') v = String(Math.abs(Number(v) || 0));
          if (c === 'anulado') v = v === 'SI' ? 'SI' : '';
          if (String(m[c] || '') !== v) { cambios.push(c + ': «' + (m[c] || '') + '» → «' + v + '»'); c2[c] = v; }
        });
        escribir(mv, m, c2);
        const e = byId[m.equipoId];
        if (e) recalcular(mv, eq, e);
        log(opId, c2.anulado === 'SI' ? 'anular movimiento' : 'editar movimiento', e, cambios.join('; '));
      } else if (op.kind === 'mov') {
        const e = byId[data.equipoId];
        if (!e) { res.push({ opId: opId, ok: false, error: 'equipo no existe' }); continue; }
        const cant = Math.abs(Number(data.cantidad) || 0);
        const tipo = ['salida','cambio'].indexOf(data.tipo) >= 0 ? data.tipo : 'entrada';
        const saldo = stockDe(mv, e.id) + signo(tipo) * cant;
        if (saldo < 0) aviso = 'Quedó stock negativo en «' + e.nombre + '» (' + saldo + '). Revisa el conteo.';
        agregar(mv, { id: id, fecha: limpio(data.fecha, 20) || ahora(), equipoId: e.id, codigo: e.codigo, nombre: e.nombre, tipo: tipo,
          motivo: limpio(data.motivo, 60), cantidad: String(cant), saldo: String(saldo), contraparte: limpio(data.contraparte, 120),
          destino: limpio(data.destino, 200), notas: limpio(data.notas, 1000), firmaId: limpio(data.firmaId, 100),
          registradoPor: dev.nombre, registradoEn: ahora(), registradoDev: dev.deviceId, ids: limpio(data.ids, 8000), estado: limpio(data.estado, 60), estadoDe: limpio(data.estadoDe, 60) });
        escribir(eq, e, { stock: String(saldo) });
        log(opId, tipo === 'cambio' ? 'cambio de estado' : tipo, e, (data.motivo || '') + ' ' + cant + (tipo === 'cambio' ? ' · ' + (data.estadoDe || '') + ' → ' + (data.estado || '') : (data.estado ? ' · ' + data.estado : '')) + (data.contraparte ? ' · ' + data.contraparte : ''));
      } else if (op.kind === 'set' || (op.kind === 'update' && (!cur || cur.eliminado === 'SI'))) {
        const base = op.kind === 'set' ? {} : (op.full || {});
        const o = {};
        EDITABLES.forEach(c => { if (base[c] != null) o[c] = limpio(base[c]); if (data[c] != null) o[c] = limpio(data[c]); });
        Object.assign(o, { id: id, actualizadoEn: ahora(), actualizadoPor: dev.nombre, rev: String((Number(cur && cur.rev) || 0) + 1), eliminado: '' });
        if (cur) { escribir(eq, cur, o); aviso = 'Restaurado: alguien lo había eliminado mientras se editaba.'; }
        else { o.creadoEn = ahora(); o.creadoPor = dev.nombre; o.stock = '0'; cur = agregar(eq, o); byId[id] = cur; }
        log(opId, aviso ? 'restaurar' : 'crear', cur, aviso);
      } else if (op.kind === 'update') {
        const prev = op.prev || {}, choque = [], cambios = [];
        const c2 = {};
        EDITABLES.forEach(c => {
          if (!(c in data)) return;
          const nuevo = limpio(data[c]);
          if (c in prev && String(cur[c] || '') !== String(prev[c] == null ? '' : prev[c]) && String(cur[c] || '') !== nuevo) choque.push(c);
          if (String(cur[c] || '') !== nuevo) { cambios.push(c + ': «' + (cur[c] || '') + '» → «' + nuevo + '»'); c2[c] = nuevo; }
        });
        Object.assign(c2, { actualizadoEn: ahora(), actualizadoPor: dev.nombre, rev: String((Number(cur.rev) || 0) + 1) });
        escribir(eq, cur, c2);
        if (choque.length) aviso = 'Otra persona también había cambiado: ' + choque.join(', ') + '. Quedó tu versión.';
        log(opId, 'editar', cur, cambios.join('; ') + (aviso ? ' | ' + aviso : ''));
      } else if (op.kind === 'delete') {
        if (cur && cur.eliminado !== 'SI') { escribir(eq, cur, { eliminado: 'SI', actualizadoEn: ahora(), actualizadoPor: dev.nombre }); log(opId, 'eliminar', cur, ''); }
        else log(opId, 'eliminar', null, 'ya no existía');
      } else { res.push({ opId: opId, ok: false, error: 'tipo' }); continue; }
      hechos.add(opId);
      res.push({ opId: opId, ok: true, aviso: aviso });
    }
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  return Object.assign({ ok: true, results: res }, todo());
}
