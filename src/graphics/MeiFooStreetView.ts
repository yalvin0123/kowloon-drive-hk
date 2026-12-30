import * as THREE from 'three';
import type { RoadNetworkData } from '../physics/SpatialRoadTracker';
import type { LightPreset } from '../types';
import { getProceduralPbrPack } from './PbrTextures';

export interface MeiFooStreetViewHandle {
  group: THREE.Group;
  setLightingPreset: (preset: LightPreset) => void;
  update: (px: number, pz: number) => void;
  dispose: () => void;
}

// Bounding zone covering Mei Foo Interchange, Lai Chi Kok Bridge, Mei Lai Rd, Cheung Sha Wan Rd & Castle Peak Rd
const MF_MIN_X = -3840;
const MF_MAX_X = -2160;
const MF_MIN_Z = -3240;
const MF_MAX_Z = -2240;
const MF_CENTER_X = -2860;
const MF_CENTER_Z = -2560;

function mergeGeos(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  let total = 0;
  const list = geos.map((g) => (g.index ? g.toNonIndexed() : g));
  for (const g of list) total += g.attributes.position.count;

  const pos = new Float32Array(total * 3);
  const norm = new Float32Array(total * 3);
  const uv = new Float32Array(total * 2);

  let off = 0;
  for (const g of list) {
    const p = g.attributes.position;
    const n = g.attributes.normal;
    const u = g.attributes.uv;
    for (let i = 0; i < p.count; i++) {
      const i3 = (off + i) * 3;
      pos[i3] = p.getX(i);
      pos[i3 + 1] = p.getY(i);
      pos[i3 + 2] = p.getZ(i);
      if (n) {
        norm[i3] = n.getX(i);
        norm[i3 + 1] = n.getY(i);
        norm[i3 + 2] = n.getZ(i);
      }
      if (u) {
        const i2 = (off + i) * 2;
        uv[i2] = u.getX(i);
        uv[i2 + 1] = u.getY(i);
      }
    }
    off += p.count;
    g.dispose();
  }

  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(norm, 3));
  out.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  return out;
}

/**
 * Builds the iconic Mei Foo 3-rail forest-green painted steel viaduct parapet unit (4.0m span)
 * observed across Kwai Chung Rd, Cheung Sha Wan Rd Flyover, and Route 5 Mei Foo ramps (photos 009/028/033/064/097).
 */
function createGreenParapetUnitGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  // Top, upper-mid, lower-mid horizontal rectangular steel rails
  for (const ry of [1.08, 0.72, 0.36]) {
    const rail = new THREE.BoxGeometry(0.11, 0.095, 4.02);
    rail.translate(0, ry, 0);
    parts.push(rail);
  }
  // Vertical heavy steel I-posts + bolted baseplates
  for (const rz of [-1.65, 0.0, 1.65]) {
    const post = new THREE.BoxGeometry(0.13, 1.15, 0.12);
    post.translate(0, 0.575, rz);
    parts.push(post);
    const base = new THREE.BoxGeometry(0.24, 0.07, 0.24);
    base.translate(0, 0.035, rz);
    parts.push(base);
  }
  return mergeGeos(parts);
}

/**
 * Builds the sage-green solid acoustic/privacy baffle panel along Mei Foo Sun Chuen podium curves (photos 064/097).
 */
function createSageBaffleUnitGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const panel = new THREE.BoxGeometry(0.08, 1.32, 3.96);
  panel.translate(0, 0.68, 0);
  parts.push(panel);
  const topCap = new THREE.BoxGeometry(0.12, 0.06, 4.0);
  topCap.translate(0, 1.35, 0);
  parts.push(topCap);
  for (const rz of [-1.96, 1.96]) {
    const rib = new THREE.BoxGeometry(0.12, 1.34, 0.07);
    rib.translate(0, 0.68, rz);
    parts.push(rib);
  }
  return mergeGeos(parts);
}

/**
 * Builds a single iconic silver-grey Hong Kong Warren Steel Truss Pedestrian Footbridge
 * matching photos 023, 074, 076 (covered truss deck, diagonal Warren struts, overhead roof, cylindrical piers).
 */
function buildWarrenTrussFootbridge(
  spanLen: number,
  width: number,
  clearanceY: number,
  pierDropY: number,
): { steelGeo: THREE.BufferGeometry; concreteGeo: THREE.BufferGeometry } {
  const steel: THREE.BufferGeometry[] = [];
  const conc: THREE.BufferGeometry[] = [];
  const h = 3.15;
  const halfW = width * 0.5;
  const halfL = spanLen * 0.5;

  // Lower deck box beam + upper roof deck
  const deck = new THREE.BoxGeometry(spanLen, 0.58, width + 0.5);
  deck.translate(0, clearanceY + 0.29, 0);
  steel.push(deck);

  const roof = new THREE.BoxGeometry(spanLen + 0.6, 0.30, width + 0.9);
  roof.translate(0, clearanceY + h + 0.45, 0);
  steel.push(roof);

  // Side lower & upper chords + handrails
  for (const sz of [-halfW, halfW]) {
    const lowChord = new THREE.BoxGeometry(spanLen, 0.32, 0.28);
    lowChord.translate(0, clearanceY + 0.68, sz);
    steel.push(lowChord);

    const hiChord = new THREE.BoxGeometry(spanLen, 0.30, 0.28);
    hiChord.translate(0, clearanceY + h + 0.22, sz);
    steel.push(hiChord);

    const midRail = new THREE.BoxGeometry(spanLen, 0.09, 0.08);
    midRail.translate(0, clearanceY + 1.55, sz * 0.94);
    steel.push(midRail);
  }

  // Diagonal Warren truss web struts along both sides
  const bays = Math.max(4, Math.round(spanLen / 4.2));
  const bayLen = spanLen / bays;
  const diagLen = Math.hypot(bayLen * 0.5, h - 0.55);
  const diagAng = Math.atan2(h - 0.55, bayLen * 0.5);

  for (let i = 0; i < bays; i++) {
    const x0 = -halfL + i * bayLen;
    const xMid = x0 + bayLen * 0.5;
    for (const sz of [-halfW, halfW]) {
      const d1 = new THREE.BoxGeometry(diagLen, 0.22, 0.22);
      d1.rotateZ(diagAng);
      d1.translate(x0 + bayLen * 0.25, clearanceY + 0.65 + (h - 0.55) * 0.5, sz);
      steel.push(d1);

      const d2 = new THREE.BoxGeometry(diagLen, 0.22, 0.22);
      d2.rotateZ(-diagAng);
      d2.translate(xMid + bayLen * 0.25, clearanceY + 0.65 + (h - 0.55) * 0.5, sz);
      steel.push(d2);
    }
    // Overhead cross-frame tie
    const tie = new THREE.BoxGeometry(0.22, 0.22, width);
    tie.translate(xMid, clearanceY + h + 0.16, 0);
    steel.push(tie);
  }

  // Thick cylindrical grey concrete support piers at both abutments
  const pierH = clearanceY + 0.2 - pierDropY;
  for (const px of [-halfL + 1.6, halfL - 1.6]) {
    const pier = new THREE.CylinderGeometry(0.85, 0.92, pierH, 14);
    pier.translate(px, pierDropY + pierH * 0.5, 0);
    conc.push(pier);

    const cap = new THREE.BoxGeometry(2.4, 0.72, width + 0.8);
    cap.translate(px, clearanceY - 0.1, 0);
    conc.push(cap);
  }

  return { steelGeo: mergeGeos(steel), concreteGeo: mergeGeos(conc) };
}

/**
 * Procedural 1024×1024 Mei Foo HK Road-Surface Stencil Atlas (2×3 tiles):
 *   Tile 0: "SLOW / 慢駛" (photo 033)
 *   Tile 1: "50" HK Speed Limit Roundel (photo 048/063)
 *   Tile 2: "END OF BUS LANE / 巴士線終止" (photo 093)
 *   Tile 3: "LAI CHI KOK / 荔枝角" + arrow (photo 033)
 *   Tile 4: "KWAI CHUNG / 葵涌" + arrow (photo 009/076)
 *   Tile 5: Bold Yellow Diagonal Crosswalk / Box Junction Stripes (photo 074/091)
 */
function createMeiFooRoadMarkingsAtlas(): THREE.CanvasTexture {
  const cols = 2;
  const rows = 3;
  const cw = 512;
  const ch = 340;
  const c = document.createElement('canvas');
  c.width = cols * cw;
  c.height = rows * ch;
  const ctx = c.getContext('2d')!;
  ctx.clearRect(0, 0, c.width, c.height);

  const paintCell = (idx: number, fn: (ox: number, oy: number) => void) => {
    const ox = (idx % cols) * cw;
    const oy = Math.floor(idx / cols) * ch;
    ctx.save();
    fn(ox, oy);
    ctx.restore();
  };

  const paintWhite = '#e8ecf0';

  // Tile 0: SLOW / 慢駛
  paintCell(0, (ox, oy) => {
    ctx.fillStyle = paintWhite;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 84px sans-serif';
    ctx.fillText('SLOW', ox + cw * 0.5, oy + 96);
    ctx.font = '900 132px "PingFang HK", "Noto Sans TC", sans-serif';
    ctx.fillText('慢 駛', ox + cw * 0.5, oy + 236);
  });

  // Tile 1: 50 Speed Marking
  paintCell(1, (ox, oy) => {
    ctx.strokeStyle = paintWhite;
    ctx.lineWidth = 18;
    ctx.beginPath();
    ctx.ellipse(ox + cw * 0.5, oy + ch * 0.5, 118, 146, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = paintWhite;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 132px sans-serif';
    ctx.fillText('50', ox + cw * 0.5, oy + ch * 0.52);
  });

  // Tile 2: END OF BUS LANE / 巴士線終止
  paintCell(2, (ox, oy) => {
    ctx.fillStyle = paintWhite;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 44px sans-serif';
    ctx.fillText('END OF', ox + cw * 0.5, oy + 62);
    ctx.fillText('BUS LANE', ox + cw * 0.5, oy + 118);
    ctx.font = '900 66px "PingFang HK", "Noto Sans TC", sans-serif';
    ctx.fillText('巴 士 線', ox + cw * 0.5, oy + 206);
    ctx.fillText('終 止', ox + cw * 0.5, oy + 286);
  });

  // Tile 3: LAI CHI KOK / 荔枝角 + Up Arrow
  paintCell(3, (ox, oy) => {
    ctx.fillStyle = paintWhite;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // White arrow top
    ctx.beginPath();
    ctx.moveTo(ox + cw * 0.5, oy + 20);
    ctx.lineTo(ox + cw * 0.5 + 42, oy + 82);
    ctx.lineTo(ox + cw * 0.5 + 16, oy + 82);
    ctx.lineTo(ox + cw * 0.5 + 16, oy + 132);
    ctx.lineTo(ox + cw * 0.5 - 16, oy + 132);
    ctx.lineTo(ox + cw * 0.5 - 16, oy + 82);
    ctx.lineTo(ox + cw * 0.5 - 42, oy + 82);
    ctx.closePath();
    ctx.fill();
    ctx.font = '900 46px sans-serif';
    ctx.fillText('LAI CHI KOK', ox + cw * 0.5, oy + 188);
    ctx.font = '900 84px "PingFang HK", "Noto Sans TC", sans-serif';
    ctx.fillText('荔枝角', ox + cw * 0.5, oy + 278);
  });

  // Tile 4: KWAI CHUNG / 葵涌 + Up Arrow
  paintCell(4, (ox, oy) => {
    ctx.fillStyle = paintWhite;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.beginPath();
    ctx.moveTo(ox + cw * 0.5, oy + 20);
    ctx.lineTo(ox + cw * 0.5 + 42, oy + 82);
    ctx.lineTo(ox + cw * 0.5 + 16, oy + 82);
    ctx.lineTo(ox + cw * 0.5 + 16, oy + 132);
    ctx.lineTo(ox + cw * 0.5 - 16, oy + 132);
    ctx.lineTo(ox + cw * 0.5 - 16, oy + 82);
    ctx.lineTo(ox + cw * 0.5 - 42, oy + 82);
    ctx.closePath();
    ctx.fill();
    ctx.font = '900 46px sans-serif';
    ctx.fillText('KWAI CHUNG', ox + cw * 0.5, oy + 188);
    ctx.font = '900 88px "PingFang HK", "Noto Sans TC", sans-serif';
    ctx.fillText('葵 涌', ox + cw * 0.5, oy + 278);
  });

  // Tile 5: Bold HK Yellow Diagonal Crosswalk / Yellow Box Junction
  paintCell(5, (ox, oy) => {
    ctx.strokeStyle = '#eab308';
    ctx.lineWidth = 14;
    ctx.strokeRect(ox + 18, oy + 18, cw - 36, ch - 36);
    ctx.fillStyle = '#eab308';
    for (let x = 36; x < cw - 36; x += 58) {
      ctx.fillRect(ox + x, oy + 26, 28, ch - 52);
    }
  });

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural 1024×512 Mei Foo Authentic HK Blue Highway Signs & Transport Facility Banners Atlas (2×2):
 *   Tile 0: Blue HK Board — Mong Kok 旺角 / Hong Kong 香港 / Kwai Chung 葵涌 (photo 076)
 *   Tile 1: Blue HK Board — Mong Kok 旺角 / Hong Kong 香港 / Hong Kong (W) 香港(西) WHC (photo 039)
 *   Tile 2: White/Black Street Plaque — Mei Lai Road 美荔道 / Cheung Sha Wan Rd 長沙灣道 (photo 074)
 *   Tile 3: Yellow HK Public Transport Facility — 嚴禁吸煙 No Smoking $1,500 (photo 091/093)
 */
function createMeiFooSignsAtlas(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0f2544';
  ctx.fillRect(0, 0, 1024, 512);

  // Tile 0 (top-left): HK Blue Directional Split Sign (photo 076)
  const drawBlueSign = (ox: number, oy: number, lines: [string, string][], hasTunnel: boolean) => {
    ctx.save();
    ctx.fillStyle = '#0c4da2';
    ctx.fillRect(ox + 10, oy + 10, 492, 236);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 7;
    ctx.strokeRect(ox + 16, oy + 16, 480, 224);

    // Diagrammatic white HK road arrow on left
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 14;
    ctx.beginPath();
    ctx.moveTo(ox + 78, oy + 220);
    ctx.lineTo(ox + 78, oy + 48);
    ctx.moveTo(ox + 78, oy + 150);
    ctx.lineTo(ox + 146, oy + 105);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    lines.forEach(([en, zh], idx) => {
      const y = oy + 54 + idx * 66;
      ctx.font = '800 28px -apple-system, BlinkMacSystemFont, sans-serif';
      ctx.fillText(en, ox + 170, y - 12);
      ctx.font = '800 28px "PingFang HK", "Noto Sans TC", sans-serif';
      ctx.fillText(zh, ox + 170, y + 18);
    });
    if (hasTunnel) {
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 4;
      ctx.strokeRect(ox + 412, oy + 168, 66, 48);
      ctx.beginPath();
      ctx.arc(ox + 445, oy + 206, 20, Math.PI, 0);
      ctx.stroke();
    }
    ctx.restore();
  };

  drawBlueSign(
    0,
    0,
    [
      ['Mong Kok', '旺角'],
      ['Hong Kong', '香港'],
      ['Kwai Chung', '葵涌'],
    ],
    false,
  );
  drawBlueSign(
    512,
    0,
    [
      ['Mong Kok', '旺角'],
      ['Hong Kong', '香港'],
      ['Hong Kong (W)', '香港(西)'],
    ],
    true,
  );

  // Tile 2 (bottom-left): Iconic White HK Street Name Sign (Mei Lai Road 美荔道)
  ctx.save();
  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(10, 266, 492, 236);
  ctx.strokeStyle = '#0f172a';
  ctx.lineWidth = 10;
  ctx.strokeRect(18, 274, 476, 220);
  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 54px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('Mei Lai Road', 256, 344);
  ctx.font = '900 66px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText('美 荔 道', 256, 430);
  ctx.restore();

  // Tile 3 (bottom-right): Iconic Yellow Mei Foo Bus Terminus "嚴禁吸煙 No Smoking $1,500" Banner (photo 091/093)
  ctx.save();
  ctx.fillStyle = '#facc15';
  ctx.fillRect(522, 266, 492, 236);
  ctx.strokeStyle = '#1f2937';
  ctx.lineWidth = 8;
  ctx.strokeRect(530, 274, 476, 220);
  ctx.fillStyle = '#111827';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '800 24px "PingFang HK", sans-serif';
  ctx.fillText('此公共交通設施', 768, 308);
  ctx.font = '900 68px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText('嚴 禁 吸 煙', 768, 376);
  ctx.font = '800 24px sans-serif';
  ctx.fillText('No Smoking · Fixed Penalty $1,500', 768, 448);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural Mei Foo MTR Exit Kiosk signage texture (silver-sage panel + iconic red circular MTR logo, photo 093).
 */
function createMtrMeiFooTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#9bb5ad'; // Iconic Mei Foo MTR Exit sage-silver cladding (photo 093)
  ctx.fillRect(0, 0, 512, 256);
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, 504, 248);

  // Iconic Red Circular MTR Emblem
  const cx = 96, cy = 128, r = 56;
  ctx.fillStyle = '#c8102e';
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 9;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(cx, cy - 30);
  ctx.lineTo(cx, cy + 30);
  ctx.moveTo(cx - 26, cy - 22);
  ctx.quadraticCurveTo(cx, cy - 6, cx + 26, cy - 22);
  ctx.moveTo(cx - 26, cy + 22);
  ctx.quadraticCurveTo(cx, cy + 6, cx + 26, cy + 22);
  ctx.stroke();

  ctx.fillStyle = '#0f172a';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = '900 58px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText('美孚站  Exit A', 176, 102);
  ctx.font = '800 34px -apple-system, BlinkMacSystemFont, sans-serif';
  ctx.fillText('Mei Foo Station', 176, 168);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Procedural floral-decorated cylindrical viaduct column texture matching Mei Lai Rd / Mei Foo Bus Terminus (photo 091).
 */
function createFloralPillarTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 512;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#b9b8b0';
  ctx.fillRect(0, 0, 256, 512);
  // Subtle concrete horizontal form lines
  ctx.fillStyle = 'rgba(0,0,0,0.06)';
  for (let y = 0; y < 512; y += 64) ctx.fillRect(0, y, 256, 3);
  // Iconic pink/magenta/green floral community art mural near pillar top & base (photo 091)
  const petals = ['#e11d48', '#f43f5e', '#fb7185', '#15803d', '#22c55e', '#f59e0b'];
  for (let i = 0; i < 48; i++) {
    const x = (i * 47) % 256;
    const y = i < 32 ? 22 + ((i * 29) % 135) : 385 + ((i * 23) % 95);
    ctx.fillStyle = petals[i % petals.length];
    ctx.beginPath();
    ctx.arc(x, y, 8 + (i % 7), 0, Math.PI * 2);
    ctx.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function patchInstancedTileUv(mat: THREE.MeshStandardMaterial | THREE.MeshBasicMaterial): void {
  mat.onBeforeCompile = (shader) => {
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
      );
  };
}

/**
 * Authentic Mei Foo Street-View Hero Upgrade built directly from the 101 Mei Foo Street View reference photos:
 * - Forest-green 3-rail steel flyover parapets & sage-green Mei Foo Sun Chuen podium sound baffles
 * - Twin gleaming steel bridge expansion joints on elevated viaducts
 * - Authentic HK bilingual road markings ("SLOW 慢駛", "50", "END OF BUS LANE 巴士線終止", "LAI CHI KOK 荔枝角", "KWAI CHUNG 葵涌", yellow crosswalks)
 * - Iconic Silver-Grey Warren Steel Truss Footbridges (Cheung Sha Wan Rd × Mei Lai Rd, Castle Peak Rd, Kwai Chung Rd)
 * - Mei Foo Bus Terminus under Lai Chi Kok Bridge (curved dark-green canopies, floral viaduct pillars, yellow No Smoking banners, MTR Exit A kiosk)
 * - Authentic HK Blue Directional Highway Boards & Yellow Reflective Gore Bollards
 * Budget: ~9 draw calls when inside Mei Foo, 0 draw calls anywhere else!
 */
export function createMeiFooStreetView(roadNet: RoadNetworkData): MeiFooStreetViewHandle {
  const group = new THREE.Group();
  group.name = 'MeiFoo_StreetView_Hero';
  const pbr = getProceduralPbrPack();

  // --- 1. Forest-Green Steel Flyover Parapets + Alpha-Mapped Diamond Wire-Mesh Screen + Sage Baffles + Expansion Joints ---
  const MAX_PARAPETS = 920;
  const MAX_BAFFLES = 220;
  const MAX_JOINTS = 160;
  const MAX_MARKINGS = 72;

  const parapetGeo = createGreenParapetUnitGeo();
  const parapetMat = new THREE.MeshStandardMaterial({
    color: 0x2d6243, // Exact Mei Foo forest-green steel bridge railing (photos 009/028/033/064/097)
    roughness: 0.44,
    metalness: 0.45,
    normalMap: pbr.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughnessMap: pbr.brushedMetalRough,
  });
  const parapetMesh = new THREE.InstancedMesh(parapetGeo, parapetMat, MAX_PARAPETS);
  parapetMesh.frustumCulled = false;
  parapetMesh.receiveShadow = true;

  // Alpha-Mapped Diamond Safety Wire-Mesh Screen spanning between the forest-green viaduct rails (photo 097)
  const wireMeshGeo = new THREE.PlaneGeometry(3.96, 0.72);
  wireMeshGeo.rotateY(Math.PI / 2);
  wireMeshGeo.translate(0, 0.72, 0);
  const wireUv = wireMeshGeo.attributes.uv;
  for (let i = 0; i < wireUv.count; i++) {
    wireUv.setXY(i, wireUv.getX(i) * 5.0, wireUv.getY(i) * 1.15);
  }
  const wireMeshMat = new THREE.MeshStandardMaterial({
    color: 0x3b6e50,
    alphaMap: pbr.wireMeshAlpha,
    alphaTest: 0.35,
    side: THREE.DoubleSide,
    roughness: 0.48,
    metalness: 0.46,
  });
  const wireMeshInst = new THREE.InstancedMesh(wireMeshGeo, wireMeshMat, MAX_PARAPETS);
  wireMeshInst.frustumCulled = false;

  const baffleGeo = createSageBaffleUnitGeo();
  const baffleMat = new THREE.MeshStandardMaterial({
    color: 0x6ba178, // Iconic Mei Foo Sun Chuen sage-green acoustic screen (photo 064)
    roughness: 0.60,
    metalness: 0.16,
    normalMap: pbr.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.18, 0.18),
  });
  const baffleMesh = new THREE.InstancedMesh(baffleGeo, baffleMat, MAX_BAFFLES);
  baffleMesh.frustumCulled = false;

  const jointGeo = mergeGeos([
    (() => { const g = new THREE.BoxGeometry(1.0, 0.025, 0.14); g.translate(0, 0.014, -0.14); return g; })(),
    (() => { const g = new THREE.BoxGeometry(1.0, 0.025, 0.14); g.translate(0, 0.014, 0.14); return g; })(),
  ]);
  const jointMat = new THREE.MeshStandardMaterial({
    color: 0xbec7d2,
    roughness: 0.24,
    metalness: 0.85,
    normalMap: pbr.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.24, 0.24),
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
  });
  const jointMesh = new THREE.InstancedMesh(jointGeo, jointMat, MAX_JOINTS);
  jointMesh.frustumCulled = false;

  // --- 2. Bilingual HK Road-Surface Markings Atlas (1 instanced draw call!) ---
  const markAtlas = createMeiFooRoadMarkingsAtlas();
  const markGeo = new THREE.PlaneGeometry(3.4, 5.2);
  markGeo.rotateX(-Math.PI / 2);
  const markUvArr = new Float32Array(MAX_MARKINGS * 4);
  const markUvAttr = new THREE.InstancedBufferAttribute(markUvArr, 4);
  markGeo.setAttribute('aTileUv', markUvAttr);
  const markMat = new THREE.MeshStandardMaterial({
    map: markAtlas,
    transparent: true,
    alphaTest: 0.08,
    roughness: 0.82,
    metalness: 0.0,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
    polygonOffsetUnits: -6,
  });
  patchInstancedTileUv(markMat);
  const markMesh = new THREE.InstancedMesh(markGeo, markMat, MAX_MARKINGS);
  markMesh.frustumCulled = false;

  // Populate parapets, sage baffles, bridge joints, and road stencil markings along real Mei Foo OSM splines!
  const dummy = new THREE.Object3D();
  dummy.rotation.order = 'YXZ';
  let nParapet = 0;
  let nBaffle = 0;
  let nJoint = 0;
  let nMark = 0;

  const setMarkTile = (idx: number, tileIdx: number) => {
    const col = tileIdx % 2;
    const row = 2 - Math.floor(tileIdx / 2);
    markUvArr[idx * 4 + 0] = col * 0.5;
    markUvArr[idx * 4 + 1] = row / 3;
    markUvArr[idx * 4 + 2] = 0.5;
    markUvArr[idx * 4 + 3] = 1 / 3;
  };

  for (const seg of roadNet.segments) {
    if (seg.pts.length < 2 || seg.tunnel) continue;
    const pMid = seg.pts[Math.floor(seg.pts.length * 0.5)];
    if (pMid[0] < MF_MIN_X || pMid[0] > MF_MAX_X || pMid[2] < MF_MIN_Z || pMid[2] > MF_MAX_Z) continue;

    const isElev = seg.layer >= 2 || seg.bridge;
    const isPodiumCurve =
      isElev &&
      pMid[0] >= -2980 &&
      pMid[0] <= -2380 &&
      pMid[2] >= -2560 &&
      pMid[2] <= -2370;
    const isRamp = seg.kind === 'ramp' || /interchange/i.test(seg.nameEn);
    const halfW = Math.max(3.2, seg.width * 0.5);

    let distSinceJoint = 14;
    let placedMarkOnSeg = false;

    for (let i = 0; i < seg.pts.length - 1; i++) {
      const a = seg.pts[i];
      const b = seg.pts[i + 1];
      const vx = b[0] - a[0];
      const vy = b[1] - a[1];
      const vz = b[2] - a[2];
      const horiz = Math.hypot(vx, vz);
      if (horiz < 2.5) continue;

      const tx = vx / horiz;
      const tz = vz / horiz;
      const rx = -tz;
      const rz = tx;
      const yaw = Math.atan2(tx, tz);
      const pitch = -Math.atan2(vy, horiz);

      // A) Elevated Mei Foo Forest-Green 3-Rail Parapets & Podium Sage Acoustic Panels
      if (isElev && a[1] >= 7.2 && b[1] >= 7.2) {
        const steps = Math.max(1, Math.floor(horiz / 4.2));
        for (let k = 0; k < steps; k++) {
          const t = (k + 0.5) / steps;
          const wx = a[0] + vx * t;
          const wy = a[1] + vy * t;
          const wz = a[2] + vz * t;

          for (const side of [-1, 1]) {
            const px = wx + rx * side * (halfW + 0.22);
            const pz = wz + rz * side * (halfW + 0.22);
            dummy.position.set(px, wy, pz);
            dummy.rotation.set(pitch, yaw, 0);
            dummy.scale.set(1, 1, 1);
            dummy.updateMatrix();
            if (isPodiumCurve && side === -1 && nBaffle < MAX_BAFFLES) {
              baffleMesh.setMatrixAt(nBaffle++, dummy.matrix);
            } else if (nParapet < MAX_PARAPETS) {
              parapetMesh.setMatrixAt(nParapet, dummy.matrix);
              wireMeshInst.setMatrixAt(nParapet, dummy.matrix);
              nParapet++;
            }
          }
        }

        // B) Gleaming Twin Steel Bridge Expansion Joints every ~38m on elevated spans
        distSinceJoint += horiz;
        if (distSinceJoint >= 38 && nJoint < MAX_JOINTS) {
          distSinceJoint = 0;
          const mx = (a[0] + b[0]) * 0.5;
          const my = (a[1] + b[1]) * 0.5 + 0.025;
          const mz = (a[2] + b[2]) * 0.5;
          dummy.position.set(mx, my, mz);
          dummy.rotation.set(pitch, yaw, 0);
          dummy.scale.set(seg.width * 0.96, 1, 1);
          dummy.updateMatrix();
          jointMesh.setMatrixAt(nJoint++, dummy.matrix);
        }
      }

      // C) Authentic Bilingual Mei Foo Road-Surface Stencils (SLOW 慢駛, 50, LAI CHI KOK, KWAI CHUNG)
      if (!placedMarkOnSeg && horiz >= 14 && nMark < MAX_MARKINGS - 8) {
        let tile = -1;
        if (isRamp && seg.layer >= 2) tile = (seg.id % 2 === 0) ? 0 : 1; // SLOW 慢駛 or 50
        else if (/kwai chung road/i.test(seg.nameEn) && seg.layer === 2 && seg.id % 4 === 0) tile = 4; // KWAI CHUNG 葵涌
        else if (/lai chi kok road/i.test(seg.nameEn) && seg.id % 3 === 0) tile = 3; // LAI CHI KOK 荔枝角
        else if (/cheung sha wan road/i.test(seg.nameEn) && seg.kind === 'arterial' && seg.id % 4 === 0) tile = 0; // SLOW 慢駛

        if (tile >= 0) {
          placedMarkOnSeg = true;
          const mx = (a[0] + b[0]) * 0.5;
          const my = (a[1] + b[1]) * 0.5 + 0.045;
          const mz = (a[2] + b[2]) * 0.5;
          dummy.position.set(mx, my, mz);
          dummy.rotation.set(pitch, yaw + Math.PI, 0);
          dummy.scale.set(1.05, 1, 1.15);
          dummy.updateMatrix();
          markMesh.setMatrixAt(nMark, dummy.matrix);
          setMarkTile(nMark, tile);
          nMark++;
        }
      }
    }
  }

  // Hand-placed Hero Mei Foo Street-View Markings matching exact Google Street View photos!
  const heroMarkings: { x: number; y: number; z: number; yaw: number; sx: number; sz: number; tile: number }[] = [
    // Photo 074/076: Yellow Box Junction at Cheung Sha Wan Rd × Mei Lai Rd under Warren Truss Bridge
    { x: -2476, y: 4.74, z: -2456, yaw: 0.42, sx: 3.2, sz: 2.2, tile: 5 },
    // Photo 091: Bold Yellow Diagonal Crosswalk on Mei Lai Rd under Route 5 Viaduct
    { x: -2506, y: 4.86, z: -2446, yaw: 0.18, sx: 2.4, sz: 1.0, tile: 5 },
    // Photo 093: "END OF BUS LANE / 巴士線終止" at Mei Foo Bus Terminus exit
    { x: -2508, y: 4.76, z: -2418, yaw: 0.35, sx: 1.05, sz: 1.45, tile: 2 },
    // Photo 033: "SLOW / 慢駛" + "LAI CHI KOK / 荔枝角" on Lai Chi Kok Flyover descent
    { x: -2510, y: 5.18, z: -2398, yaw: -1.32, sx: 1.15, sz: 1.25, tile: 0 },
    { x: -2482, y: 4.78, z: -2390, yaw: -1.38, sx: 1.1, sz: 1.2, tile: 3 },
    // Photo 063: "50" roundel on Mei Foo Route 5 exit ramp
    { x: -3015, y: 12.68, z: -2524, yaw: -1.42, sx: 1.1, sz: 1.15, tile: 1 },
  ];
  for (const hm of heroMarkings) {
    if (nMark >= MAX_MARKINGS) break;
    dummy.position.set(hm.x, hm.y, hm.z);
    dummy.rotation.set(0, hm.yaw, 0);
    dummy.scale.set(hm.sx, 1, hm.sz);
    dummy.updateMatrix();
    markMesh.setMatrixAt(nMark, dummy.matrix);
    setMarkTile(nMark, hm.tile);
    nMark++;
  }

  parapetMesh.count = nParapet;
  wireMeshInst.count = nParapet;
  baffleMesh.count = nBaffle;
  jointMesh.count = nJoint;
  markMesh.count = nMark;
  parapetMesh.instanceMatrix.needsUpdate = true;
  wireMeshInst.instanceMatrix.needsUpdate = true;
  baffleMesh.instanceMatrix.needsUpdate = true;
  jointMesh.instanceMatrix.needsUpdate = true;
  markMesh.instanceMatrix.needsUpdate = true;
  markUvAttr.needsUpdate = true;

  // --- 3. Iconic Mei Foo Warren Steel Truss Footbridges + Bus Terminus + MTR Exit Kiosk (Merged 4 dc!) ---
  const heroSteelParts: THREE.BufferGeometry[] = [];
  const heroConcParts: THREE.BufferGeometry[] = [];
  const heroCanopyParts: THREE.BufferGeometry[] = [];

  const placeFootbridge = (
    x: number,
    baseY: number,
    z: number,
    yaw: number,
    spanLen: number,
    width: number,
    clearance = 5.9,
  ) => {
    const { steelGeo, concreteGeo } = buildWarrenTrussFootbridge(spanLen, width, clearance, -1.5);
    const m = new THREE.Matrix4()
      .makeTranslation(x, baseY, z)
      .multiply(new THREE.Matrix4().makeRotationY(yaw));
    steelGeo.applyMatrix4(m);
    concreteGeo.applyMatrix4(m);
    heroSteelParts.push(steelGeo);
    heroConcParts.push(concreteGeo);
  };

  // Footbridge 1 (Photos 074 & 076): Diagonal Silver-Grey Warren Truss Bridge over Cheung Sha Wan Rd × Mei Lai Rd!
  placeFootbridge(-2472, 4.7, -2456, 0.92, 40.0, 4.4, 5.85);

  // Footbridge 2 (Photo 023): Castle Peak Rd Elevated Silver-Grey Warren Truss Walkway!
  placeFootbridge(-2415, 5.2, -2715, 1.32, 46.0, 4.2, 5.95);

  // Footbridge 3 (Photos 028 & 033): Kwai Chung Rd / Mei Foo Expressway Covered Truss Footbridge!
  placeFootbridge(-3140, 10.6, -2562, 0.28, 38.0, 4.2, 6.1);

  // Footbridge 4 (Photo 044): Lai Chi Kok Rd EB Covered Footbridge!
  placeFootbridge(-2340, 4.8, -2385, 0.16, 32.0, 4.0, 5.9);

  // Mei Foo Bus Terminus Curved Dark-Green Shelters under Route 5 Viaduct (Photos 091 & 093)
  const shelterSpots: [number, number, number, number][] = [
    [-2518, 4.7, -2435, 0.22],
    [-2516, 4.7, -2418, 0.25],
    [-2492, 4.7, -2428, 0.22],
    [-2488, 4.7, -2446, 0.16],
  ];
  for (const [sx, sy, sz, syaw] of shelterSpots) {
    const m = new THREE.Matrix4().makeTranslation(sx, sy, sz).multiply(new THREE.Matrix4().makeRotationY(syaw));
    // Curved dark-green translucent polycarbonate roof
    const arch = new THREE.CylinderGeometry(1.45, 1.45, 10.5, 10, 1, true, -Math.PI * 0.42, Math.PI * 0.84);
    arch.rotateX(Math.PI / 2);
    arch.scale(1.0, 0.48, 1.0);
    arch.translate(0, 2.55, 0);
    arch.applyMatrix4(m);
    heroCanopyParts.push(arch);

    // Forest-green support posts
    for (const pz of [-4.4, 0, 4.4]) {
      const post = new THREE.CylinderGeometry(0.08, 0.08, 2.6, 8);
      post.translate(0.95, 1.3, pz);
      post.applyMatrix4(m);
      heroSteelParts.push(post);
    }
  }

  // Mei Foo MTR Station Exit A Entrance Kiosk (Photo 093: sage-silver structure + cantilevered glass canopy)
  const mtrX = -2520, mtrY = 4.7, mtrZ = -2414, mtrYaw = 1.82;
  const mtrBoxGeo = new THREE.BoxGeometry(5.6, 4.8, 4.2);
  mtrBoxGeo.translate(0, 2.4, 0);
  const mtrM = new THREE.Matrix4().makeTranslation(mtrX, mtrY, mtrZ).multiply(new THREE.Matrix4().makeRotationY(mtrYaw));
  mtrBoxGeo.applyMatrix4(mtrM);
  heroSteelParts.push(mtrBoxGeo);

  const mtrCanopy = new THREE.BoxGeometry(6.8, 0.18, 2.8);
  mtrCanopy.translate(0, 3.25, 3.1);
  mtrCanopy.applyMatrix4(mtrM);
  heroCanopyParts.push(mtrCanopy);

  const heroSteelMat = new THREE.MeshStandardMaterial({
    color: 0x9aa3ad, // Iconic HK brushed aluminum-grey Warren truss cladding (photos 023/074/076)
    roughness: 0.44,
    metalness: 0.60,
    normalMap: pbr.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.32, 0.32),
    roughnessMap: pbr.brushedMetalRough,
  });
  const heroConcMat = new THREE.MeshStandardMaterial({
    color: 0x9fa3a6,
    roughness: 0.86,
    metalness: 0.02,
  });
  const heroCanopyMat = new THREE.MeshStandardMaterial({
    color: 0x1e523a, // Dark emerald polycarbonate bus terminus canopy (photo 091)
    roughness: 0.25,
    metalness: 0.18,
    transparent: true,
    opacity: 0.78,
    side: THREE.DoubleSide,
  });

  const heroSteelMesh = new THREE.Mesh(mergeGeos(heroSteelParts), heroSteelMat);
  // Cast dramatic diagonal Warren Truss shadows onto Cheung Sha Wan Rd, Castle Peak Rd & Kwai Chung Rd!
  heroSteelMesh.castShadow = true;
  heroSteelMesh.receiveShadow = true;
  const heroConcMesh = new THREE.Mesh(mergeGeos(heroConcParts), heroConcMat);
  heroConcMesh.receiveShadow = true;
  const heroCanopyMesh = new THREE.Mesh(mergeGeos(heroCanopyParts), heroCanopyMat);

  // Mei Foo MTR Station Exit A Glowing Fascia Board (1 dc)
  const mtrTex = createMtrMeiFooTexture();
  const mtrSignMat = new THREE.MeshStandardMaterial({
    map: mtrTex,
    emissiveMap: mtrTex,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.16,
    roughness: 0.34,
    metalness: 0.25,
  });
  const mtrSignMesh = new THREE.Mesh(new THREE.PlaneGeometry(5.2, 2.1), mtrSignMat);
  mtrSignMesh.position.set(mtrX, mtrY + 3.9, mtrZ);
  mtrSignMesh.rotation.y = mtrYaw;
  mtrSignMesh.translateZ(2.14);

  // Decorated Floral Cylindrical Viaduct Columns under Route 5 Mei Lai Rd (Photo 091, 1 instanced dc!)
  const floralTex = createFloralPillarTexture();
  const floralGeo = new THREE.CylinderGeometry(0.68, 0.72, 7.6, 14);
  floralGeo.translate(0, 3.8, 0);
  const floralMat = new THREE.MeshStandardMaterial({ map: floralTex, roughness: 0.82, metalness: 0.02 });
  const floralCoords: [number, number, number][] = [
    [-2518, 4.7, -2448],
    [-2516, 4.7, -2432],
    [-2514, 4.7, -2414],
    [-2492, 4.7, -2442],
    [-2490, 4.7, -2424],
    [-2488, 4.7, -2406],
  ];
  const floralMesh = new THREE.InstancedMesh(floralGeo, floralMat, floralCoords.length);
  floralCoords.forEach(([fx, fy, fz], idx) => {
    dummy.position.set(fx, fy, fz);
    dummy.rotation.set(0, idx * 0.7, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    floralMesh.setMatrixAt(idx, dummy.matrix);
  });
  floralMesh.instanceMatrix.needsUpdate = true;

  // --- 4. Authentic HK Blue Directional Highway Boards, Street Plaques & Yellow No Smoking Banners (2 dc!) ---
  const signsAtlas = createMeiFooSignsAtlas();
  const signDefs: { x: number; y: number; z: number; yaw: number; w: number; h: number; tile: number; poleH: number }[] = [
    // Photo 076: Cheung Sha Wan Rd Split Blue Board (Mong Kok / Hong Kong / Kwai Chung)
    { x: -2454, y: 4.7, z: -2447, yaw: 1.92, w: 3.1, h: 1.65, tile: 0, poleH: 4.4 },
    // Photo 039: Lai Chi Kok Rd Under Mei Foo Flyover Blue Board (Mong Kok / HK / HK West Tunnel)
    { x: -2474, y: 4.7, z: -2392, yaw: 1.65, w: 3.1, h: 1.65, tile: 1, poleH: 4.2 },
    // Kwai Chung Rd Mei Foo Exit 9 Blue Board
    { x: -2996, y: 12.6, z: -2520, yaw: 1.78, w: 3.6, h: 1.85, tile: 0, poleH: 4.6 },
    // Photo 074: Mei Lai Road 美荔道 White Street Name Plaque
    { x: -2498, y: 4.8, z: -2464, yaw: 0.48, w: 1.45, h: 0.68, tile: 2, poleH: 2.3 },
    { x: -2484, y: 4.6, z: -2518, yaw: 1.72, w: 1.45, h: 0.68, tile: 2, poleH: 2.3 },
    // Photo 091/093: Yellow "嚴禁吸煙 No Smoking $1,500" Transport Facility Banners at Bus Terminus
    { x: -2517, y: 4.7, z: -2430, yaw: 1.75, w: 1.9, h: 0.85, tile: 3, poleH: 1.3 },
    { x: -2515, y: 4.7, z: -2414, yaw: 1.75, w: 1.9, h: 0.85, tile: 3, poleH: 1.3 },
    { x: -2492, y: 4.7, z: -2436, yaw: -1.42, w: 1.9, h: 0.85, tile: 3, poleH: 1.3 },
  ];

  const signFaceGeo = new THREE.BoxGeometry(1.0, 1.0, 0.08);
  const signUvArr = new Float32Array(signDefs.length * 4);
  const signUvAttr = new THREE.InstancedBufferAttribute(signUvArr, 4);
  signFaceGeo.setAttribute('aTileUv', signUvAttr);
  const signFaceMat = new THREE.MeshStandardMaterial({
    map: signsAtlas,
    emissiveMap: signsAtlas,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.0,
    roughness: 0.34,
    metalness: 0.16,
  });
  patchInstancedTileUv(signFaceMat);
  const signFaceMesh = new THREE.InstancedMesh(signFaceGeo, signFaceMat, signDefs.length);

  const poleGeo = mergeGeos([
    (() => { const g = new THREE.CylinderGeometry(0.055, 0.06, 1.0, 8); g.translate(-0.32, 0.5, 0); return g; })(),
    (() => { const g = new THREE.CylinderGeometry(0.055, 0.06, 1.0, 8); g.translate(0.32, 0.5, 0); return g; })(),
  ]);
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0x94a3b8,
    roughness: 0.42,
    metalness: 0.72,
    normalMap: pbr.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.24, 0.24),
  });
  const poleMesh = new THREE.InstancedMesh(poleGeo, poleMat, signDefs.length);

  signDefs.forEach((sd, idx) => {
    dummy.position.set(sd.x, sd.y + sd.poleH, sd.z);
    dummy.rotation.set(0, sd.yaw, 0);
    dummy.scale.set(sd.w, sd.h, 1);
    dummy.updateMatrix();
    signFaceMesh.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(sd.x, sd.y, sd.z);
    dummy.rotation.set(0, sd.yaw, 0);
    dummy.scale.set(sd.w * 0.7, sd.poleH, 1);
    dummy.updateMatrix();
    poleMesh.setMatrixAt(idx, dummy.matrix);

    const col = sd.tile % 2;
    const row = 1 - Math.floor(sd.tile / 2);
    signUvArr[idx * 4 + 0] = col * 0.5;
    signUvArr[idx * 4 + 1] = row * 0.5;
    signUvArr[idx * 4 + 2] = 0.5;
    signUvArr[idx * 4 + 3] = 0.5;
  });
  signFaceMesh.instanceMatrix.needsUpdate = true;
  poleMesh.instanceMatrix.needsUpdate = true;
  signUvAttr.needsUpdate = true;

  group.add(
    parapetMesh,
    wireMeshInst,
    baffleMesh,
    jointMesh,
    markMesh,
    heroSteelMesh,
    heroConcMesh,
    heroCanopyMesh,
    mtrSignMesh,
    floralMesh,
    signFaceMesh,
    poleMesh,
  );

  function setLightingPreset(preset: LightPreset): void {
    if (preset === 'night') {
      signFaceMat.emissiveIntensity = 0.34;
      mtrSignMat.emissiveIntensity = 1.25;
    } else if (preset === 'sunset') {
      signFaceMat.emissiveIntensity = 0.12;
      mtrSignMat.emissiveIntensity = 0.55;
    } else {
      signFaceMat.emissiveIntensity = 0.0;
      mtrSignMat.emissiveIntensity = 0.14;
    }
  }

  function update(px: number, pz: number): void {
    // Only active when driving inside or near Mei Foo (0 draw calls everywhere else in HK!)
    group.visible = Math.hypot(px - MF_CENTER_X, pz - MF_CENTER_Z) < 1350;
  }

  function dispose(): void {
    parapetGeo.dispose();
    parapetMat.dispose();
    wireMeshGeo.dispose();
    wireMeshMat.dispose();
    baffleGeo.dispose();
    baffleMat.dispose();
    jointGeo.dispose();
    jointMat.dispose();
    markGeo.dispose();
    markMat.dispose();
    markAtlas.dispose();
    heroSteelMesh.geometry.dispose();
    heroSteelMat.dispose();
    heroConcMesh.geometry.dispose();
    heroConcMat.dispose();
    heroCanopyMesh.geometry.dispose();
    heroCanopyMat.dispose();
    mtrSignMesh.geometry.dispose();
    mtrSignMat.dispose();
    mtrTex.dispose();
    floralGeo.dispose();
    floralMat.dispose();
    floralTex.dispose();
    signFaceGeo.dispose();
    signFaceMat.dispose();
    signsAtlas.dispose();
    poleGeo.dispose();
    poleMat.dispose();
  }

  setLightingPreset('day');
  return { group, setLightingPreset, update, dispose };
}
