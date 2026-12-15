// Sesiones del panel: contraseña con bcrypt y token firmado con HMAC-SHA256 (caduca a las 12 horas).
import crypto from 'node:crypto';
import bcrypt from 'bcryptjs';

const HOURS = 12;

/**
 * Secreto de las sesiones: PANEL_SECRET si existe; si no, se deriva de la clave privada de licencias
 * (que ya es secreta), así no hace falta otra variable.
 */
export function sessionSecret(env = process.env) {
  if (env.PANEL_SECRET) return env.PANEL_SECRET;
  if (!env.LICENSE_PRIVATE_KEY) {
    const e = new Error('Falta LICENSE_PRIVATE_KEY en las variables de entorno del proyecto');
    e.code = 'config';
    throw e;
  }
  return crypto.createHash('sha256').update(`nexus-panel:${env.LICENSE_PRIVATE_KEY}`).digest('hex');
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const sign = (data, secret) => crypto.createHmac('sha256', secret).update(data).digest('base64url');

export function createToken(email, secret, now = Date.now()) {
  const exp = now + HOURS * 3600 * 1000;
  const data = b64url(JSON.stringify({ e: email, exp }));
  return { token: `${data}.${sign(data, secret)}`, expires: exp };
}

/** Devuelve el email del token si es válido y no ha caducado; si no, null. */
export function verifyToken(token, secret, now = Date.now()) {
  const [data, sig] = String(token || '').split('.');
  if (!data || !sig) return null;
  const good = Buffer.from(sign(data, secret));
  const got = Buffer.from(sig);
  if (good.length !== got.length || !crypto.timingSafeEqual(good, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    return typeof p.e === 'string' && p.exp > now ? p.e : null;
  } catch {
    return null;
  }
}

export const hashPassword = (password) => bcrypt.hash(String(password), 11);
export const checkPassword = (password, hash) => bcrypt.compare(String(password || ''), String(hash || ''));

/** Comprobación de contraseña con coste constante aunque el email no exista (no revela qué emails son admins). */
let dummyHash = null;
export async function checkPasswordOrDummy(password, hash) {
  dummyHash ??= await bcrypt.hash(crypto.randomBytes(16).toString('hex'), 11);
  const ok = await checkPassword(password, hash || dummyHash);
  return ok && !!hash;
}
