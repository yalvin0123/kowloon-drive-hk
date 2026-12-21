import type RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { RapierWorld } from '../physics/RapierWorld';
import type { RoadNetworkData, RoadSegmentData } from '../physics/SpatialRoadTracker';

type ArchetypeName = 'Traffic_Taxi' | 'Traffic_Bus' | 'Traffic_MinibusG' | 'Traffic_MinibusR' | 'Traffic_Sedan';
const ARCHETYPES: ArchetypeName[] = ['Traffic_Taxi', 'Traffic_Bus', 'Traffic_MinibusG', 'Traffic_MinibusR', 'Traffic_Sedan'];

// Authentic Hong Kong private sedan fleet palette (B095)
const SEDAN_COLORS = [
  0xf2f4f7, // Pearl white
  0xb9c0c9, // Metallic silver
  0x363d47, // Graphite grey
  0x1d3557, // HK navy blue
  0x6e1e2a, // Deep burgundy
  0xc9b99b, // Champagne gold
  0x1f4e45, // Emerald dark green
  0x181c22, // Obsidian black
];

interface Agent {
  archIdx: number;
  seg: RoadSegmentData;
  cumLen: number[];
  totalLen: number;
  s: number;
  dir: 1 | -1;
  laneOff: number;
  speed: number;
  maxSpeed: number;
  braking: boolean;
  colorIdx: number;
  x: number;
  y: number;
  z: number;
  yaw: number;
  pitch: number;
}

interface InstancedPart {
  mesh: THREE.InstancedMesh;
  archIdx: number;
  kind: 'body' | 'head' | 'tail' | 'brake' | 'other';
  material: THREE.MeshStandardMaterial | null;
}

function prepForMerge(geo: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo.clone();
  if (!g.getAttribute('normal')) g.computeVertexNormals();
  for (const attrName of Object.keys(g.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal') {
      g.deleteAttribute(attrName);
    }
  }
  const count = g.getAttribute('position').count;
  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    colors[i * 3] = color.r;
    colors[i * 3 + 1] = color.g;
    colors[i * 3 + 2] = color.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return g;
}

const ARCH_HALF_WIDTH = [0.90, 1.26, 1.05, 1.05, 0.90]; // Taxi, Bus, MinibusG, MinibusR, Sedan

const MAX_PER_ARCH = 24;

export class TrafficSystem {
  public readonly group = new THREE.Group();
  private parts: InstancedPart[] = [];
  private agents: Agent[] = [];
  private driveableSegs: { seg: RoadSegmentData; cum: number[]; total: number }[] = [];
  private targetCount = 36;
  private dummy = new THREE.Object3D();
  private kinBodies: RAPIER.RigidBody[] = [];
  private tmpColor = new THREE.Color();
  private lastNightState: boolean | null = null;

  constructor(private net: RoadNetworkData, private rapier?: RapierWorld) {
    this.group.name = 'LHT_Traffic_System';
    this.dummy.rotation.order = 'YXZ'; // Safe yaw then pitch alignment on slopes (B094)!
    for (const seg of net.segments) {
      if (seg.pts.length < 2 || seg.kind === 'service' || seg.kind === 'local') continue;
      const cum = [0];
      let acc = 0;
      for (let i = 1; i < seg.pts.length; i++) {
        const a = seg.pts[i - 1], b = seg.pts[i];
        acc += Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
        cum.push(acc);
      }
      if (acc >= 40) {
        this.driveableSegs.push({ seg, cum, total: acc });
      }
    }
  }

  public async init(): Promise<void> {
    const loader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath('./draco/');
    loader.setDRACOLoader(draco);

    const gltf = await loader.loadAsync('./assets/global/traffic_kit.glb');
    gltf.scene.updateMatrixWorld(true);

    // Build GPU InstancedMesh pools merged per archetype to stay strictly <= 24 draw calls
    // (5 base + 1 sedan body + 5 head + 5 tail + 5 brake = 21 max draw calls vs 40 unmerged!)
    const addPool = (
      geometry: THREE.BufferGeometry,
      material: THREE.Material | THREE.Material[],
      archIdx: number,
      kind: InstancedPart['kind'],
      stdMat: THREE.MeshStandardMaterial | null,
    ) => {
      const im = new THREE.InstancedMesh(geometry, material, MAX_PER_ARCH);
      im.count = 0;
      im.visible = false; // B095: Hide empty InstancedMesh pools!
      im.frustumCulled = false;
      im.castShadow = false;
      im.receiveShadow = true;
      this.group.add(im);
      this.parts.push({ mesh: im, archIdx, kind, material: stdMat });
    };

    ARCHETYPES.forEach((aname, archIdx) => {
      const rootObj = gltf.scene.getObjectByName(aname);
      if (!rootObj) return;
      const staticGeos: THREE.BufferGeometry[] = [];

      rootObj.traverse((child) => {
        if (!(child as THREE.Mesh).isMesh) return;
        const srcMesh = child as THREE.Mesh;
        const srcMat = srcMesh.material as THREE.MeshStandardMaterial;
        const matName = (srcMat?.name ?? '').toLowerCase();

        let kind: InstancedPart['kind'] = 'other';
        if (matName.includes('_head')) kind = 'head';
        else if (matName.includes('_brake')) kind = 'brake';
        else if (matName.includes('_tail')) kind = 'tail';
        else if (matName.includes('_body')) kind = 'body';

        // Keep dynamic lights (head/tail/brake) and color-varied sedan body separate
        if (kind === 'head' || kind === 'tail' || kind === 'brake') {
          const stdMat = srcMat instanceof THREE.MeshStandardMaterial ? srcMat : null;
          addPool(srcMesh.geometry, srcMesh.material, archIdx, kind, stdMat);
        } else if (archIdx === 4 && kind === 'body' && srcMat instanceof THREE.MeshStandardMaterial) {
          const cloned = srcMat.clone();
          cloned.color.setHex(0xffffff);
          cloned.roughness = 0.28;
          cloned.metalness = 0.35;
          addPool(srcMesh.geometry, cloned, archIdx, 'body', cloned);
        } else {
          // Bake non-light static material colors into vertex colors and merge to 1 draw call per archetype
          const c = srcMat instanceof THREE.MeshStandardMaterial ? srcMat.color : new THREE.Color(0x888888);
          staticGeos.push(prepForMerge(srcMesh.geometry, c));
        }
      });

      if (staticGeos.length > 0) {
        const merged = mergeGeometries(staticGeos, false);
        for (const g of staticGeos) g.dispose();
        if (merged) {
          const baseMat = new THREE.MeshStandardMaterial({
            name: `${aname}_merged_base`,
            vertexColors: true,
            roughness: 0.34,
            metalness: 0.30,
          });
          addPool(merged, baseMat, archIdx, 'other', baseMat);
        }
      }
    });

    // Allocate 16 reusable kinematic Rapier3D boxes for the closest AI vehicles
    if (this.rapier) {
      for (let k = 0; k < 16; k++) {
        this.kinBodies.push(this.rapier.createKinematicBox(1.05, 1.0, 2.5));
      }
    }

    this.respawnAround(0, 0);
  }

  public setDensity(count: number): void {
    this.targetCount = Math.max(0, Math.min(60, Math.round(count)));
  }

  public respawnAround(px: number, pz: number, playerYaw = 0): void {
    this.agents = [];
    // B103: Distribute initial AI traffic evenly ahead and behind the player (and nearby arterials)
    const fwdX = -Math.sin(playerYaw);
    const fwdZ = -Math.cos(playerYaw);
    const candidates = this.driveableSegs
      .map((d) => {
        const m = d.seg.pts[Math.floor(d.seg.pts.length / 2)];
        const dx = m[0] - px;
        const dz = m[2] - pz;
        return { d, dist: Math.hypot(dx, dz), ahead: dx * fwdX + dz * fwdZ >= 0 };
      })
      .filter((e) => e.dist < 620);

    const aheadPool = candidates.filter((e) => e.ahead).map((e) => e.d);
    const behindPool = candidates.filter((e) => !e.ahead).map((e) => e.d);
    const fallbackPool = candidates.length >= 8 ? candidates.map((e) => e.d) : this.driveableSegs;

    for (let i = 0; i < this.targetCount && fallbackPool.length > 0; i++) {
      let pickPool = fallbackPool;
      if (i % 2 === 0 && aheadPool.length > 0) pickPool = aheadPool;
      else if (i % 2 === 1 && behindPool.length > 0) pickPool = behindPool;
      const pick = pickPool[Math.floor(Math.random() * pickPool.length)];
      const ag = this.createAgent(pick, Math.random() * pick.total);
      this.sampleAgent(ag, true);
      this.agents.push(ag);
    }
  }

  private createAgent(entry: { seg: RoadSegmentData; cum: number[]; total: number }, s0: number): Agent {
    const seg = entry.seg;
    const halfW = seg.width * 0.5;
    const r = Math.random();
    // Authentic HK traffic mix: red taxis, KMB buses, green/red minibuses, multi-color sedans
    let archIdx = r < 0.28 ? 0 : r < 0.44 ? 1 : r < 0.56 ? 2 : r < 0.64 ? 3 : 4;
    // B070/B071: Don't put wide KMB buses on narrow carriageways where they'd clip parapets!
    if (archIdx === 1 && halfW < 2.15) archIdx = 0;

    const vehHalfW = ARCH_HALF_WIDTH[archIdx] ?? 0.90;
    const dir: 1 | -1 = seg.oneWay ? 1 : (Math.random() < 0.5 ? 1 : -1);

    // B070/B071/B084/B113: Strict parapet & median lateral clearance!
    const totalLanes = Math.max(1, seg.lanes);
    const laneW = seg.width / totalLanes;
    const maxSafe = Math.max(0, halfW - vehHalfW - 0.42);
    let laneOff = 0;
    if (seg.oneWay) {
      const laneIdx = Math.floor(Math.random() * totalLanes);
      // Offset relative to centerline: lane 0 is LEFTmost (+left), lane N-1 is RIGHTmost (-left)
      laneOff = ((totalLanes - 1) * 0.5 - laneIdx) * laneW;
      laneOff = Math.max(-maxSafe, Math.min(maxSafe, laneOff));
    } else {
      const halfLanes = Math.max(1, Math.floor(totalLanes / 2));
      const laneIdx = Math.floor(Math.random() * halfLanes);
      const medianHalf = seg.hasMedian ? 0.95 : 0.30;
      const minSafe = Math.min(maxSafe, medianHalf + vehHalfW + 0.14);
      laneOff = medianHalf + (laneIdx + 0.5) * laneW;
      laneOff = Math.max(minSafe, Math.min(maxSafe, laneOff));
    }

    const maxSpeed = (seg.speedLimit / 3.6) * (archIdx === 1 ? 0.66 : 0.84);
    return {
      archIdx,
      seg,
      cumLen: entry.cum,
      totalLen: entry.total,
      s: s0,
      dir,
      laneOff,
      speed: maxSpeed * 0.65,
      maxSpeed,
      braking: false,
      colorIdx: Math.floor(Math.random() * SEDAN_COLORS.length),
      x: 0,
      y: 4.5,
      z: 0,
      yaw: 0,
      pitch: 0,
    };
  }

  private samplePointAtS(pts: [number, number, number][], cum: number[], s: number): [number, number, number] {
    const clampedS = Math.max(0, Math.min(cum[cum.length - 1], s));
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < clampedS) i++;
    const segL = Math.max(0.01, cum[i + 1] - cum[i]);
    const t = Math.max(0, Math.min(1, (clampedS - cum[i]) / segL));
    const p0 = pts[i], p1 = pts[i + 1];
    return [
      p0[0] + (p1[0] - p0[0]) * t,
      p0[1] + (p1[1] - p0[1]) * t,
      p0[2] + (p1[2] - p0[2]) * t,
    ];
  }

  private sampleAgent(a: Agent, snapOrient = false, dt = 0.016): void {
    const pts = a.seg.pts;
    const cum = a.cumLen;
    let i = 0;
    while (i < cum.length - 2 && cum[i + 1] < a.s) i++;
    const segL = Math.max(0.01, cum[i + 1] - cum[i]);
    const t = Math.max(0, Math.min(1, (a.s - cum[i]) / segL));
    const p0 = pts[i], p1 = pts[i + 1];
    const tx = (p1[0] - p0[0]) * a.dir;
    const tz = (p1[2] - p0[2]) * a.dir;
    const horizLen = Math.hypot(tx, tz) || 1;
    const fx = tx / horizLen;
    const fz = tz / horizLen;
    // Left vector in Three.js XZ (+X East, -Z North): forward=(fx,fz) -> left=(fz, -fx)
    const lx = fz;
    const lz = -fx;
    const exactY = p0[1] + (p1[1] - p0[1]) * t;

    // Two-axle chord sampling eliminates vertical popping/clipping across L0 tunnel & L3 bridge ramp vertices
    const halfWb = a.archIdx === 1 ? 2.8 : a.archIdx === 2 || a.archIdx === 3 ? 1.8 : 1.4;
    const pFront = this.samplePointAtS(pts, cum, a.s + a.dir * halfWb);
    const pRear = this.samplePointAtS(pts, cum, a.s - a.dir * halfWb);
    const axleHoriz = Math.hypot(pFront[0] - pRear[0], pFront[2] - pRear[2]);
    const chordY = 0.5 * (pFront[1] + pRear[1]);
    const tgtY = Math.max(exactY, chordY);
    const tgtPitch = axleHoriz > 0.25
      ? Math.max(-0.28, Math.min(0.28, Math.atan2(pFront[1] - pRear[1], axleHoriz)))
      : 0;

    a.x = p0[0] + (p1[0] - p0[0]) * t + lx * a.laneOff;
    a.z = p0[2] + (p1[2] - p0[2]) * t + lz * a.laneOff;
    const tgtYaw = Math.atan2(-fx, -fz);
    // B094/B208: Smooth yaw, pitch & elevation transitions across segment vertices!
    if (snapOrient) {
      a.y = tgtY;
      a.yaw = tgtYaw;
      a.pitch = tgtPitch;
    } else {
      let dyaw = tgtYaw - a.yaw;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      const alpha = Math.min(1, dt * 8.5);
      a.y += (tgtY - a.y) * Math.min(1, dt * 18.0);
      a.yaw += dyaw * alpha;
      a.pitch += (tgtPitch - a.pitch) * alpha;
    }
  }

  private pickSpawnRingSegment(playerX: number, playerZ: number): { seg: RoadSegmentData; cum: number[]; total: number } | null {
    // B096: Prefer segments far enough away (260..820m) so cars don't pop directly in front of player!
    const ring = this.driveableSegs.filter((d) => {
      const m = d.seg.pts[Math.floor(d.seg.pts.length / 2)];
      const dist = Math.hypot(m[0] - playerX, m[2] - playerZ);
      return dist >= 240 && dist <= 860;
    });
    if (ring.length > 0) return ring[Math.floor(Math.random() * ring.length)];
    const nearby = this.driveableSegs.filter((d) => {
      const m = d.seg.pts[Math.floor(d.seg.pts.length / 2)];
      return Math.hypot(m[0] - playerX, m[2] - playerZ) < 900;
    });
    if (nearby.length > 0) return nearby[Math.floor(Math.random() * nearby.length)];
    return null;
  }

  public update(dt: number, playerX: number, playerZ: number, simTime: number, isNight = false): void {
    // B096: Update headlight/taillight emissive intensity when night/golden mode toggles
    if (this.lastNightState !== isNight) {
      this.lastNightState = isNight;
      for (const p of this.parts) {
        if (!p.material) continue;
        if (p.kind === 'head') {
          p.material.emissive.setHex(0xfff0cc);
          p.material.emissiveIntensity = isNight ? 3.8 : 0.35;
        } else if (p.kind === 'tail') {
          p.material.emissive.setHex(0xff1010);
          p.material.emissiveIntensity = isNight ? 2.6 : 0.25;
        } else if (p.kind === 'brake') {
          p.material.emissive.setHex(0xff0808);
          p.material.emissiveIntensity = isNight ? 3.6 : 1.4;
        }
      }
    }

    // Rebalance agent count when user adjusts density slider
    if (this.agents.length > this.targetCount) {
      this.agents.length = this.targetCount;
    } else if (this.agents.length < this.targetCount && this.driveableSegs.length > 0) {
      const pick = this.pickSpawnRingSegment(playerX, playerZ);
      if (pick) {
        const ag = this.createAgent(pick, Math.random() * pick.total);
        this.sampleAgent(ag, true);
        this.agents.push(ag);
      }
    }

    // Match 24s HK traffic signal phase in ChunkStreamer!
    const sigPhase = simTime % 24.0;
    const redNow = sigPhase >= 13.5 && sigPhase < 22.0;

    // Track if any car per archetype is actively braking to gently brighten brake material
    const archBraking = new Array<boolean>(ARCHETYPES.length).fill(false);

    for (let i = 0; i < this.agents.length; i++) {
      const a = this.agents[i];
      let targetSpd = a.maxSpeed;

      // IDM safe following distance (same segment & lane proximity)
      for (let j = 0; j < this.agents.length; j++) {
        if (i === j) continue;
        const b = this.agents[j];
        if (b.seg.id !== a.seg.id || b.dir !== a.dir) continue;
        if (Math.abs(b.laneOff - a.laneOff) > 2.2) continue;
        const gap = (b.s - a.s) * a.dir;
        const minGap = a.archIdx === 1 || b.archIdx === 1 ? 16 : 9;
        if (gap > 0 && gap < minGap + 8) {
          targetSpd = Math.min(targetSpd, gap < minGap ? 0 : b.speed * 0.85);
        }
      }

      // Stop near signalized junction ends during red phase
      if (redNow && a.seg.kind === 'arterial') {
        const distEnd = a.dir === 1 ? a.totalLen - a.s : a.s;
        if (distEnd < 20 && distEnd > 3) {
          targetSpd = 0;
        }
      }

      a.braking = targetSpd < a.speed - 0.8 || (targetSpd === 0 && a.speed < 0.8);
      if (a.braking) archBraking[a.archIdx] = true;

      a.speed += (targetSpd - a.speed) * Math.min(1, dt * (targetSpd < a.speed ? 4.5 : 1.8));
      a.s += a.speed * a.dir * dt;

      // Recycle vehicles smoothly at segment end only if out of immediate view; otherwise loop cleanly
      let wrapped = false;
      if (a.s > a.totalLen || a.s < 0) {
        const distToPlayer = Math.hypot(a.x - playerX, a.z - playerZ);
        if (distToPlayer > 320) {
          const pick = this.pickSpawnRingSegment(playerX, playerZ);
          if (pick) {
            this.agents[i] = this.createAgent(pick, Math.random() * pick.total);
            this.sampleAgent(this.agents[i], true);
            continue;
          }
        }
        if (a.s > a.totalLen) a.s = 0;
        if (a.s < 0) a.s = a.totalLen;
        wrapped = true;
      }

      this.sampleAgent(a, wrapped, dt);

      // Recycle far-away agents behind fog distance (B096)
      if (Math.hypot(a.x - playerX, a.z - playerZ) > 980) {
        const pick = this.pickSpawnRingSegment(playerX, playerZ);
        if (pick) {
          this.agents[i] = this.createAgent(pick, Math.random() * pick.total);
          this.sampleAgent(this.agents[i], true);
        }
      }
    }

    // Update GPU InstancedMesh matrices + sedan fleet colors
    const counts = new Array(ARCHETYPES.length).fill(0);
    let sedanColorsDirty = false;
    for (const a of this.agents) {
      const idx = counts[a.archIdx];
      if (idx >= MAX_PER_ARCH) continue;
      this.dummy.position.set(a.x, a.y, a.z);
      this.dummy.rotation.set(a.pitch, a.yaw, 0);
      this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix();
      for (const p of this.parts) {
        if (p.archIdx === a.archIdx) {
          p.mesh.setMatrixAt(idx, this.dummy.matrix);
          if (a.archIdx === 4 && p.kind === 'body') {
            this.tmpColor.setHex(SEDAN_COLORS[a.colorIdx]);
            p.mesh.setColorAt(idx, this.tmpColor);
            sedanColorsDirty = true;
          }
        }
      }
      counts[a.archIdx]++;
    }

    for (const p of this.parts) {
      const cnt = counts[p.archIdx];
      p.mesh.count = cnt;
      p.mesh.visible = cnt > 0; // B095: Hide empty pools!
      if (cnt > 0) {
        p.mesh.instanceMatrix.needsUpdate = true;
        if (sedanColorsDirty && p.archIdx === 4 && p.kind === 'body' && p.mesh.instanceColor) {
          p.mesh.instanceColor.needsUpdate = true;
        }
      }
      if (p.kind === 'brake' && p.material) {
        p.material.emissive.setHex(0xff0808);
        p.material.emissiveIntensity = archBraking[p.archIdx] ? (isNight ? 5.2 : 3.0) : (isNight ? 1.8 : 0.25);
      }
    }

    // Update closest 16 kinematic Rapier3D traffic collision boxes so hitting a car/bus collides solidly!
    if (this.rapier && this.kinBodies.length > 0) {
      const sorted = this.agents
        .map((a) => ({ a, d2: (a.x - playerX) ** 2 + (a.z - playerZ) ** 2 }))
        .filter((e) => e.d2 < 140 * 140)
        .sort((x, y) => x.d2 - y.d2);
      for (let k = 0; k < this.kinBodies.length; k++) {
        if (k < sorted.length) {
          const ag = sorted[k].a;
          const hOff = ag.archIdx === 1 ? 1.8 : ag.archIdx === 2 || ag.archIdx === 3 ? 1.25 : 0.85;
          this.rapier.setKinematicPose(this.kinBodies[k], ag.x, ag.y + hOff, ag.z, ag.yaw);
        } else {
          this.rapier.setKinematicPose(this.kinBodies[k], 0, -200, 0, 0);
        }
      }
    }
  }
}
