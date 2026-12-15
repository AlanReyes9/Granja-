// POST /api/panel: API del panel de licencias. Cuerpo { action, ... } y, salvo para "login",
// cabecera Authorization: Bearer <token de sesión>.
import { getSql, ensureSchema, plainRow, updateQuery, LICENCIA_COLS, CLIENTE_COLS } from './_lib/db.js';
import { sessionSecret, createToken, verifyToken, hashPassword, checkPassword, checkPasswordOrDummy } from './_lib/session.js';

class HttpError extends Error {
  constructor(status, message, code = '') {
    super(message);
    Object.assign(this, { status, code });
  }
}

// Intentos fallidos de inicio de sesión por instancia (freno a la fuerza bruta).
const failures = new Map(); // clave -> [marcas de tiempo]
const WINDOW = 15 * 60 * 1000;
function tooManyFailures(key, now) {
  const list = (failures.get(key) || []).filter((t) => now - t < WINDOW);
  failures.set(key, list);
  return list.length >= 5;
}

const rows = (r) => r.map(plainRow);
const SERIAL_RE = /^NXF(-[0-9A-Z]{5}){4}$/;

const ACTIONS = {
  async login({ sql, secret, input, ip, now }) {
    const email = String(input.email || '').trim().toLowerCase();
    const key = `${ip}|${email}`;
    if (tooManyFailures(key, now)) throw new HttpError(429, 'Demasiados intentos. Espera 15 minutos y vuelve a probar.');
    const [admin] = await sql.query('select email, password_hash from admins where lower(email) = $1', [email]);
    if (!(await checkPasswordOrDummy(input.password, admin?.password_hash))) {
      failures.get(key).push(now);
      throw new HttpError(401, 'Email o contraseña incorrectos', 'credentials');
    }
    failures.delete(key);
    return { ...createToken(admin.email, secret, now), email: admin.email };
  },

  async me({ email }) {
    return { email };
  },

  async list({ sql }) {
    const [lic, cli] = await Promise.all([
      sql.query('select * from licencias order by created_at desc'),
      sql.query('select * from clientes order by nombre asc'),
    ]);
    return { licencias: rows(lic), clientes: rows(cli) };
  },

  async createCliente({ sql, input }) {
    const c = input.cliente || {};
    if (!String(c.nombre || '').trim()) throw new HttpError(400, 'El nombre es obligatorio');
    const [row] = await sql.query('insert into clientes (nombre, email, telefono, notas) values ($1, $2, $3, $4) returning *',
      [String(c.nombre).trim(), String(c.email || ''), String(c.telefono || ''), String(c.notas || '')]);
    return plainRow(row);
  },

  async updateCliente({ sql, input }) {
    const q = updateQuery('clientes', CLIENTE_COLS, input.cliente, 'id = $1', [input.id]);
    if (!q) throw new HttpError(400, 'Nada que cambiar');
    const [row] = await sql.query(...q);
    if (!row) throw new HttpError(404, 'El cliente no existe');
    // El nombre del cliente también se guarda en sus seriales (es el que ve la app).
    if (input.cliente.nombre !== undefined) await sql.query('update licencias set client = $1 where client_id = $2', [row.nombre, row.id]);
    return plainRow(row);
  },

  async deleteCliente({ sql, input }) {
    await sql.query('delete from clientes where id = $1', [input.id]);
    return { ok: true };
  },

  /** Crea varios seriales de una vez (los genera el panel). */
  async createLicencias({ sql, input }) {
    const list = Array.isArray(input.rows) ? input.rows : [];
    if (!list.length || list.length > 100) throw new HttpError(400, 'Entre 1 y 100 seriales');
    const cols = ['serial', 'client_id', 'client', 'plan', 'notes', 'permanent', 'days', 'expires_at'];
    const params = [];
    const values = list.map((r) => {
      if (!SERIAL_RE.test(String(r.serial))) throw new HttpError(400, 'Serial con formato incorrecto');
      const vals = [r.serial, r.client_id || null, String(r.client || ''), String(r.plan || ''), String(r.notes || ''), !!r.permanent,
        r.days ?? null, r.expires_at ?? null];
      return `(${vals.map((v) => { params.push(v); return `$${params.length}`; }).join(', ')})`;
    });
    return rows(await sql.query(`insert into licencias (${cols.join(', ')}) values ${values.join(', ')} returning *`, params));
  },

  async updateLicencia({ sql, input }) {
    const q = updateQuery('licencias', LICENCIA_COLS.filter((c) => c !== 'serial'), input.patch, 'serial = $1', [input.serial]);
    if (!q) throw new HttpError(400, 'Nada que cambiar');
    const [row] = await sql.query(...q);
    if (!row) throw new HttpError(404, 'El serial no existe');
    return plainRow(row);
  },

  /** Solo se pueden eliminar seriales que nunca se han activado. */
  async deleteLicencia({ sql, input }) {
    const r = await sql.query('delete from licencias where serial = $1 and machine_id is null returning serial', [input.serial]);
    if (!r.length) throw new HttpError(409, 'Solo se pueden eliminar seriales que nunca se han activado');
    return { ok: true };
  },

  async changePassword({ sql, input, email }) {
    if (String(input.next || '').length < 10) throw new HttpError(400, 'La contraseña nueva debe tener al menos 10 caracteres');
    const [admin] = await sql.query('select password_hash from admins where email = $1', [email]);
    if (!admin || !(await checkPassword(input.current, admin.password_hash))) throw new HttpError(401, 'La contraseña actual no es correcta', 'credentials');
    await sql.query('update admins set password_hash = $1 where email = $2', [await hashPassword(input.next), email]);
    return { ok: true };
  },
};

/** Procesa una petición del panel. Devuelve { status, body }. */
export async function panelRequest(input, { sql, secret, authorization = '', ip = '', now = Date.now() }) {
  try {
    const action = String(input?.action || '');
    if (!Object.hasOwn(ACTIONS, action)) throw new HttpError(400, 'Acción desconocida');
    await ensureSchema(sql);
    let email = null;
    if (action !== 'login') {
      email = verifyToken(String(authorization).replace(/^Bearer\s+/i, ''), secret, now);
      if (!email) throw new HttpError(401, 'Sesión caducada: vuelve a entrar', 'session');
      // Un administrador eliminado pierde el acceso aunque tenga un token válido.
      const [admin] = await sql.query('select email from admins where email = $1', [email]);
      if (!admin) throw new HttpError(403, 'Tu usuario no tiene permiso de administrador', 'session');
    }
    return { status: 200, body: await ACTIONS[action]({ sql, secret, input: input || {}, email, ip, now }) };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { error: e.message, code: e.code } };
    if (e?.code === '23505') return { status: 409, body: { error: 'Ese registro ya existe', code: '23505' } };
    if (e?.code === 'config') return { status: 500, body: { error: e.message, code: 'config' } };
    console.error(e);
    return { status: 500, body: { error: 'Error interno del panel', code: 'server' } };
  }
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Usa POST' });
  let out;
  try {
    out = await panelRequest(req.body || {}, {
      sql: getSql(), secret: sessionSecret(), authorization: req.headers.authorization || '',
      ip: String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(),
    });
  } catch (e) {
    out = { status: 500, body: { error: e.code === 'config' ? e.message : 'Error interno del panel', code: e.code || 'server' } };
  }
  return res.status(out.status).json(out.body);
}
