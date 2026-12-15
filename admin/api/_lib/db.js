// Base de datos de licencias en Neon (Postgres). Las funciones de Vercel usan el controlador HTTP de Neon;
// las pruebas pasan otro objeto con el mismo método query(texto, parámetros) (PGlite).
import { neon } from '@neondatabase/serverless';

export const SCHEMA = [
  `create table if not exists clientes (
    id          uuid primary key default gen_random_uuid(),
    nombre      text not null,
    email       text not null default '',
    telefono    text not null default '',
    notas       text not null default '',
    created_at  timestamptz not null default now()
  )`,
  `create table if not exists licencias (
    serial        text primary key check (serial ~ '^NXF(-[0-9A-Z]{5}){4}$'),
    client        text not null default '',
    client_id     uuid references clientes(id) on delete set null,
    plan          text not null default '',
    days          integer,
    expires_at    timestamptz,
    permanent     boolean not null default false,
    machine_id    text,
    activated_at  timestamptz,
    last_seen_at  timestamptz,
    app_version   text,
    revoked       boolean not null default false,
    notes         text not null default '',
    created_at    timestamptz not null default now(),
    constraint licencias_duracion check (permanent or days is not null or expires_at is not null)
  )`,
  'create index if not exists licencias_client_id_idx on licencias(client_id)',
  // Administradores del panel: email y contraseña (hash bcrypt).
  `create table if not exists admins (
    email          text primary key,
    password_hash  text not null,
    created_at     timestamptz not null default now()
  )`,
];

let client = null;
let ready = null;

/** Conexión a Neon (DATABASE_URL la pone la integración de Neon en Vercel). */
export function getSql(env = process.env) {
  if (client) return client;
  const url = env.DATABASE_URL || env.POSTGRES_URL;
  if (!url) {
    const e = new Error('Falta DATABASE_URL: conecta la base de datos de Neon a este proyecto en Vercel (Storage)');
    e.code = 'config';
    throw e;
  }
  client = neon(url);
  return client;
}

/** Crea las tablas si no existen (una vez por instancia de la función). */
export function ensureSchema(sql) {
  ready ??= (async () => { for (const q of SCHEMA) await sql.query(q); })().catch((e) => { ready = null; throw e; });
  return ready;
}

/** Las fechas salen de Postgres como Date: se devuelven en ISO, como las mandaba Supabase. */
export function plainRow(row) {
  if (!row) return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) out[k] = v instanceof Date ? v.toISOString() : v;
  return out;
}

export const LICENCIA_COLS = ['serial', 'client', 'client_id', 'plan', 'days', 'expires_at', 'permanent', 'machine_id', 'activated_at',
  'last_seen_at', 'app_version', 'revoked', 'notes'];
export const CLIENTE_COLS = ['nombre', 'email', 'telefono', 'notas'];

/** UPDATE con solo las columnas permitidas. Devuelve [texto, parámetros] o null si no hay nada que cambiar. */
export function updateQuery(table, allowed, patch, whereSql, whereParams) {
  const keys = Object.keys(patch || {}).filter((k) => allowed.includes(k));
  if (!keys.length) return null;
  const params = [...whereParams];
  const sets = keys.map((k) => { params.push(patch[k]); return `${k} = $${params.length}`; });
  return [`update ${table} set ${sets.join(', ')} where ${whereSql} returning *`, params];
}
