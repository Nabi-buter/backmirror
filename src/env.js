import * as THREE from 'three';

// Night sky, fog, moonlight, rain and lightning.
export class Environment {
  constructor(scene, quality) {
    this.scene = scene;
    this.fogColor = new THREE.Color(0x080b11);
    scene.background = this.fogColor.clone();
    scene.fog = new THREE.FogExp2(this.fogColor.getHex(), 0.024);
    this.baseDensity = 0.024;

    this.hemi = new THREE.HemisphereLight(0x2a3a58, 0x0a0c08, 0.5);
    scene.add(this.hemi);
    this.moon = new THREE.DirectionalLight(0x6070a0, 0.12);
    this.moon.position.set(-30, 60, -20);
    scene.add(this.moon);

    this.flash = 0;
    this.nextLightning = 25 + Math.random() * 25;
    this.onThunder = null;
    this.reduceFlash = false;

    // rain streaks (line segments in a box around the camera)
    this.rainCount = quality.rain;
    const pos = new Float32Array(this.rainCount * 6);
    this.rainSpeed = new Float32Array(this.rainCount);
    for (let i = 0; i < this.rainCount; i++) {
      const x = (Math.random() - 0.5) * 40, y = Math.random() * 18, z = (Math.random() - 0.5) * 40;
      pos.set([x, y, z, x, y - 0.5, z], i * 6);
      this.rainSpeed[i] = 18 + Math.random() * 8;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.rain = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: 0x8090a0, transparent: true, opacity: 0.32, fog: true }));
    this.rain.frustumCulled = false;
    scene.add(this.rain);
  }

  update(dt, center, velocity, enabled = true) {
    // rain follows the car; streaks are offset by velocity so they slant
    this.rain.visible = enabled;
    if (enabled) {
      const p = this.rain.geometry.attributes.position.array;
      // streaks stretch with speed: at the top end the rain comes at you in lines
      const vx = -velocity.x * 0.045, vz = -velocity.z * 0.045;
      for (let i = 0; i < this.rainCount; i++) {
        const k = i * 6;
        let x = p[k], y = p[k + 1], z = p[k + 2];
        y -= this.rainSpeed[i] * dt;
        if (y < center.y - 2 || Math.abs(x - center.x) > 20 || Math.abs(z - center.z) > 20) {
          x = center.x + (Math.random() - 0.5) * 40;
          z = center.z + (Math.random() - 0.5) * 40;
          y = center.y + 8 + Math.random() * 10;
        }
        p[k] = x; p[k + 1] = y; p[k + 2] = z;
        p[k + 3] = x + vx; p[k + 4] = y - 0.55; p[k + 5] = z + vz;
      }
      this.rain.geometry.attributes.position.needsUpdate = true;
    }

    // lightning
    this.nextLightning -= dt;
    if (this.nextLightning <= 0) this.strike();
    if (this.flash > 0) this.flash = Math.max(0, this.flash - dt * 2.2);
    const f = this.flash > 0 ? this.flash * (0.6 + 0.4 * Math.sin(this.flash * 60)) : 0;
    const k = this.reduceFlash ? 0.25 : 1;
    this.hemi.intensity = 0.5 + f * 5 * k;
    this.moon.intensity = 0.12 + f * 3 * k;
    const c = this.scene.background;
    c.copy(this.fogColor).lerp(new THREE.Color(0x3a4458), f * 0.8 * k);
    this.scene.fog.color.copy(c);
    this.scene.fog.density = this.baseDensity * (1 - f * 0.45 * k);
  }

  strike() {
    this.flash = 1;
    this.nextLightning = 22 + Math.random() * 40;
    this.onThunder?.(0.4 + Math.random() * 1.2);
  }

  dispose() {
    this.scene.remove(this.hemi, this.moon, this.rain);
    this.rain.geometry.dispose();
    this.rain.material.dispose();
  }
}
