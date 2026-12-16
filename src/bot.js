import { clamp, lerp } from './util.js';

// A test driver that plays like a person on a keyboard, for balance runs (?bot&skill=0..1).
// It only reacts to what a driver could see, reacts late, steers by tapping keys, brakes
// late for bends, takes its eyes off the road to check the mirror, and wobbles in its lane.
export class HumanBot {
  constructor(skill = 0.5, seed = 1) {
    this.skill = clamp(skill, 0, 1);
    let x = (seed * 2654435761) >>> 0;
    this.rand = () => { x ^= x << 13; x >>>= 0; x ^= x >> 17; x ^= x << 5; x >>>= 0; return x / 4294967296; };
    const k = this.skill;
    this.reaction = lerp(0.6, 0.28, k);          // seconds from seeing something to acting on it
    this.notice = lerp(40, 60, k);               // metres at which debris is recognised (it shows up late now)
    this.preview = lerp(55, 95, k);              // how far ahead bends are judged (the turn signal helps)
    this.gripUse = lerp(8.2, 10.7, k);           // how hard it dares to corner (m/s² of 12)
    this.brakeLate = lerp(4.5, 1.5, k);          // m/s over the safe bend speed before it brakes
    this.glanceEvery = lerp(9, 5.5, k);          // seconds between mirror checks
    this.glanceLen = lerp(1.1, 0.7, k);
    this.t = 0;
    this.nextGlance = 4 + this.rand() * 3;
    this.glanceT = 0;
    this.seen = new Map();                       // obstacle -> { at, lane, slow }
    this.wander = 0; this.wanderTarget = 0; this.wanderT = 0;
    this.pwm = 0;
    this.held = 0;
  }

  input(game, dt) {
    const car = game.car, road = game.road, r = this.rand;
    this.t += dt;

    // mirror checks: eyes off the road, hands steady
    this.nextGlance -= dt;
    if (this.glanceT <= 0 && this.nextGlance <= 0) {
      this.glanceT = this.glanceLen * (0.8 + r() * 0.5);
      this.nextGlance = this.glanceEvery * (0.7 + r() * 0.7);
    }
    const glancing = this.glanceT > 0 && !game.noMirrorBot;
    if (this.glanceT > 0) this.glanceT -= dt;

    // lane wander
    this.wanderT -= dt;
    if (this.wanderT <= 0) { this.wanderT = 1 + r() * 2; this.wanderTarget = (r() - 0.5) * lerp(1.6, 0.6, this.skill); }
    this.wander += (this.wanderTarget - this.wander) * Math.min(1, dt * 1.5);

    // debris: noticed only when close enough, and only while looking ahead
    let targetLat = 2 + this.wander;
    let block = null;
    for (const ch of road.chunks.values()) for (const o of ch.obstacles) {
      if (o.hit || o.s < car.s - 3) continue;
      const d = o.s - car.s;
      if (!this.seen.has(o) && d < this.notice && !glancing) {
        const late = r() < lerp(0.25, 0.05, this.skill) ? 0.45 : 0;   // sometimes it just takes longer
        this.seen.set(o, { at: this.t + this.reaction + late + r() * 0.15 });
      }
      const sn = this.seen.get(o);
      if (sn && this.t >= sn.at && (!block || o.s < block.s)) block = o;
    }
    if (block) {
      const mid = (block.lat0 + block.lat1) / 2;
      targetLat = mid > 0 ? block.lat0 - 1.6 : block.lat1 + 1.6;
      targetLat += this.wander * 0.3;
    }

    // continuous steering wish (aim at the lane, follow the bend it can see)
    const h = road.headingAt(car.s + 4 + car.speed * 0.15);
    let e = car.velYaw - h; e = Math.atan2(Math.sin(e), Math.cos(e));
    const eT = -clamp((targetLat - car.lat) * 0.07, -0.18, 0.18);
    const maxSteer = lerp(0.55, 0.07, clamp(Math.abs(car.speed) / 34, 0, 1));
    const ff = -Math.atan(road.curvature(car.s + 6) * 2.6) / maxSteer;
    let u = clamp(ff + (e - eT) * 3.2, -1, 1);
    if (glancing) u = this.held * 0.5;       // not correcting while looking back
    this.held = u;

    // keys: tap at ~7 Hz, holding the key for the wished fraction of each tap
    this.pwm = (this.pwm + dt * 7) % 1;
    const mag = Math.abs(u);
    const steer = mag < 0.06 ? 0 : (mag > 0.85 || this.pwm < mag ? Math.sign(u) : 0);

    // speed: judges the sharpest bend it can see, brakes late
    let k = 0;
    for (let d = 10; d <= this.preview; d += 5) k = Math.max(k, Math.abs(road.curvature(car.s + d)));
    const vBend = Math.sqrt(this.gripUse / Math.max(k, 1e-4));
    const vmax = Math.min(36, vBend);
    const throttle = car.speed < vmax - 0.5 ? 1 : 0;
    const brake = car.speed > vmax + this.brakeLate ? 1 : 0;

    return { throttle, brake, steer, drift: false, mirror: glancing, sideL: false, sideR: false, horn: false, pause: false,
      lookDX: 0, lookDY: 0, anyLook: false, skip: false };
  }
}
