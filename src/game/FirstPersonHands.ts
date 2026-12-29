import * as THREE from 'three';
import { PunchSide } from '../types';
import { AssetManager } from './AssetManager';

interface HandAnim {
  basePos: THREE.Vector3;
  baseRot: THREE.Euler;
  punchTimer: number;
  punchDuration: number;
  mesh: THREE.Group;
}

/**
 * First-person sculpted boxing/parkour gloves attached to the player camera.
 */
export class FirstPersonHands {
  readonly root = new THREE.Group();
  private readonly left: HandAnim;
  private readonly right: HandAnim;
  private readonly shockRing: THREE.Mesh;
  private shockTimer = 0;

  constructor(assets: AssetManager) {
    const leftMesh = assets.cloneModel('fp_glove');
    const rightMesh = assets.cloneModel('fp_glove');
    rightMesh.scale.x = -1; // Mirror cleanly for right hand

    // Disable shadows on FP viewmodel to prevent ugly self-shadowing on camera
    for (const grp of [leftMesh, rightMesh]) {
      grp.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = false;
        }
      });
    }

    this.left = {
      basePos: new THREE.Vector3(-0.62, -0.58, -0.92),
      // Yaw = PI puts forearm cuff back toward camera and knuckles facing -Z down the tracks!
      baseRot: new THREE.Euler(-0.18, Math.PI - 0.24, 0.14),
      punchTimer: 0,
      punchDuration: 0.28,
      mesh: leftMesh,
    };
    this.right = {
      basePos: new THREE.Vector3(0.62, -0.58, -0.92),
      baseRot: new THREE.Euler(-0.18, Math.PI + 0.24, -0.14),
      punchTimer: 0,
      punchDuration: 0.28,
      mesh: rightMesh,
    };

    leftMesh.position.copy(this.left.basePos);
    leftMesh.rotation.copy(this.left.baseRot);
    leftMesh.scale.set(1.08, 1.08, 1.08);
    rightMesh.position.copy(this.right.basePos);
    rightMesh.rotation.copy(this.right.baseRot);
    rightMesh.scale.set(-1.08, 1.08, 1.08);

    this.root.add(leftMesh, rightMesh);

    // Punch shockwave ring flash in front of fist
    const ringGeo = new THREE.RingGeometry(0.14, 0.30, 24);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffd000,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    this.shockRing = new THREE.Mesh(ringGeo, ringMat);
    this.shockRing.position.set(0, -0.05, -1.75);
    this.root.add(this.shockRing);
  }

  setVisible(visible: boolean): void {
    this.root.visible = visible;
  }

  triggerPunch(side: PunchSide): void {
    const hand = side === 'left' ? this.left : this.right;
    hand.punchTimer = hand.punchDuration;
    this.shockRing.position.set(side === 'left' ? -0.16 : 0.16, -0.06, -1.75);
    this.shockTimer = 0.20;
  }

  update(dt: number, runPhase: number, isDucking: boolean, isAirborne: boolean, activeRun: boolean): void {
    const bobAmp = activeRun && !isAirborne ? 1 : 0.25;
    const duckDrop = isDucking ? -0.10 : 0;

    this.updateHand(this.left, dt, runPhase, bobAmp, duckDrop, 1);
    this.updateHand(this.right, dt, runPhase + Math.PI, bobAmp, duckDrop, -1);

    if (this.shockTimer > 0) {
      this.shockTimer = Math.max(0, this.shockTimer - dt);
      const t = 1 - this.shockTimer / 0.20;
      const mat = this.shockRing.material as THREE.MeshBasicMaterial;
      mat.opacity = (1 - t) * 0.85;
      const s = 0.7 + t * 2.1;
      this.shockRing.scale.set(s, s, s);
    } else {
      (this.shockRing.material as THREE.MeshBasicMaterial).opacity = 0;
    }
  }

  private updateHand(
    hand: HandAnim,
    dt: number,
    phase: number,
    bobAmp: number,
    duckDrop: number,
    sign: number,
  ): void {
    const bobX = Math.cos(phase) * 0.025 * bobAmp;
    const bobY = Math.sin(phase * 2) * 0.030 * bobAmp + duckDrop;
    const bobZ = Math.sin(phase) * 0.050 * bobAmp;

    if (hand.punchTimer > 0) {
      hand.punchTimer = Math.max(0, hand.punchTimer - dt);
      const u = 1 - hand.punchTimer / hand.punchDuration;
      // Snappy out, eased return
      const lunge = u < 0.34 ? Math.sin((u / 0.34) * (Math.PI / 2)) : Math.cos(((u - 0.34) / 0.66) * (Math.PI / 2));
      const p = Math.max(0, lunge);

      hand.mesh.position.set(
        hand.basePos.x + sign * p * 0.42,
        hand.basePos.y + p * 0.32 + bobY * 0.3,
        hand.basePos.z - p * 0.92,
      );
      hand.mesh.rotation.set(
        hand.baseRot.x + p * 0.16,
        hand.baseRot.y + sign * p * 0.22,
        hand.baseRot.z + sign * p * 0.18,
      );
      const pop = 1.08 * (1 + p * 0.16);
      hand.mesh.scale.set(sign > 0 ? pop : -pop, pop, pop);
    } else {
      hand.mesh.position.set(hand.basePos.x + bobX, hand.basePos.y + bobY, hand.basePos.z + bobZ);
      hand.mesh.rotation.copy(hand.baseRot);
      hand.mesh.scale.set(sign > 0 ? 1.08 : -1.08, 1.08, 1.08);
    }
  }
}
