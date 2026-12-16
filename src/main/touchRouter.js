import { tapCommand } from './automation/actions.js';

// Toques en tiempo real desde la vista del teléfono (pulsar, mover, soltar). Van por el canal de control
// del vídeo; si ese canal no está o se cae a mitad del gesto, el gesto completo se repite con adb para
// que el toque nunca se pierda.

export class TouchRouter {
  /** @param {{ streamer: { touch: Function }, devices: { get: Function }, now?: () => number, onError?: Function }} opts */
  constructor({ streamer, devices, now = Date.now, onError = () => {} }) {
    Object.assign(this, { streamer, devices, now, onError });
    this.gestures = new Map(); // serial -> gesto en curso
  }

  /** action: 0 = pulsar, 1 = soltar, 2 = mover. x, y en píxeles del vídeo de width × height. */
  handle(serial, action, x, y, width, height) {
    if (!(width > 0 && height > 0) || !Number.isFinite(x) || !Number.isFinite(y)) return;
    if (action === 0) {
      const live = this.streamer.touch(serial, 0, x, y, width, height);
      this.gestures.set(serial, { x0: x, y0: y, x, y, width, height, t0: this.now(), live });
      return;
    }
    const g = this.gestures.get(serial);
    if (!g) return;
    Object.assign(g, { x, y });
    if (action === 2) {
      if (g.live && !this.streamer.touch(serial, 2, x, y, width, height)) g.live = false;
      return;
    }
    if (action !== 1) return;
    this.gestures.delete(serial);
    if (g.live && this.streamer.touch(serial, 1, x, y, width, height)) return;
    this.viaAdb(serial, g).catch((e) => this.onError(serial, e));
  }

  /** Repite el gesto con "input tap" o "input swipe", pasando de píxeles del vídeo a los de la pantalla. */
  async viaAdb(serial, g) {
    const device = this.devices.get(serial);
    let { width: sw, height: sh } = await device.getScreenSize();
    // Con el teléfono girado el vídeo sale apaisado y "wm size" sigue en vertical.
    if ((g.width > g.height) !== (sw > sh)) [sw, sh] = [sh, sw];
    const px = (v) => Math.round((v * sw) / g.width);
    const py = (v) => Math.round((v * sh) / g.height);
    const moved = Math.hypot(g.x - g.x0, g.y - g.y0) > Math.min(g.width, g.height) * 0.02;
    if (!moved) return device.shell(await tapCommand(device, px(g.x0), py(g.y0)));
    const ms = Math.min(2000, Math.max(100, this.now() - g.t0));
    return device.shell(`input swipe ${px(g.x0)} ${py(g.y0)} ${px(g.x)} ${py(g.y)} ${ms}`);
  }
}
