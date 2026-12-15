import { settings } from './settings.js';

// Keyboard, mouse (pointer lock), gamepad and touch merged into one state.
export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.keys = new Set();
    this.mouseDX = 0; this.mouseDY = 0;
    this.rmb = false;
    this.touch = { left: false, right: false, gas: false, brake: false, mirror: false, drift: false };
    this.pressedOnce = new Set();
    this.locked = false;
    this.padPrev = {};
    this.onPause = null;

    window.addEventListener('keydown', (e) => {
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Tab'].includes(e.code)) e.preventDefault();
      if (!this.keys.has(e.code)) this.pressedOnce.add(e.code);
      this.keys.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.rmb = false; });
    window.addEventListener('mousemove', (e) => {
      if (!this.locked) return;
      this.mouseDX += e.movementX || 0;
      this.mouseDY += e.movementY || 0;
    });
    canvas.addEventListener('mousedown', (e) => { if (e.button === 2) this.rmb = true; });
    window.addEventListener('mouseup', (e) => { if (e.button === 2) this.rmb = false; });
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === canvas;
      if (!this.locked) this.onUnlock?.();
    });

    const bindTouch = (id, key) => {
      const el = document.getElementById(id);
      if (!el) return;
      const on = (e) => { e.preventDefault(); this.touch[key] = true; el.classList.add('pressed'); };
      const off = (e) => { e.preventDefault(); this.touch[key] = false; el.classList.remove('pressed'); };
      el.addEventListener('touchstart', on, { passive: false });
      el.addEventListener('touchend', off, { passive: false });
      el.addEventListener('touchcancel', off, { passive: false });
    };
    bindTouch('t-left', 'left'); bindTouch('t-right', 'right');
    bindTouch('t-gas', 'gas'); bindTouch('t-brake', 'brake'); bindTouch('t-mirror', 'mirror'); bindTouch('t-drift', 'drift');
  }

  lock() {
    if (this.isTouch) return;
    try { const p = this.canvas.requestPointerLock?.(); p?.catch?.(() => {}); } catch { /* ignore */ }
  }
  unlock() { if (document.pointerLockElement) document.exitPointerLock(); }

  get isTouch() { return document.body.classList.contains('touch-on'); }

  pressed(code) { return this.pressedOnce.has(code); }

  _pad() {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const p of pads) if (p && p.connected) return p;
    return null;
  }

  // Read the merged driving state. Call once per frame.
  read() {
    const k = this.keys;
    let throttle = (k.has('KeyW') || k.has('ArrowUp') || this.touch.gas) ? 1 : 0;
    let brake = (k.has('KeyS') || k.has('ArrowDown') || this.touch.brake) ? 1 : 0;
    let steer = 0;
    if (k.has('KeyA') || k.has('ArrowLeft') || this.touch.left) steer -= 1;
    if (k.has('KeyD') || k.has('ArrowRight') || this.touch.right) steer += 1;
    let mirror = k.has('Space') || this.rmb || this.touch.mirror;
    let sideL = k.has('KeyQ'), sideR = k.has('KeyE');
    let horn = k.has('KeyH');
    let drift = k.has('ShiftLeft') || k.has('ShiftRight') || this.touch.drift;
    let lookX = 0, lookY = 0;
    let pause = this.pressed('Escape') || this.pressed('KeyP');

    const pad = this._pad();
    if (pad) {
      const dz = (v) => (Math.abs(v) < 0.15 ? 0 : v);
      const ax = dz(pad.axes[0] || 0);
      if (ax) steer = ax;
      const rt = pad.buttons[7]?.value || 0, lt = pad.buttons[6]?.value || 0;
      if (rt > 0.05) throttle = rt;
      if (lt > 0.05) brake = lt;
      if (pad.buttons[0]?.pressed) throttle = 1;
      if (pad.buttons[1]?.pressed) brake = 1;
      if (pad.buttons[4]?.pressed) mirror = true;
      if (pad.buttons[5]?.pressed) sideR = true;
      if (pad.buttons[2]?.pressed) drift = true;
      if (pad.buttons[14]?.pressed) sideL = true;
      if (pad.buttons[15]?.pressed) sideR = true;
      if (pad.buttons[3]?.pressed) horn = true;
      lookX = dz(pad.axes[2] || 0) * 12; lookY = dz(pad.axes[3] || 0) * 12;
      const start = pad.buttons[9]?.pressed;
      if (start && !this.padPrev.start) pause = true;
      this.padPrev.start = start;
      const a = pad.buttons[0]?.pressed;
      this.padConfirm = a && !this.padPrev.a;
      this.padPrev.a = a;
    }

    const sens = settings.sens * 0.0022;
    const inv = settings.invert ? -1 : 1;
    const out = {
      throttle, brake, steer: Math.max(-1, Math.min(1, steer)), drift, mirror, sideL, sideR, horn, pause,
      lookDX: (this.mouseDX + lookX) * sens, lookDY: (this.mouseDY + lookY) * sens * inv,
      anyLook: Math.abs(this.mouseDX) + Math.abs(lookX) > 0.5,
      skip: this.pressed('Space') || this.pressed('Enter') || this.padConfirm,
    };
    this.mouseDX = 0; this.mouseDY = 0;
    this.pressedOnce.clear();
    return out;
  }
}
