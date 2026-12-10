/**
 * Pueblo Vivo · Apps Script de la planilla.
 *  - doPost: registra los ingresos en la hoja "Ingresos" (webhook de la app).
 *            Si la persona tildó "quiero recibir novedades", la suma a la hoja
 *            "Novedades" y le manda un mail de bienvenida (una sola vez).
 *            BAJAS: si en la columna H de "Ingresos" dice BAJA en alguna de sus
 *            filas, no se le manda nada más, ni aunque vuelva a tildar la casilla.
 *            NUEVOS: si es la PRIMERA vez de esa persona, la copia también a la
 *            hoja "Ingresos nuevos" (los reingresos NO van ahí). Para cargar el
 *            historial una sola vez, correr la función PVLLENARNUEVOS.
 *  - EMPLINK: fórmula para armar el link de emprendedor de Comunidad. Uso en el Sheet: =EMPLINK(B2)
 *
 * Instalación / actualización:
 * 1. Planilla → Extensiones → Apps Script.
 * 2. Seleccioná TODO y reemplazalo por este código. Guardá (💾).
 * 3. Implementar → Administrar implementaciones → editar la existente (el lápiz) →
 *    Nueva versión → Implementar.   NO crear una implementación nueva: cambia la URL.
 * 4. La primera vez que corra te va a pedir permiso para enviar mails en tu nombre: aceptá.
 */

/* ===== Texto del mail de bienvenida. Editalo libremente. ===== */
var PV_ASUNTO = 'Gracias por pasar por Umepay 🌿';
function pvCuerpo(nombre){
  var hola = nombre ? ('Hola ' + nombre + '!') : '¡Hola!';
  return hola + '\n\n' +
  'Gracias por entrar a la app de Pueblo Vivo y por querer recibir nuestras novedades.\n\n' +
  'Cada tanto te vamos a escribir para contarte lo que va pasando en Umepay: los lotes y casas ' +
  'que salen a la venta, los cambios de precio, y las casas disponibles para alojarte. ' +
  'Nada más que eso, y sin llenarte la casilla.\n\n' +
  'Mientras tanto podés seguir mirando el mapa acá:\n' + PV_BASE + '\n\n' +
  'Si en algún momento no querés recibir más, respondé este mail con la palabra BAJA y te sacamos ' +
  'de la lista enseguida.\n\n' +
  '¡Nos vemos!\n' +
  'Fran y Cande · Pueblo Vivo · Umepay';
}

/* ========================= INGRESOS ========================= */
function doPost(e){
  try{
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName('Ingresos') || ss.insertSheet('Ingresos');

    // Encabezado fijo (columnas A-E). No toca F/G (Origen, Umepay), que las manejás vos.
    sh.getRange(1, 1, 1, 5).setValues([['Fecha','Nombre','WhatsApp','Tipo','Mail']]);
    sh.getRange(1, 8).setValue('Novedades');   // columna H: dejo F y G libres para vos

    var d = JSON.parse(e.postData.contents);
    var fecha = Utilities.formatDate(new Date(), 'America/Argentina/Buenos_Aires', 'dd/MM/yyyy HH:mm:ss');
    var quiere = (d.novedades == 1 || d.novedades === true || d.novedades === '1');
    // ¿Alguna vez pidió la baja? Se mira ANTES de escribir la fila nueva.
    var baja = pvEstaDeBaja(ss, d.mail);

    // Busco la última fila que tenga FECHA (columna A) — que la escribe SOLO la app.
    // Así, lo que haya en F/G (fórmulas, marcas) NO desplaza el ingreso nuevo: se acabó el "hueco".
    // De paso junto las personas que YA existían (mail, o WhatsApp si no hay mail),
    // mirando solo las filas de ANTES, para saber si este ingreso es nuevo o un reingreso.
    var n = sh.getLastRow();
    var lastA = 1;
    var existentes = {};
    if (n > 0){
      var prev = sh.getRange(1, 1, n, 5).getValues();   // A..E (Fecha..Mail)
      for (var i = 0; i < prev.length; i++){
        if (String(prev[i][0]).trim() !== ''){
          lastA = i + 1;
          if (i >= 1){                                     // i=0 es el encabezado
            var k = pvKeyIngreso(prev[i][4], prev[i][2]);  // E=Mail, C=WhatsApp
            if (k) existentes[k] = 1;
          }
        }
      }
    }
    var fila = lastA + 1;
    sh.getRange(fila, 1, 1, 5).setValues([[fecha, d.nombre || '', d.whatsapp || '', d.tipo || 'registro', d.mail || '']]);
    // La BAJA se re-escribe en la fila nueva: queda a la vista y no se pierde nunca.
    sh.getRange(fila, 8).setValue(baja ? 'BAJA' : (quiere ? 'SI' : ''));

    // ¿PRIMERA vez de esta persona? Entonces va también a la hoja "Ingresos nuevos".
    // Si ya figuraba antes (reingreso), NO se copia: esa hoja queda solo con los nuevos.
    var miKey = pvKeyIngreso(d.mail, d.whatsapp);
    if (!miKey || !existentes[miKey]){
      pvSumarIngresoNuevo(ss, fecha, d.nombre || '', d.whatsapp || '', d.tipo || 'registro', d.mail || '');
    }

    // Si pidió novedades, lo sumo a la lista y le mando la bienvenida (una sola vez por mail).
    // Si alguna vez pidió la baja, no: la baja manda, aunque vuelva a tildar la casilla.
    if (quiere && d.mail && !baja) pvSumarANovedades(ss, d.nombre || '', d.mail, d.whatsapp || '', fecha);

    return ContentService.createTextOutput(JSON.stringify({ok:true}))
      .setMimeType(ContentService.MimeType.JSON);
  }catch(err){
    return ContentService.createTextOutput(JSON.stringify({ok:false, error:String(err)}))
      .setMimeType(ContentService.MimeType.JSON);
  }
}

/* ========================= VERIFICACIÓN POR MAIL =========================
 * La app llama por JSONP (?accion=...&callback=...):
 *   accion=ping   -> {ok:true}  (la app detecta que la verificación está disponible)
 *   accion=codigo -> manda un código de 6 dígitos al mail y lo guarda 10 min
 *   accion=verif  -> compara el código que puso la persona
 */
function doGet(e){
  var p = (e && e.parameter) || {};
  var cb = p.callback || 'cb';
  var out;
  try{
    if (p.accion === 'ping')        out = {ok:true};
    else if (p.accion === 'codigo') out = pvEnviarCodigo(p.mail);
    else if (p.accion === 'verif')  out = pvVerificarCodigo(p.mail, p.cod);
    else                            out = {ok:false, error:'accion'};
  }catch(err){ out = {ok:false, error:String(err)}; }
  return ContentService.createTextOutput(cb + '(' + JSON.stringify(out) + ')')
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}
function pvCodeKey(mail){ return 'pvcod_' + String(mail||'').trim().toLowerCase(); }
function pvEnviarCodigo(mail){
  mail = String(mail||'').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return {ok:false, error:'mail'};
  var codigo = '' + Math.floor(100000 + Math.random()*900000);   // 6 dígitos
  CacheService.getScriptCache().put(pvCodeKey(mail), codigo, 600);  // vence en 10 min
  MailApp.sendEmail({
    to: mail,
    subject: 'Tu código de Pueblo Vivo: ' + codigo,
    body: 'Tu código para entrar a la app de Pueblo Vivo es:\n\n    ' + codigo + '\n\n' +
          'Vence en 10 minutos. Si no fuiste vos, ignorá este mail.\n\nFran y Cande · Pueblo Vivo · Umepay'
  });
  return {ok:true};
}
function pvVerificarCodigo(mail, cod){
  mail = String(mail||'').trim().toLowerCase();
  cod  = String(cod||'').replace(/\D/g,'');
  var guardado = CacheService.getScriptCache().get(pvCodeKey(mail));
  if (guardado && guardado === cod){ CacheService.getScriptCache().remove(pvCodeKey(mail)); return {ok:true}; }
  return {ok:false};
}

/* ===== INGRESOS NUEVOS (una fila por persona, solo la PRIMERA vez) =====
 * La hoja "Ingresos" sigue con TODO (nuevos + reingresos).
 * La hoja "Ingresos nuevos" junta solo la primera vez de cada persona.
 * "La misma persona" = mismo mail; si no tiene mail, mismo WhatsApp.
 */
function pvKeyIngreso(mail, tel){
  mail = String(mail || '').trim().toLowerCase();
  if (mail) return mail;
  var t = String(tel || '').replace(/\D/g, '');
  return t ? 'tel:' + t : '';
}
function pvSumarIngresoNuevo(ss, fecha, nombre, whatsapp, tipo, mail){
  var sh = ss.getSheetByName('Ingresos nuevos');
  if (!sh){
    sh = ss.insertSheet('Ingresos nuevos');
    sh.getRange(1, 1, 1, 5).setValues([['Fecha','Nombre','WhatsApp','Tipo','Mail']]);
    sh.setFrozenRows(1);
  }
  var fila = sh.getLastRow() + 1;   // esta hoja la escribe SOLO el script: sin huecos
  sh.getRange(fila, 1, 1, 5).setValues([[fecha, nombre, whatsapp, tipo, mail]]);
}

/** UNA SOLA VEZ: llena "Ingresos nuevos" con el historial que ya está en "Ingresos".
 *  Toma la PRIMERA aparición de cada persona. Después, doPost la mantiene sola.
 *  Para correrla: en el editor de Apps Script, elegí PVLLENARNUEVOS arriba y apretá ▶ Ejecutar. */
function PVLLENARNUEVOS(){
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var src = ss.getSheetByName('Ingresos');
  var sh = ss.getSheetByName('Ingresos nuevos') || ss.insertSheet('Ingresos nuevos');
  sh.clearContents();
  sh.getRange(1, 1, 1, 5).setValues([['Fecha','Nombre','WhatsApp','Tipo','Mail']]);
  sh.setFrozenRows(1);
  if (!src || src.getLastRow() < 2) return;
  var v = src.getRange(2, 1, src.getLastRow() - 1, 5).getValues();   // A..E
  var vistos = {}, out = [];
  for (var i = 0; i < v.length; i++){
    var fecha = String(v[i][0] == null ? '' : v[i][0]).trim();
    if (!fecha) continue;                              // fila que no es un ingreso de la app
    var nombre = String(v[i][1] == null ? '' : v[i][1]).trim();
    var tel    = String(v[i][2] == null ? '' : v[i][2]).trim();
    var tipo   = String(v[i][3] == null ? '' : v[i][3]).trim();
    var mail   = String(v[i][4] == null ? '' : v[i][4]).trim();
    var key = pvKeyIngreso(mail, tel);
    if (key){
      if (vistos[key]) continue;                       // ya tomé su primer ingreso
      vistos[key] = 1;
    }
    out.push([fecha, nombre, tel, tipo, mail]);        // sin mail ni tel: lo dejo igual (no lo pierdo)
  }
  if (out.length) sh.getRange(2, 1, out.length, 5).setValues(out);
}

/* ===== LIMPIAR TRUCHOS (correr a mano: elegí PVLIMPIAR arriba y ▶ Ejecutar) =====
 * Borra de "Ingresos" e "Ingresos nuevos" las filas de prueba / truchas, por MAIL exacto
 * (o por nombre, para "Nombre Real"). Si querés sumar o sacar alguno, editá las listas de abajo. */
var MAILS_BASURA = [
  '1@hotmail.com', 'c@gmail.com', 'juanperez@gmail.com', 'pepito123@gmail.com',
  'test@gmail.com', 'pruebanuevos30nov@gmail.com', 'morettosantiago@gmail.com'
];
var NOMBRES_BASURA = ['nombre real'];
function PVLIMPIAR(){
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var mails = MAILS_BASURA.map(function(m){ return m.trim().toLowerCase(); });
  var noms  = NOMBRES_BASURA.map(function(n){ return n.trim().toLowerCase(); });
  var total = 0;
  ['Ingresos', 'Ingresos nuevos'].forEach(function(hoja){
    var sh = ss.getSheetByName(hoja); if (!sh) return;
    var n = sh.getLastRow(); if (n < 2) return;
    var v = sh.getRange(1, 1, n, 5).getValues();   // A..E (Fecha, Nombre, WhatsApp, Tipo, Mail)
    for (var i = n - 1; i >= 1; i--){               // de abajo hacia arriba, así no se corren los índices
      var nombre = String(v[i][1] || '').trim().toLowerCase();
      var mail   = String(v[i][4] || '').trim().toLowerCase();
      if (mails.indexOf(mail) >= 0 || noms.indexOf(nombre) >= 0){ sh.deleteRow(i + 1); total++; }
    }
  });
  ss.toast('Borradas ' + total + ' filas truchas.');
}

/* ===== Lista de novedades + mail de bienvenida ===== */
function pvSumarANovedades(ss, nombre, mail, whatsapp, fecha){
  var sh = ss.getSheetByName('Novedades');
  if (!sh){
    sh = ss.insertSheet('Novedades');
    sh.getRange(1, 1, 1, 6).setValues([['Fecha','Nombre','Mail','WhatsApp','Bienvenida','Baja']]);
    sh.setFrozenRows(1);
  }
  mail = String(mail).trim().toLowerCase();

  // ¿Ya está en la lista? Entonces no lo duplico ni le mando otra bienvenida.
  var n = sh.getLastRow();
  if (n > 1){
    var mails = sh.getRange(2, 3, n - 1, 1).getValues();
    for (var i = 0; i < mails.length; i++){
      if (String(mails[i][0]).trim().toLowerCase() === mail) return;
    }
  }

  var fila = (n < 1 ? 1 : n) + 1;
  sh.getRange(fila, 1, 1, 6).setValues([[fecha, nombre, mail, whatsapp, '', '']]);

  // El mail va DESPUÉS de guardar: si el envío falla, igual no perdemos el contacto.
  try{
    MailApp.sendEmail({ to: mail, subject: PV_ASUNTO, body: pvCuerpo(pvPrimerNombre(nombre)) });
    sh.getRange(fila, 5).setValue('enviada ' + fecha);
  }catch(err){
    sh.getRange(fila, 5).setValue('ERROR: ' + String(err));
  }
}
function pvPrimerNombre(n){
  n = String(n || '').trim();
  if (!n) return '';
  var p = n.split(/\s+/)[0];
  return p.charAt(0).toUpperCase() + p.slice(1).toLowerCase();
}

/* ===== BAJAS =====
 * Para dar de baja a alguien: escribí la palabra BAJA en la columna H (Novedades)
 * de la hoja Ingresos, en CUALQUIERA de sus filas. Con una sola alcanza.
 * La baja le gana siempre al SI, y no se puede perder: no hay que borrar ninguna fila.
 */

/** Todos los mails que pidieron la baja, en un diccionario para buscar rápido. */
function pvMailsDeBaja(ss){
  var out = {};
  var sh = ss.getSheetByName('Ingresos');
  if (!sh || sh.getLastRow() < 2) return out;
  var v = sh.getRange(2, 5, sh.getLastRow() - 1, 4).getValues();   // E=Mail … H=Novedades
  for (var i = 0; i < v.length; i++){
    var mail = String(v[i][0]).trim().toLowerCase();
    if (mail && /baja/i.test(String(v[i][3]))) out[mail] = 1;
  }
  return out;
}
function pvEstaDeBaja(ss, mail){
  mail = String(mail || '').trim().toLowerCase();
  if (!mail) return false;
  return !!pvMailsDeBaja(ss)[mail];
}

/** Devuelve los mails de la lista, sin los que pidieron la baja ni repetidos.
 *  Uso en el Sheet (en una celda vacía):  =PVLISTA()                    */
function PVLISTA(){
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sh = ss.getSheetByName('Novedades');
  if (!sh || sh.getLastRow() < 2) return '';
  var bajas = pvMailsDeBaja(ss);       // las BAJA escritas en la hoja Ingresos
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues();
  var out = [], vistos = {};
  for (var i = 0; i < v.length; i++){
    var mail = String(v[i][2]).trim().toLowerCase();
    if (!mail) continue;
    if (String(v[i][5]).trim()) continue;   // columna Baja de esta misma hoja
    if (bajas[mail] || vistos[mail]) continue;
    vistos[mail] = 1;
    out.push(mail);
  }
  return out.join(', ');
}

/* ================= LINK DE EMPRENDEDOR (Comunidad) ================= */
// El secreto queda escondido acá (quien mira el Sheet no lo ve). Tiene que ser EL MISMO que en Supabase.
var PV_SECRET = 'pv9k3m7q2x8w4t6r1n5b0z';
var PV_BASE   = 'https://pueblo-vivo.github.io/Pueblo-Vivo/';

function pvSlug(n){
  if(n == null) return '';
  return String(n).toLowerCase()
    .normalize('NFD').replace(RegExp('['+String.fromCharCode(768)+'-'+String.fromCharCode(879)+']','g'),'')
    .replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');
}
function pvMd5(s){
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, s, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i=0; i<raw.length; i++){ var b=(raw[i]+256)%256; hex += (b<16?'0':'') + b.toString(16); }
  return hex;
}
/** Link de emprendedor. Uso en el Sheet: =EMPLINK(B2) */
function EMPLINK(id){
  var slug = pvSlug(id);
  if(!slug) return '';
  var clave = pvMd5(slug + PV_SECRET).substring(0,10);
  return PV_BASE + '?emp=' + slug + '&clave=' + clave;
}

/* ===== CONTACTOS SIN REPETIR =====
 * Devuelve una tabla con una fila por persona, sacando a los de Umepay.
 * Uso: en una hoja nueva, en la celda A1, escribí    =PVCONTACTOS()
 * Se actualiza sola cuando entra gente nueva (puede tardar unos segundos).
 *
 * Quién es "de Umepay": cualquiera que tenga la palabra umepay en la columna
 * Origen (F) o en la columna Umepay (G), en alguna de sus filas.
 * Quién es "la misma persona": el mismo mail. Las filas que vinieron sin mail
 * se agrupan por teléfono. No junto por teléfono a los que sí tienen mail,
 * porque hay teléfonos inventados (111111111) repetidos entre personas distintas.
 */
function PVCONTACTOS(){
  var cab = [['Nombre','Mail','WhatsApp','Veces','Última vez','Baja']];
  var sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Ingresos');
  if (!sh || sh.getLastRow() < 2) return cab;
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 8).getValues();

  var orden = [], g = {};
  for (var i = 0; i < v.length; i++){
    var fecha = String(v[i][0] == null ? '' : v[i][0]).trim();
    if (!fecha) continue;                       // fila que no es un ingreso de la app
    var nombre = String(v[i][1] == null ? '' : v[i][1]).trim();
    var telRaw = String(v[i][2] == null ? '' : v[i][2]).trim();
    var mail   = String(v[i][4] == null ? '' : v[i][4]).trim().toLowerCase();
    var ume    = /umepay/i.test(String(v[i][5]) + ' ' + String(v[i][6]));
    var baja   = /baja/i.test(String(v[i][7]));
    var tel    = telRaw.replace(/\D/g, '');
    var clave  = mail || (tel ? 'tel:' + tel : '');
    if (!clave) continue;

    if (!g[clave]){
      g[clave] = {nombre:'', mail:mail, tel:'', veces:0, ult:'', ultN:-1, ume:false, baja:false};
      orden.push(clave);
    }
    var r = g[clave];
    r.veces++;
    if (ume)  r.ume  = true;
    if (baja) r.baja = true;
    var n = pvFechaNum(fecha);
    if (n >= r.ultN){ r.ultN = n; r.ult = fecha; if (nombre) r.nombre = nombre; if (telRaw) r.tel = telRaw; }
    if (!r.nombre && nombre) r.nombre = nombre;
    if (!r.tel && telRaw)    r.tel = telRaw;
  }

  var out = [];
  for (var j = 0; j < orden.length; j++){
    var x = g[orden[j]];
    if (x.ume) continue;
    out.push([x.nombre, x.mail, x.tel, x.veces, x.ult, x.baja ? 'BAJA' : '']);
  }
  out.sort(function(a, b){
    var A = String(a[0]).toLowerCase(), B = String(b[0]).toLowerCase();
    return A < B ? -1 : (A > B ? 1 : 0);
  });
  return cab.concat(out);
}

/** "dd/MM/yyyy HH:mm:ss" -> número comparable, para saber cuál es la última. */
function pvFechaNum(s){
  var m = String(s).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ ,]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return 0;
  return Number(m[3]) * 1e10 + Number(m[2]) * 1e8 + Number(m[1]) * 1e6 +
         Number(m[4] || 0) * 1e4 + Number(m[5] || 0) * 100 + Number(m[6] || 0);
}
