// POST /api/migrar: importación única de los datos que había en Supabase. TEMPORAL: se borra en cuanto se usa.
// Solo funciona con la variable MIGRATION_TOKEN puesta en Vercel y mientras no haya ningún administrador.
import crypto from 'node:crypto';
import { getSql, ensureSchema } from './_lib/db.js';

function sameSecret(a, b) {
  const x = crypto.createHash('sha256').update(String(a)).digest();
  const y = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const token = process.env.MIGRATION_TOKEN;
  if (req.method !== 'POST' || !token || token.length < 32) return res.status(404).json({ error: 'No existe' });
  if (!sameSecret(String(req.headers.authorization || '').replace(/^Bearer\s+/i, ''), token)) return res.status(401).json({ error: 'No autorizado' });
  try {
    const sql = getSql();
    await ensureSchema(sql);
    const [{ n }] = await sql.query('select count(*)::int as n from admins');
    if (n > 0) return res.status(409).json({ error: 'Ya hay administradores: la importación ya se hizo' });
    const { clientes = [], licencias = [], admin } = req.body || {};
    if (!admin?.email || !/^\$2[aby]\$\d\d\$/.test(admin.password_hash || '')) return res.status(400).json({ error: 'Falta el administrador' });
    for (const c of clientes) {
      await sql.query('insert into clientes (id, nombre, email, telefono, notas, created_at) values ($1,$2,$3,$4,$5,$6) on conflict (id) do nothing',
        [c.id, c.nombre, c.email || '', c.telefono || '', c.notas || '', c.created_at]);
    }
    for (const l of licencias) {
      await sql.query(`insert into licencias (serial, client, client_id, plan, days, expires_at, permanent, machine_id, activated_at,
        last_seen_at, app_version, revoked, notes, created_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) on conflict (serial) do nothing`,
      [l.serial, l.client || '', l.client_id, l.plan || '', l.days, l.expires_at, !!l.permanent, l.machine_id, l.activated_at,
        l.last_seen_at, l.app_version, !!l.revoked, l.notes || '', l.created_at]);
    }
    await sql.query('insert into admins (email, password_hash) values ($1, $2)', [String(admin.email).trim().toLowerCase(), admin.password_hash]);
    const [counts] = await sql.query('select (select count(*)::int from clientes) as clientes, (select count(*)::int from licencias) as licencias, (select count(*)::int from admins) as admins');
    return res.status(200).json(counts);
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: String(e.message || e) });
  }
}
