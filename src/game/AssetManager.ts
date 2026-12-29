import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

export type ModelKey =
  | 'subway_train'
  | 'low_barrier'
  | 'high_gantry'
  | 'breakable_crate'
  | 'fp_glove'
  | 'metro_coin'
  | 'tunnel_arch'
  | 'city_building_a'
  | 'city_building_b'
  | 'track_pole';

interface PbrTriplet {
  map: THREE.Texture;
  normalMap: THREE.Texture;
  roughnessMap: THREE.Texture;
}

const TRAIN_LIVERY_COLORS = [
  0x2c82dc, // Subway Azure Blue
  0xf26419, // Transit Express Orange
  0x17a589, // Metro Teal
];

const BUILDING_TINTS = [0xe88b68, 0xf2d194, 0x9ec5d8, 0xe4b8a6];

export class AssetManager {
  private readonly texLoader = new THREE.TextureLoader();
  private readonly gltfLoader = new GLTFLoader();
  private readonly textures = new Map<string, PbrTriplet>();
  private readonly models = new Map<ModelKey, THREE.Group>();
  private readonly materials = new Map<string, THREE.Material>();
  private readonly trainBodyVariants: THREE.MeshStandardMaterial[] = [];
  private readonly buildingWallVariants: THREE.MeshStandardMaterial[] = [];

  async loadAll(maxAnisotropy = 4): Promise<void> {
    const textureNames = [
      'track_ballast',
      'train_side',
      'breakable_crate',
      'crate_wood',
      'hazard_stripes',
      'tunnel_concrete',
      'city_facade',
    ];

    await Promise.all(
      textureNames.map(async (name) => {
        const repeatX = name === 'track_ballast' ? 1 : name === 'city_facade' ? 2 : name === 'tunnel_concrete' ? 2 : 1;
        const repeatY = name === 'track_ballast' ? 5 : name === 'city_facade' ? 3 : 1;
        const triplet = await this.loadTriplet(name, repeatX, repeatY, maxAnisotropy);
        this.textures.set(name, triplet);
      }),
    );

    this.buildSharedMaterials();

    const modelKeys: ModelKey[] = [
      'subway_train',
      'low_barrier',
      'high_gantry',
      'breakable_crate',
      'fp_glove',
      'metro_coin',
      'tunnel_arch',
      'city_building_a',
      'city_building_b',
      'track_pole',
    ];

    await Promise.all(
      modelKeys.map(async (key) => {
        const gltf = await this.gltfLoader.loadAsync(`./assets/models/${key}.glb`);
        const root = gltf.scene;
        this.bindMaterials(root);
        this.models.set(key, root);
      }),
    );
  }

  private async loadTriplet(
    name: string,
    repeatX: number,
    repeatY: number,
    anisotropy: number,
  ): Promise<PbrTriplet> {
    const base = `./assets/textures/${name}`;
    const [map, normalMap, roughnessMap] = await Promise.all([
      this.texLoader.loadAsync(`${base}_albedo.webp`),
      this.texLoader.loadAsync(`${base}_normal.webp`),
      this.texLoader.loadAsync(`${base}_roughness.webp`),
    ]);

    map.colorSpace = THREE.SRGBColorSpace;
    normalMap.colorSpace = THREE.NoColorSpace;
    roughnessMap.colorSpace = THREE.NoColorSpace;

    for (const tex of [map, normalMap, roughnessMap]) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.repeat.set(repeatX, repeatY);
      tex.anisotropy = anisotropy;
      tex.needsUpdate = true;
    }

    return { map, normalMap, roughnessMap };
  }

  private buildSharedMaterials(): void {
    const trainTex = this.textures.get('train_side')!;
    const crateTex = this.textures.get('breakable_crate')!;
    const woodTex = this.textures.get('crate_wood')!;
    const hazardTex = this.textures.get('hazard_stripes')!;
    const concreteTex = this.textures.get('tunnel_concrete')!;
    const facadeTex = this.textures.get('city_facade')!;

    for (const tint of TRAIN_LIVERY_COLORS) {
      this.trainBodyVariants.push(
        new THREE.MeshStandardMaterial({
          color: tint,
          map: trainTex.map,
          normalMap: trainTex.normalMap,
          normalScale: new THREE.Vector2(0.55, 0.55),
          roughnessMap: trainTex.roughnessMap,
          roughness: 0.42,
          metalness: 0.38,
        }),
      );
    }

    for (const tint of BUILDING_TINTS) {
      this.buildingWallVariants.push(
        new THREE.MeshStandardMaterial({
          color: tint,
          map: facadeTex.map,
          normalMap: facadeTex.normalMap,
          normalScale: new THREE.Vector2(0.75, 0.75),
          roughnessMap: facadeTex.roughnessMap,
          roughness: 0.78,
          metalness: 0.04,
        }),
      );
    }

    this.materials.set('Mat_TrainBody', this.trainBodyVariants[0]);
    this.materials.set(
      'Mat_TrainAccent',
      new THREE.MeshStandardMaterial({ color: 0xffc800, roughness: 0.3, metalness: 0.25 }),
    );
    this.materials.set(
      'Mat_RoofMetal',
      new THREE.MeshStandardMaterial({ color: 0xc2cbd4, roughness: 0.44, metalness: 0.55 }),
    );
    this.materials.set(
      'Mat_DarkMetal',
      new THREE.MeshStandardMaterial({ color: 0x263040, roughness: 0.46, metalness: 0.72 }),
    );
    this.materials.set(
      'Mat_TrainGlass',
      new THREE.MeshStandardMaterial({
        color: 0x15314d,
        roughness: 0.08,
        metalness: 0.35,
      }),
    );
    this.materials.set(
      'Mat_TrainLight',
      new THREE.MeshStandardMaterial({
        color: 0xfff8dc,
        emissive: 0xffe89e,
        emissiveIntensity: 2.2,
        roughness: 0.15,
      }),
    );
    this.materials.set(
      'Mat_TrainTailLight',
      new THREE.MeshStandardMaterial({
        color: 0xff3b30,
        emissive: 0xff2216,
        emissiveIntensity: 1.8,
        roughness: 0.2,
      }),
    );
    this.materials.set(
      'Mat_Hazard',
      new THREE.MeshStandardMaterial({
        map: hazardTex.map,
        normalMap: hazardTex.normalMap,
        normalScale: new THREE.Vector2(0.45, 0.45),
        roughnessMap: hazardTex.roughnessMap,
        roughness: 0.48,
        metalness: 0.14,
      }),
    );
    this.materials.set(
      'Mat_Beacon',
      new THREE.MeshStandardMaterial({
        color: 0xff9f1a,
        emissive: 0xff7b00,
        emissiveIntensity: 2.1,
        roughness: 0.2,
      }),
    );
    this.materials.set(
      'Mat_SignalLight',
      new THREE.MeshStandardMaterial({
        color: 0xff3b2f,
        emissive: 0xff2214,
        emissiveIntensity: 2.4,
        roughness: 0.2,
      }),
    );
    this.materials.set(
      'Mat_CrateTarget',
      new THREE.MeshStandardMaterial({
        map: crateTex.map,
        normalMap: crateTex.normalMap,
        normalScale: new THREE.Vector2(0.9, 0.9),
        roughnessMap: crateTex.roughnessMap,
        roughness: 0.65,
        metalness: 0.08,
      }),
    );
    this.materials.set(
      'Mat_CrateWood',
      new THREE.MeshStandardMaterial({
        map: woodTex.map,
        normalMap: woodTex.normalMap,
        normalScale: new THREE.Vector2(0.75, 0.75),
        roughnessMap: woodTex.roughnessMap,
        roughness: 0.78,
        metalness: 0.04,
      }),
    );
    this.materials.set(
      'Mat_CrateAccent',
      new THREE.MeshStandardMaterial({
        color: 0xff6b1a,
        emissive: 0xff4500,
        emissiveIntensity: 0.9,
        roughness: 0.35,
      }),
    );
    this.materials.set(
      'Mat_GloveMain',
      new THREE.MeshStandardMaterial({ color: 0xf0382e, roughness: 0.36, metalness: 0.1 }),
    );
    this.materials.set(
      'Mat_GloveAccent',
      new THREE.MeshStandardMaterial({ color: 0xffcc00, roughness: 0.32, metalness: 0.18 }),
    );
    this.materials.set(
      'Mat_Sleeve',
      new THREE.MeshStandardMaterial({ color: 0x162947, roughness: 0.72, metalness: 0.06 }),
    );
    this.materials.set(
      'Mat_Gold',
      new THREE.MeshStandardMaterial({
        color: 0xffc800,
        emissive: 0xb87800,
        emissiveIntensity: 0.28,
        roughness: 0.18,
        metalness: 0.9,
      }),
    );
    this.materials.set(
      'Mat_GoldInner',
      new THREE.MeshStandardMaterial({
        color: 0xffe86b,
        emissive: 0xc28a00,
        emissiveIntensity: 0.22,
        roughness: 0.14,
        metalness: 0.94,
      }),
    );
    this.materials.set(
      'Mat_Concrete',
      new THREE.MeshStandardMaterial({
        map: concreteTex.map,
        normalMap: concreteTex.normalMap,
        normalScale: new THREE.Vector2(0.8, 0.8),
        roughnessMap: concreteTex.roughnessMap,
        roughness: 0.86,
        metalness: 0.04,
      }),
    );
    this.materials.set(
      'Mat_TunnelLight',
      new THREE.MeshStandardMaterial({
        color: 0xfff8e0,
        emissive: 0xfff0b8,
        emissiveIntensity: 2.2,
        roughness: 0.2,
      }),
    );
    this.materials.set('Mat_BuildingWall', this.buildingWallVariants[0]);
    this.materials.set(
      'Mat_BuildingTrim',
      new THREE.MeshStandardMaterial({ color: 0x8f8578, roughness: 0.80, metalness: 0.05 }),
    );
  }

  private bindMaterials(root: THREE.Object3D): void {
    root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      obj.castShadow = true;
      obj.receiveShadow = true;
      const mat = obj.material as THREE.Material | undefined;
      if (mat && mat.name) {
        const shared = this.materials.get(mat.name);
        if (shared) {
          obj.material = shared;
        }
      }
    });
  }

  getTrackBallastMaterial(): THREE.MeshStandardMaterial {
    const tex = this.textures.get('track_ballast')!;
    return new THREE.MeshStandardMaterial({
      map: tex.map,
      normalMap: tex.normalMap,
      normalScale: new THREE.Vector2(1.0, 1.0),
      roughnessMap: tex.roughnessMap,
      roughness: 0.88,
      metalness: 0.02,
    });
  }

  getRailSteelMaterial(): THREE.MeshStandardMaterial {
    return new THREE.MeshStandardMaterial({
      color: 0x9aa6b4,
      roughness: 0.28,
      metalness: 0.88,
    });
  }

  getTunnelConcreteMaterial(): THREE.MeshStandardMaterial {
    return this.materials.get('Mat_Concrete') as THREE.MeshStandardMaterial;
  }

  cloneModel(key: ModelKey, variant = 0): THREE.Group {
    const base = this.models.get(key);
    if (!base) {
      throw new Error(`[AssetManager] Model not loaded: ${key}`);
    }
    const clone = base.clone(true);

    if (key === 'subway_train') {
      const mat = this.trainBodyVariants[variant % this.trainBodyVariants.length];
      clone.traverse((obj) => {
        if (obj instanceof THREE.Mesh && (obj.material as THREE.Material).name === 'Mat_TrainBody' || obj instanceof THREE.Mesh && this.trainBodyVariants.includes(obj.material as THREE.MeshStandardMaterial)) {
          obj.material = mat;
        }
      });
    } else if (key === 'city_building_a' || key === 'city_building_b') {
      const mat = this.buildingWallVariants[variant % this.buildingWallVariants.length];
      clone.traverse((obj) => {
        if (obj instanceof THREE.Mesh && this.buildingWallVariants.includes(obj.material as THREE.MeshStandardMaterial)) {
          obj.material = mat;
        }
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = true;
        }
      });
    } else if (key === 'tunnel_arch') {
      clone.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false;
          obj.receiveShadow = true;
        }
      });
    }

    return clone;
  }
}
