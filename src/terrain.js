// World-space height field shared by the road, the forest, the car and the creature.
// The road simply follows the land, so everything that stands on the ground asks heightAt().
import { mulberry32, smoothstep } from './util.js';

let ph = [0, 0, 0, 0, 0, 0, 0, 0];
let amp = 1;
let flat = null;        // { x, z, h, r0, r1 }: a level pad (the destination)

export function setTerrain(seed, opts = {}) {
  const r = mulberry32((seed * 13 + 101) >>> 0);
  ph = Array.from({ length: 8 }, () => r() * 100);
  amp = opts.amp ?? 1;
  flat = null;
}

function raw(x, z) {
  // long rolling hills, shorter crests, and small bumps you feel at speed
  return amp * (
    6.0 * Math.sin(x / 83 + ph[0]) * Math.cos(z / 97 + ph[1]) +
    2.6 * Math.sin((x * 0.6 + z * 0.8) / 34 + ph[2]) +
    1.4 * Math.sin((x * 0.8 - z * 0.6) / 21 + ph[3]) +
    0.45 * Math.sin(x / 9.5 + ph[4]) * Math.sin(z / 11 + ph[5])
  );
}

export function setFlat(x, z, r0 = 45, r1 = 90) {
  flat = null;
  flat = { x, z, h: raw(x, z), r0, r1 };
}

export function heightAt(x, z) {
  const h = raw(x, z);
  if (!flat) return h;
  const d = Math.hypot(x - flat.x, z - flat.z);
  if (d >= flat.r1) return h;
  return flat.h + (h - flat.h) * smoothstep(flat.r0, flat.r1, d);
}
