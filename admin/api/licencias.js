// POST /api/licencias: activa y revalida licencias de Nexus Farmer (lo llama la app).
// Variables: DATABASE_URL (la pone Neon) y LICENSE_PRIVATE_KEY (clave privada Ed25519, secreta).
import { handleRequest } from './_lib/core.js';
import { getSql, ensureSchema, plainRow, updateQuery, LICENCIA_COLS } from './_lib/db.js';

/** Acceso a la tabla de licencias que necesita core.js. */
export function licenciasDb(sql) {
  return {
    async get(serial) {
      const [row] = await sql.query('select * from licencias where serial = $1', [serial]);
      return plainRow(row) ?? null;
    },
    async update(serial, patch) {
      const q = updateQuery('licencias', LICENCIA_COLS, patch, 'serial = $1', [serial]);
      if (q) await sql.query(...q);
    },
  };
}

/** Procesa una petición ya leída. Separado del handler de Vercel para poder probarlo. */
export async function licenciasRequest(body, { sql, privateKey, now }) {
  await ensureSchema(sql);
  return handleRequest(body, { db: licenciasDb(sql), privateKey, now });
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Usa POST' });
  try {
    if (!process.env.LICENSE_PRIVATE_KEY) throw Object.assign(new Error('Falta LICENSE_PRIVATE_KEY'), { code: 'config' });
    const out = await licenciasRequest(req.body || {}, { sql: getSql(), privateKey: process.env.LICENSE_PRIVATE_KEY });
    return res.status(out.status).json(out.body);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Error interno del servidor de licencias', code: 'server' });
  }
}
