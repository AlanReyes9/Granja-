// Servidor de licencias y API del panel en Vercel + Neon, probados contra un Postgres real (PGlite).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { generateKeyPair, verifyToken } from '../src/main/licensing/token.js';
import { licenciasRequest } from '../admin/api/licencias.js';
import { panelRequest } from '../admin/api/panel.js';
import { hashPassword, createToken } from '../admin/api/_lib/session.js';
import { ensureSchema } from '../admin/api/_lib/db.js';

const MACHINE = 'ABCDE-12345-ABCDE-12345';
const OTHER = '11111-22222-33333-44444';
const keys = generateKeyPair();
const secret = 'secreto-de-prueba';
let sql;

before(async () => {
  const pg = new PGlite();
  // Mismo método que el controlador de Neon: query(texto, parámetros) -> filas.
  sql = { query: async (text, params) => (await pg.query(text, params)).rows };
  await ensureSchema(sql);
  await sql.query('insert into admins (email, password_hash) values ($1, $2)', ['admin@nexus.dev', await hashPassword('Clave-Admin-123')]);
});

const panel = (action, input = {}, token) => panelRequest({ action, ...input }, { sql, secret, authorization: token ? `Bearer ${token}` : '', ip: '1.2.3.4' });
const serial = (n) => `NXF-AAAAA-BBBBB-CCCCC-${String(n).padStart(5, '0')}`;

test('panel: sin sesión no hay datos; con email o clave mal, 401; con token manipulado, 401', async () => {
  assert.equal((await panel('list')).status, 401);
  assert.equal((await panel('login', { email: 'admin@nexus.dev', password: 'mala' })).status, 401);
  assert.equal((await panel('login', { email: 'nadie@x.com', password: 'Clave-Admin-123' })).status, 401);
  const ok = await panel('login', { email: 'ADMIN@nexus.dev', password: 'Clave-Admin-123' });
  assert.equal(ok.status, 200);
  const [data, sig] = ok.body.token.split('.');
  const forged = `${Buffer.from(JSON.stringify({ e: 'admin@nexus.dev', exp: Date.now() + 1e12 })).toString('base64url')}.${sig}`;
  assert.equal((await panel('list', {}, forged)).status, 401);
  assert.equal((await panel('list', {}, `${data}.${sig}`)).status, 200);
  // Token de otro secreto o de un admin que ya no existe.
  assert.equal((await panel('list', {}, createToken('admin@nexus.dev', 'otro').token)).status, 401);
  assert.equal((await panel('list', {}, createToken('borrado@nexus.dev', secret).token)).status, 403);
  assert.equal((await panel('borrarTodo', {}, ok.body.token)).status, 400);
});

test('panel: tras 5 intentos fallidos se bloquea ese email desde esa IP', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await panel('login', { email: 'otro@nexus.dev', password: 'x' })).status, 401);
  assert.equal((await panel('login', { email: 'otro@nexus.dev', password: 'x' })).status, 429);
});

test('panel + app: crear cliente y seriales, activar, otro equipo, renombrar cliente, revocar, liberar y eliminar', async () => {
  const { body: { token } } = await panel('login', { email: 'admin@nexus.dev', password: 'Clave-Admin-123' });
  const cli = await panel('createCliente', { cliente: { nombre: 'Granja Norte' } }, token);
  assert.equal(cli.status, 200);
  const rows = [1, 2, 3].map((n) => ({ serial: serial(n), client_id: cli.body.id, client: 'Granja Norte', plan: 'Pro', days: 30 }));
  const created = await panel('createLicencias', { rows }, token);
  assert.equal(created.status, 200);
  assert.equal(created.body.length, 3);
  assert.equal((await panel('createLicencias', { rows: [rows[0]] }, token)).body.code, '23505', 'serial repetido');
  assert.equal((await panel('createLicencias', { rows: [{ ...rows[0], serial: 'NXF-MALO' }] }, token)).status, 400);

  // La app activa el serial 1: queda atado a este equipo y la licencia va firmada.
  const now = Date.now();
  const act = await licenciasRequest({ action: 'activate', serial: serial(1), machineId: MACHINE, appVersion: '1.0.0' }, { sql, privateKey: keys.privateKey, now });
  assert.equal(act.status, 200, JSON.stringify(act.body));
  const p = verifyToken(act.body.token, keys.publicKey);
  assert.deepEqual([p.s, p.m, p.c, p.p], [serial(1), MACHINE, 'Granja Norte', 'Pro']);
  assert.equal(Math.round((p.e - now) / 86400000), 30, 'los 30 días empiezan al activar');
  assert.equal((await licenciasRequest({ action: 'activate', serial: serial(1), machineId: OTHER }, { sql, privateKey: keys.privateKey })).body.code, 'other-machine');
  assert.equal((await licenciasRequest({ action: 'validate', serial: serial(1), machineId: MACHINE }, { sql, privateKey: keys.privateKey })).status, 200);
  assert.equal((await licenciasRequest({ action: 'activate', serial: serial(9), machineId: MACHINE }, { sql, privateKey: keys.privateKey })).body.code, 'not-found');

  // Renombrar el cliente cambia el nombre en sus seriales.
  assert.equal((await panel('updateCliente', { id: cli.body.id, cliente: { nombre: 'Granja Sur', hack: 'x' } }, token)).body.nombre, 'Granja Sur');
  let list = (await panel('list', {}, token)).body;
  assert.ok(list.licencias.every((l) => l.client === 'Granja Sur'));
  assert.equal(typeof list.licencias[0].created_at, 'string', 'fechas en ISO, como antes');

  // Revocar: la app deja de validar. Liberar: puede activarse en otro equipo.
  assert.equal((await panel('updateLicencia', { serial: serial(1), patch: { revoked: true } }, token)).body.revoked, true);
  assert.equal((await licenciasRequest({ action: 'validate', serial: serial(1), machineId: MACHINE }, { sql, privateKey: keys.privateKey })).body.code, 'revoked');
  await panel('updateLicencia', { serial: serial(1), patch: { revoked: false, machine_id: null } }, token);
  assert.equal((await licenciasRequest({ action: 'activate', serial: serial(1), machineId: OTHER }, { sql, privateKey: keys.privateKey })).status, 200);

  // Solo se eliminan seriales nunca activados; borrar el cliente deja sus seriales sin cliente.
  assert.equal((await panel('deleteLicencia', { serial: serial(1) }, token)).status, 409);
  assert.equal((await panel('deleteLicencia', { serial: serial(3) }, token)).status, 200);
  assert.equal((await panel('deleteCliente', { id: cli.body.id }, token)).status, 200);
  list = (await panel('list', {}, token)).body;
  assert.deepEqual(list.licencias.map((l) => [l.serial, l.client_id]).sort(), [[serial(1), null], [serial(2), null]]);
});

test('panel: cambiar la contraseña exige la actual y al menos 10 caracteres', async () => {
  const { body: { token } } = await panel('login', { email: 'admin@nexus.dev', password: 'Clave-Admin-123' });
  assert.equal((await panel('changePassword', { current: 'mala', next: 'Nueva-Clave-456' }, token)).status, 401);
  assert.equal((await panel('changePassword', { current: 'Clave-Admin-123', next: 'corta' }, token)).status, 400);
  assert.equal((await panel('changePassword', { current: 'Clave-Admin-123', next: 'Nueva-Clave-456' }, token)).status, 200);
  assert.equal((await panel('login', { email: 'admin@nexus.dev', password: 'Nueva-Clave-456' })).status, 200);
  assert.equal((await panel('login', { email: 'admin@nexus.dev', password: 'Clave-Admin-123' })).status, 401);
});
