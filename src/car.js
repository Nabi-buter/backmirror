import * as THREE from 'three';
import { clamp, lerp, damp } from './util.js';
import { WALL, SHOULDER, ROAD_HALF } from './road.js';

const WHEELBASE = 2.7;
const MAX_SPEED = 38.5;      // m/s (~139 km/h)
const OFFROAD_MAX = 13;
const GEARS = [0, 11, 20, 28.5, 36, 60];

export const EYE = new THREE.Vector3(0.38, 1.21, -0.12);
const HEAD_I = 2200;

export class Car {
  constructor(scene, tex, quality) {
    this.scene = scene;
    this.group = new THREE.Group();
    scene.add(this.group);
    this.tex = tex;

    this.pos = new THREE.Vector3();
    this.yaw = 0;
    this.speed = 0;
    this.steer = 0;          // smoothed steering input
    this.steerAngle = 0;
    this.yawRate = 0;
    this.s = 0; this.lat = 0; this.index = 0;
    this.velYaw = 0; this.driftK = 0; this.skid = 0; this.slipAngle = 0;

    // skid marks left on the road while sliding (seen behind you in the mirrors)
    const markGeo = new THREE.PlaneGeometry(0.24, 0.7).rotateX(-Math.PI / 2);
    const markMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.6, depthWrite: false,
      polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    this.marks = new THREE.InstancedMesh(markGeo, markMat, 700);
    this.marks.count = 0; this.marks.frustumCulled = false;
    this.markNext = 0; this.markLast = new THREE.Vector3(1e9, 0, 0);
    scene.add(this.marks);
    this.fuel = 100;
    this.offroad = 0;        // 0..1
    this.slip = 0;           // tyre squeal amount
    this.bump = 0;           // shake amount
    this.rpm = 900;
    this.gear = 1;
    this.shiftTimer = 0;
    this.throttle = 0;
    this.braking = 0;
    this.latAccel = 0;
    this.distance = 0;
    this.headlightFlicker = 1;
    this.engineOn = true;
    this.horn = false;

    this._buildBody();
    this._buildLights(quality);
    this._buildCluster();

    this.eye = new THREE.Object3D();
    this.eye.position.copy(EYE);
    this.group.add(this.eye);
  }

  // ------------------------------------------------------------ geometry
  _buildBody() {
    const tex = this.tex;
    const g = this.group;
    const M = {
      plastic: new THREE.MeshStandardMaterial({ map: tex.plastic, color: 0x2a2826, roughness: 0.85 }),
      dash: new THREE.MeshStandardMaterial({ map: tex.plastic, color: 0x1c1b1a, roughness: 0.9 }),
      fabric: new THREE.MeshStandardMaterial({ map: tex.fabric, color: 0x4a423c, roughness: 1 }),
      headliner: new THREE.MeshStandardMaterial({ color: 0x4a4744, roughness: 1 }),
      paint: new THREE.MeshStandardMaterial({ color: 0x3a0c0c, roughness: 0.35, metalness: 0.6 }),
      chrome: new THREE.MeshStandardMaterial({ color: 0x999999, roughness: 0.25, metalness: 1 }),
      black: new THREE.MeshStandardMaterial({ color: 0x080808, roughness: 0.6 }),
      tail: new THREE.MeshStandardMaterial({ color: 0x400000, emissive: 0xff1a1a, emissiveIntensity: 0.6 }),
      head: new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xfff4dd, emissiveIntensity: 1.2 }),
      glass: new THREE.MeshBasicMaterial({ map: tex.grime, transparent: true, opacity: 0.45, depthWrite: false, color: 0x8a9098 }),
      fresh: new THREE.MeshStandardMaterial({ color: 0x1c5a2a, roughness: 0.9, side: THREE.DoubleSide }),
    };
    this.M = M;
    const box = (w, h, d, mat, x, y, z, rx = 0, ry = 0, rz = 0) => {
      const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
      m.position.set(x, y, z); m.rotation.set(rx, ry, rz);
      g.add(m);
      return m;
    };
    // floor & sides
    box(1.66, 0.05, 4.2, M.black, 0, 0.34, -0.2);
    box(0.06, 0.62, 3.1, M.plastic, 0.83, 0.66, -0.35);
    box(0.06, 0.62, 3.1, M.plastic, -0.83, 0.66, -0.35);
    // armrests / door detail
    box(0.12, 0.05, 0.9, M.dash, 0.78, 0.72, -0.05);
    box(0.12, 0.05, 0.9, M.dash, -0.78, 0.72, -0.05);
    // dashboard
    box(1.62, 0.3, 0.55, M.dash, 0, 0.76, 0.92);
    box(1.62, 0.06, 0.62, M.dash, 0, 0.93, 0.98, 0.1);
    // cluster hood
    box(0.52, 0.05, 0.2, M.dash, 0.38, 1.09, 0.78, -0.2);
    // centre stack
    box(0.32, 0.36, 0.18, M.plastic, 0, 0.68, 0.72, -0.2);
    const radio = box(0.2, 0.05, 0.01, new THREE.MeshBasicMaterial({ color: 0x2a6a50 }), 0, 0.78, 0.625, -0.2);
    this.radio = radio;
    box(0.22, 0.2, 0.9, M.plastic, 0, 0.52, 0.2);
    // gear stick
    box(0.03, 0.18, 0.03, M.chrome, 0, 0.68, 0.3, -0.25);
    box(0.06, 0.06, 0.06, M.black, 0, 0.78, 0.27);
    // front seats
    const seat = (x) => {
      box(0.5, 0.12, 0.5, M.fabric, x, 0.52, 0.0);
      box(0.5, 0.62, 0.12, M.fabric, x, 0.88, -0.3, -0.12);
      box(0.28, 0.18, 0.1, M.fabric, x, 1.28, -0.38, -0.12);
    };
    seat(0.38); seat(-0.38);
    // rear bench
    box(1.5, 0.14, 0.55, M.fabric, 0, 0.5, -1.05);
    box(1.5, 0.55, 0.12, M.fabric, 0, 0.82, -1.38, -0.18);
    box(0.26, 0.15, 0.08, M.fabric, 0.5, 1.15, -1.46, -0.18);
    box(0.26, 0.15, 0.08, M.fabric, -0.5, 1.15, -1.46, -0.18);
    // roof & pillars
    box(1.6, 0.05, 1.95, M.headliner, 0, 1.49, -0.55);
    const aPill = (x) => box(0.08, 0.95, 0.08, M.plastic, x, 1.2, 0.81, -0.965);
    aPill(0.74); aPill(-0.74);
    box(0.1, 0.55, 0.12, M.plastic, 0.79, 1.22, -0.45);
    box(0.1, 0.55, 0.12, M.plastic, -0.79, 1.22, -0.45);
    const cPill = (x) => box(0.14, 0.62, 0.12, M.plastic, x, 1.2, -1.72, 0.95);
    cPill(0.72); cPill(-0.72);
    box(1.5, 0.04, 0.4, M.dash, 0, 0.98, -1.75);
    // windshield header strip
    box(1.6, 0.08, 0.12, M.headliner, 0, 1.47, 0.42);
    // window sills (outside line)
    box(0.06, 0.06, 2.9, M.paint, 0.86, 0.98, -0.4);
    box(0.06, 0.06, 2.9, M.paint, -0.86, 0.98, -0.4);

    // exterior: hood, sides, trunk
    box(1.7, 0.08, 1.3, M.paint, 0, 0.93, 1.85, 0.07);
    box(0.04, 0.58, 4.5, M.paint, 0.9, 0.62, 0.05);
    box(0.04, 0.58, 4.5, M.paint, -0.9, 0.62, 0.05);
    box(1.76, 0.58, 0.04, M.paint, 0, 0.62, -2.27);
    box(1.76, 0.5, 0.04, M.paint, 0, 0.62, 2.3);
    box(1.7, 0.1, 0.9, M.paint, 0, 0.92, -2.15, -0.05);
    box(1.72, 0.08, 0.1, M.chrome, 0, 0.5, 2.335);
    // tail lights
    box(0.4, 0.13, 0.04, M.tail, 0.6, 0.8, -2.305);
    box(0.4, 0.13, 0.04, M.tail, -0.6, 0.8, -2.305);
    // headlights
    box(0.36, 0.14, 0.04, M.head, 0.6, 0.72, 2.335);
    box(0.36, 0.14, 0.04, M.head, -0.6, 0.72, 2.335);

    // windshield glass (grimy, see-through)
    const ws = new THREE.Mesh(new THREE.PlaneGeometry(1.45, 0.95), M.glass);
    ws.position.set(0, 1.2, 0.8);
    ws.rotation.set(-0.965, Math.PI, 0);
    ws.renderOrder = 5;
    g.add(ws);
    this.windshield = ws;

    // steering wheel
    const wheel = new THREE.Group();
    const rim = new THREE.Mesh(new THREE.TorusGeometry(0.185, 0.022, 8, 32), M.black);
    wheel.add(rim);
    for (const a of [0, 2.2, -2.2]) {
      const sp = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.03, 0.02), M.black);
      sp.position.set(Math.cos(a - Math.PI / 2) * 0.09, Math.sin(a - Math.PI / 2) * 0.09, 0);
      sp.rotation.z = a - Math.PI / 2;
      wheel.add(sp);
    }
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.05, 12).rotateX(Math.PI / 2), M.plastic);
    wheel.add(hub);
    const wheelMount = new THREE.Group();
    wheelMount.position.set(0.38, 0.88, 0.4);
    wheelMount.rotation.x = 0.45;
    wheelMount.add(wheel);
    const column = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.04, 0.35, 8).rotateX(Math.PI / 2), M.plastic);
    column.position.z = 0.18;
    wheelMount.add(column);
    g.add(wheelMount);
    this.wheel = wheel;

    // ---- mirrors ----
    const eyeW = EYE.clone();
    const mkMirror = (w, h, pos, housingMat, rearDir) => {
      const grp = new THREE.Group();
      grp.position.copy(pos);
      g.add(grp);
      // the glass normal bisects "toward the driver's eye" and "toward the rear view"
      // (car group is at the origin during construction, so local == world here)
      const toEye = eyeW.clone().sub(pos).normalize();
      const n = toEye.add(rearDir.clone().normalize()).normalize();
      grp.lookAt(pos.clone().add(n));
      const housing = new THREE.Mesh(new THREE.BoxGeometry(w + 0.03, h + 0.03, 0.04), housingMat);
      housing.position.z = -0.022;
      grp.add(housing);
      const geo = new THREE.PlaneGeometry(w, h);
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i)); // mirror flip
      const glass = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: 0x111111 }));
      grp.add(glass);
      return { grp, glass, housing };
    };
    M.housing = new THREE.MeshStandardMaterial({ color: 0x2a2a2c, roughness: 0.35, metalness: 0.3 });
    this.rearMirror = mkMirror(0.29, 0.088, new THREE.Vector3(0.0, 1.38, 0.5), M.housing, new THREE.Vector3(0, 0, -1));
    const stem = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.08, 0.02), M.black);
    stem.position.set(0, 1.44, 0.52);
    g.add(stem);
    this.sideMirrorL = mkMirror(0.2, 0.14, new THREE.Vector3(1.0, 1.0, 0.66), M.paint, new THREE.Vector3(0.18, 0, -1));
    this.sideMirrorR = mkMirror(0.2, 0.14, new THREE.Vector3(-1.0, 1.0, 0.66), M.paint, new THREE.Vector3(-0.18, 0, -1));

    // air freshener hanging from the mirror
    const fr = new THREE.Group();
    fr.position.set(0, 1.33, 0.5);
    const string = new THREE.Mesh(new THREE.BoxGeometry(0.003, 0.09, 0.003), M.black);
    string.position.y = -0.045;
    const tree = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape([
      new THREE.Vector2(0, 0), new THREE.Vector2(0.03, -0.03), new THREE.Vector2(0.015, -0.03), new THREE.Vector2(0.04, -0.07),
      new THREE.Vector2(0.006, -0.07), new THREE.Vector2(0.006, -0.085), new THREE.Vector2(-0.006, -0.085), new THREE.Vector2(-0.006, -0.07),
      new THREE.Vector2(-0.04, -0.07), new THREE.Vector2(-0.015, -0.03), new THREE.Vector2(-0.03, -0.03),
    ])), M.fresh);
    tree.position.y = -0.09;
    fr.add(string, tree);
    g.add(fr);
    this.freshener = fr;
    this.freshAngle = 0; this.freshVel = 0;
  }

  _buildLights(quality) {
    const g = this.group;
    this.headlights = [];
    for (const x of [0.6, -0.6]) {
      const l = new THREE.SpotLight(0xfff1d6, HEAD_I, 100, 0.48, 0.55, 1.35);
      l.position.set(x, 0.72, 2.3);
      l.target.position.set(x * 1.4, 0, 30);
      g.add(l, l.target);
      this.headlights.push(l);
    }
    if (quality.shadows) {
      const l = this.headlights[0];
      l.castShadow = true;
      l.shadow.mapSize.set(1024, 1024);
      l.shadow.camera.near = 1;
      l.shadow.camera.far = 70;
      l.shadow.bias = -0.0005;
    }
    // low fill so the immediate road is readable
    this.fill = new THREE.PointLight(0xfff0d8, 8, 14, 1.5);
    this.fill.position.set(0, 1.2, 4.5);
    g.add(this.fill);
    // tail light glow: this is what lights *it* in the mirror
    // a backward-facing spot so the cabin itself is not lit red
    this.tail = new THREE.SpotLight(0xff1208, 420, 55, 1.25, 1, 1.25);
    this.tail.position.set(0, 0.95, -2.4);
    this.tail.target.position.set(0, 0.2, -14);
    g.add(this.tail, this.tail.target);
    // dash glow
    this.dashLight = new THREE.PointLight(0xffa860, 0.03, 1.2, 2);
    // faint cold cabin fill so the back seat reads in the mirror
    this.cabin = new THREE.PointLight(0x5a6a8a, 0.5, 3.2, 1.6);
    this.cabin.position.set(0, 1.3, -0.9);
    g.add(this.cabin);
    this.dashLight.position.set(0.38, 1.0, 0.55);
    g.add(this.dashLight);
    // dome light (off by default, used for scares)
    this.dome = new THREE.PointLight(0xffe6c0, 0, 2.5, 2);
    this.dome.position.set(0, 1.38, -0.5);
    g.add(this.dome);
    // only used when it is on the hood: cold light thrown up into its face
    this.faceLight = new THREE.PointLight(0xc8d8ff, 0, 6, 1.6);
    this.faceLight.position.set(0.3, 0.95, 1.9);
    g.add(this.faceLight);
  }

  _buildCluster() {
    const c = document.createElement('canvas');
    c.width = 512; c.height = 192;
    this.clusterCanvas = c;
    this.clusterCtx = c.getContext('2d');
    this.clusterTex = new THREE.CanvasTexture(c);
    this.clusterTex.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.Mesh(new THREE.PlaneGeometry(0.44, 0.165),
      new THREE.MeshBasicMaterial({ map: this.clusterTex, color: 0xb0b0b0 }));
    m.position.set(0.38, 0.99, 0.7);
    m.rotation.set(0.3, Math.PI, 0);
    this.group.add(m);
    this.clusterTimer = 0;
    this.clock = { h: 2, m: 47, acc: 0 };
  }

  _drawCluster() {
    const ctx = this.clusterCtx;
    const W = 512, H = 192;
    ctx.fillStyle = '#050505';
    ctx.fillRect(0, 0, W, H);
    const flick = this.headlightFlicker;
    const glowCol = `rgba(255,${Math.round(150 * flick + 40)},${Math.round(60 * flick)},${0.5 + 0.5 * flick})`;
    // speedometer
    const gauge = (cx, cy, r, val, max, label, ticks) => {
      ctx.strokeStyle = 'rgba(255,170,90,0.25)'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(cx, cy, r, Math.PI * 0.75, Math.PI * 2.25); ctx.stroke();
      ctx.fillStyle = glowCol; ctx.font = '13px Arial'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      for (let i = 0; i <= ticks; i++) {
        const a = Math.PI * 0.75 + (i / ticks) * Math.PI * 1.5;
        ctx.strokeStyle = glowCol; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * (r - 8), cy + Math.sin(a) * (r - 8));
        ctx.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r); ctx.stroke();
        if (label) ctx.fillText(String(Math.round((i / ticks) * max)), cx + Math.cos(a) * (r - 20), cy + Math.sin(a) * (r - 20));
      }
      const a = Math.PI * 0.75 + clamp(val / max, 0, 1) * Math.PI * 1.5;
      ctx.strokeStyle = '#ff3a20'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(cx + Math.cos(a) * (r - 6), cy + Math.sin(a) * (r - 6)); ctx.stroke();
      ctx.fillStyle = '#222'; ctx.beginPath(); ctx.arc(cx, cy, 6, 0, Math.PI * 2); ctx.fill();
    };
    gauge(110, 100, 82, Math.abs(this.speed) * 3.6, 160, true, 8);
    gauge(400, 100, 60, this.rpm / 1000, 7, true, 7);
    // centre: clock, odo, fuel
    ctx.fillStyle = glowCol; ctx.textAlign = 'center';
    ctx.font = 'bold 30px monospace';
    const mm = String(this.clock.m).padStart(2, '0');
    ctx.fillText(`${this.clock.h}:${mm}`, 256, 52);
    ctx.font = '14px monospace';
    ctx.fillText(`${(this.distance / 1000).toFixed(1).padStart(6, '0')} km`, 256, 84);
    ctx.fillText(`${Math.round(Math.abs(this.speed) * 3.6)} km/h`, 256, 104);
    // fuel bar
    ctx.strokeStyle = glowCol; ctx.lineWidth = 1.5; ctx.strokeRect(206, 128, 100, 12);
    ctx.fillStyle = this.fuel < 20 ? (Math.floor(performance.now() / 300) % 2 ? '#ff2010' : '#400') : glowCol;
    ctx.fillRect(208, 130, 96 * clamp(this.fuel / 100, 0, 1), 8);
    ctx.font = '12px monospace'; ctx.fillStyle = glowCol;
    ctx.fillText('E', 196, 135); ctx.fillText('F', 316, 135);
    if (this.fuel < 20) { ctx.fillStyle = '#ff3010'; ctx.fillText('⛽ LOW FUEL', 256, 162); }
    this.clusterTex.needsUpdate = true;
  }

  // ------------------------------------------------------------- physics
  reset(road, s, lat) {
    this.s = s; this.lat = lat;
    this.pos.copy(road.pointAt(s, lat));
    this.yaw = road.headingAt(s);
    this.speed = 0; this.steer = 0; this.steerAngle = 0; this.yawRate = 0;
    this.velYaw = this.yaw; this.driftK = 0; this.skid = 0; this.slipAngle = 0;
    this.marks.count = 0; this.markNext = 0;
    this.fuel = 100; this.distance = 0; this.offroad = 0; this.slip = 0; this.bump = 0;
    this.index = Math.floor(s / 2);
    this.engineOn = true;
    this.clock = { h: 2, m: 47, acc: 0 };
    this._apply();
  }

  update(dt, input, road, events, scripted = false) {
    let throttle = input.throttle, brake = input.brake;
    if (this.fuel <= 0 || !this.engineOn) throttle = 0;
    if (scripted) { throttle = 0; }
    this.throttle = throttle;

    // steering: slower at speed, smoothed
    const v = this.speed;
    const av = Math.abs(v);
    // keyboard steering is all-or-nothing, so wind it in gently at speed (prevents twitchy, jittery straights)
    this.steer = damp(this.steer, input.steer, input.steer === 0 ? 6 : lerp(lerp(4.5, 3.2, clamp(av / 30, 0, 1)), 7, this.driftK), dt);
    const maxSteer = lerp(0.55, 0.07, clamp(av / 34, 0, 1));
    this.steerAngle = -this.steer * maxSteer;   // positive steer = right = negative yaw

    // longitudinal
    let acc = 0;
    if (brake > 0 && v > 0.5) acc -= 17 * brake;
    else if (brake > 0 && v <= 0.5) acc -= 5 * brake;   // reverse
    if (throttle > 0) {
      if (v < -0.5) acc += 17 * throttle;
      else acc += throttle * 8.8 * (1 - Math.pow(clamp(v / MAX_SPEED, 0, 1), 2.2)) * (this.shiftTimer > 0 ? 0.35 : 1);
    }
    acc -= v * 0.045 + Math.sign(v) * 0.35;  // drag + rolling
    // off-road
    const absLat = Math.abs(this.lat);
    const off = clamp((absLat - SHOULDER) / 1.2, 0, 1);
    this.offroad = off;
    if (off > 0) {
      acc -= Math.sign(v) * off * 6;
      if (av > OFFROAD_MAX) acc -= Math.sign(v) * (av - OFFROAD_MAX) * 1.6 * off;
    }
    this.speed += acc * dt;
    if (v > 0 && this.speed < 0 && brake === 0) this.speed = 0;
    this.speed = clamp(this.speed, -7, MAX_SPEED);
    if (Math.abs(this.speed) < 0.05 && throttle === 0) this.speed = 0;

    // lateral: kinematic bicycle with a grip limit, plus a handbrake drift.
    // The body (yaw) and the direction of travel (velYaw) are separate: with grip the travel
    // direction snaps to the body; in a drift the tail steps out and the car slides.
    const wantDrift = !!input.drift && av > 9 && !scripted;
    this.driftK = damp(this.driftK, wantDrift ? 1 : 0, wantDrift ? 5 : 2.5, dt);
    const dk = this.driftK;
    const want = (this.speed * Math.tan(this.steerAngle)) / WHEELBASE * (1 + 0.9 * dk);
    const grip = 10.5 - off * 4;
    const maxRate = av > 1 ? (grip / av) * (1 + 1.3 * dk) : 99;
    let rate = clamp(want, -maxRate, maxRate);
    const over = Math.abs(want) - maxRate;
    this.slip = damp(this.slip, over > 0 ? clamp(over / maxRate, 0, 1) * clamp(av / 15, 0, 1) * (1 - dk) : 0, 8, dt);
    if (this.slip > 0.05) this.speed -= Math.sign(this.speed) * this.slip * 5 * dt;
    this.yawRate = damp(this.yawRate, rate, lerp(7, 6.5, dk), dt);
    this.yaw += this.yawRate * dt;

    // travel direction follows the body: fast with grip, lazily while sliding, and never
    // turning harder than the tyres allow (a drift corners ~35% harder than grip, at a cost)
    let sa = this.yaw - this.velYaw; sa = Math.atan2(Math.sin(sa), Math.cos(sa));
    const pathMax = av > 1 ? (grip * (1 + 0.35 * dk)) / av : 99;
    const follow = clamp(sa * lerp(9, 2.2, dk), -pathMax, pathMax);
    this.velYaw += (this.speed >= 0 ? follow : sa * 9) * dt;
    sa = this.yaw - this.velYaw; sa = Math.atan2(Math.sin(sa), Math.cos(sa));
    if (Math.abs(sa) > 0.9) { this.velYaw = this.yaw - Math.sign(sa) * 0.9; sa = Math.sign(sa) * 0.9; } // no spin-outs
    this.slipAngle = sa;
    this.skid = clamp(Math.abs(sa) * 3, 0, 1) * clamp(av / 12, 0, 1);
    // sliding scrubs speed (and the throttle holds it in the slide)
    this.speed -= Math.sign(this.speed) * Math.max(0, Math.abs(Math.sin(sa)) - 0.05) * (7 - throttle * 2.5) * dt;
    this.latAccel = follow * this.speed;

    this.pos.x += Math.sin(this.velYaw) * this.speed * dt;
    this.pos.z += Math.cos(this.velYaw) * this.speed * dt;

    // road coordinates
    const p = road.project(this.pos.x, this.pos.z, this.index);
    this.index = p.index;
    const ds = p.s - this.s;
    if (ds > 0) this.distance += ds;
    this.s = p.s; this.lat = p.lateral;

    // forest wall
    if (Math.abs(this.lat) > WALL - 1.0) {
      const side = Math.sign(this.lat);
      const impact = Math.abs(this.speed);
      this.lat = side * (WALL - 1.05);
      this.pos.copy(road.pointAt(this.s, this.lat));
      // turn the car back toward the road heading
      const h = road.headingAt(this.s);
      this.yaw = lerp(this.yaw, h, 0.6);
      this.velYaw = this.yaw; this.driftK = 0;
      this.yawRate = 0;
      if (impact > 4) {
        this.speed *= 0.25;
        events.crash?.(clamp(impact / 30, 0.2, 1), 'tree');
      } else this.speed *= 0.6;
    }

    // obstacles
    const hit = road.collide(this.s, this.lat);
    if (hit) {
      const impact = Math.abs(this.speed);
      this.speed *= hit.type === 'log' ? 0.32 : hit.type === 'rocks' ? 0.45 : 0.22;
      this.yawRate += (Math.random() - 0.5) * 1.5;
      events.crash?.(clamp(impact / 28, 0.3, 1), hit.type);
    }
    const pick = road.pickup(this.s, this.lat);
    if (pick) { this.fuel = Math.min(100, this.fuel + 38); events.pickup?.(); }

    // fuel
    if (this.engineOn && !scripted) this.fuel = Math.max(0, this.fuel - (0.16 + throttle * 0.95) * dt);

    // engine rpm with simple gearbox
    let gear = 1;
    while (gear < GEARS.length - 2 && av > GEARS[gear]) gear++;
    if (gear !== this.gear) { this.shiftTimer = 0.18; this.gear = gear; events.shift?.(); }
    this.shiftTimer = Math.max(0, this.shiftTimer - dt);
    const lo = GEARS[gear - 1], hi = GEARS[gear];
    const frac = clamp((av - lo) / (hi - lo), 0, 1);
    const targetRpm = this.engineOn && this.fuel > 0 ? 850 + frac * 4800 + throttle * 600 + (gear === 1 ? 0 : 700) : 0;
    this.rpm = damp(this.rpm, this.shiftTimer > 0 ? targetRpm * 0.7 : targetRpm, 10, dt);

    this._skidMarks();

    // shake
    this.bump = off * clamp(av / 8, 0, 1) + this.slip * 0.4;

    // freshener pendulum
    const force = -this.latAccel * 0.12 + (acc * 0.04);
    this.freshVel += (force - this.freshAngle * 18) * dt;
    this.freshVel *= Math.exp(-1.2 * dt);
    this.freshAngle += this.freshVel * dt;
    this.freshener.rotation.z = clamp(this.freshAngle, -0.8, 0.8);
    this.freshener.rotation.x = Math.sin(performance.now() / 700) * 0.05 - acc * 0.01;

    // lights
    this.braking = brake > 0 && this.speed > 0.5 ? 1 : 0;
    this.M.tail.emissiveIntensity = this.braking ? 2.6 : 0.6;
    this.tail.intensity = (this.braking ? 1100 : 420) * (0.6 + 0.4 * this.headlightFlicker);
    for (const l of this.headlights) l.intensity = HEAD_I * this.headlightFlicker;
    this.fill.intensity = 8 * this.headlightFlicker;
    this.M.head.emissiveIntensity = 1.2 * this.headlightFlicker;

    // steering wheel
    this.wheel.rotation.z = this.steer * 2.4;

    // clock
    this.clock.acc += dt;
    if (this.clock.acc > 20) { this.clock.acc = 0; this.clock.m++; if (this.clock.m >= 60) { this.clock.m = 0; this.clock.h++; } }

    this.clusterTimer -= dt;
    if (this.clusterTimer <= 0) { this.clusterTimer = 1 / 20; this._drawCluster(); }

    this._apply();
  }

  _skidMarks() {
    if (this.skid < 0.3 && this.slip < 0.35) { this.markLast.set(1e9, 0, 0); return; }
    if (this.markLast.distanceToSquared(this.pos) < 0.36) return;
    this.markLast.copy(this.pos);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), this.velYaw);
    for (const x of [-0.78, 0.78]) {
      const p = new THREE.Vector3(x, 0.03, -1.3).applyAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw).add(this.pos);
      p.y = 0.03;
      m.compose(p, q, new THREE.Vector3(1, 1, 1));
      this.marks.setMatrixAt(this.markNext, m);
      this.markNext = (this.markNext + 1) % 700;
      this.marks.count = Math.max(this.marks.count, this.markNext === 0 ? 700 : this.markNext);
    }
    this.marks.instanceMatrix.needsUpdate = true;
  }

  _apply() {
    this.group.position.copy(this.pos);
    this.group.rotation.set(0, this.yaw, 0);
  }

  setMirrorTextures(rear, left, right) {
    this.rearMirror.glass.material.dispose();
    // mirrors are boosted a little: the eye adapts to the small bright rectangle
    this.rearMirror.glass.material = new THREE.MeshBasicMaterial({ map: rear });
    this.rearMirror.glass.material.color.setScalar(3.2);
    for (const [m, t] of [[this.sideMirrorL, left], [this.sideMirrorR, right]]) {
      m.glass.material.dispose();
      m.glass.material = t ? new THREE.MeshBasicMaterial({ map: t }) : new THREE.MeshBasicMaterial({ color: 0x0a0a0c });
      if (t) m.glass.material.color.setScalar(2.6);
    }
  }

  dispose() {
    this.scene.remove(this.group);
    this.scene.remove(this.marks); this.marks.geometry.dispose(); this.marks.material.dispose(); this.marks.dispose();
    this.group.traverse((o) => { if (o.geometry) o.geometry.dispose(); });
    for (const m of Object.values(this.M)) m.dispose();
    this.clusterTex.dispose();
  }
}

export { ROAD_HALF };
