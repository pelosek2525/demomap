import * as THREE from 'three';

interface Particle {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  rotVel: THREE.Vector3;
  life: number;
  maxLife: number;
  gravity: number;
}

/**
 * Lightweight pooled 3D debris and sparkle particle system for crate smashes & coins.
 */
export class ParticleSystem {
  readonly group = new THREE.Group();
  private readonly particles: Particle[] = [];
  private readonly crateGeo = new THREE.BoxGeometry(0.32, 0.14, 0.22);
  private readonly sparkGeo = new THREE.OctahedronGeometry(0.16, 0);
  private readonly woodMat = new THREE.MeshStandardMaterial({ color: 0xb56d2c, roughness: 0.78 });
  private readonly orangeMat = new THREE.MeshStandardMaterial({
    color: 0xff6b1a,
    emissive: 0xff4500,
    emissiveIntensity: 1.1,
    roughness: 0.35,
  });
  private readonly goldMat = new THREE.MeshStandardMaterial({
    color: 0xffd500,
    emissive: 0xffa800,
    emissiveIntensity: 1.2,
    roughness: 0.2,
    metalness: 0.85,
  });

  spawnCrateSmash(x: number, y: number, z: number): void {
    const count = 18;
    for (let i = 0; i < count; i += 1) {
      const isSpark = i >= 12;
      const mat = isSpark ? this.orangeMat : this.woodMat;
      const mesh = new THREE.Mesh(isSpark ? this.sparkGeo : this.crateGeo, mat);
      mesh.position.set(
        x + (Math.random() - 0.5) * 1.4,
        y + 0.5 + Math.random() * 1.1,
        z + (Math.random() - 0.5) * 0.5,
      );
      const scale = isSpark ? 0.8 + Math.random() * 0.7 : 0.7 + Math.random() * 0.9;
      mesh.scale.setScalar(scale);

      const vel = new THREE.Vector3(
        (Math.random() - 0.5) * 14,
        3.5 + Math.random() * 8.5,
        -6 - Math.random() * 12,
      );
      const rotVel = new THREE.Vector3(
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 14,
        (Math.random() - 0.5) * 14,
      );
      this.group.add(mesh);
      this.particles.push({ mesh, vel, rotVel, life: 0.85, maxLife: 0.85, gravity: 22 });
    }
  }

  spawnCoinBurst(x: number, y: number, z: number): void {
    for (let i = 0; i < 8; i += 1) {
      const mesh = new THREE.Mesh(this.sparkGeo, this.goldMat);
      mesh.position.set(x, y, z);
      const angle = (i / 8) * Math.PI * 2;
      const vel = new THREE.Vector3(Math.cos(angle) * 3.5, 2.2 + Math.random() * 2.5, Math.sin(angle) * 2.5);
      const rotVel = new THREE.Vector3(6, 8, 5);
      this.group.add(mesh);
      this.particles.push({ mesh, vel, rotVel, life: 0.36, maxLife: 0.36, gravity: 8 });
    }
  }

  update(dt: number, worldScrollSpeed: number): void {
    for (let i = this.particles.length - 1; i >= 0; i -= 1) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.group.remove(p.mesh);
        this.particles.splice(i, 1);
        continue;
      }
      p.vel.y -= p.gravity * dt;
      p.mesh.position.x += p.vel.x * dt;
      p.mesh.position.y += p.vel.y * dt;
      p.mesh.position.z += (p.vel.z + worldScrollSpeed * 0.45) * dt;
      p.mesh.rotation.x += p.rotVel.x * dt;
      p.mesh.rotation.y += p.rotVel.y * dt;
      p.mesh.rotation.z += p.rotVel.z * dt;

      const s = Math.max(0.01, p.life / p.maxLife);
      p.mesh.scale.setScalar(s);
    }
  }

  clear(): void {
    for (const p of this.particles) {
      this.group.remove(p.mesh);
    }
    this.particles.length = 0;
  }
}
