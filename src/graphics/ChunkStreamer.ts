import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import type { RapierWorld } from '../physics/RapierWorld';
import type { DistrictMeta } from '../physics/SpatialRoadTracker';
import type { LightPreset } from '../types';
import { createWaterShaderMaterial, type WaterShaderHandle } from './WaterShader';
import { getHkSignalPhase, hashChunkId } from '../vehicles/trafficAI';
import {
  createWorldSurfaceUniforms,
  upgradeBuildingMaterial,
  upgradeConcreteMaterial,
  upgradeRoadMaterial,
  type WorldSurfaceUniforms,
} from './RoadShaderUpgrade';

const ORIGIN_LAT = 22.315;
const ORIGIN_LON = 114.165;
const METERS_PER_LON = 102983.5;
const METERS_PER_LAT = 110735.0;

export type StreamQuality = 'low' | 'med' | 'high';

const QUALITY_RADII: Record<StreamQuality, { load: number; unload: number }> = {
  high: { load: 460, unload: 760 },
  med: { load: 360, unload: 620 },
  low: { load: 280, unload: 480 },
};

interface SignalMats {
  red: THREE.MeshStandardMaterial[];
  amber: THREE.MeshStandardMaterial[];
  green: THREE.MeshStandardMaterial[];
  phaseOffset: number;
}

interface LoadedChunk {
  id: string;
  group: THREE.Group;
  signals: SignalMats;
  streetlampGlowMats: THREE.MeshStandardMaterial[];
  beaconMats: THREE.MeshStandardMaterial[];
  tunnelLightMats: THREE.MeshStandardMaterial[];
  signMats: THREE.MeshStandardMaterial[];
  buildingMats: THREE.MeshStandardMaterial[];
  expresswayMats: THREE.MeshStandardMaterial[];
  disposed: boolean;
}

const TEX_SLOTS = [
  'map',
  'normalMap',
  'roughnessMap',
  'metalnessMap',
  'emissiveMap',
  'aoMap',
  'alphaMap',
  'bumpMap',
  'envMap',
] as const;

function disposeObject3D(obj: THREE.Object3D): void {
  const disposedTex = new Set<THREE.Texture>();
  const disposedMat = new Set<THREE.Material>();
  obj.traverse((child) => {
    const mesh = child as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!m || disposedMat.has(m)) continue;
      disposedMat.add(m);
      const rec = m as unknown as Record<string, unknown>;
      for (const slot of TEX_SLOTS) {
        const tex = rec[slot];
        if (tex && tex instanceof THREE.Texture && !disposedTex.has(tex)) {
          disposedTex.add(tex);
          tex.dispose();
        }
      }
      m.dispose();
    }
  });
}

const MEI_FOO_HERO_ID = 'mei_foo_interchange_hero';
// Exact Three.js XZ bounds matching blender/lib/mei_foo_hero.py HERO_BBOX = (-3850, -2220, 2250, 3260)
const MEI_FOO_HERO_BOX = { id: MEI_FOO_HERO_ID, x: -3035, z: -2755, rx: 815, rz: 505 };

export class ChunkStreamer {
  private loader: GLTFLoader;
  private loaded = new Map<string, LoadedChunk>();
  private loading = new Set<string>();
  private loadingPromises = new Map<string, Promise<void>>();
  private chunkCenters: { id: string; x: number; z: number; rx: number; rz: number }[] = [];
  private heroLoaded: {
    group: THREE.Group;
    streetlampGlowMats: THREE.MeshStandardMaterial[];
    expresswayMats: THREE.MeshStandardMaterial[];
  } | null = null;
  private heroLoadingPromise: Promise<void> | null = null;
  private checkTimer = 10;
  private lightPreset: LightPreset = 'day';
  private quality: StreamQuality = 'high';
  private loadRadius = QUALITY_RADII.high.load;
  private unloadRadius = QUALITY_RADII.high.unload;
  private maxAnisotropy = 4;

  private globalBuildingMats: THREE.MeshStandardMaterial[] = [];
  private globalBeaconMats: THREE.MeshStandardMaterial[] = [];
  private waterHandle: WaterShaderHandle | null = null;
  private waterMesh: THREE.Mesh | null = null;
  private tunnelCorridors: [THREE.Vector2, THREE.Vector2, THREE.Vector2, THREE.Vector2, THREE.Vector2 | undefined] | null = null;
  private readonly surfaceUniforms: WorldSurfaceUniforms = createWorldSurfaceUniforms();

  constructor(
    private scene: THREE.Scene,
    private rapierWorld: RapierWorld,
    districts: Record<string, DistrictMeta>,
  ) {
    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    this.loader = new GLTFLoader();
    this.loader.setDRACOLoader(draco);

    for (const d of Object.values(districts)) {
      const cLat = (d.south + d.north) * 0.5;
      const cLon = (d.west + d.east) * 0.5;
      const x = (cLon - ORIGIN_LON) * METERS_PER_LON;
      const z = -(cLat - ORIGIN_LAT) * METERS_PER_LAT;
      const rx = (d.east - d.west) * METERS_PER_LON * 0.5;
      const rz = (d.north - d.south) * METERS_PER_LAT * 0.5;
      this.chunkCenters.push({ id: d.id, x, z, rx, rz });
    }
  }

  public get activeChunkCount(): number {
    return this.loaded.size;
  }

  public getLoadedChunkIds(): string[] {
    return Array.from(this.loaded.keys()).sort();
  }

  public setMaxAnisotropy(anisotropy: number): void {
    this.maxAnisotropy = Math.max(1, Math.min(16, Math.floor(anisotropy)));
  }

  public setQuality(q: StreamQuality): void {
    this.quality = q;
    this.loadRadius = QUALITY_RADII[q].load;
    this.unloadRadius = QUALITY_RADII[q].unload;
    this.checkTimer = 10; // Force immediate stream/unload check on next frame
    for (const rec of this.loaded.values()) {
      rec.group.traverse((o) => {
        if (!(o as THREE.Mesh).isMesh) return;
        // Selective Shadow Mapping: overhead HK highway gantries cast crisp shadows across asphalt on High quality
        o.castShadow = q === 'high' && o.name.includes('Gantry');
      });
    }
  }

  /** Feeds the real-time mirrored Planar Reflection RT & projection matrix into all active road shaders. */
  public setPlanarReflection(
    tex: THREE.Texture,
    matrix: THREE.Matrix4,
    strength: number,
    planeY: number,
  ): void {
    this.surfaceUniforms.uPlanarReflTex.value = tex;
    this.surfaceUniforms.uPlanarReflMatrix.value.copy(matrix);
    this.surfaceUniforms.uPlanarReflStrength.value = strength;
    this.surfaceUniforms.uPlanarReflPlaneY.value = planeY;
  }

  public setNightMode(night: boolean): void {
    this.setLightingPreset(night ? 'night' : 'day');
  }

  public setLightingPreset(preset: LightPreset): void {
    this.lightPreset = preset;
    this.surfaceUniforms.uNightFactor.value = preset === 'night' ? 1.0 : 0.0;
    this.surfaceUniforms.uSunsetFactor.value = preset === 'sunset' ? 1.0 : 0.0;
    this.waterHandle?.applyPreset(preset);

    for (const m of this.globalBuildingMats) {
      this.applyBuildingEmissive(m, preset);
    }
    for (const rec of this.loaded.values()) {
      this.applyChunkPreset(rec, preset);
    }
    if (this.heroLoaded) {
      const lampEmit = preset === 'night' ? 5.2 : preset === 'sunset' ? 1.6 : 0.0;
      for (const m of this.heroLoaded.streetlampGlowMats) {
        m.emissive.setHex(0xffc97a);
        m.emissiveIntensity = lampEmit;
      }
      for (const m of this.heroLoaded.expresswayMats) {
        if (preset === 'day') {
          m.roughness = 0.90;
          m.envMapIntensity = 0.24;
        } else if (preset === 'sunset') {
          m.roughness = 0.68;
          m.envMapIntensity = 0.58;
        } else {
          m.roughness = 0.64;
          m.envMapIntensity = 0.68;
        }
      }
    }
  }

  private applyBuildingEmissive(mat: THREE.MeshStandardMaterial, preset: LightPreset): void {
    const lowName = (mat.name || '').toLowerCase();
    const isGlass = lowName.includes('glass') || lowName.includes('curtain') || lowName.includes('icc');
    // Window-only emissiveMap scaling with warm HK residential/office HDR glow at Sunset & Night!
    if (mat.emissiveMap) {
      if (preset === 'night') {
        mat.emissive.setHex(isGlass ? 0xdbeeff : 0xffd699);
        mat.emissiveIntensity = isGlass ? 1.08 : 0.88;
      } else if (preset === 'sunset') {
        mat.emissive.setHex(0xffc98a);
        mat.emissiveIntensity = isGlass ? 0.30 : 0.22;
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0.0;
      }
    } else {
      if (preset === 'night') {
        mat.emissive.setHex(0x191510);
        mat.emissiveIntensity = 0.12;
      } else {
        mat.emissive.setHex(0x000000);
        mat.emissiveIntensity = 0.0;
      }
    }
  }

  private applyChunkPreset(rec: LoadedChunk, preset: LightPreset): void {
    for (const m of rec.buildingMats) {
      this.applyBuildingEmissive(m, preset);
    }

    // Streetlamps_Glow_*: 0.0 Day, 1.6 Golden, 5.2 Night (B053/B117/B131/B188)
    const lampEmit = preset === 'night' ? 5.2 : preset === 'sunset' ? 1.6 : 0.0;
    for (const m of rec.streetlampGlowMats) {
      m.emissive.setHex(0xffc97a);
      m.emissiveIntensity = lampEmit;
    }

    // Tunnel_Lights: HDR emissive > 1.5 for crisp ceiling strip bloom (B088)
    const tunnelEmit = preset === 'night' ? 2.4 : preset === 'sunset' ? 1.9 : 1.6;
    for (const m of rec.tunnelLightMats) {
      m.emissive.setHex(0xfff0d0);
      m.emissiveIntensity = tunnelEmit;
    }

    // HK_Signs_*: subtle night retroreflectivity (B087)
    const signEmit = preset === 'night' ? 0.26 : preset === 'sunset' ? 0.08 : 0.0;
    for (const m of rec.signMats) {
      if (signEmit > 0 && m.map) {
        if (!m.emissiveMap) m.emissiveMap = m.map;
        m.emissive.setHex(0xffffff);
        m.emissiveIntensity = signEmit;
      } else {
        m.emissiveIntensity = 0.0;
      }
    }

    // Gentle Golden/Night grazing sheen on expressway asphalt (B088)
    for (const m of rec.expresswayMats) {
      if (preset === 'day') {
        m.roughness = 0.90;
        m.envMapIntensity = 0.24;
      } else if (preset === 'sunset') {
        m.roughness = 0.68;
        m.envMapIntensity = 0.58;
      } else {
        m.roughness = 0.64;
        m.envMapIntensity = 0.68;
      }
    }
  }

  public setTunnelCorridors(
    whcA: THREE.Vector2,
    whcB: THREE.Vector2,
    chtA: THREE.Vector2,
    chtB: THREE.Vector2,
    whcC?: THREE.Vector2,
  ): void {
    this.tunnelCorridors = [whcA.clone(), whcB.clone(), chtA.clone(), chtB.clone(), whcC?.clone()];
    this.waterHandle?.setTunnelCorridors(whcA, whcB, chtA, chtB, whcC);
  }

  /** Updates animated Victoria Harbour water, world wet/micro-asphalt uniforms, 4-phase HK traffic signals & bridge aviation beacons. */
  public updateVisuals(
    simTime: number,
    cameraPos: THREE.Vector3,
    sunDir: THREE.Vector3,
    fogColor: THREE.Color,
    fogDensity: number,
    inTunnel = false,
    wetness = 0.06,
    rainIntensity = 0.0,
  ): void {
    this.surfaceUniforms.uTime.value = simTime;
    this.surfaceUniforms.uWetness.value = wetness;
    this.surfaceUniforms.uRainIntensity.value = rainIntensity;

    // 1. Water shader uniforms (B039 / B083)
    if (this.waterHandle && this.waterMesh) {
      this.waterHandle.update(simTime, cameraPos, sunDir, fogColor, fogDensity, inTunnel, rainIntensity);
    }

    // 2. B035/B168: Single-active-phase HK traffic signals (Green -> Amber -> Red -> Red+Amber -> Green)
    // Inactive lenses MUST be dark unlit glass (0x16181a, emissive 0.0) so all 3 never glow simultaneously!
    const sigScale = 3.8;
    for (const rec of this.loaded.values()) {
      const s = rec.signals;
      if (s.red.length === 0 && s.amber.length === 0 && s.green.length === 0) continue;
      const phase = getHkSignalPhase(rec.id, simTime);
      const isGreen = phase === 'green';
      const isAmber = phase === 'amber' || phase === 'red_amber';
      const isRed = phase === 'red' || phase === 'red_amber';

      for (const m of s.green) {
        if (isGreen) {
          m.color.setHex(0x14ff5a);
          m.emissive.setHex(0x14ff5a);
          m.emissiveIntensity = sigScale;
        } else {
          m.color.setHex(0x16181a);
          m.emissive.setHex(0x000000);
          m.emissiveIntensity = 0.0;
        }
      }
      for (const m of s.amber) {
        if (isAmber) {
          m.color.setHex(0xffb414);
          m.emissive.setHex(0xffb414);
          m.emissiveIntensity = sigScale;
        } else {
          m.color.setHex(0x16181a);
          m.emissive.setHex(0x000000);
          m.emissiveIntensity = 0.0;
        }
      }
      for (const m of s.red) {
        if (isRed) {
          m.color.setHex(0xff1e1e);
          m.emissive.setHex(0xff1e1e);
          m.emissiveIntensity = sigScale;
        } else {
          m.color.setHex(0x16181a);
          m.emissive.setHex(0x000000);
          m.emissiveIntensity = 0.0;
        }
      }
    }

    // 3. Pulsing aviation red beacons atop Tsing Ma / Ting Kau / Stonecutters towers (B044)
    const pulse = 0.5 + 0.5 * Math.sin(simTime * 3.8);
    const beaconInt =
      this.lightPreset === 'night'
        ? 0.4 + 5.6 * Math.pow(pulse, 2.2)
        : this.lightPreset === 'sunset'
          ? 0.3 + 2.8 * Math.pow(pulse, 2.0)
          : 0.25;
    for (const m of this.globalBeaconMats) {
      m.emissive.setHex(0xff1414);
      m.emissiveIntensity = beaconInt;
    }
    for (const rec of this.loaded.values()) {
      for (const m of rec.beaconMats) {
        m.emissive.setHex(0xff1414);
        m.emissiveIntensity = beaconInt;
      }
    }
  }

  public async loadGlobalBackdrop(): Promise<void> {
    const [terrain, skyline] = await Promise.all([
      this.loader.loadAsync('./assets/global/harbour_terrain.glb'),
      this.loader.loadAsync('./assets/global/skyline_lod2.glb'),
    ]);

    this.waterHandle = createWaterShaderMaterial();
    this.waterHandle.applyPreset(this.lightPreset);
    if (this.tunnelCorridors) {
      this.waterHandle.setTunnelCorridors(...this.tunnelCorridors);
    }

    terrain.scene.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      const m = o as THREE.Mesh;
      if (m.name === 'Victoria_Harbour_Water' || m.name.includes('Water')) {
        // Upgrade Victoria Harbour to animated custom GLSL shader (1 draw call!)
        m.receiveShadow = false;
        m.castShadow = false;
        const oldMat = m.material as THREE.Material | THREE.Material[];
        m.material = this.waterHandle!.material;
        this.waterMesh = m;
        if (Array.isArray(oldMat)) oldMat.forEach((om) => om.dispose());
        else oldMat?.dispose();
      } else {
        m.receiveShadow = true;
      }
    });

    skyline.scene.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      const mesh = o as THREE.Mesh;
      mesh.castShadow = false;
      mesh.receiveShadow = true;
      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const mat of list) {
        if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
        if (mesh.name.includes('Bridge_Beacon_Red')) {
          this.globalBeaconMats.push(mat);
        } else {
          mat.side = THREE.FrontSide;
          mat.envMapIntensity = mesh.name.toLowerCase().includes('glass') ? 0.78 : 0.4;
          this.applyBuildingEmissive(mat, this.lightPreset);
          this.globalBuildingMats.push(mat);
        }
      }
    });

    this.scene.add(terrain.scene);
    this.scene.add(skyline.scene);
  }

  private distToChunkBox(px: number, pz: number, c: { x: number; z: number; rx: number; rz: number }): number {
    const dx = Math.max(0, Math.abs(px - c.x) - c.rx);
    const dz = Math.max(0, Math.abs(pz - c.z) - c.rz);
    return Math.hypot(dx, dz);
  }

  private styleRoadScene(
    root: THREE.Object3D,
    streetlampGlowMats: THREE.MeshStandardMaterial[],
    tunnelLightMats: THREE.MeshStandardMaterial[],
    beaconMats: THREE.MeshStandardMaterial[],
    expresswayMats: THREE.MeshStandardMaterial[],
  ): void {
    root.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh) return;
      const mesh = o as THREE.Mesh;
      const nm = mesh.name;
      mesh.receiveShadow = true;
      mesh.castShadow = false;

      const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of list) {
        if (!m) continue;
        const matName = (m.name || '').toLowerCase();
        if (
          nm.includes('Markings_White') ||
          nm.includes('Markings_Yellow') ||
          matName.includes('markings_white') ||
          matName.includes('markings_yellow')
        ) {
          m.polygonOffset = true;
          m.polygonOffsetFactor = -1;
          m.polygonOffsetUnits = -2;
        }
        if (!(m instanceof THREE.MeshStandardMaterial)) continue;

        if (nm.includes('Streetlamps_Glow')) {
          streetlampGlowMats.push(m);
        } else if (nm.includes('Tunnel_Lights') || matName.includes('tunnel_light')) {
          tunnelLightMats.push(m);
        } else if (nm.includes('Bridge_Beacon_Red')) {
          beaconMats.push(m);
        } else if (nm.includes('Roads_') || matName.includes('asphalt')) {
          const isExpress = matName.includes('expressway') || nm.includes('Expressway') || nm.includes('Bridge');
          if (m.map) {
            m.map.anisotropy = this.maxAnisotropy;
          }
          if (m.normalMap) {
            m.normalMap.anisotropy = Math.min(8, this.maxAnisotropy);
            m.normalScale.set(0.32, 0.32);
          }
          if (isExpress) {
            m.metalness = 0.05;
            m.envMapIntensity = 0.42;
            expresswayMats.push(m);
          } else {
            m.roughness = 0.88;
            m.metalness = 0.02;
            m.envMapIntensity = 0.36;
          }
          upgradeRoadMaterial(m, isExpress, this.surfaceUniforms);
        } else if (
          nm.includes('Kerbs_') ||
          nm.includes('Sidewalks_') ||
          nm.includes('Viaduct') ||
          nm.includes('Barrier') ||
          nm.includes('Parapet') ||
          nm.includes('Tunnel') ||
          matName.includes('concrete') ||
          matName.includes('barrier') ||
          matName.includes('parapet') ||
          matName.includes('kerb')
        ) {
          if (m.map) {
            m.map.anisotropy = this.maxAnisotropy;
          }
          if (m.normalMap) {
            m.normalScale.set(0.34, 0.34);
          }
          m.roughness = Math.max(m.roughness, 0.78);
          m.envMapIntensity = 0.32;
          upgradeConcreteMaterial(m, this.surfaceUniforms);
        } else if (m.normalMap) {
          m.normalScale.set(0.28, 0.28);
        }
      }
    });
  }

  private async loadHeroInterchange(): Promise<void> {
    if (this.heroLoaded) return;
    if (this.heroLoadingPromise) return this.heroLoadingPromise;
    this.heroLoadingPromise = (async () => {
      try {
        const tryLoad = async (url: string) => {
          try {
            return await this.loader.loadAsync(url);
          } catch {
            return null;
          }
        };
        const [vis, col] = await Promise.all([
          tryLoad(`./assets/chunks/${MEI_FOO_HERO_ID}.glb`),
          tryLoad(`./assets/chunks/colliders_mei_foo_hero.glb`),
        ]);
        if (!vis) return;
        const group = new THREE.Group();
        group.name = `Hero_${MEI_FOO_HERO_ID}`;
        const streetlampGlowMats: THREE.MeshStandardMaterial[] = [];
        const expresswayMats: THREE.MeshStandardMaterial[] = [];
        this.styleRoadScene(vis.scene, streetlampGlowMats, [], [], expresswayMats);
        // Authentic Mei Foo Street View tint: forest-green painted steel viaduct parapets & barriers
        vis.scene.traverse((o) => {
          if (!(o as THREE.Mesh).isMesh) return;
          const mesh = o as THREE.Mesh;
          const low = mesh.name.toLowerCase();
          if (low.includes('barrier') || low.includes('parapet')) {
            const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const m of mats) {
              if (m instanceof THREE.MeshStandardMaterial) {
                m.color.setHex(0x3a6b4c);
                m.roughness = 0.52;
                m.metalness = 0.34;
              }
            }
          }
        });
        group.add(vis.scene);
        if (col) {
          this.rapierWorld.mountChunkColliders(MEI_FOO_HERO_ID, col.scene);
          disposeObject3D(col.scene);
        }
        const lampEmit = this.lightPreset === 'night' ? 5.2 : this.lightPreset === 'sunset' ? 1.6 : 0.0;
        for (const m of streetlampGlowMats) {
          m.emissive.setHex(0xffc97a);
          m.emissiveIntensity = lampEmit;
        }
        this.scene.add(group);
        this.heroLoaded = { group, streetlampGlowMats, expresswayMats };
      } catch (err) {
        console.error('Failed to load Mei Foo hero interchange:', err);
      }
    })().finally(() => {
      this.heroLoadingPromise = null;
    });
    return this.heroLoadingPromise;
  }

  private unloadHeroInterchange(): void {
    if (!this.heroLoaded) return;
    this.rapierWorld.unmountChunkColliders(MEI_FOO_HERO_ID);
    this.scene.remove(this.heroLoaded.group);
    disposeObject3D(this.heroLoaded.group);
    this.heroLoaded = null;
  }

  public async ensureLoadedAt(px: number, pz: number): Promise<void> {
    const jobs: Promise<void>[] = [];
    if (this.distToChunkBox(px, pz, MEI_FOO_HERO_BOX) <= this.loadRadius && !this.heroLoaded) {
      jobs.push(this.loadHeroInterchange());
    }
    for (const c of this.chunkCenters) {
      if (this.distToChunkBox(px, pz, c) > this.loadRadius) continue;
      if (this.loaded.has(c.id)) continue;
      const inFlight = this.loadingPromises.get(c.id);
      if (inFlight) {
        jobs.push(inFlight);
      } else {
        jobs.push(this.loadChunk(c.id));
      }
    }
    await Promise.all(jobs);
  }

  public update(dt: number, px: number, pz: number): void {
    this.checkTimer += dt;
    if (this.checkTimer < 0.75) return;
    this.checkTimer = 0;

    const heroDist = this.distToChunkBox(px, pz, MEI_FOO_HERO_BOX);
    if (heroDist <= this.loadRadius && !this.heroLoaded && !this.heroLoadingPromise) {
      void this.loadHeroInterchange();
    } else if (heroDist > this.unloadRadius && this.heroLoaded) {
      this.unloadHeroInterchange();
    }

    for (const c of this.chunkCenters) {
      const dist = this.distToChunkBox(px, pz, c);
      if (dist <= this.loadRadius && !this.loaded.has(c.id) && !this.loadingPromises.has(c.id)) {
        void this.loadChunk(c.id);
      } else if (dist > this.unloadRadius && this.loaded.has(c.id)) {
        this.unloadChunk(c.id);
      }
    }
  }

  private loadChunk(chunkId: string): Promise<void> {
    const existing = this.loadingPromises.get(chunkId);
    if (existing) return existing;

    this.loading.add(chunkId);
    const promise = this.loadChunkInternal(chunkId).finally(() => {
      this.loading.delete(chunkId);
      this.loadingPromises.delete(chunkId);
    });
    this.loadingPromises.set(chunkId, promise);
    return promise;
  }

  private async loadChunkInternal(chunkId: string): Promise<void> {
    const base = `./assets/chunks/${chunkId}`;
    const group = new THREE.Group();
    group.name = `Chunk_${chunkId}`;

    const signals: SignalMats = {
      red: [],
      amber: [],
      green: [],
      phaseOffset: hashChunkId(chunkId),
    };
    const streetlampGlowMats: THREE.MeshStandardMaterial[] = [];
    const beaconMats: THREE.MeshStandardMaterial[] = [];
    const tunnelLightMats: THREE.MeshStandardMaterial[] = [];
    const signMats: THREE.MeshStandardMaterial[] = [];
    const buildingMats: THREE.MeshStandardMaterial[] = [];
    const expresswayMats: THREE.MeshStandardMaterial[] = [];

    try {
      const tryLoad = async (url: string) => {
        try {
          return await this.loader.loadAsync(url);
        } catch {
          return null;
        }
      };

      const [roads, bldgs, signs, cols] = await Promise.all([
        tryLoad(`${base}/roads_${chunkId}.glb`),
        tryLoad(`${base}/buildings_${chunkId}.glb`),
        tryLoad(`${base}/signs_${chunkId}.glb`),
        tryLoad(`${base}/colliders_${chunkId}.glb`),
      ]);

      if (roads) {
        this.styleRoadScene(roads.scene, streetlampGlowMats, tunnelLightMats, beaconMats, expresswayMats);
        group.add(roads.scene);
      }

      if (bldgs) {
        const seenBldgMats = new Set<THREE.MeshStandardMaterial>();
        bldgs.scene.traverse((o) => {
          if (!(o as THREE.Mesh).isMesh) return;
          const mesh = o as THREE.Mesh;
          const nm = mesh.name;
          mesh.castShadow = false;
          mesh.receiveShadow = true;
          const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of list) {
            if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
            if (nm.includes('Bridge_Beacon_Red')) {
              if (!beaconMats.includes(mat)) beaconMats.push(mat);
              continue;
            }
            if (seenBldgMats.has(mat)) continue;
            seenBldgMats.add(mat);

            const lowName = (nm + ' ' + mat.name).toLowerCase();
            const isGlass = lowName.includes('glass') || lowName.includes('curtain');
            const isPhotographic =
              Boolean(mat.map) &&
              (lowName.includes('individual') ||
                lowName.includes('atlas') ||
                lowName.includes('landsd') ||
                !isGlass);

            // Clamp stray FME/LandsD metalness > 0.25 on non-glass building materials to 0.0
            if (!isGlass && mat.metalness > 0.25) {
              mat.metalness = 0.0;
            }

            if (isGlass) {
              mat.envMapIntensity = 0.80;
              mat.roughness = Math.max(0.12, Math.min(0.45, mat.roughness));
            } else if (isPhotographic) {
              // Preserve bright crisp daylight color on photographic Individualised atlases
              mat.roughness = Math.max(mat.roughness, 0.80);
              mat.envMapIntensity = 0.24;
            } else {
              mat.roughness = Math.max(mat.roughness, 0.72);
              mat.envMapIntensity = 0.34;
            }

            if (mat.map) {
              mat.map.colorSpace = THREE.SRGBColorSpace;
              mat.map.anisotropy = this.maxAnisotropy;
              mat.map.needsUpdate = true;
            }
            if (mat.emissiveMap) {
              mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
              mat.emissiveMap.anisotropy = Math.min(4, this.maxAnisotropy);
            }

            // FrontSide culling on closed building prisms (prevents Z-fighting & saves fillrate)
            mat.side = THREE.FrontSide;
            if (mat.normalMap) {
              const ns = isGlass ? 0.16 : isPhotographic ? 0.30 : 0.44;
              mat.normalScale.set(ns, ns);
            }
            upgradeBuildingMaterial(mat, isGlass, this.surfaceUniforms);

            buildingMats.push(mat);
          }
        });
        group.add(bldgs.scene);
      }

      if (signs) {
        signs.scene.traverse((o) => {
          if (!(o as THREE.Mesh).isMesh) return;
          const mesh = o as THREE.Mesh;
          const nm = mesh.name;
          if (nm.includes('Gantry')) {
            mesh.castShadow = this.quality === 'high';
          }
          const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          for (const mat of list) {
            if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
            const mn = mat.name.toLowerCase();
            if (nm.includes('HK_Signs')) {
              mat.alphaTest = 0.5;
              mat.transparent = false;
              mat.depthWrite = true;
              mat.side = THREE.DoubleSide;
              mat.needsUpdate = true;
              signMats.push(mat);
            } else if (nm.startsWith('Signal_Red_') || mn.includes('mat_sig_red')) {
              signals.red.push(mat);
            } else if (nm.startsWith('Signal_Amber_') || mn.includes('mat_sig_amber')) {
              signals.amber.push(mat);
            } else if (nm.startsWith('Signal_Green_') || mn.includes('mat_sig_green')) {
              signals.green.push(mat);
            } else if (nm.includes('Bridge_Beacon_Red')) {
              beaconMats.push(mat);
            }
          }
        });
        group.add(signs.scene);
      }

      if (cols) {
        this.rapierWorld.mountChunkColliders(chunkId, cols.scene);
        disposeObject3D(cols.scene);
      }

      const rec: LoadedChunk = {
        id: chunkId,
        group,
        signals,
        streetlampGlowMats,
        beaconMats,
        tunnelLightMats,
        signMats,
        buildingMats,
        expresswayMats,
        disposed: false,
      };
      this.applyChunkPreset(rec, this.lightPreset);

      this.scene.add(group);
      this.loaded.set(chunkId, rec);
    } catch (err) {
      console.error(`Failed to load chunk ${chunkId}:`, err);
    }
  }

  private unloadChunk(chunkId: string): void {
    const rec = this.loaded.get(chunkId);
    if (!rec) return;
    this.rapierWorld.unmountChunkColliders(chunkId);
    this.scene.remove(rec.group);
    disposeObject3D(rec.group);
    this.loaded.delete(chunkId);
  }
}
