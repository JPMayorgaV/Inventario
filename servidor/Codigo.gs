/**
 * Inventario de equipos — servidor en Google Sheets (Apps Script)
 *
 * Hojas que crea setup():
 *   Equipos       — un equipo por fila
 *   Dispositivos  — cada teléfono que pidió acceso (pendiente / aprobado / admin / bloqueado)
 *   Historial     — cada cambio, quién lo hizo y cuándo
 *
 * Cómo se evita perder datos cuando varios suben a la vez:
 *   - Todas las escrituras pasan por un candado (LockService): se aplican una por una.
 *   - Cada cambio trae un opId único; si llega dos veces (reintento), se ignora la segunda.
 *   - En ediciones solo se escriben los campos que la persona cambió.
 *   - Las fotos se guardan con el opId como nombre: reintentar no crea duplicados.
 *   - Nada se borra de verdad: "eliminado" = SI, y queda en el Historial.
 */

const COLS = ['id','codigo','nombre','marca','modelo','serie','categoria','estado','ubicacion',
  'responsable','cantidad','fecha','notas','fotoId','creadoEn','creadoPor','actualizadoEn',
  'actualizadoPor','rev','eliminado'];
const EDITABLES = ['codigo','nombre','marca','modelo','serie','categoria','estado','ubicacion',
  'responsable','cantidad','fecha','notas','fotoId'];
const DCOLS = ['deviceId','nombre','telefono','estado','solicitado','ultimoUso'];
const HCOLS = ['fecha','opId','persona','accion','equipoId','codigo','nombre','detalle'];
const ESTADOS_DISP = ['pendiente','aprobado','admin','bloqueado'];

/* ============ Ejecutar UNA vez desde el editor: setup ============ */
function setup() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const mk = (name, cols) => {
    let sh = ss.getSheetByName(name);
    if (!sh) sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.getRange(1, 1, sh.getMaxRows(), cols.length).setNumberFormat('@'); // todo como texto
    return sh;
  };
  mk('Equipos', COLS);
  const d = mk('Dispositivos', DCOLS);
  mk('Historial', HCOLS);
  const rule = SpreadsheetApp.newDataValidation().requireValueInList(ESTADOS_DISP, true).build();
  d.getRange(2, DCOLS.indexOf('estado') + 1, d.getMaxRows() - 1, 1).setDataValidation(rule);
  const s1 = ss.getSheetByName('Hoja 1') || ss.getSheetByName('Sheet1');
  if (s1 && ss.getSheets().length > 1 && s1.getLastRow() === 0) ss.deleteSheet(s1);
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('FOLDER_ID')) {
    const f = DriveApp.createFolder('Inventario de equipos — fotos');
    props.setProperty('FOLDER_ID', f.getId());
  }
  Logger.log('Listo. Ahora: Implementar > Nueva implementación > Aplicación web.');
}

/* ============ Entrada ============ */
function doGet() {
  return out({ ok: true, app: 'inventario', hora: ahora() });
}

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
    if (a === 'list') return out({ ok: true, estado: dev.estado, items: listar() });
    if (a === 'photo') return out(foto(req, dev));
    if (a === 'push') return out(push(req, dev));
    if (dev.estado !== 'admin') return out({ ok: false, error: 'solo_admin' });
    if (a === 'devices') return out({ ok: true, devices: dispositivos() });
    if (a === 'setDevice') return out(setDevice(req, dev));
    return out({ ok: false, error: 'accion' });
  } catch (err) {
    return out({ ok: false, error: String(err && err.message || err) });
  }
}

/* ============ Dispositivos ============ */
function hoja(n) { return SpreadsheetApp.getActiveSpreadsheet().getSheetByName(n); }
function ahora() { return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd HH:mm:ss'); }
function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
function limpio(v, n) { return String(v == null ? '' : v).replace(/^=/, "'=").slice(0, n || 500); }

function filas(sh, cols) {
  const v = sh.getDataRange().getValues();
  const r = [];
  for (let i = 1; i < v.length; i++) {
    const o = { _row: i + 1 };
    cols.forEach((c, j) => o[c] = v[i][j] instanceof Date
      ? Utilities.formatDate(v[i][j], Session.getScriptTimeZone(), 'yyyy-MM-dd') : String(v[i][j]));
    r.push(o);
  }
  return r;
}

function auth(id) {
  if (!id || String(id).length < 20) return null;
  return filas(hoja('Dispositivos'), DCOLS).find(d => d.deviceId === id) || null;
}

function touch(dev) {
  const sh = hoja('Dispositivos');
  sh.getRange(dev._row, DCOLS.indexOf('ultimoUso') + 1).setValue(ahora());
}

function register(req) {
  const id = String(req.deviceId || '');
  const nombre = limpio(req.nombre, 60).trim();
  if (id.length < 20 || !nombre) return { ok: false, error: 'datos' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const sh = hoja('Dispositivos');
    const ya = filas(sh, DCOLS).find(d => d.deviceId === id);
    if (ya) return { ok: true, estado: ya.estado, nombre: ya.nombre };
    const primero = sh.getLastRow() < 2; // el primer teléfono registrado es el administrador
    const estado = primero ? 'admin' : 'pendiente';
    sh.appendRow([id, nombre, limpio(req.telefono, 80), estado, ahora(), '']);
    return { ok: true, estado: estado, nombre: nombre };
  } finally { lock.releaseLock(); }
}

function dispositivos() {
  return filas(hoja('Dispositivos'), DCOLS).map(d => ({
    deviceId: d.deviceId, corto: d.deviceId.slice(0, 6).toUpperCase(), nombre: d.nombre,
    telefono: d.telefono, estado: d.estado, solicitado: d.solicitado, ultimoUso: d.ultimoUso
  }));
}

function setDevice(req, admin) {
  if (ESTADOS_DISP.indexOf(req.estado) < 0) return { ok: false, error: 'estado' };
  if (req.target === admin.deviceId && req.estado !== 'admin') return { ok: false, error: 'No puedes quitarte el acceso de administrador a ti mismo.' };
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  try {
    const sh = hoja('Dispositivos');
    const d = filas(sh, DCOLS).find(x => x.deviceId === req.target);
    if (!d) return { ok: false, error: 'no existe' };
    sh.getRange(d._row, DCOLS.indexOf('estado') + 1).setValue(req.estado);
    return { ok: true, devices: dispositivos() };
  } finally { lock.releaseLock(); }
}

/* ============ Equipos ============ */
function listar() {
  return filas(hoja('Equipos'), COLS).filter(r => r.id).map(r => { delete r._row; return r; });
}

function foto(req, dev) {
  const opId = String(req.opId || '').replace(/[^\w-]/g, '');
  if (!opId || !req.data) return { ok: false, error: 'datos' };
  const folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('FOLDER_ID'));
  const nombre = opId + '.jpg';
  const ex = folder.getFilesByName(nombre);
  if (ex.hasNext()) return { ok: true, fotoId: ex.next().getId() }; // reintento: ya estaba
  const blob = Utilities.newBlob(Utilities.base64Decode(req.data), 'image/jpeg', nombre);
  const f = folder.createFile(blob);
  f.setDescription('Subida por ' + dev.nombre + ' — ' + ahora());
  try { f.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) { /* dominio que no permite enlaces públicos */ }
  return { ok: true, fotoId: f.getId() };
}

function push(req, dev) {
  const ops = Array.isArray(req.ops) ? req.ops.slice(0, 50) : [];
  const lock = LockService.getScriptLock(); lock.waitLock(30000);
  const res = [];
  try {
    const sh = hoja('Equipos'), hh = hoja('Historial');
    const hechos = new Set(hh.getLastRow() > 1 ? hh.getRange(2, 2, hh.getLastRow() - 1, 1).getValues().map(r => String(r[0])) : []);
    const rows = filas(sh, COLS);
    const byId = {}; rows.forEach(r => byId[r.id] = r);
    const hist = [];
    for (const op of ops) {
      const opId = String(op.opId || '');
      if (!opId) { res.push({ opId: opId, ok: false, error: 'sin opId' }); continue; }
      if (hechos.has(opId)) { res.push({ opId: opId, ok: true, repetido: true }); continue; }
      const id = String(op.id || '').replace(/[^\w-]/g, '');
      const data = op.data || {};
      const cur = byId[id];
      let aviso = '';
      if (op.kind === 'set' || (op.kind === 'update' && (!cur || cur.eliminado === 'SI'))) {
        const base = op.kind === 'set' ? {} : (op.full || {});
        const o = {};
        COLS.forEach(c => o[c] = '');
        EDITABLES.forEach(c => { if (base[c] != null) o[c] = limpio(base[c]); if (data[c] != null) o[c] = limpio(data[c]); });
        o.id = id; o.creadoEn = cur ? cur.creadoEn : ahora(); o.creadoPor = cur ? cur.creadoPor : dev.nombre;
        o.actualizadoEn = ahora(); o.actualizadoPor = dev.nombre; o.rev = String((Number(cur && cur.rev) || 0) + 1); o.eliminado = '';
        if (cur) { sh.getRange(cur._row, 1, 1, COLS.length).setValues([COLS.map(c => o[c])]); aviso = 'Restaurado: alguien lo había eliminado mientras se editaba.'; }
        else { sh.appendRow(COLS.map(c => o[c])); o._row = sh.getLastRow(); }
        byId[id] = Object.assign({ _row: cur ? cur._row : sh.getLastRow() }, o);
        hist.push([ahora(), opId, dev.nombre, cur ? 'restaurar' : 'crear', id, o.codigo, o.nombre, aviso]);
      } else if (op.kind === 'update') {
        const prev = op.prev || {};
        const choque = [];
        const cambios = [];
        EDITABLES.forEach(c => {
          if (!(c in data)) return;
          const nuevo = limpio(data[c]);
          if (c in prev && String(cur[c]) !== String(prev[c] == null ? '' : prev[c]) && String(cur[c]) !== nuevo) choque.push(c);
          if (String(cur[c]) !== nuevo) { cambios.push(c + ': «' + cur[c] + '» → «' + nuevo + '»'); cur[c] = nuevo; }
        });
        cur.actualizadoEn = ahora(); cur.actualizadoPor = dev.nombre; cur.rev = String((Number(cur.rev) || 0) + 1);
        sh.getRange(cur._row, 1, 1, COLS.length).setValues([COLS.map(c => cur[c])]);
        if (choque.length) aviso = 'Otra persona también había cambiado: ' + choque.join(', ') + '. Quedó tu versión.';
        hist.push([ahora(), opId, dev.nombre, 'editar', id, cur.codigo, cur.nombre, (cambios.join('; ') + (aviso ? ' | ' + aviso : '')).slice(0, 1000)]);
      } else if (op.kind === 'delete') {
        if (cur && cur.eliminado !== 'SI') {
          cur.eliminado = 'SI'; cur.actualizadoEn = ahora(); cur.actualizadoPor = dev.nombre; cur.rev = String((Number(cur.rev) || 0) + 1);
          sh.getRange(cur._row, 1, 1, COLS.length).setValues([COLS.map(c => cur[c])]);
          hist.push([ahora(), opId, dev.nombre, 'eliminar', id, cur.codigo, cur.nombre, '']);
        } else {
          hist.push([ahora(), opId, dev.nombre, 'eliminar', id, '', '', 'ya no existía']);
        }
      } else { res.push({ opId: opId, ok: false, error: 'tipo' }); continue; }
      hechos.add(opId);
      res.push({ opId: opId, ok: true, aviso: aviso });
    }
    if (hist.length) {
      hh.getRange(hh.getLastRow() + 1, 1, hist.length, HCOLS.length).setNumberFormat('@').setValues(hist);
    }
    SpreadsheetApp.flush();
  } finally { lock.releaseLock(); }
  return { ok: true, results: res, items: listar() };
}
