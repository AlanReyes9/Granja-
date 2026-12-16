import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TouchRouter } from '../src/main/touchRouter.js';
import { ScreenStreamer } from '../src/main/stream.js';

function setup({ live = true } = {}) {
  const sent = [];
  const cmds = [];
  let t = 1000;
  const streamer = { ok: live, touch: (...a) => { if (!streamer.ok) return false; sent.push(a); return true; } };
  const device = { getScreenSize: async () => ({ width: 1080, height: 2400 }), shell: async (c) => { cmds.push(c); return ''; } };
  const router = new TouchRouter({ streamer, devices: { get: () => device }, now: () => t });
  return { router, streamer, sent, cmds, advance: (ms) => { t += ms; } };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

test('toque en vivo: va por el canal de control y no por adb', async () => {
  const { router, sent, cmds } = setup();
  router.handle('S', 0, 100, 200, 540, 1200);
  router.handle('S', 1, 100, 200, 540, 1200);
  await flush();
  assert.equal(sent.length, 2);
  assert.equal(cmds.length, 0);
});

test('sin canal de control: el toque se hace con adb en píxeles de la pantalla', async () => {
  const { router, cmds } = setup({ live: false });
  router.handle('S', 0, 270, 600, 540, 1200);
  router.handle('S', 1, 270, 600, 540, 1200);
  await flush();
  assert.deepEqual(cmds, ['input tap 540 1200']);
});

test('el canal se cae a mitad de un arrastre: se repite entero con input swipe', async () => {
  const { router, streamer, cmds, advance } = setup();
  router.handle('S', 0, 270, 1000, 540, 1200);
  router.handle('S', 2, 270, 800, 540, 1200);
  streamer.ok = false;
  advance(300);
  router.handle('S', 2, 270, 400, 540, 1200);
  router.handle('S', 1, 270, 300, 540, 1200);
  await flush();
  assert.deepEqual(cmds, ['input swipe 540 2000 540 600 300']);
});

test('canal de control atascado (los toques se acumulan): se da por muerto y se reinicia el vídeo', () => {
  const streamer = new ScreenStreamer({ adb: { run: async () => '' }, jar: '/no' });
  const control = { destroyed: false, writable: true, writableLength: 20000, write() { throw new Error('no debería escribir'); }, destroy() {} };
  const st = { opts: {}, closed: false, retries: 0, control };
  streamer.streams.set('S', st);
  streamer.pushed.add('S');
  const states = [];
  streamer.on('state', (_s, name) => states.push(name));
  assert.equal(streamer.touch('S', 0, 1, 1, 10, 10), false);
  assert.deepEqual(states, ['error']);
  assert.equal(streamer.pushed.has('S'), false);
  clearTimeout(st.retryTimer);
  st.closed = true;
});

test('Android 7 o anterior: el toque es una pulsación corta (swipe quieto) y nunca fuera de la pantalla', async () => {
  const { tap, tapCommand } = await import('../src/main/automation/actions.js');
  const cmds = [];
  const old = { sdk: async () => 24, getScreenSize: async () => ({ width: 720, height: 1280 }), shell: async (c) => { cmds.push(c); return ''; } };
  await tap(old, 900, 100);
  assert.match(cmds[0], /^input swipe 719 100 719 100 (8\d|9\d|1[0-2]\d|130)$/);
  const nuevo = { sdk: async () => 30 };
  assert.equal(await tapCommand(nuevo, 5, 6), 'input tap 5 6');
  assert.equal(await tapCommand({}, 5, 6), 'input tap 5 6');
});

test('si Android rechaza el toque (permiso INJECT_EVENTS) se avisa con la solución', async () => {
  const { tap } = await import('../src/main/automation/actions.js');
  const d = { sdk: async () => 30, getScreenSize: async () => ({ width: 720, height: 1280 }),
    shell: async () => 'java.lang.SecurityException: Injecting to another application requires INJECT_EVENTS permission\n\tat android.os.Parcel' };
  await assert.rejects(tap(d, 10, 10), /Depuración USB \(ajustes de seguridad\)/);
});

test('bloque Doble toque: dos toques en una sola orden, el segundo tras la pausa', async () => {
  const { Engine } = await import('../src/main/automation/engine.js');
  const { buildGraph } = await import('../src/renderer/templates.js');
  const cmds = [];
  const device = { getScreenSize: async () => ({ width: 1000, height: 2000 }), shell: async (c) => { cmds.push(c); return ''; } };
  const data = { deviceMeta: {}, history: [], tables: [] };
  const engine = new Engine({ devices: { get: () => device }, store: { get: (k) => data[k], set: (k, v) => { data[k] = v; } }, notifier: { send: async () => {} }, screenshotsDir: '/tmp' });
  const graph = buildGraph([{ type: 'start', x: 0, y: 0 }, { type: 'double_tap', params: { x: '50%', y: '25%', interval: 120, jitter: 0 }, x: 0, y: 0 }], [[0, 0, 1]]);
  const id = engine.start({ id: 'w', name: 't', graph }, ['S1']);
  await new Promise((r) => { const c = () => (engine.listRuns().find((x) => x.id === id).status !== 'running' ? r() : setTimeout(c, 5)); c(); });
  assert.equal(engine.listRuns().find((x) => x.id === id).devices.S1.status, 'ok');
  assert.match(cmds.at(-1), /^input tap 500 500 & sleep 0\.120; input tap (49[89]|50[012]) (49[89]|50[012]); wait$/);
});
