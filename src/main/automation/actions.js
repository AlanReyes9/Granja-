// Acciones de bajo nivel sobre un dispositivo: toques humanizados, texto, UI dump, etc.
import { shellQuote } from '../devices.js';
import fs from 'node:fs';
import path from 'node:path';
import { queryXpath, bestXpath, absoluteXpath } from './xpath.js';

export const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(new Error('Detenido'));
  const t = setTimeout(resolve, Math.max(0, ms));
  signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('Detenido')); }, { once: true });
});

export const randInt = (min, max) => Math.floor(min + Math.random() * (max - min + 1));

/** Reemplaza {var}, {rand:a-b}, {pick:x|y|z}, {timestamp} en un texto. */
export function renderTemplate(text, vars) {
  if (text == null) return '';
  return String(text).replace(/\{([^{}]+)\}/g, (whole, expr) => {
    expr = expr.trim();
    if (expr.startsWith('rand:')) {
      const [a, b] = expr.slice(5).split('-').map(Number);
      return Number.isFinite(a) && Number.isFinite(b) ? String(randInt(a, b)) : whole;
    }
    if (expr.startsWith('pick:')) {
      const opts = expr.slice(5).split('|');
      return opts[randInt(0, opts.length - 1)];
    }
    if (expr === 'timestamp') return String(Date.now());
    if (Object.prototype.hasOwnProperty.call(vars, expr)) return String(vars[expr]);
    return whole;
  });
}

/** Convierte "50%" o "540" a píxeles según el tamaño de pantalla. */
export function resolveCoord(value, total) {
  // Se aceptan también "540px", "540 px", "33,5%" o "33.5 %".
  const v = String(value).trim().toLowerCase().replace(/\s+/g, '').replace(/px$/, '').replace(',', '.');
  if (v.endsWith('%')) {
    const pct = Number(v.slice(0, -1));
    if (!Number.isFinite(pct)) throw new Error(`Coordenada inválida: "${value}" (usa un número de píxeles, como 540, o un porcentaje, como 50%)`);
    return Math.round((pct / 100) * total);
  }
  const num = Number(v);
  if (v === '' || !Number.isFinite(num)) throw new Error(`Coordenada inválida: "${value}" (usa un número de píxeles, como 540, o un porcentaje, como 50%)`);
  return Math.round(num);
}

export async function resolvePoint(device, x, y) {
  const size = await device.getScreenSize();
  return [resolveCoord(x, size.width), resolveCoord(y, size.height)];
}

export async function tap(device, x, y, jitter = 0) {
  const j = () => (jitter ? randInt(-jitter, jitter) : 0);
  x += j(); y += j();
  // Dentro de la pantalla: un toque fuera de ella no hace nada (p. ej. la variación en un borde).
  const size = device.getScreenSize ? await device.getScreenSize().catch(() => null) : null;
  if (size) { x = Math.min(size.width - 1, Math.max(0, x)); y = Math.min(size.height - 1, Math.max(0, y)); }
  const out = String(await device.shell(await tapCommand(device, x, y)) ?? '').trim();
  // "input" no falla con código de error cuando Android rechaza el toque: solo lo escribe.
  if (/exception|error|permission|denied|not found|unknown/i.test(out)) throw new Error(`Android rechazó el toque: ${inputErrorText(out)}`);
  return { x, y };
}

/** Explica los rechazos de "input" más comunes. */
export function inputErrorText(out) {
  const line = out.split('\n').find((l) => /exception|error|permission|denied/i.test(l)) || out.split('\n')[0];
  if (/INJECT_EVENTS|SecurityException/i.test(out)) {
    return `${line.trim()}. Este teléfono no deja tocar por ADB: en Opciones de desarrollador activa "Depuración USB (ajustes de seguridad)" (Xiaomi/Redmi/POCO) o "Desactivar supervisión de permisos" (Oppo/Realme/OnePlus) y reinicia el teléfono.`;
  }
  return line.trim();
}

/**
 * Doble toque rápido. Cada "input tap" arranca un proceso en el teléfono (0,2-0,5 s), así que dos
 * seguidos llegarían demasiado separados para contar como doble toque: el primero se lanza en segundo
 * plano y el segundo sale "interval" ms después, los dos en una sola orden.
 */
export async function doubleTap(device, x, y, interval = 100, jitter = 0) {
  const j = (v) => (v ? randInt(-v, v) : 0);
  x += j(jitter); y += j(jitter);
  const size = device.getScreenSize ? await device.getScreenSize().catch(() => null) : null;
  const clamp = (v, max) => (max ? Math.min(max - 1, Math.max(0, v)) : Math.max(0, v));
  const p1 = [clamp(x, size?.width), clamp(y, size?.height)];
  const p2 = [clamp(x + j(2), size?.width), clamp(y + j(2), size?.height)];
  const secs = (Math.min(400, Math.max(30, Number(interval) || 100)) / 1000).toFixed(3);
  const out = String(await device.shell(`input tap ${p1.join(' ')} & sleep ${secs}; input tap ${p2.join(' ')}; wait`) ?? '').trim();
  if (/exception|error|permission|denied/i.test(out)) throw new Error(`Android rechazó el toque: ${inputErrorText(out)}`);
  return { x: p1[0], y: p1[1] };
}

/**
 * Comando de toque. En Android 7 y anteriores "input tap" pulsa y suelta en el mismo instante y muchas
 * apps lo ignoran: allí se hace una pulsación corta de verdad (un "swipe" quieto de ~0,1 s).
 */
export async function tapCommand(device, x, y) {
  const sdk = device.sdk ? await device.sdk().catch(() => 0) : 0;
  return sdk && sdk <= 25 ? `input swipe ${x} ${y} ${x} ${y} ${randInt(80, 130)}` : `input tap ${x} ${y}`;
}

/**
 * Deslizamiento. En modo humano varía ligeramente los extremos y la duración.
 * Se usa un único "input swipe": encadenar varios "input motionevent" tarda ~0,4 s por llamada en un
 * teléfono real, el gesto se vuelve lentísimo y Android lo interpreta como pulsación larga en vez de scroll.
 */
export async function swipe(device, x1, y1, x2, y2, ms, humanize) {
  if (humanize) {
    const size = await device.getScreenSize();
    const v = Math.round(Math.min(size.width, size.height) * 0.02);
    const clampX = (n) => Math.min(size.width - 1, Math.max(0, n));
    const clampY = (n) => Math.min(size.height - 1, Math.max(0, n));
    x1 = clampX(x1 + randInt(-v, v)); y1 = clampY(y1 + randInt(-v, v));
    x2 = clampX(x2 + randInt(-v, v)); y2 = clampY(y2 + randInt(-v, v));
    ms = Math.round(ms * (0.8 + Math.random() * 0.5));
  }
  await device.shell(`input swipe ${x1} ${y1} ${x2} ${y2} ${Math.max(50, ms)}`);
}

/**
 * Prepara texto para "input text". El texto va entre comillas simples (shellQuote), así que no hay
 * que escapar nada más: una barra invertida se escribiría literalmente en el teléfono.
 * Android convierte "%s" en espacio, por eso los espacios se envían así.
 */
export function escapeInputText(text) {
  return String(text).replace(/ /g, '%s');
}

/** Quita acentos y diacríticos y descarta lo que no sea ASCII imprimible (emojis…). */
export function asciiFold(text) {
  return String(text).normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[ßẞ]/g, 'ss').replace(/[^\x20-\x7e]/g, '').replace(/ {2,}/g, ' ');
}

export async function typeText(device, text, humanize, signal) {
  const ascii = /^[\x20-\x7e]*$/.test(text);
  if (!ascii) {
    // Texto con acentos/emojis: tal cual solo con ADBKeyBoard como teclado activo.
    const ime = String(await device.shell('settings get secure default_input_method').catch(() => ''));
    if (ime.includes('com.android.adbkeyboard')) {
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      await device.shell(`am broadcast -a ADB_INPUT_B64 --es msg ${b64}`);
      return;
    }
    // Sin ADBKeyBoard: se escribe sin acentos (búsqueda → busqueda, ñ → n), que para buscar basta.
    const plain = asciiFold(text);
    if (!plain.trim()) throw new Error('Para escribir este texto (emojis u otros alfabetos) instala y activa ADBKeyBoard en el dispositivo');
    return typeText(device, plain, humanize, signal);
  }
  if (!humanize) {
    await device.shell(`input text ${shellQuote(escapeInputText(text))}`);
    return;
  }
  for (const ch of text) {
    await device.shell(`input text ${shellQuote(escapeInputText(ch))}`);
    await sleep(randInt(60, 220), signal);
  }
}

// ---------- UI (uiautomator) ----------

const decodeXml = (s) => s.replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#10;/g, '\n').replace(/&amp;/g, '&');

/**
 * Elementos de la pantalla con su árbol: cada uno lleva sus atributos tal cual (attrs), su posición
 * y el índice de su padre y de sus hijos (para el XPath).
 */
export function parseUiDump(xml) {
  const nodes = [];
  const stack = [];
  const re = /<node\b([^>]*?)(\/?)>|<\/node>/g;
  let m;
  while ((m = re.exec(xml))) {
    if (m[0] === '</node>') { stack.pop(); continue; }
    const attrs = {};
    m[1].replace(/([\w-]+)="([^"]*)"/g, (_, k, v) => { attrs[k] = decodeXml(v); });
    const b = (attrs.bounds || '').match(/\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/);
    const [x1, y1, x2, y2] = b ? b.slice(1).map(Number) : [0, 0, 0, 0];
    const parent = stack.length ? stack[stack.length - 1] : null;
    const node = {
      index: nodes.length, parent, children: [], attrs,
      text: attrs.text || '', desc: attrs['content-desc'] || '', id: attrs['resource-id'] || '',
      cls: attrs.class || '', clickable: attrs.clickable === 'true',
      bounds: [x1, y1, x2, y2], cx: Math.round((x1 + x2) / 2), cy: Math.round((y1 + y2) / 2),
    };
    nodes.push(node);
    if (parent != null) nodes[parent].children.push(node.index);
    if (!m[2]) stack.push(node.index);
  }
  return nodes;
}

/** Añade a cada elemento su XPath corto y su XPath absoluto (para el inspector). */
export function addXpaths(nodes) {
  for (const n of nodes) {
    n.xpath = bestXpath(nodes, n);
    n.xpathAbs = absoluteXpath(nodes, n);
  }
  return nodes;
}

/**
 * Lee los elementos de la pantalla. uiautomator falla a menudo mientras hay animaciones
 * ("could not get idle state"), así que se reintenta antes de dar error: devolver una lista vacía
 * haría que "Tocar texto" siguiera por "no encontrado" sin avisar del problema real.
 */
export async function dumpUiXml(device, signal) {
  let last = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    const out = await device.shell('rm -f /sdcard/granja_ui.xml; uiautomator dump /sdcard/granja_ui.xml 2>&1; cat /sdcard/granja_ui.xml 2>/dev/null', { timeout: 25000 });
    if (out.includes('<hierarchy')) return out.slice(out.indexOf('<?xml') >= 0 ? out.indexOf('<?xml') : out.indexOf('<hierarchy'));
    last = out.trim().split('\n')[0];
    await sleep(600, signal);
  }
  throw new Error(`No se pudieron leer los elementos de la pantalla (uiautomator): ${last || 'sin respuesta'}`);
}

export async function dumpUi(device, signal) {
  return parseUiDump(await dumpUiXml(device, signal));
}

export function findNode(nodes, { text, exact, id, xpath, vars }) {
  if (xpath) return queryXpath(nodes, xpath, vars)[0];
  if (id) return nodes.find((n) => n.id === id || n.id.endsWith(`:id/${id}`));
  const needle = String(text).toLowerCase();
  const match = (s) => (exact ? s.toLowerCase() === needle : s.toLowerCase().includes(needle));
  return nodes.find((n) => n.text && match(n.text)) || nodes.find((n) => n.desc && match(n.desc));
}

/** Espera hasta que aparezca un elemento o venza el tiempo. */
export async function waitForNode(device, query, timeout, signal) {
  const end = Date.now() + Math.max(0, timeout);
  let readOk = false;
  let lastError;
  do {
    let nodes;
    try {
      nodes = await dumpUi(device, signal);
      readOk = true;
    } catch (e) {
      // Con vídeo o animaciones uiautomator falla a ratos: se sigue intentando hasta que venza el tiempo.
      if (signal?.aborted) throw e;
      lastError = e;
    }
    const node = nodes && findNode(nodes, query);
    if (node) return node;
    if (Date.now() >= end) break;
    await sleep(700, signal);
  } while (Date.now() < end);
  // Si no se pudo leer la pantalla ni una vez, es un problema real y se avisa en vez de decir "no encontrado".
  if (!readOk && lastError) throw lastError;
  return null;
}

/** Estado de la pantalla: si está apagada y si hay pantalla de bloqueo. */
export async function screenState(device) {
  const out = await device.shell(
    "dumpsys power | grep -E 'mWakefulness=|Display Power: state='; dumpsys window | grep -i -E 'mDreamingLockscreen=true|mShowingLockscreen=true|isStatusBarKeyguard=true|mKeyguardShowing=true|keyguardShowing=true'",
  );
  return {
    asleep: /mWakefulness=(Asleep|Dozing)|Display Power: state=OFF/i.test(out),
    locked: /(Lockscreen|Keyguard|keyguardShowing)\w*=true/i.test(out),
  };
}

/**
 * Abre una app como lo haría el launcher: busca su actividad de inicio y la lanza con "am start".
 * No se usa "monkey": en varias capas de Android (MIUI, One UI…) se queda colgado mientras el teléfono
 * sigue conectado y la app no se abre hasta que se corta la conexión.
 */
export async function launchApp(device, pkg) {
  const name = String(pkg || '').trim();
  if (!/^[A-Za-z][\w]*(\.[A-Za-z0-9_]+)+$/.test(name)) throw new Error(`Paquete no válido: "${name}"`);
  const resolved = await device.shell(`cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${name} 2>/dev/null`, { timeout: 10000 }).catch(() => '');
  const component = resolved.trim().split('\n').pop().trim();
  if (/^[\w.]+\/[\w.$]+$/.test(component)) {
    // NEW_TASK | RESET_TASK_IF_NEEDED: si la app ya estaba abierta, la trae al frente como el icono.
    const out = await device.shell(`am start -n ${component} -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -f 0x10200000`, { timeout: 15000 });
    if (/Error:|Exception/.test(out)) throw new Error(`No se pudo abrir ${name}: ${out.trim().split('\n').pop()}`);
    return component;
  }
  const installed = await device.shell(`pm path ${name}`, { timeout: 10000 }).catch(() => '');
  if (!installed.includes('package:')) throw new Error(`La app ${name} no está instalada`);
  // Android antiguos sin "cmd package resolve-activity" (6 o anterior).
  const out = await device.shell(`monkey -p ${name} -c android.intent.category.LAUNCHER 1 2>&1`, { timeout: 15000 });
  if (/No activities found|monkey aborted/i.test(out)) throw new Error(`La app ${name} no tiene pantalla de inicio que abrir`);
  return name;
}

export async function foregroundPackage(device) {
  const out = await device.shell("dumpsys window | grep -E 'mCurrentFocus|mFocusedApp'");
  const m = out.match(/([a-zA-Z0-9_.]+)\/[a-zA-Z0-9_.$]+/);
  return m ? m[1] : '';
}

export function hexToRgb(hex) {
  const h = hex.replace('#', '').trim();
  const v = h.length === 3 ? h.split('').map((c) => c + c).join('') : h;
  return [parseInt(v.slice(0, 2), 16), parseInt(v.slice(2, 4), 16), parseInt(v.slice(4, 6), 16)];
}

const GALLERY_DIR = '/sdcard/DCIM/NexusFarmer';

/**
 * Copia un vídeo o foto a la galería del teléfono y lo abre con "Compartir" (ACTION_SEND) en la app
 * indicada, como si se eligiera desde la galería. Devuelve la ruta en el teléfono y su content://.
 */
export async function shareMedia(device, { file, pkg, mime = 'video/*', signal }) {
  if (!file) throw new Error('Falta el archivo que se va a compartir');
  if (!/^[\w.]+$/.test(pkg || '')) throw new Error(`Paquete de app no válido: ${pkg}`);
  let remote = file;
  if (!/^\/(sdcard|storage)\//.test(file)) {
    if (!fs.existsSync(file)) throw new Error(`No existe el archivo en el PC: ${file}`);
    // Nombre seguro para el shell y para la consulta a la galería.
    const name = path.basename(file.replace(/\\/g, '/')).replace(/[^\w.-]+/g, '_');
    remote = `${GALLERY_DIR}/${name}`;
    await device.shell(`mkdir -p ${GALLERY_DIR}`);
    await device.push(file, remote);
  }
  const image = /^image\//.test(mime);
  const table = image ? 'images' : 'video';
  const tail = remote.replace(/^\/(sdcard|storage\/emulated\/\d+)/, '');
  if (/'/.test(tail)) throw new Error('El nombre del archivo en el teléfono no puede llevar comillas');
  await device.shell(`am broadcast -a android.intent.action.MEDIA_SCANNER_SCAN_FILE -d ${shellQuote(`file://${remote}`)}`).catch(() => {});
  // La galería tarda un poco en registrar el archivo nuevo.
  let id = null;
  for (let i = 0; i < 12 && !id; i++) {
    const out = await device.shell(`content query --uri content://media/external/${table}/media --projection _id --where "_data LIKE '%${tail}'"`).catch(() => '');
    id = [...String(out).matchAll(/_id=(\d+)/g)].map((m) => Number(m[1])).sort((a, b) => b - a)[0] || null;
    if (!id) {
      // Android 11+ a veces ignora el aviso anterior: se pide que vuelva a mirar el almacenamiento.
      if (i === 3) await device.shell('content call --uri content://media --method scan_volume --arg external_primary').catch(() => {});
      await sleep(1000, signal);
    }
  }
  if (!id) throw new Error('La galería del teléfono no registró el archivo (prueba a abrir la app Galería una vez)');
  const uri = `content://media/external/${table}/media/${id}`;
  const out = await device.shell(`am start -a android.intent.action.SEND -t ${shellQuote(mime)} --eu android.intent.extra.STREAM ${uri} --grant-read-uri-permission -p ${pkg}`);
  if (/Error:|No Activity found|does not exist|unable to resolve/i.test(out)) {
    throw new Error(`La app ${pkg} no aceptó el archivo (¿está instalada?): ${String(out).trim().split('\n').pop()}`);
  }
  return { remote, uri };
}
