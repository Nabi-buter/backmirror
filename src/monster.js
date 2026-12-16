import * as THREE from 'three';
import { heightAt } from './terrain.js';
import { clamp, lerp, damp, smoothstep } from './util.js';

const SEG = 26;       // tentacle segments
const RAD = 8;        // tentacle radial segments
const N_LEGS = 8;

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const _yAxis = new THREE.Vector3(0, 1, 0);
const _q = new THREE.Quaternion();

// ---------------------------------------------------------------- tube
class Tube {
  constructor(material, rootR, tipR) {
    const rings = SEG + 1, vpr = RAD + 1;
    this.pos = new Float32Array(rings * vpr * 3);
    this.nor = new Float32Array(rings * vpr * 3);
    const uv = new Float32Array(rings * vpr * 2);
    const idx = [];
    for (let i = 0; i < rings; i++) {
      for (let j = 0; j < vpr; j++) {
        uv[(i * vpr + j) * 2] = j / RAD;
        uv[(i * vpr + j) * 2 + 1] = i / SEG;
        if (i < SEG && j < RAD) {
          const a = i * vpr + j, b = a + vpr, c = a + 1, d = b + 1;
          idx.push(a, b, c, c, b, d);
        }
      }
    }
    this.geo = new THREE.BufferGeometry();
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('normal', new THREE.BufferAttribute(this.nor, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    this.geo.setIndex(idx);
    this.mesh = new THREE.Mesh(this.geo, material);
    this.mesh.frustumCulled = false;
    this.rootR = rootR; this.tipR = tipR;
    this.pts = Array.from({ length: rings }, () => new THREE.Vector3());
    this.T = new THREE.Vector3(); this.N = new THREE.Vector3(); this.B = new THREE.Vector3();
  }

  update(time, phase) {
    const pts = this.pts, pos = this.pos, nor = this.nor;
    const T = this.T, N = this.N, B = this.B;
    // initial normal
    _a.subVectors(pts[1], pts[0]).normalize();
    N.set(0, 1, 0);
    if (Math.abs(_a.dot(N)) > 0.9) N.set(1, 0, 0);
    N.sub(_b.copy(_a).multiplyScalar(N.dot(_a))).normalize();
    for (let i = 0; i <= SEG; i++) {
      const p0 = pts[Math.max(0, i - 1)], p1 = pts[Math.min(SEG, i + 1)];
      T.subVectors(p1, p0).normalize();
      // parallel transport
      N.sub(_b.copy(T).multiplyScalar(N.dot(T))).normalize();
      B.crossVectors(T, N);
      const u = i / SEG;
      // taper + pulsing bulges travelling down the limb
      const r = lerp(this.rootR, this.tipR, Math.pow(u, 0.8)) * (1 + 0.12 * Math.sin(u * 22 - time * 9 + phase));
      for (let j = 0; j <= RAD; j++) {
        const a = (j / RAD) * Math.PI * 2;
        const cx = Math.cos(a), sx = Math.sin(a);
        const nx = N.x * cx + B.x * sx, ny = N.y * cx + B.y * sx, nz = N.z * cx + B.z * sx;
        const k = (i * (RAD + 1) + j) * 3;
        pos[k] = pts[i].x + nx * r; pos[k + 1] = pts[i].y + ny * r; pos[k + 2] = pts[i].z + nz * r;
        nor[k] = nx; nor[k + 1] = ny; nor[k + 2] = nz;
      }
    }
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.normal.needsUpdate = true;
  }
}

// --------------------------------------------------------------- monster
export class Monster {
  constructor(scene, tex) {
    this.scene = scene;
    this.root = new THREE.Group();       // ground-level, faces the player
    this.body = new THREE.Group();       // the floating figure
    this.root.add(this.body);
    this.body.scale.setScalar(1.2);
    scene.add(this.root);

    const M = {
      suit: new THREE.MeshStandardMaterial({ color: 0x17171c, roughness: 0.65 }),
      shirt: new THREE.MeshStandardMaterial({ color: 0xbfbab0, roughness: 0.9 }),
      tie: new THREE.MeshStandardMaterial({ color: 0x0a0202, roughness: 0.6 }),
      skin: new THREE.MeshStandardMaterial({ map: tex.skin, color: 0xf2eee6, roughness: 0.45, emissive: 0x6a6660, emissiveIntensity: 0.32, fog: false }),
      skinFar: null,
      flesh: new THREE.MeshStandardMaterial({ map: tex.flesh, color: 0xb02020, roughness: 0.3, side: THREE.BackSide, emissive: 0x300000, emissiveIntensity: 0.5 }),
      throat: new THREE.MeshStandardMaterial({ map: tex.flesh, color: 0x4a0808, roughness: 0.35, side: THREE.DoubleSide, emissive: 0x200000 }),
      gum: new THREE.MeshStandardMaterial({ color: 0xa89878, roughness: 0.4, emissive: 0x1a1408 }),
      void: new THREE.MeshBasicMaterial({ color: 0x000000 }),
      tooth: new THREE.MeshStandardMaterial({ color: 0xe8dcc0, roughness: 0.3, emissive: 0x2a2418 }),
      tentacle: new THREE.MeshStandardMaterial({ color: 0x3a2828, roughness: 0.22, metalness: 0.2, emissive: 0x100505 }),
    };
    this.M = M;

    const add = (parent, geo, mat, x = 0, y = 0, z = 0) => {
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z);
      parent.add(m);
      return m;
    };

    // ---- torso (body local origin = pelvis) ----
    const torso = add(this.body, new THREE.CapsuleGeometry(0.2, 0.95, 4, 10), M.suit, 0, 0.62, 0);
    torso.scale.set(1.35, 1, 0.7);
    add(this.body, new THREE.BoxGeometry(0.78, 0.12, 0.26), M.suit, 0, 1.2, 0);           // shoulders
    const shirt = add(this.body, new THREE.PlaneGeometry(0.13, 0.62), M.shirt, 0, 0.92, 0.142);
    shirt.rotation.x = -0.05;
    const tie = add(this.body, new THREE.PlaneGeometry(0.045, 0.5), M.tie, 0, 0.92, 0.146);
    tie.rotation.x = -0.05;
    // lapels
    for (const s of [-1, 1]) {
      const lap = add(this.body, new THREE.PlaneGeometry(0.09, 0.5), M.suit, s * 0.09, 0.95, 0.147);
      lap.rotation.set(-0.05, 0, s * 0.18);
    }
    // neck
    this.neck = add(this.body, new THREE.CylinderGeometry(0.055, 0.07, 0.36, 8), M.skin, 0, 1.38, 0);

    // ---- head with petals ----
    this.head = new THREE.Group();
    this.head.position.set(0, 1.72, 0.02);
    this.body.add(this.head);
    // a faint cold glow comes off its face and lights the road under it
    this.aura = new THREE.PointLight(0xa8b8d0, 32, 14, 1.4);
    this.aura.position.set(0, 1.6, 0.8);
    this.root.add(this.aura);
    this.headR = 0.25;
    const R = this.headR;
    this.headScale = new THREE.Group();
    this.headScale.scale.set(0.82, 1.08, 1.0);
    this.head.add(this.headScale);
    // inner void sphere (seen through seams)
    this.voidSphere = add(this.headScale, new THREE.SphereGeometry(R * 0.93, 16, 12), M.void);
    // throat with teeth rings
    const throat = add(this.headScale, new THREE.CylinderGeometry(R * 0.55, R * 0.12, R * 1.8, 16, 4, true), M.throat, 0, 0, -R * 0.35);
    throat.rotation.x = Math.PI / 2;
    // teeth: base at the origin, pointing along +Y
    const toothGeo = new THREE.ConeGeometry(0.014, 0.075, 5).translate(0, 0.0375, 0);
    const bigTooth = new THREE.ConeGeometry(0.02, 0.11, 5).translate(0, 0.055, 0);
    for (let ring = 0; ring < 3; ring++) {
      const z = R * (0.4 - ring * 0.45);
      const rr = R * (0.5 - ring * 0.12);
      const n = 9 - ring * 2;
      for (let k = 0; k < n; k++) {
        const a = (k / n) * Math.PI * 2 + ring;
        const tth = add(this.headScale, toothGeo, M.gum, Math.cos(a) * rr, Math.sin(a) * rr, z);
        _a.set(-Math.cos(a), -Math.sin(a), 0.5).normalize();
        tth.quaternion.setFromUnitVectors(_yAxis, _a);
        tth.scale.setScalar(1.2 - ring * 0.2);
      }
    }
    // petals
    this.petals = [];
    const NP = 5;
    for (let i = 0; i < NP; i++) {
      const phiLen = (Math.PI * 2) / NP;
      const phiStart = i * phiLen + 0.012;
      const geo = new THREE.SphereGeometry(R, 14, 16, phiStart, phiLen - 0.024, 0, Math.PI);
      geo.rotateX(Math.PI / 2);
      const hinge = new THREE.Group();
      hinge.position.set(0, 0, -R * 0.92);
      this.headScale.add(hinge);
      const outer = add(hinge, geo, M.skin, 0, 0, R * 0.92);
      add(outer, geo, M.flesh);
      // teeth lining the inner rim of each petal
      for (let k = 0; k < 6; k++) {
        const phi = phiStart + ((k + 0.5) / 6) * (phiLen - 0.024);
        for (const th of [0.42, 0.75]) {
          const x = -R * 0.97 * Math.cos(phi) * Math.sin(th);
          const y = -R * 0.97 * Math.sin(phi) * Math.sin(th);
          const z = R * 0.97 * Math.cos(th);
          const tooth = add(outer, th < 0.4 ? bigTooth : toothGeo, M.tooth, x, y, z);
          _a.set(-x, -y, -z).normalize();
          tooth.quaternion.setFromUnitVectors(_yAxis, _a);
        }
      }
      const mid = phiStart + phiLen / 2;
      const d = new THREE.Vector3(-Math.cos(mid), -Math.sin(mid), 0);
      const axis = new THREE.Vector3(0, 0, 1).cross(d).normalize();
      this.petals.push({ hinge, axis, jitter: Math.random() });
    }
    this.open = 0;

    // ---- arms (pivot at the shoulder) ----
    this.arms = [];
    for (const s of [-1, 1]) {
      const shoulder = new THREE.Group();
      shoulder.position.set(s * 0.38, 1.18, 0);
      this.body.add(shoulder);
      add(shoulder, new THREE.CylinderGeometry(0.05, 0.045, 0.95, 6), M.suit, 0, -0.47, 0);
      const elbow = new THREE.Group();
      elbow.position.y = -0.95;
      shoulder.add(elbow);
      add(elbow, new THREE.CylinderGeometry(0.043, 0.035, 1.0, 6), M.suit, 0, -0.5, 0);
      const hand = new THREE.Group();
      hand.position.y = -1.02;
      elbow.add(hand);
      add(hand, new THREE.BoxGeometry(0.07, 0.11, 0.03), M.skin, 0, -0.04, 0);
      for (let f = 0; f < 4; f++) {
        const fin = add(hand, new THREE.CylinderGeometry(0.008, 0.004, 0.26, 4), M.skin, (f - 1.5) * 0.017, -0.21, 0);
        fin.rotation.z = (f - 1.5) * 0.06;
      }
      this.arms.push({ shoulder, elbow, hand, s });
    }
    // ---- dangling legs ----
    this.legs = [];
    for (const s of [-1, 1]) {
      const hip = new THREE.Group();
      hip.position.set(s * 0.12, 0.05, 0);
      this.body.add(hip);
      add(hip, new THREE.CylinderGeometry(0.065, 0.05, 0.95, 6), M.suit, 0, -0.47, 0);
      const knee = new THREE.Group(); knee.position.y = -0.95; hip.add(knee);
      add(knee, new THREE.CylinderGeometry(0.05, 0.04, 0.95, 6), M.suit, 0, -0.47, 0);
      const shoe = add(knee, new THREE.BoxGeometry(0.08, 0.06, 0.24), M.suit, 0, -0.97, 0.06);
      shoe.rotation.x = 0.9;
      this.legs.push({ hip, knee, s });
    }

    // ---- tentacles ----
    this.tentacles = [];
    for (let i = 0; i < N_LEGS; i++) {
      const tube = new Tube(M.tentacle, 0.28, 0.045);
      scene.add(tube.mesh);
      const side = i % 2 === 0 ? 1 : -1;
      const k = Math.floor(i / 2);          // 0..3 front to back
      const rootLocal = new THREE.Vector3(side * (0.16 + k * 0.02), 1.05 - k * 0.24, -0.12 - k * 0.02);
      const ang = side * (0.45 + k * 0.62);  // around the vertical: 0 = toward the player
      const reach = 3.8 + (k === 0 || k === 3 ? 0.5 : 0);
      this.tentacles.push({
        tube, rootLocal, ang, reach, side, k,
        foot: new THREE.Vector3(), from: new THREE.Vector3(), to: new THREE.Vector3(),
        t: -1, phase: Math.random() * 10, rootW: new THREE.Vector3(), target: new THREE.Vector3(),
        attach: null,
        ctrl: [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()],
      });
    }
    this.curve = new THREE.CatmullRomCurve3([new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()], false, 'centripetal');

    this.time = 0;
    this.vel = new THREE.Vector3();
    this.prevPos = new THREE.Vector3();
    this.twitch = 0; this.twitchTarget = new THREE.Vector3();
    this.twitchTimer = 1;
    this.mode = 'chase';
    this.hover = 3.5;
    this.onStep = null;
    this.stepCooldown = 0;
    this.visible = true;
    this.initialised = false;
  }

  setVisible(v) {
    if (v === this.visible) return;
    this.visible = v;
    this.root.visible = v;
    for (const t of this.tentacles) t.tube.mesh.visible = v;
  }

  setShadows(on) {
    this.root.traverse((o) => { if (o.isMesh) o.castShadow = on; });
    for (const t of this.tentacles) t.tube.mesh.castShadow = on;
  }

  // place instantly (no stepping from far away)
  place(pos, yaw) {
    this.root.position.copy(pos);
    this.root.rotation.set(0, yaw, 0);
    this.prevPos.copy(pos);
    this.vel.set(0, 0, 0);
    this.root.updateMatrixWorld(true);
    for (const t of this.tentacles) {
      this._homeTarget(t, t.target);
      t.foot.copy(t.target); t.t = -1; t.attach = null;
    }
    this.initialised = true;
  }

  _homeTarget(t, out) {
    // foot target on the ground around the creature, leading with velocity
    out.set(Math.sin(t.ang) * t.reach, 0, Math.cos(t.ang) * t.reach);
    out.applyQuaternion(this.root.quaternion).add(this.root.position);
    out.addScaledVector(this.vel, 0.22);
    out.y = heightAt(out.x, out.z);
    return out;
  }

  /**
   * ctx: { pos (world ground position), yaw, dt, speed, attack (optional) }
   */
  update(dt, pos, yaw, lookAt) {
    this.time += dt;
    const time = this.time;
    if (!this.initialised) this.place(pos, yaw);

    // velocity estimate
    this.vel.subVectors(pos, this.prevPos).divideScalar(Math.max(dt, 1e-4));
    if (this.vel.lengthSq() > 4000) this.vel.set(0, 0, 0);
    this.prevPos.copy(pos);
    const speed = this.vel.length();

    this.root.position.copy(pos);
    this.root.rotation.y = yaw;

    // body: hovering, swaying, leaning into the chase
    const attack = this.mode === 'attack';
    const bob = Math.sin(time * 2.1) * 0.12 + Math.sin(time * 7.3) * 0.03 * clamp(speed / 10, 0, 1);
    this.body.position.y = attack ? this.attackY : this.hover + bob;
    this.body.position.z = attack ? 0 : -0.2;
    this.body.rotation.x = attack ? 0.55 : clamp(speed * 0.012, 0, 0.35) + Math.sin(time * 1.3) * 0.04;
    this.body.rotation.z = Math.sin(time * 0.9) * 0.05;

    // head twitches: sudden snaps then holds
    this.twitchTimer -= dt;
    if (this.twitchTimer <= 0) {
      this.twitchTimer = 0.4 + Math.random() * 2.5;
      this.twitchTarget.set((Math.random() - 0.5) * 0.5, (Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 1.2);
      if (Math.random() < 0.3) this.twitchTarget.multiplyScalar(0.1);
    }
    const tw = attack ? 30 : 22;
    this.head.rotation.x = damp(this.head.rotation.x, attack ? -0.5 : this.twitchTarget.x, tw, dt);
    this.head.rotation.y = damp(this.head.rotation.y, attack ? 0 : this.twitchTarget.y, tw, dt);
    this.head.rotation.z = damp(this.head.rotation.z, attack ? Math.sin(time * 40) * 0.08 : this.twitchTarget.z, tw, dt);
    // look toward the player
    if (lookAt && !attack) {
      this.head.updateWorldMatrix(true, false);
    }

    // petals
    for (const p of this.petals) {
      const o = clamp(this.open * (0.9 + p.jitter * 0.2), 0, 1.05);
      const ang = o * 1.5 + (this.open > 0.05 ? Math.sin(time * 30 + p.jitter * 10) * 0.06 : 0);
      p.hinge.quaternion.setFromAxisAngle(p.axis, ang);
    }
    const grow = 1 + this.open * 0.7;
    this.headScale.scale.set((0.82 + this.open * 0.18) * grow, (1.08 - this.open * 0.08) * grow, grow);
    this.voidSphere.visible = this.open < 0.15;
    this.M.flesh.emissiveIntensity = 0.5 + this.open * 2.5;
    this.M.throat.emissiveIntensity = 1 + this.open * 3;

    // arms: long, limp, lagging
    for (const a of this.arms) {
      const sway = Math.sin(time * 1.7 + a.s) * 0.12;
      if (attack) {
        a.shoulder.rotation.set(-1.25, 0, -a.s * 0.55);
        a.elbow.rotation.set(-0.5 + Math.sin(time * 18 + a.s) * 0.1, 0, 0);
        a.hand.rotation.set(-0.4, 0, 0);
      } else {
        a.shoulder.rotation.set(-0.15 - clamp(speed * 0.02, 0, 0.6) + sway, 0, -a.s * (0.12 + Math.sin(time * 1.1) * 0.03));
        a.elbow.rotation.set(-0.12 + Math.sin(time * 2.3 + a.s) * 0.08 + clamp(speed * 0.01, 0, 0.25), 0, 0);
        a.hand.rotation.set(Math.sin(time * 3 + a.s) * 0.2, 0, 0);
      }
    }
    for (const l of this.legs) {
      l.hip.rotation.set(0.25 + clamp(speed * 0.02, 0, 0.6) + Math.sin(time * 1.4 + l.s) * 0.08, 0, l.s * 0.04);
      l.knee.rotation.set(-0.15 - Math.sin(time * 1.4 + l.s) * 0.1, 0, 0);
    }

    this.root.updateMatrixWorld(true);

    // ---- tentacle feet ----
    this.stepCooldown -= dt;
    let stepping = 0;
    for (const t of this.tentacles) if (t.t >= 0) stepping++;
    const thresh = 1.6 + speed * 0.13;
    const dur = clamp(thresh / Math.max(speed, 1) * 0.55, 0.07, 0.3);
    const order = attack ? this.tentacles : this.tentacles.slice().sort((a, b) =>
      b.foot.distanceToSquared(this._homeTarget(b, _c)) - a.foot.distanceToSquared(this._homeTarget(a, _c)));
    for (const t of order) {
      if (t.attach) t.target.copy(t.attach); else this._homeTarget(t, t.target);
      if (t.t < 0) {
        const far = t.foot.distanceTo(t.target);
        const nbrStepping = this.tentacles.some((o) => o !== t && o.t >= 0 && o.k === t.k);
        if ((far > thresh && stepping < 4 && !nbrStepping) || far > thresh * 2.5 || (t.attach && far > 0.05)) {
          t.t = 0; t.from.copy(t.foot); stepping++;
        }
      }
      if (t.t >= 0) {
        t.t += dt / (t.attach ? 0.16 : dur);
        const u = clamp(t.t, 0, 1);
        const e = u * u * (3 - 2 * u);
        t.foot.lerpVectors(t.from, t.target, e);
        t.foot.y += Math.sin(u * Math.PI) * (t.attach ? 0.6 : 0.5 + clamp(speed * 0.04, 0, 1.2));
        if (t.t >= 1) {
          t.t = -1; t.foot.copy(t.target);
          if (!t.attach && this.onStep && this.stepCooldown <= 0) { this.onStep(t.foot); this.stepCooldown = 0.06; }
        }
      }
      // curve from root to foot
      t.rootW.copy(t.rootLocal);
      this.body.localToWorld(t.rootW);
      const R = t.rootW, F = t.foot;
      const c = t.ctrl;
      _a.subVectors(F, R); _a.y = 0;
      const horiz = _a.length() || 1;
      _a.divideScalar(horiz);
      const dist = R.distanceTo(F);
      const wig = Math.sin(time * 3 + t.phase) * 0.25;
      c[0].copy(R);
      c[1].copy(R).addScaledVector(_a, 0.7).addScaledVector(_up, 0.75 + wig * 0.3);
      _b.set(-_a.z, 0, _a.x);
      c[2].lerpVectors(R, F, 0.62).addScaledVector(_up, 0.9 + dist * 0.18).addScaledVector(_b, wig);
      c[3].copy(F);
      const pts = this.curve.points;
      for (let i = 0; i < 4; i++) pts[i].copy(c[i]);
      for (let i = 0; i <= SEG; i++) this.curve.getPoint(i / SEG, t.tube.pts[i]);
      t.tube.update(time, t.phase);
    }
  }

  // ---------------------------------------------------------------- attack
  beginAttack(car) {
    this.mode = 'attack';
    this.attackY = 0.6;
    // tentacles grab the car
    const spots = [
      [0.75, 0.98, 1.6], [-0.75, 0.98, 1.6], [0.9, 1.46, 0.2], [-0.9, 1.46, 0.2],
      [0.92, 0.7, -0.9], [-0.92, 0.7, -0.9], [0.4, 1.47, -1.0], [-0.4, 1.47, -1.0],
    ];
    this.tentacles.forEach((t, i) => {
      t.attachLocal = new THREE.Vector3(...spots[i]);
      t.attach = new THREE.Vector3();
    });
    this.carRef = car;
  }

  updateAttackAnchors() {
    if (!this.carRef) return;
    for (const t of this.tentacles) {
      if (!t.attachLocal) continue;
      if (!t.attach) t.attach = new THREE.Vector3();
      t.attach.copy(t.attachLocal);
      this.carRef.group.localToWorld(t.attach);
    }
  }

  endAttack() {
    this.mode = 'chase';
    this.open = 0;
    for (const t of this.tentacles) { t.attach = null; t.attachLocal = null; }
    this.initialised = false;
  }

  headWorld(out) { return this.head.getWorldPosition(out); }

  dispose() {
    this.scene.remove(this.root);
    this.root.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    for (const t of this.tentacles) { this.scene.remove(t.tube.mesh); t.tube.geo.dispose(); }
    for (const m of Object.values(this.M)) m?.dispose?.();
  }
}

// --------------------------------------------------------- back-seat ghost
export function makePhantom() {
  const g = new THREE.Group();
  const suit = new THREE.MeshStandardMaterial({ color: 0x050505, roughness: 0.8 });
  const skin = new THREE.MeshStandardMaterial({ color: 0xe8e4dc, roughness: 0.5, emissive: 0x9a9690, emissiveIntensity: 0.25 });
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.55, 4, 8), suit);
  torso.scale.set(1.3, 1, 0.7);
  torso.position.set(0, 0.95, -1.2);
  torso.rotation.x = -0.15;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 16, 12), skin);
  head.scale.set(0.85, 1.15, 0.95);
  head.position.set(0, 1.5, -1.12);
  const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.04, 0.05, 0.25, 6), skin);
  neck.position.set(0, 1.33, -1.16);
  g.add(torso, head, neck);
  // long hands on the front seat backs
  for (const s of [-1, 1]) {
    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.03, 0.7, 6), suit);
    arm.position.set(s * 0.3, 1.0, -0.8);
    arm.rotation.x = -1.2;
    const hand = new THREE.Mesh(new THREE.BoxGeometry(0.06, 0.2, 0.03), skin);
    hand.position.set(s * 0.3, 1.12, -0.42);
    hand.rotation.x = -0.2;
    g.add(arm, hand);
  }
  g.traverse((o) => o.layers.set(1));
  g.visible = false;
  g.userData.head = head;
  return g;
}

export { smoothstep };
