import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { AssetManager } from './AssetManager';
import { FirstPersonHands } from './FirstPersonHands';
import { ParticleSystem } from './ParticleSystem';
import { CHUNK_LENGTH, getZoneForDistance } from './trackPatterns';
import { CoinData, LANE_X, ObstacleData, PunchSide, ZoneType } from '../types';

interface ChunkInstance {
  group: THREE.Group;
  yardGroup: THREE.Group;
  tunnelGroup: THREE.Group;
  viaductGroup: THREE.Group;
  z: number;
  zone: ZoneType;
}

export class SceneManager {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  readonly hands: FirstPersonHands;
  readonly particles = new ParticleSystem();

  private readonly assets: AssetManager;
  private readonly chunks: ChunkInstance[] = [];
  private readonly obstacleMeshes = new Map<number, THREE.Object3D>();
  private readonly coinMeshes = new Map<number, THREE.Object3D>();
  private readonly obstacleRoot = new THREE.Group();
  private readonly coinRoot = new THREE.Group();

  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly skyMat: THREE.ShaderMaterial;

  private shakeTrauma = 0;
  private currCamX = 0;
  private currCamY = 1.68;
  private currRoll = 0;
  private currFov = 72;
  private sunBlend = 1; // 1 = daylight, 0.35 = tunnel

  private static readonly CHUNK_COUNT = 10;

  constructor(container: HTMLElement, assets: AssetManager) {
    this.assets = assets;

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.98;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    // PMREM environment for metallic rails, windshields & gold tokens
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environment = envTex;
    pmrem.dispose();

    // Daylight sky dome gradient
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        uTop: { value: new THREE.Color(0x2894f2) },
        uMid: { value: new THREE.Color(0x7cc8ff) },
        uBottom: { value: new THREE.Color(0xdcf3ff) },
      },
      vertexShader: `
        varying vec3 vWorldPos;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform vec3 uTop;
        uniform vec3 uMid;
        uniform vec3 uBottom;
        varying vec3 vWorldPos;
        void main() {
          float h = normalize(vWorldPos).y;
          vec3 col = mix(uBottom, uMid, smoothstep(-0.08, 0.25, h));
          col = mix(col, uTop, smoothstep(0.22, 0.78, h));
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const skyDome = new THREE.Mesh(new THREE.SphereGeometry(280, 24, 16), this.skyMat);
    this.scene.add(skyDome);

    this.scene.fog = new THREE.Fog(0xc4e9ff, 95, 250);

    // Camera attached with sculpted first-person gloves
    this.camera = new THREE.PerspectiveCamera(
      72,
      (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight),
      0.1,
      360,
    );
    this.camera.position.set(0, 1.68, 0);
    this.hands = new FirstPersonHands(assets);
    this.camera.add(this.hands.root);
    this.scene.add(this.camera);

    // Lighting — crisp bright daylight Subway Surfers vibe
    this.hemiLight = new THREE.HemisphereLight(0x9ee0ff, 0x8d7258, 0.95);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(0xfff4d6, 2.5);
    this.sunLight.position.set(22, 42, 18);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(2048, 2048);
    this.sunLight.shadow.camera.near = 5;
    this.sunLight.shadow.camera.far = 160;
    this.sunLight.shadow.camera.left = -22;
    this.sunLight.shadow.camera.right = 22;
    this.sunLight.shadow.camera.top = 70;
    this.sunLight.shadow.camera.bottom = -16;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.03;
    this.sunLight.target.position.set(0, 0, -28);
    this.scene.add(this.sunLight, this.sunLight.target);

    // Warm subtle rim light from ahead for crisp object separation
    const aheadFill = new THREE.DirectionalLight(0xd9f2ff, 0.65);
    aheadFill.position.set(-10, 12, -50);
    this.scene.add(aheadFill);

    this.scene.add(this.obstacleRoot, this.coinRoot, this.particles.group);

    this.initChunks();

    window.addEventListener('resize', this.handleResize);
  }

  private initChunks(): void {
    const ballastMat = this.assets.getTrackBallastMaterial();
    const railMat = this.assets.getRailSteelMaterial();
    const concreteMat = this.assets.getTunnelConcreteMaterial();

    const bedGeo = new THREE.BoxGeometry(12.2, 0.25, CHUNK_LENGTH + 0.08);
    const laneBedGeo = new THREE.BoxGeometry(3.2, 0.04, CHUNK_LENGTH + 0.08);
    const railGeo = new THREE.BoxGeometry(0.11, 0.14, CHUNK_LENGTH + 0.08);
    const curbGeo = new THREE.BoxGeometry(1.15, 0.72, CHUNK_LENGTH + 0.08);
    const parapetGeo = new THREE.BoxGeometry(0.7, 1.35, CHUNK_LENGTH + 0.08);
    const groundGeo = new THREE.PlaneGeometry(80, CHUNK_LENGTH + 0.1);
    const groundMat = new THREE.MeshStandardMaterial({ color: 0x739c58, roughness: 0.95 });

    for (let i = 0; i < SceneManager.CHUNK_COUNT; i += 1) {
      const group = new THREE.Group();
      const z = 15 - i * CHUNK_LENGTH;
      group.position.z = z;

      // Ground strip under railbed (hidden in tunnel)
      const bed = new THREE.Mesh(bedGeo, concreteMat);
      bed.position.set(0, -0.15, 0);
      bed.receiveShadow = true;
      group.add(bed);

      // 3 distinct rail tracks with textured ballast & steel rails
      for (const laneX of [-3.1, 0, 3.1]) {
        const laneBed = new THREE.Mesh(laneBedGeo, ballastMat);
        laneBed.position.set(laneX, -0.01, 0);
        laneBed.receiveShadow = true;
        group.add(laneBed);

        for (const railOff of [-0.72, 0.72]) {
          const rail = new THREE.Mesh(railGeo, railMat);
          rail.position.set(laneX + railOff, 0.06, 0);
          rail.receiveShadow = true;
          group.add(rail);
        }
      }

      // Low safety curbs flanking outer rails
      for (const side of [-1, 1]) {
        const curb = new THREE.Mesh(curbGeo, concreteMat);
        curb.position.set(side * 6.1, 0.25, 0);
        curb.receiveShadow = true;
        group.add(curb);
      }

      // Zone 1: Open sunlit city yard
      const yardGroup = new THREE.Group();
      const yardGround = new THREE.Mesh(groundGeo, groundMat);
      yardGround.rotation.x = -Math.PI / 2;
      yardGround.position.set(0, -0.26, 0);
      yardGroup.add(yardGround);

      for (const side of [-1, 1]) {
        // 2 buildings per flank per 30m chunk
        for (let b = 0; b < 2; b += 1) {
          const key = (i + b + (side > 0 ? 1 : 0)) % 2 === 0 ? 'city_building_a' : 'city_building_b';
          const bld = this.assets.cloneModel(key, i + b * 2 + (side > 0 ? 1 : 0));
          bld.position.set(side * (12.8 + (b % 2) * 0.6), -0.2, -7.5 + b * 15);
          bld.rotation.y = side < 0 ? Math.PI / 2 : -Math.PI / 2;
          yardGroup.add(bld);
        }
        // Catenary mast
        const pole = this.assets.cloneModel('track_pole');
        pole.position.set(side * 6.0, 0, -5);
        pole.rotation.y = side < 0 ? 0 : Math.PI;
        yardGroup.add(pole);
      }
      group.add(yardGroup);

      // Zone 2: Ribbed concrete metro tunnel
      const tunnelGroup = new THREE.Group();
      for (let t = 0; t < 3; t += 1) {
        const arch = this.assets.cloneModel('tunnel_arch');
        arch.position.set(0, 0, -10 + t * 10);
        tunnelGroup.add(arch);
      }
      tunnelGroup.visible = false;
      group.add(tunnelGroup);

      // Zone 3: Elevated urban viaduct overlooking distant skyline
      const viaductGroup = new THREE.Group();
      for (const side of [-1, 1]) {
        const parapet = new THREE.Mesh(parapetGeo, concreteMat);
        parapet.position.set(side * 6.2, 0.85, 0);
        viaductGroup.add(parapet);

        const pole = this.assets.cloneModel('track_pole');
        pole.position.set(side * 6.1, 0, 0);
        pole.rotation.y = side < 0 ? 0 : Math.PI;
        viaductGroup.add(pole);

        // Distant skyline towers (lower elevation so bright blue sky dominates)
        const tower = this.assets.cloneModel(side < 0 ? 'city_building_b' : 'city_building_a', i + (side > 0 ? 2 : 0));
        tower.position.set(side * 24, -8, -4);
        tower.scale.set(1.3, 1.15, 1.3);
        viaductGroup.add(tower);
      }
      viaductGroup.visible = false;
      group.add(viaductGroup);

      this.scene.add(group);
      this.chunks.push({
        group,
        yardGroup,
        tunnelGroup,
        viaductGroup,
        z,
        zone: 'yard',
      });
    }
  }

  private setChunkZone(chunk: ChunkInstance, zone: ZoneType): void {
    if (chunk.zone === zone) return;
    chunk.zone = zone;
    chunk.yardGroup.visible = zone === 'yard';
    chunk.tunnelGroup.visible = zone === 'tunnel';
    chunk.viaductGroup.visible = zone === 'viaduct';
  }

  resetWorld(): void {
    for (let i = 0; i < this.chunks.length; i += 1) {
      const c = this.chunks[i];
      c.z = 15 - i * CHUNK_LENGTH;
      c.group.position.z = c.z;
      this.setChunkZone(c, 'yard');
    }
    this.clearDynamicEntities();
    this.particles.clear();
    this.shakeTrauma = 0;
    this.currCamX = 0;
    this.currCamY = 1.68;
    this.currRoll = 0;
    this.currFov = 72;
  }

  clearDynamicEntities(): void {
    for (const mesh of this.obstacleMeshes.values()) {
      this.obstacleRoot.remove(mesh);
    }
    this.obstacleMeshes.clear();
    for (const mesh of this.coinMeshes.values()) {
      this.coinRoot.remove(mesh);
    }
    this.coinMeshes.clear();
  }

  updateChunks(scrollDelta: number, totalDistance: number): void {
    let minZ = Infinity;
    for (const c of this.chunks) {
      c.z += scrollDelta;
      if (c.z < minZ) minZ = c.z;
    }

    for (const c of this.chunks) {
      if (c.z > CHUNK_LENGTH * 1.15) {
        c.z = minZ - CHUNK_LENGTH;
        minZ = c.z;
        const zoneAtSpawn = getZoneForDistance(totalDistance + Math.abs(c.z));
        this.setChunkZone(c, zoneAtSpawn);
      }
      c.group.position.z = c.z;
    }

    // Smooth daylight/tunnel atmosphere blending
    const currentZone = getZoneForDistance(totalDistance + 8);
    const targetSun = currentZone === 'tunnel' ? 0.42 : 1.0;
    this.sunBlend += (targetSun - this.sunBlend) * 0.04;
    this.sunLight.intensity = 2.5 * this.sunBlend;
    this.hemiLight.intensity = 0.55 + 0.42 * this.sunBlend;

    const fog = this.scene.fog as THREE.Fog;
    if (currentZone === 'tunnel') {
      fog.color.lerp(new THREE.Color(0x283444), 0.05);
    } else if (currentZone === 'viaduct') {
      fog.color.lerp(new THREE.Color(0xbce8ff), 0.05);
    } else {
      fog.color.lerp(new THREE.Color(0xc4e9ff), 0.05);
    }
  }

  syncObstacles(obstacles: ObstacleData[]): void {
    const aliveIds = new Set<number>();

    for (const obs of obstacles) {
      if (obs.smashed) continue;
      aliveIds.add(obs.id);

      let mesh = this.obstacleMeshes.get(obs.id);
      if (!mesh) {
        if (obs.type === 'TRAIN') {
          mesh = this.assets.cloneModel('subway_train', obs.variant);
        } else if (obs.type === 'LOW_BARRIER') {
          mesh = this.assets.cloneModel('low_barrier', obs.variant);
        } else if (obs.type === 'HIGH_BARRIER') {
          mesh = this.assets.cloneModel('high_gantry', obs.variant);
        } else {
          mesh = this.assets.cloneModel('breakable_crate', obs.variant);
        }
        this.obstacleRoot.add(mesh);
        this.obstacleMeshes.set(obs.id, mesh);
      }

      mesh.position.set(LANE_X[obs.lane], 0, obs.z);
    }

    for (const [id, mesh] of this.obstacleMeshes.entries()) {
      if (!aliveIds.has(id)) {
        this.obstacleRoot.remove(mesh);
        this.obstacleMeshes.delete(id);
      }
    }
  }

  syncCoins(coins: CoinData[], elapsedSec: number): void {
    const aliveIds = new Set<number>();

    for (const coin of coins) {
      if (coin.collected) continue;
      aliveIds.add(coin.id);

      let mesh = this.coinMeshes.get(coin.id);
      if (!mesh) {
        mesh = this.assets.cloneModel('metro_coin');
        mesh.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.castShadow = false;
          }
        });
        this.coinRoot.add(mesh);
        this.coinMeshes.set(coin.id, mesh);
      }

      mesh.position.set(
        LANE_X[coin.lane],
        coin.y + Math.sin(elapsedSec * 4.5 + coin.id * 0.8) * 0.1,
        coin.z,
      );
      mesh.rotation.y = elapsedSec * 3.2 + coin.id * 0.5;
    }

    for (const [id, mesh] of this.coinMeshes.entries()) {
      if (!aliveIds.has(id)) {
        this.coinRoot.remove(mesh);
        this.coinMeshes.delete(id);
      }
    }
  }

  addShake(amount: number): void {
    this.shakeTrauma = Math.min(1, this.shakeTrauma + amount);
  }

  triggerPunch(side: PunchSide): void {
    this.hands.triggerPunch(side);
  }

  updateCamera(
    dt: number,
    targetX: number,
    feetY: number,
    isDucking: boolean,
    speed: number,
    runPhase: number,
    isPlaying: boolean,
  ): void {
    const followRate = Math.min(1, dt * 13);
    const prevX = this.currCamX;
    this.currCamX += (targetX - this.currCamX) * followRate;

    const eyeOffset = isDucking ? 0.78 : 1.68;
    const isAirborne = feetY > 0.05;
    const headBob = isPlaying && !isAirborne && !isDucking ? Math.sin(runPhase * 2) * 0.055 : 0;
    const targetY = feetY + eyeOffset + headBob;
    this.currCamY += (targetY - this.currCamY) * Math.min(1, dt * 16);

    // Subtle banking roll into lane changes
    const velX = (this.currCamX - prevX) / Math.max(0.008, dt);
    const targetRoll = Math.max(-0.1, Math.min(0.1, -velX * 0.0085));
    this.currRoll += (targetRoll - this.currRoll) * Math.min(1, dt * 10);

    // Speed FOV stretch (72° → 82°)
    const speedNorm = Math.max(0, Math.min(1, (speed - 14) / 16));
    const targetFov = 72 + speedNorm * 10;
    this.currFov += (targetFov - this.currFov) * Math.min(1, dt * 4);
    if (Math.abs(this.camera.fov - this.currFov) > 0.05) {
      this.camera.fov = this.currFov;
      this.camera.updateProjectionMatrix();
    }

    // Trauma-based camera shake
    let shakeX = 0;
    let shakeY = 0;
    if (this.shakeTrauma > 0) {
      const mag = this.shakeTrauma * this.shakeTrauma * 0.28;
      shakeX = (Math.random() * 2 - 1) * mag;
      shakeY = (Math.random() * 2 - 1) * mag;
      this.shakeTrauma = Math.max(0, this.shakeTrauma - dt * 2.4);
    }

    this.camera.position.set(this.currCamX + shakeX, this.currCamY + shakeY, 0);
    this.camera.rotation.set(
      isDucking ? -0.05 : -0.035,
      0,
      this.currRoll,
    );

    this.hands.setVisible(isPlaying);
    this.hands.update(dt, runPhase, isDucking, isAirborne, isPlaying);
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }

  getPlayerX(): number {
    return this.currCamX;
  }

  private readonly handleResize = (): void => {
    const parent = this.renderer.domElement.parentElement;
    const width = parent ? parent.clientWidth : window.innerWidth;
    const height = Math.max(1, parent ? parent.clientHeight : window.innerHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  };

  dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    this.renderer.dispose();
  }
}
