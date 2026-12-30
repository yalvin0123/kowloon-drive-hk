import * as THREE from 'three';
import type { JunctionData, RoadNetworkData, RoadSegmentData } from '../physics/SpatialRoadTracker';
import type { LightPreset } from '../types';
import { getProceduralPbrPack } from './PbrTextures';

export interface StreetDetailsHandle {
  group: THREE.Group;
  setEnabled: (enabled: boolean) => void;
  setLightingPreset: (preset: LightPreset) => void;
  update: (px: number, pz: number, simTime: number) => void;
  dispose: () => void;
}

const NEON_DISTRICTS = new Set([
  'mong_kok',
  'yau_ma_tei',
  'tst',
  'sham_shui_po',
  'prince_edward',
  'cheung_sha_wan',
  'lai_chi_kok',
  'sai_ying_pun',
  'sheung_wan',
]);

interface NeonDef {
  zh: string;
  en: string;
  bg: string;
  border: string;
  text: string;
  sub: string;
}

const HK_NEON_SIGNS: NeonDef[] = [
  { zh: '大 押', en: 'PAWN SHOP', bg: '#16060b', border: '#ff2442', text: '#ffe14d', sub: '#ff4f6d' },
  { zh: '海鮮酒家', en: 'SEAFOOD', bg: '#061522', border: '#00e5ff', text: '#ffeb3b', sub: '#7ef9ff' },
  { zh: '中西藥房', en: 'PHARMACY', bg: '#041c11', border: '#18ff76', text: '#ffffff', sub: '#5eff9c' },
  { zh: '茶餐廳', en: 'HK CAFE', bg: '#200f04', border: '#ff9500', text: '#fff0b3', sub: '#ff6d00' },
  { zh: '鐘錶珠寶', en: 'WATCHES', bg: '#130824', border: '#ff38b8', text: '#ffeb7a', sub: '#7ce8ff' },
  { zh: '金 行', en: 'GOLD · JADE', bg: '#1e0404', border: '#ffd000', text: '#ffd524', sub: '#ff4545' },
  { zh: '賓 館', en: 'HOTEL', bg: '#051428', border: '#38bdf8', text: '#ff5277', sub: '#bae6fd' },
  { zh: '燒臘專家', en: 'ROAST MEAT', bg: '#210705', border: '#ff4020', text: '#ffd700', sub: '#ff9100' },
  { zh: '電器影音', en: 'ELECTRONICS', bg: '#071226', border: '#29b6f6', text: '#00e5ff', sub: '#ffffff' },
  { zh: '涼茶館', en: 'HERBAL TEA', bg: '#061a0e', border: '#34d399', text: '#fde047', sub: '#a7f3d0' },
  { zh: '眼鏡中心', en: 'OPTICAL', bg: '#160926', border: '#c084fc', text: '#ffffff', sub: '#38bdf8' },
  { zh: '點心茶樓', en: 'DIM SUM', bg: '#220909', border: '#ff2e63', text: '#fef08a', sub: '#ff8a80' },
];

function createHkNeonAtlas(): { albedo: THREE.CanvasTexture; emissive: THREE.CanvasTexture } {
  const cols = 4;
  const rows = 3;
  const cellW = 512;
  const cellH = 340;
  const W = cols * cellW;
  const H = rows * cellH;

  const cAlb = document.createElement('canvas');
  cAlb.width = W;
  cAlb.height = H;
  const ctxA = cAlb.getContext('2d')!;

  const cEmi = document.createElement('canvas');
  cEmi.width = W;
  cEmi.height = H;
  const ctxE = cEmi.getContext('2d')!;

  ctxA.fillStyle = '#11151d';
  ctxA.fillRect(0, 0, W, H);
  ctxE.fillStyle = '#000000';
  ctxE.fillRect(0, 0, W, H);

  for (let idx = 0; idx < HK_NEON_SIGNS.length; idx++) {
    const def = HK_NEON_SIGNS[idx];
    const cx = (idx % cols) * cellW;
    const cy = Math.floor(idx / cols) * cellH;

    // Albedo panel
    ctxA.fillStyle = def.bg;
    ctxA.fillRect(cx + 8, cy + 8, cellW - 16, cellH - 16);

    // Outer neon tube frame (double tube border)
    const drawFrame = (ctx: CanvasRenderingContext2D, glow: boolean) => {
      ctx.save();
      if (glow) {
        ctx.shadowColor = def.border;
        ctx.shadowBlur = 22;
      }
      ctx.strokeStyle = def.border;
      ctx.lineWidth = 10;
      ctx.strokeRect(cx + 20, cy + 20, cellW - 40, cellH - 40);
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#ffffff';
      ctx.strokeRect(cx + 20, cy + 20, cellW - 40, cellH - 40);
      ctx.restore();

      // Main Traditional Chinese Neon Calligraphy
      ctx.save();
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 112px "PingFang HK", "Noto Sans TC", "Microsoft JhengHei", sans-serif';
      if (glow) {
        ctx.shadowColor = def.text;
        ctx.shadowBlur = 28;
      }
      ctx.fillStyle = def.text;
      ctx.fillText(def.zh, cx + cellW * 0.5, cy + cellH * 0.43);

      // Subtitle English Neon
      ctx.font = '800 42px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
      if (glow) {
        ctx.shadowColor = def.sub;
        ctx.shadowBlur = 16;
      }
      ctx.fillStyle = def.sub;
      ctx.fillText(def.en, cx + cellW * 0.5, cy + cellH * 0.77);
      ctx.restore();
    };

    drawFrame(ctxA, false);
    drawFrame(ctxE, true);
  }

  const albedo = new THREE.CanvasTexture(cAlb);
  albedo.colorSpace = THREE.SRGBColorSpace;
  albedo.anisotropy = 4;
  albedo.needsUpdate = true;

  const emissive = new THREE.CanvasTexture(cEmi);
  emissive.colorSpace = THREE.SRGBColorSpace;
  emissive.anisotropy = 4;
  emissive.needsUpdate = true;

  return { albedo, emissive };
}

function createStreetlampHaloTexture(): THREE.CanvasTexture {
  const S = 128;
  const c = document.createElement('canvas');
  c.width = S;
  c.height = S;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 2, S * 0.5, S * 0.5, S * 0.5);
  g.addColorStop(0.0, 'rgba(255, 232, 185, 0.92)');
  g.addColorStop(0.22, 'rgba(255, 195, 110, 0.42)');
  g.addColorStop(0.55, 'rgba(255, 155, 70, 0.12)');
  g.addColorStop(1.0, 'rgba(255, 120, 40, 0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createBusLightboxTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  // KMB iconic red header + crisp illuminated HK bus route panel
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, 256, 512);
  ctx.fillStyle = '#d91e18';
  ctx.fillRect(0, 0, 256, 92);
  ctx.fillStyle = '#ffffff';
  ctx.font = '900 38px sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText('KMB 九巴', 128, 60);

  // Route badges
  const routes = ['1A', '2', '6', '104', '112', '234X'];
  routes.forEach((r, i) => {
    const ry = 128 + i * 58;
    ctx.fillStyle = i % 2 === 0 ? '#0f172a' : '#dc2626';
    ctx.fillRect(22, ry - 22, 86, 42);
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 26px sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(r, 65, ry + 8);
    ctx.fillStyle = '#1e293b';
    ctx.font = '700 20px sans-serif';
    ctx.textAlign = 'left';
    ctx.fillText(i % 2 === 0 ? '尖沙咀 / 旺角' : '中環 / 美孚', 122, ry + 6);
  });
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * Merges an array of indexed/non-indexed BufferGeometries into one single BufferGeometry
 * (avoiding extra external imports and keeping draw calls minimal).
 */
function mergeSimpleGeos(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let totalVerts = 0;
  const nonIndexed = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of nonIndexed) totalVerts += g.attributes.position.count;

  const pos = new Float32Array(totalVerts * 3);
  const norm = new Float32Array(totalVerts * 3);
  const uv = new Float32Array(totalVerts * 2);

  let vOff = 0;
  for (const g of nonIndexed) {
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const u = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const idx = (vOff + i) * 3;
      pos[idx] = p.getX(i);
      pos[idx + 1] = p.getY(i);
      pos[idx + 2] = p.getZ(i);
      if (n) {
        norm[idx] = n.getX(i);
        norm[idx + 1] = n.getY(i);
        norm[idx + 2] = n.getZ(i);
      }
      if (u) {
        const ui = (vOff + i) * 2;
        uv[ui] = u.getX(i);
        uv[ui + 1] = u.getY(i);
      }
    }
    vOff += p.count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return out;
}

/**
 * Builds the iconic Hong Kong Transport Department white tubular steel pedestrian railing unit (3.2m span).
 */
function createHkGuardrailGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Top, middle, bottom horizontal white steel rails
  for (const ry of [0.98, 0.56, 0.18]) {
    const bar = new THREE.BoxGeometry(0.055, 0.055, 3.16);
    bar.translate(0, ry, 0);
    parts.push(bar);
  }
  // Vertical posts & inner pickets
  for (const rz of [-1.52, -0.76, 0.0, 0.76, 1.52]) {
    const post = new THREE.BoxGeometry(0.055, 1.04, 0.055);
    post.translate(0, 0.52, rz);
    parts.push(post);
  }
  return mergeSimpleGeos(parts);
}

/**
 * Builds an Alpha-Mapped Crossed Multi-Plane Leaf-Cluster Foliage Crown (10 angled cards, 1 instanced draw call).
 * Combined with leafClusterAlbedo + leafClusterAlpha (alphaTest 0.42), eliminates faceted solid blob canopies!
 */
function createTreeCanopyGeometry(): THREE.BufferGeometry {
  const cards: THREE.BufferGeometry[] = [];
  // Vertical & tilted star-crossed leaf cluster cards for lush volumetric subtropical HK Banyan/Bauhinia silhouette
  const cardSpecs: [number, number, number, number, number, number, number][] = [
    // [x, y, z, w, h, rotY, tiltX]
    [0.0, 4.85, 0.0, 4.2, 3.3, 0.0, 0.06],
    [0.0, 4.85, 0.0, 4.2, 3.3, Math.PI / 3, -0.06],
    [0.0, 4.85, 0.0, 4.2, 3.3, (2 * Math.PI) / 3, 0.05],
    [1.05, 4.55, 0.6, 3.1, 2.5, 0.42, 0.18],
    [-1.05, 4.60, 0.5, 3.1, 2.5, -0.58, -0.16],
    [0.25, 4.50, -1.05, 3.1, 2.5, 1.32, 0.16],
    [-0.65, 5.45, -0.45, 2.9, 2.3, 2.15, -0.22],
    [0.72, 5.35, -0.35, 2.8, 2.2, -1.45, 0.22],
    // Two gently tilted horizontal crown umbrellas so overhead/elevated viaduct views look lush too!
    [0.0, 5.25, 0.0, 4.1, 4.1, 0.35, Math.PI * 0.46],
    [0.15, 4.45, -0.15, 3.8, 3.8, 1.15, -Math.PI * 0.46],
  ];
  for (const [x, y, z, w, h, ry, rx] of cardSpecs) {
    const p = new THREE.PlaneGeometry(w, h);
    p.rotateX(rx);
    p.rotateY(ry);
    p.translate(x, y, z);
    cards.push(p);
  }
  return mergeSimpleGeos(cards);
}

/**
 * Builds a realistic HK KMB/Citybus curbside bus stop shelter (roof + rear glass frame + illuminated panel).
 */
function createBusShelterGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const roof = new THREE.BoxGeometry(1.55, 0.14, 3.6);
  roof.translate(0, 2.55, 0);
  parts.push(roof);
  const back = new THREE.BoxGeometry(0.10, 2.45, 3.4);
  back.translate(0.62, 1.25, 0);
  parts.push(back);
  for (const pz of [-1.62, 1.62]) {
    const col = new THREE.BoxGeometry(0.11, 2.55, 0.11);
    col.translate(0.62, 1.27, pz);
    parts.push(col);
  }
  const bench = new THREE.BoxGeometry(0.42, 0.08, 2.2);
  bench.translate(0.32, 0.52, 0);
  parts.push(bench);
  return mergeSimpleGeos(parts);
}

/**
 * Real Hong Kong Street-View Living Environment:
 * Dynamically populates 8 GPU InstancedMesh pools around the player using real OSM L1 street splines:
 * 1. Iconic cantilevered HK bilingual neon signboards (12-tile HDR emissive atlas, 1 dc!)
 * 2. Neon steel truss brackets (1 dc)
 * 3. HK Transport Dept white steel pedestrian railings (1 dc)
 * 4. Subtropical HK street trees (trunks + alpha-mapped leaf-cluster canopies, 2 dc)
 * 5. KMB bus stop shelters + illuminated route lightboxes (2 dc)
 * 6. Iconic HK orange litter bins (1 dc)
 * 7. Night streetlamp volumetric glow halos (1 dc, visible only Sunset/Night)
 * Total: 8–9 draw calls for hundreds of real-street-view Hong Kong details!
 */
export function createStreetDetailsSystem(roadNet: RoadNetworkData): StreetDetailsHandle {
  const group = new THREE.Group();
  group.name = 'HK_RealStreetView_Props';
  const pbr = getProceduralPbrPack();

  const CELL = 160;
  const segGrid = new Map<string, RoadSegmentData[]>();
  const juncGrid = new Map<string, JunctionData[]>();

  for (const j of roadNet.junctions) {
    const k = `${Math.floor(j.x / CELL)}_${Math.floor(j.z / CELL)}`;
    let arr = juncGrid.get(k);
    if (!arr) { arr = []; juncGrid.set(k, arr); }
    arr.push(j);
  }

  for (const seg of roadNet.segments) {
    if (seg.pts.length < 2 || seg.tunnel || seg.bridge || seg.layer !== 1) continue;
    if (seg.kind === 'service' || seg.kind === 'ramp' || seg.kind === 'expressway') continue;
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const p of seg.pts) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[2] < minZ) minZ = p[2];
      if (p[2] > maxZ) maxZ = p[2];
    }
    const c0x = Math.floor(minX / CELL), c1x = Math.floor(maxX / CELL);
    const c0z = Math.floor(minZ / CELL), c1z = Math.floor(maxZ / CELL);
    for (let cx = c0x; cx <= c1x; cx++) {
      for (let cz = c0z; cz <= c1z; cz++) {
        const k = `${cx}_${cz}`;
        let arr = segGrid.get(k);
        if (!arr) { arr = []; segGrid.set(k, arr); }
        arr.push(seg);
      }
    }
  }

  // --- 1. Cantilevered HK Neon Signboards (12-tile atlas, 1 draw call via InstancedBufferAttribute!) ---
  const MAX_NEONS = 160;
  const { albedo: neonAlb, emissive: neonEmi } = createHkNeonAtlas();
  const neonGeo = new THREE.BoxGeometry(3.4, 1.55, 0.20);
  const tileUvArr = new Float32Array(MAX_NEONS * 4); // [uOff, vOff, uScale, vScale]
  const tileAttr = new THREE.InstancedBufferAttribute(tileUvArr, 4);
  neonGeo.setAttribute('aTileUv', tileAttr);

  const neonMat = new THREE.MeshStandardMaterial({
    map: neonAlb,
    emissiveMap: neonEmi,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.15,
    roughness: 0.32,
    metalness: 0.25,
  });
  neonMat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nattribute vec4 aTileUv;\nvarying vec4 vTileUv;`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>\nvTileUv = aTileUv;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nvarying vec4 vTileUv;`)
      .replace(
        '#include <map_fragment>',
        `#ifdef USE_MAP
          vec2 tileMapUv = vMapUv * vTileUv.zw + vTileUv.xy;
          vec4 sampledDiffuseColor = texture2D( map, tileMapUv );
          diffuseColor *= sampledDiffuseColor;
        #endif`,
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#ifdef USE_EMISSIVEMAP
          vec2 tileEmiUv = vEmissiveMapUv * vTileUv.zw + vTileUv.xy;
          vec4 emissiveColor = texture2D( emissiveMap, tileEmiUv );
          totalEmissiveRadiance *= emissiveColor.rgb;
        #endif`,
      );
  };
  const neonMesh = new THREE.InstancedMesh(neonGeo, neonMat, MAX_NEONS);
  neonMesh.frustumCulled = false;
  neonMesh.count = 0;

  // Steel truss bracket behind each neon sign
  const bracketGeo = mergeSimpleGeos([
    (() => { const g = new THREE.BoxGeometry(1.5, 0.08, 0.08); g.translate(2.35, 0.55, 0); return g; })(),
    (() => { const g = new THREE.BoxGeometry(1.5, 0.08, 0.08); g.translate(2.35, -0.55, 0); return g; })(),
    (() => { const g = new THREE.BoxGeometry(0.12, 1.45, 0.12); g.translate(3.05, 0, 0); return g; })(),
  ]);
  const bracketMat = new THREE.MeshStandardMaterial({
    color: 0x262c34,
    roughness: 0.70,
    metalness: 0.68,
    normalMap: pbr.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.35, 0.35),
    roughnessMap: pbr.brushedMetalRough,
  });
  const bracketMesh = new THREE.InstancedMesh(bracketGeo, bracketMat, MAX_NEONS);
  bracketMesh.frustumCulled = false;
  bracketMesh.count = 0;

  // --- 2. HK White Steel Pedestrian Guardrails ---
  const MAX_RAILS = 420;
  const railGeo = createHkGuardrailGeometry();
  const railMat = new THREE.MeshStandardMaterial({
    color: 0xeaf0f5,
    roughness: 0.36,
    metalness: 0.35,
    normalMap: pbr.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.22, 0.22),
    roughnessMap: pbr.brushedMetalRough,
  });
  const railMesh = new THREE.InstancedMesh(railGeo, railMat, MAX_RAILS);
  railMesh.frustumCulled = false;
  railMesh.receiveShadow = true;
  railMesh.count = 0;

  // --- 3. Subtropical HK Street Trees (trunks + Alpha-Mapped leaf-cluster canopies) ---
  const MAX_TREES = 180;
  const trunkGeo = new THREE.CylinderGeometry(0.16, 0.28, 3.6, 7);
  trunkGeo.translate(0, 1.8, 0);
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x4b3d30, roughness: 0.92, metalness: 0.0 });
  const trunkMesh = new THREE.InstancedMesh(trunkGeo, trunkMat, MAX_TREES);
  trunkMesh.frustumCulled = false;
  trunkMesh.count = 0;

  const canopyGeo = createTreeCanopyGeometry();
  const canopyMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: pbr.leafClusterAlbedo,
    alphaMap: pbr.leafClusterAlpha,
    alphaTest: 0.42,
    side: THREE.DoubleSide,
    roughness: 0.78,
    metalness: 0.0,
    envMapIntensity: 0.42,
  });
  const canopyMesh = new THREE.InstancedMesh(canopyGeo, canopyMat, MAX_TREES);
  canopyMesh.frustumCulled = false;
  canopyMesh.receiveShadow = true;
  canopyMesh.count = 0;

  // --- 4. HK KMB Bus Shelters + Illuminated Route Lightboxes ---
  const MAX_STOPS = 32;
  const shelterGeo = createBusShelterGeometry();
  const shelterMat = new THREE.MeshStandardMaterial({
    color: 0x2a313c,
    roughness: 0.42,
    metalness: 0.58,
    normalMap: pbr.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughnessMap: pbr.brushedMetalRough,
  });
  const shelterMesh = new THREE.InstancedMesh(shelterGeo, shelterMat, MAX_STOPS);
  shelterMesh.frustumCulled = false;
  shelterMesh.count = 0;

  const busTex = createBusLightboxTexture();
  const lightboxGeo = new THREE.BoxGeometry(0.16, 1.65, 0.85);
  lightboxGeo.translate(0.1, 1.25, -1.55);
  const lightboxMat = new THREE.MeshStandardMaterial({
    map: busTex,
    emissiveMap: busTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.22,
    roughness: 0.22,
    metalness: 0.1,
  });
  const lightboxMesh = new THREE.InstancedMesh(lightboxGeo, lightboxMat, MAX_STOPS);
  lightboxMesh.frustumCulled = false;
  lightboxMesh.count = 0;

  // --- 5. Iconic HK Orange Rubbish Bins ---
  const MAX_BINS = 110;
  const binGeo = mergeSimpleGeos([
    (() => { const g = new THREE.CylinderGeometry(0.24, 0.22, 0.88, 8); g.translate(0, 0.44, 0); return g; })(),
    (() => { const g = new THREE.CylinderGeometry(0.26, 0.25, 0.14, 8); g.translate(0, 0.94, 0); return g; })(),
  ]);
  const binMat = new THREE.MeshStandardMaterial({ color: 0xf05a14, roughness: 0.48, metalness: 0.08 });
  const binMesh = new THREE.InstancedMesh(binGeo, binMat, MAX_BINS);
  binMesh.frustumCulled = false;
  binMesh.count = 0;

  // --- 6. Night Streetlamp Volumetric Glow Halos (1 dc, Night & Sunset only!) ---
  const MAX_HALOS = 110;
  const haloTex = createStreetlampHaloTexture();
  const haloGeo = new THREE.PlaneGeometry(5.6, 5.6);
  const haloMat = new THREE.MeshBasicMaterial({
    map: haloTex,
    transparent: true,
    opacity: 0.0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
  });
  const haloMesh = new THREE.InstancedMesh(haloGeo, haloMat, MAX_HALOS);
  haloMesh.frustumCulled = false;
  haloMesh.count = 0;
  haloMesh.visible = false;

  group.add(
    neonMesh,
    bracketMesh,
    railMesh,
    trunkMesh,
    canopyMesh,
    shelterMesh,
    lightboxMesh,
    binMesh,
    haloMesh,
  );

  let enabled = true;
  let lightPreset: LightPreset = 'day';
  let lastBuildX = 1e9;
  let lastBuildZ = 1e9;

  const dummy = new THREE.Object3D();
  const tmpColor = new THREE.Color();
  const treePalette = [0x2a5c32, 0x326b36, 0x24522d, 0x3a7339, 0x2d6134];

  function isNearJunction(x: number, z: number, pad: number): boolean {
    const cx = Math.floor(x / CELL);
    const cz = Math.floor(z / CELL);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = juncGrid.get(`${cx + dx}_${cz + dz}`);
        if (!list) continue;
        for (const j of list) {
          if (Math.hypot(x - j.x, z - j.z) < j.radius + pad) return true;
        }
      }
    }
    return false;
  }

  function rebuildAround(px: number, pz: number): void {
    lastBuildX = px;
    lastBuildZ = pz;

    const RADIUS = 215;
    const cx0 = Math.floor((px - RADIUS) / CELL);
    const cx1 = Math.floor((px + RADIUS) / CELL);
    const cz0 = Math.floor((pz - RADIUS) / CELL);
    const cz1 = Math.floor((pz + RADIUS) / CELL);

    const seenSeg = new Set<number>();
    let nNeon = 0;
    let nRail = 0;
    let nTree = 0;
    let nStop = 0;
    let nBin = 0;
    let nHalo = 0;

    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const list = segGrid.get(`${cx}_${cz}`);
        if (!list) continue;
        for (const seg of list) {
          if (seenSeg.has(seg.id)) continue;
          seenSeg.add(seg.id);

          const isMajor = seg.kind === 'arterial' || seg.kind === 'trunk' || seg.kind === 'secondary' || seg.kind === 'primary';
          const isNeonDistrict = NEON_DISTRICTS.has(seg.chunk);
          const halfW = Math.max(3.4, seg.width * 0.5);

          for (let i = 0; i < seg.pts.length - 1; i++) {
            const a = seg.pts[i];
            const b = seg.pts[i + 1];
            const vx = b[0] - a[0];
            const vy = b[1] - a[1];
            const vz = b[2] - a[2];
            const len = Math.hypot(vx, vz);
            if (len < 4.5) continue;

            // Quick midpoint range test
            const mx = (a[0] + b[0]) * 0.5;
            const mz = (a[2] + b[2]) * 0.5;
            if (Math.hypot(mx - px, mz - pz) > RADIUS + len * 0.5) continue;

            const tx = vx / len;
            const tz = vz / len;
            // Right-hand perpendicular in XZ
            const rx = -tz;
            const rz = tx;
            const yaw = Math.atan2(tx, tz);

            // Step along segment
            const step = 3.6;
            const count = Math.floor(len / step);
            for (let k = 0; k < count; k++) {
              const frac = (k + 0.5) / count;
              const wx = a[0] + vx * frac;
              const wy = a[1] + vy * frac;
              const wz = a[2] + vz * frac;
              const dist = Math.hypot(wx - px, wz - pz);
              if (dist > RADIUS) continue;
              if (wy < 3.0 || wy > 28.0) continue;

              const h = hash2(Math.round(wx * 0.5), Math.round(wz * 0.5));
              const nearJ = isNearJunction(wx, wz, 10.5);

              // A) HK White Steel Pedestrian Guardrails along major urban kerbs
              if (isMajor && !nearJ && nRail < MAX_RAILS && h > 0.22) {
                for (const side of [-1, 1]) {
                  if (nRail >= MAX_RAILS) break;
                  const gx = wx + rx * side * (halfW + 0.62);
                  const gz = wz + rz * side * (halfW + 0.62);
                  dummy.position.set(gx, wy, gz);
                  dummy.rotation.set(0, yaw, 0);
                  dummy.scale.set(1, 1, 1);
                  dummy.updateMatrix();
                  railMesh.setMatrixAt(nRail++, dummy.matrix);
                }
              }

              // B) Iconic Hong Kong Cantilevered Bilingual Neon Signboards
              if (isNeonDistrict && !nearJ && nNeon < MAX_NEONS && k % 4 === 1 && h > 0.42) {
                const side = h > 0.71 ? 1 : -1;
                const nx = wx + rx * side * (halfW + 2.35);
                const nz = wz + rz * side * (halfW + 2.35);
                const signY = wy + 5.3 + hash2(wx * 0.13, wz * 0.17) * 5.8;
                const signScale = 0.85 + hash2(wx * 0.21, wz * 0.09) * 0.52;

                // Orient perpendicularly across the sidewalk so drivers read it cleanly down the street!
                const faceYaw = yaw + (side > 0 ? 0 : Math.PI);
                dummy.position.set(nx, signY, nz);
                dummy.rotation.set(0, faceYaw, 0);
                dummy.scale.set(signScale, signScale, 1.0);
                dummy.updateMatrix();
                neonMesh.setMatrixAt(nNeon, dummy.matrix);
                bracketMesh.setMatrixAt(nNeon, dummy.matrix);

                const tileIdx = Math.floor(hash2(wx * 0.37, wz * 0.41) * HK_NEON_SIGNS.length) % HK_NEON_SIGNS.length;
                const col = tileIdx % 4;
                const row = 2 - Math.floor(tileIdx / 4);
                tileUvArr[nNeon * 4 + 0] = col * 0.25;
                tileUvArr[nNeon * 4 + 1] = row / 3;
                tileUvArr[nNeon * 4 + 2] = 0.25;
                tileUvArr[nNeon * 4 + 3] = 1 / 3;
                nNeon++;
              }

              // C) Subtropical HK Street Trees along urban sidewalks
              if (!nearJ && nTree < MAX_TREES && k % 6 === 2 && h < 0.56) {
                const side = k % 12 === 2 ? 1 : -1;
                const trX = wx + rx * side * (halfW + 2.15);
                const trZ = wz + rz * side * (halfW + 2.15);
                const sc = 0.78 + hash2(trX * 0.2, trZ * 0.2) * 0.52;
                const tYaw = hash2(trX, trZ) * Math.PI * 2;
                dummy.position.set(trX, wy, trZ);
                dummy.rotation.set(0, tYaw, 0);
                dummy.scale.set(sc, sc * (0.9 + h * 0.28), sc);
                dummy.updateMatrix();
                trunkMesh.setMatrixAt(nTree, dummy.matrix);
                canopyMesh.setMatrixAt(nTree, dummy.matrix);
                const cHex = treePalette[Math.floor(h * 100) % treePalette.length];
                tmpColor.setHex(cHex);
                canopyMesh.setColorAt(nTree, tmpColor);
                nTree++;
              }

              // D) KMB Bus Stop Shelters + Illuminated Route Lightboxes (major roads, LHT left kerb)
              if (isMajor && !nearJ && nStop < MAX_STOPS && k % 14 === 5 && h > 0.58) {
                const side = -1; // Left kerb for LHT
                const sx = wx + rx * side * (halfW + 1.65);
                const sz = wz + rz * side * (halfW + 1.65);
                dummy.position.set(sx, wy, sz);
                dummy.rotation.set(0, yaw + Math.PI, 0);
                dummy.scale.set(1, 1, 1);
                dummy.updateMatrix();
                shelterMesh.setMatrixAt(nStop, dummy.matrix);
                lightboxMesh.setMatrixAt(nStop, dummy.matrix);
                nStop++;
              }

              // E) Iconic HK Orange Rubbish Bins
              if (!nearJ && nBin < MAX_BINS && k % 8 === 0 && h > 0.55) {
                const side = h > 0.78 ? 1 : -1;
                const bx = wx + rx * side * (halfW + 1.12);
                const bz = wz + rz * side * (halfW + 1.12);
                dummy.position.set(bx, wy, bz);
                dummy.rotation.set(0, yaw, 0);
                dummy.scale.set(1, 1, 1);
                dummy.updateMatrix();
                binMesh.setMatrixAt(nBin++, dummy.matrix);
              }

              // F) Night Streetlamp Atmospheric Glow Halos
              if (isMajor && nHalo < MAX_HALOS && k % 7 === 3) {
                const side = k % 14 === 3 ? -1 : 1;
                const hx = wx + rx * side * (halfW + 0.35);
                const hz = wz + rz * side * (halfW + 0.35);
                dummy.position.set(hx, wy + 7.2, hz);
                // Orient facing along the road so drivers see soft atmospheric sodium lamp glow
                dummy.rotation.set(0, yaw, 0);
                dummy.scale.set(1, 1, 1);
                dummy.updateMatrix();
                haloMesh.setMatrixAt(nHalo++, dummy.matrix);
              }
            }
          }
        }
      }
    }

    neonMesh.count = nNeon;
    bracketMesh.count = nNeon;
    railMesh.count = nRail;
    trunkMesh.count = nTree;
    canopyMesh.count = nTree;
    shelterMesh.count = nStop;
    lightboxMesh.count = nStop;
    binMesh.count = nBin;
    haloMesh.count = nHalo;

    neonMesh.instanceMatrix.needsUpdate = true;
    tileAttr.needsUpdate = true;
    bracketMesh.instanceMatrix.needsUpdate = true;
    railMesh.instanceMatrix.needsUpdate = true;
    trunkMesh.instanceMatrix.needsUpdate = true;
    canopyMesh.instanceMatrix.needsUpdate = true;
    if (canopyMesh.instanceColor) canopyMesh.instanceColor.needsUpdate = true;
    shelterMesh.instanceMatrix.needsUpdate = true;
    lightboxMesh.instanceMatrix.needsUpdate = true;
    binMesh.instanceMatrix.needsUpdate = true;
    haloMesh.instanceMatrix.needsUpdate = true;
  }

  function setLightingPreset(preset: LightPreset): void {
    lightPreset = preset;
    if (preset === 'night') {
      neonMat.emissiveIntensity = 3.8;
      lightboxMat.emissiveIntensity = 2.25;
      haloMat.opacity = 0.44;
      haloMesh.visible = enabled;
    } else if (preset === 'sunset') {
      neonMat.emissiveIntensity = 1.55;
      lightboxMat.emissiveIntensity = 1.05;
      haloMat.opacity = 0.16;
      haloMesh.visible = enabled;
    } else {
      neonMat.emissiveIntensity = 0.12;
      lightboxMat.emissiveIntensity = 0.16;
      haloMat.opacity = 0.0;
      haloMesh.visible = false;
    }
  }

  function setEnabled(next: boolean): void {
    enabled = next;
    group.visible = next;
    haloMesh.visible = next && (lightPreset === 'night' || lightPreset === 'sunset');
  }

  function update(px: number, pz: number, simTime: number): void {
    if (!enabled) return;
    if (Math.hypot(px - lastBuildX, pz - lastBuildZ) > 42.0) {
      rebuildAround(px, pz);
    }
    // Subtle alive HK neon hum flicker at night
    if (lightPreset === 'night') {
      neonMat.emissiveIntensity = 3.75 + Math.sin(simTime * 11.0) * 0.10 + Math.sin(simTime * 23.0) * 0.06;
    }
  }

  function dispose(): void {
    neonGeo.dispose();
    neonMat.dispose();
    neonAlb.dispose();
    neonEmi.dispose();
    bracketGeo.dispose();
    bracketMat.dispose();
    railGeo.dispose();
    railMat.dispose();
    trunkGeo.dispose();
    trunkMat.dispose();
    canopyGeo.dispose();
    canopyMat.dispose();
    shelterGeo.dispose();
    shelterMat.dispose();
    lightboxGeo.dispose();
    lightboxMat.dispose();
    busTex.dispose();
    binGeo.dispose();
    binMat.dispose();
    haloGeo.dispose();
    haloMat.dispose();
    haloTex.dispose();
  }

  setLightingPreset('day');
  return { group, setEnabled, setLightingPreset, update, dispose };
}
