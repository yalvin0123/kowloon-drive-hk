import * as THREE from 'three';
import type { FacadeStyleName } from '../types';

export interface PBRTextureSet {
  map: THREE.CanvasTexture;
  normalMap?: THREE.CanvasTexture;
  roughnessMap?: THREE.CanvasTexture;
  metalnessMap?: THREE.CanvasTexture;
  emissiveMap?: THREE.CanvasTexture;
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  return [c, ctx];
}

function configureTexture(
  tex: THREE.CanvasTexture,
  repeatX = 1,
  repeatY = 1,
  isSRGB = true,
  anisotropy = 8,
): THREE.CanvasTexture {
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.colorSpace = isSRGB ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.anisotropy = anisotropy;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Converts a grayscale height canvas into a tangent-space normal map using a 3x3 Sobel kernel.
 */
export function heightCanvasToNormalTexture(
  heightCanvas: HTMLCanvasElement,
  strength = 2.4,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const w = heightCanvas.width;
  const h = heightCanvas.height;
  const srcCtx = heightCanvas.getContext('2d')!;
  const src = srcCtx.getImageData(0, 0, w, h).data;

  const [outCanvas, outCtx] = makeCanvas(w, h);
  const dstImg = outCtx.createImageData(w, h);
  const dst = dstImg.data;

  const sample = (x: number, y: number): number => {
    const xx = ((x % w) + w) % w;
    const yy = ((y % h) + h) % h;
    return src[(yy * w + xx) * 4] / 255;
  };

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const tl = sample(x - 1, y - 1);
      const t = sample(x, y - 1);
      const tr = sample(x + 1, y - 1);
      const l = sample(x - 1, y);
      const r = sample(x + 1, y);
      const bl = sample(x - 1, y + 1);
      const b = sample(x, y + 1);
      const br = sample(x + 1, y + 1);

      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl);
      const dy = (bl + 2 * b + br) - (tl + 2 * t + tr);

      let nx = -dx * strength;
      let ny = -dy * strength;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len;
      ny /= len;
      nz /= len;

      const idx = (y * w + x) * 4;
      dst[idx] = Math.round((nx * 0.5 + 0.5) * 255);
      dst[idx + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      dst[idx + 2] = Math.round((nz * 0.5 + 0.5) * 255);
      dst[idx + 3] = 255;
    }
  }

  outCtx.putImageData(dstImg, 0, 0);
  return configureTexture(new THREE.CanvasTexture(outCanvas), repeatX, repeatY, false, 8);
}

/**
 * Paints ultra-crisp, high-frequency coarse mineral aggregate asphalt (basalt, granite & pale quartz pebbles)
 * directly into ImageData buffers for photorealistic road surface grain & micro-relief.
 */
function paintCoarseAsphaltBase(
  ctx: CanvasRenderingContext2D,
  hctx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D | null,
  S: number,
  seedInit: number,
  baseLuma = 46,
): void {
  const cImg = ctx.createImageData(S, S);
  const hImg = hctx.createImageData(S, S);
  const rImg = rctx ? rctx.createImageData(S, S) : null;
  const cd = cImg.data;
  const hd = hImg.data;
  const rd = rImg ? rImg.data : null;

  let seed = seedInit | 0;
  const nextInt = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return seed >>> 0;
  };

  // Pass 1: Per-pixel dense porous bitumen & fine sand grit (zero plastic smoothness!)
  for (let i = 0, n = S * S; i < n; i++) {
    const r0 = nextInt();
    const fine = ((r0 & 255) - 128) * 0.14;
    const micro = (((r0 >>> 8) & 255) - 128) * 0.10;
    const spark = ((r0 >>> 16) & 255) > 244 ? 38 + ((r0 >>> 24) & 31) : 0; // tiny bright quartz specks
    const l = Math.max(16, Math.min(205, baseLuma + fine + micro + spark));
    const p = i * 4;
    cd[p] = l;
    cd[p + 1] = Math.min(210, l + 2);
    cd[p + 2] = Math.min(216, l + 5);
    cd[p + 3] = 255;

    const hv = Math.max(24, Math.min(242, 118 + fine * 2.4 + spark * 1.4));
    hd[p] = hv;
    hd[p + 1] = hv;
    hd[p + 2] = hv;
    hd[p + 3] = 255;

    if (rd) {
      // Matte porous mineral asphalt (roughness ~0.82-0.96, slightly brighter mineral facets ~0.62)
      const rv = spark > 0 ? 156 : Math.max(176, Math.min(248, 224 - fine * 0.9));
      rd[p] = rv;
      rd[p + 1] = rv;
      rd[p + 2] = rv;
      rd[p + 3] = 255;
    }
  }

  // Pass 2: Dense coarse crushed-stone gravel pebbles (2x2 to 4x4 px dark basalt, mid slate & bright quartz stones)
  const pebbleCount = Math.floor(S * S * 0.085);
  const mask = S - 1;
  for (let i = 0; i < pebbleCount; i++) {
    const r0 = nextInt();
    const r1 = nextInt();
    const px = r0 & mask;
    const py = (r0 >>> 12) & mask;
    const kind = r1 & 15;
    const pw = 2 + ((r1 >>> 4) & 1) + (kind === 15 ? 1 : 0);
    const ph = 2 + ((r1 >>> 6) & 1);

    let stoneR: number;
    let stoneG: number;
    let stoneB: number;
    let stoneH: number;
    let stoneRough: number;

    if (kind < 4) {
      // Deep dark basalt stone / bitumen pore
      const v = 20 + ((r1 >>> 8) & 18);
      stoneR = v;
      stoneG = v + 1;
      stoneB = v + 3;
      stoneH = 56 + ((r1 >>> 14) & 30);
      stoneRough = 236;
    } else if (kind < 11) {
      // Medium-grey crushed granite aggregate
      const v = 56 + ((r1 >>> 8) & 34);
      stoneR = v;
      stoneG = v + 2;
      stoneB = v + 4;
      stoneH = 152 + ((r1 >>> 14) & 48);
      stoneRough = 206;
    } else if (kind < 14) {
      // Warm light-grey weathered limestone / granite chip
      const v = 92 + ((r1 >>> 8) & 36);
      stoneR = v + 3;
      stoneG = v + 2;
      stoneB = v;
      stoneH = 186 + ((r1 >>> 14) & 44);
      stoneRough = 182;
    } else {
      // Crisp pale silica / quartz crystal fleck (iconic close-up highway tarmac speckle!)
      const v = 138 + ((r1 >>> 8) & 48);
      stoneR = v + 2;
      stoneG = v + 2;
      stoneB = v + 4;
      stoneH = 212 + ((r1 >>> 14) & 36);
      stoneRough = 150;
    }

    for (let dy = 0; dy < ph; dy++) {
      const yy = (py + dy) & mask;
      const rowOff = yy * S;
      for (let dx = 0; dx < pw; dx++) {
        // Round corners slightly on 3px+ stones
        if (pw >= 3 && ph >= 3 && (dx === 0 || dx === pw - 1) && (dy === 0 || dy === ph - 1)) continue;
        const xx = (px + dx) & mask;
        const idx = (rowOff + xx) * 4;
        cd[idx] = stoneR;
        cd[idx + 1] = stoneG;
        cd[idx + 2] = stoneB;
        hd[idx] = stoneH;
        hd[idx + 1] = stoneH;
        hd[idx + 2] = stoneH;
        if (rd) {
          rd[idx] = stoneRough;
          rd[idx + 1] = stoneRough;
          rd[idx + 2] = stoneRough;
        }
      }
    }
  }

  ctx.putImageData(cImg, 0, 0);
  hctx.putImageData(hImg, 0, 0);
  if (rctx && rImg) rctx.putImageData(rImg, 0, 0);
}

/**
 * Lightly speckles coarse asphalt aggregate back through painted thermoplastic road markings
 * so yellow/white lines look genuinely bonded to gritty highway tarmac (not flat stickers).
 */
function weatherPaintedMarkings(ctx: CanvasRenderingContext2D, S: number, seedInit: number): void {
  let seed = seedInit | 0;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  };
  const specks = Math.floor(S * S * 0.014);
  for (let i = 0; i < specks; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const v = 30 + Math.floor(rnd() * 44);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 4},0.34)`;
    ctx.fillRect(x, y, 1.8, 1.8);
  }
}

/**
 * Photorealistic Hong Kong coarse-aggregate asphalt road surface (1024x1024) with rich crushed-stone pebbles,
 * strong Sobel micro-relief normal map, matte mineral roughness & realistic weathered HK road markings.
 */
export function createAsphaltTextures(): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 1337, 46);

  // Subtle worn dark rubber tire tracks along inner & outer HK lanes
  const lanes = [S * 0.2, S * 0.35, S * 0.65, S * 0.8];
  for (const lx of lanes) {
    const gA = ctx.createLinearGradient(lx - 54, 0, lx + 54, 0);
    gA.addColorStop(0, 'rgba(14,16,20,0)');
    gA.addColorStop(0.5, 'rgba(14,16,20,0.22)');
    gA.addColorStop(1, 'rgba(14,16,20,0)');
    ctx.fillStyle = gA;
    ctx.fillRect(lx - 54, 0, 108, S);

    const gR = rctx.createLinearGradient(lx - 54, 0, lx + 54, 0);
    gR.addColorStop(0, 'rgba(148,148,148,0)');
    gR.addColorStop(0.5, 'rgba(148,148,148,0.45)');
    gR.addColorStop(1, 'rgba(148,148,148,0)');
    rctx.fillStyle = gR;
    rctx.fillRect(lx - 54, 0, 108, S);
  }

  // Sealed bitumen center joint
  ctx.strokeStyle = 'rgba(14,16,20,0.62)';
  ctx.lineWidth = 5;
  ctx.beginPath();
  ctx.moveTo(S * 0.5, 0);
  ctx.lineTo(S * 0.5, S);
  ctx.stroke();

  // Hong Kong Double Yellow No-Stopping Curb Lines
  ctx.fillStyle = '#e7b51c';
  ctx.fillRect(20, 0, 12, S);
  ctx.fillRect(40, 0, 12, S);
  ctx.fillRect(S - 52, 0, 12, S);
  ctx.fillRect(S - 32, 0, 12, S);

  // Center double white solid divider
  ctx.fillStyle = '#eceff4';
  ctx.fillRect(S * 0.5 - 12, 0, 8, S);
  ctx.fillRect(S * 0.5 + 4, 0, 8, S);

  // Dashed white HK lane dividers
  ctx.fillStyle = '#e2e6ed';
  for (let y = 36; y < S; y += 184) {
    ctx.fillRect(S * 0.275 - 6, y, 12, 96);
    ctx.fillRect(S * 0.725 - 6, y, 12, 96);
  }

  // Aggregate texture peeking cleanly through thermoplastic road markings
  weatherPaintedMarkings(ctx, S, 7711);

  rctx.fillStyle = '#9e9e9e';
  rctx.fillRect(20, 0, 32, S);
  rctx.fillRect(S - 52, 0, 32, S);
  rctx.fillRect(S * 0.5 - 12, 0, 24, S);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 16),
    normalMap: heightCanvasToNormalTexture(hc, 3.1, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 12),
  };
}

/**
 * Hong Kong Yellow Box Junction PBR texture set with coarse aggregate asphalt & weathered diagonal grid.
 */
export function createYellowBoxTextures(): PBRTextureSet {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 2441, 45);

  const gWear = rctx.createRadialGradient(S * 0.5, S * 0.5, 24, S * 0.5, S * 0.5, S * 0.45);
  gWear.addColorStop(0, 'rgba(140,140,140,0.45)');
  gWear.addColorStop(1, 'rgba(210,210,210,0)');
  rctx.fillStyle = gWear;
  rctx.fillRect(0, 0, S, S);

  // Crisp HK Yellow Box border & diagonal criss-cross
  const pad = 42;
  ctx.save();
  ctx.beginPath();
  ctx.rect(pad, pad, S - pad * 2, S - pad * 2);
  ctx.clip();

  ctx.strokeStyle = 'rgba(238, 190, 24, 0.88)';
  ctx.lineWidth = 10;
  for (let k = -S; k < S * 2; k += 54) {
    ctx.beginPath();
    ctx.moveTo(k, 0);
    ctx.lineTo(k + S, S);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(k + S, 0);
    ctx.lineTo(k, S);
    ctx.stroke();
  }
  ctx.restore();

  ctx.strokeStyle = 'rgba(242, 196, 28, 0.94)';
  ctx.lineWidth = 13;
  ctx.strokeRect(pad, pad, S - pad * 2, S - pad * 2);

  // White stop lines outside the box
  ctx.fillStyle = 'rgba(240,244,248,0.92)';
  ctx.fillRect(pad, 10, S - pad * 2, 11);
  ctx.fillRect(pad, S - 21, S - pad * 2, 11);
  ctx.fillRect(10, pad, 11, S - pad * 2);
  ctx.fillRect(S - 21, pad, 11, S - pad * 2);

  weatherPaintedMarkings(ctx, S, 3191);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 2.8, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Photorealistic alpha-cutout botanical leaf cluster (512x512) for dappled tree shadows.
 */
export function createLeafTexture(): THREE.CanvasTexture {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);

  let seed = 4201;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Fine woody twigs
  ctx.strokeStyle = '#3b2e22';
  ctx.lineCap = 'round';
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2 + rnd() * 0.28;
    const len = 115 + rnd() * 115;
    ctx.lineWidth = 4.5 - rnd() * 2;
    ctx.beginPath();
    ctx.moveTo(S * 0.5, S * 0.5);
    ctx.quadraticCurveTo(
      S * 0.5 + Math.cos(a + 0.2) * len * 0.55,
      S * 0.5 + Math.sin(a + 0.2) * len * 0.55,
      S * 0.5 + Math.cos(a) * len,
      S * 0.5 + Math.sin(a) * len,
    );
    ctx.stroke();
  }

  // 280 individual veined leaves with natural edge gaps so sunlight filters through cleanly
  const palette = ['#234b1e', '#2d6124', '#39742a', '#488831', '#5a9938', '#295721', '#6ba640'];
  for (let i = 0; i < 285; i++) {
    const r = Math.sqrt(rnd()) * 218;
    const a = rnd() * Math.PI * 2;
    const cx = S * 0.5 + Math.cos(a) * r;
    const cy = S * 0.5 + Math.sin(a) * r;
    const ang = a + (rnd() - 0.5) * 1.4;
    const lw = 11 + rnd() * 11;
    const lh = 22 + rnd() * 20;

    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(ang);
    ctx.fillStyle = palette[Math.floor(rnd() * palette.length)];
    ctx.beginPath();
    ctx.moveTo(0, -lh * 0.5);
    ctx.quadraticCurveTo(lw * 0.85, -lh * 0.1, 0, lh * 0.5);
    ctx.quadraticCurveTo(-lw * 0.85, -lh * 0.1, 0, -lh * 0.5);
    ctx.fill();

    // Subtle midrib vein
    ctx.strokeStyle = 'rgba(180,220,120,0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, -lh * 0.4);
    ctx.lineTo(0, lh * 0.4);
    ctx.stroke();
    ctx.restore();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Soft radial ground contact AO shadow skirt under vehicles.
 */
export function createContactShadowTexture(): THREE.CanvasTexture {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, S * 0.12, S * 0.5, S * 0.5, S * 0.49);
  g.addColorStop(0, 'rgba(0,0,0,0.88)');
  g.addColorStop(0.58, 'rgba(0,0,0,0.62)');
  g.addColorStop(0.84, 'rgba(0,0,0,0.22)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Perforated Nappa Leather texture + Sobel normal map for realistic RHD cockpit & steering wheel.
 */
export function createLeatherTextures(): PBRTextureSet {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);

  ctx.fillStyle = '#1b1d22';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#909090';
  hctx.fillRect(0, 0, S, S);

  // Leather pebble grain
  for (let i = 0; i < 3800; i++) {
    const x = (i * 53) % S;
    const y = (i * 97) % S;
    const v = 22 + ((i * 19) % 16);
    ctx.fillStyle = `rgb(${v},${v + 1},${v + 3})`;
    ctx.fillRect(x, y, 2, 2);
    const hv = 110 + ((i * 31) % 60);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 2, 2);
  }

  // Micro-perforation dimples
  for (let y = 8; y < S; y += 16) {
    for (let x = 8; x < S; x += 16) {
      ctx.fillStyle = '#0c0d10';
      ctx.beginPath();
      ctx.arc(x + ((y / 16) % 2) * 8, y, 1.7, 0, Math.PI * 2);
      ctx.fill();

      hctx.fillStyle = '#383838';
      hctx.beginPath();
      hctx.arc(x + ((y / 16) % 2) * 8, y, 2.0, 0, Math.PI * 2);
      hctx.fill();
    }
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 4, 4, true, 8),
    normalMap: heightCanvasToNormalTexture(hc, 2.8, 4, 4),
  };
}

/**
 * 2x2 Twill Carbon Fiber texture + Sobel normal map.
 */
export function createCarbonTextures(): PBRTextureSet {
  const S = 128;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);

  ctx.fillStyle = '#121418';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#606060';
  hctx.fillRect(0, 0, S, S);

  const cell = 8;
  for (let y = 0; y < S; y += cell) {
    for (let x = 0; x < S; x += cell) {
      const diag = ((x / cell) + (y / cell)) % 4 < 2;
      ctx.fillStyle = diag ? '#262b33' : '#14171d';
      ctx.fillRect(x, y, cell - 1, cell - 1);
      hctx.fillStyle = diag ? '#c8c8c8' : '#585858';
      hctx.fillRect(x, y, cell - 1, cell - 1);
    }
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 6, 6, true, 8),
    normalMap: heightCanvasToNormalTexture(hc, 2.0, 6, 6),
  };
}

/**
 * Lush Kowloon Park & roadside verge grass texture.
 */
export function createGrassTexture(): THREE.CanvasTexture {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = '#3e6b2c';
  ctx.fillRect(0, 0, S, S);
  let seed = 881;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 6500; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const g = 75 + Math.floor(rnd() * 68);
    ctx.fillStyle = `rgb(${Math.floor(g * 0.54)},${g},${Math.floor(g * 0.34)})`;
    ctx.fillRect(x, y, 2, 4);
  }
  return configureTexture(new THREE.CanvasTexture(c), 12, 12, true, 8);
}

/**
 * Hong Kong concrete paving tile sidewalk texture + Sobel normal map.
 */
export function createSidewalkTextures(): PBRTextureSet {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);

  ctx.fillStyle = '#c4bfb6';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#b4b4b4';
  hctx.fillRect(0, 0, S, S);

  const tile = 32;
  for (let y = 0; y < S; y += tile) {
    for (let x = 0; x < S; x += tile) {
      const shade = 184 + (((x * 7 + y * 13) % 15) - 7);
      ctx.fillStyle = `rgb(${shade},${shade - 2},${shade - 6})`;
      ctx.fillRect(x + 1, y + 1, tile - 2, tile - 2);
      hctx.strokeStyle = '#888888';
      hctx.lineWidth = 1;
      hctx.strokeRect(x, y, tile, tile);
    }
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 8),
    normalMap: heightCanvasToNormalTexture(hc, 0.9, 1, 1),
  };
}

export type FacadeStyle = FacadeStyleName;

/**
 * Authentic Hong Kong architectural building facade textures with separate emissive window maps
 * so offices & apartments glow vividly at Sunset & Neon Night under UnrealBloomPass.
 */
export function createFacadeTextureSet(style: FacadeStyle): PBRTextureSet {
  const W = 512;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);
  const [ec, ectx] = makeCanvas(W, H);
  const [rc, rctx] = makeCanvas(W, H);
  const [mc, mctx] = makeCanvas(W, H);

  ectx.fillStyle = '#000000';
  ectx.fillRect(0, 0, W, H);
  rctx.fillStyle = '#dadada'; // ~0.85 matte masonry/concrete default
  rctx.fillRect(0, 0, W, H);
  mctx.fillStyle = '#0c0c0c'; // ~0.05 non-metallic concrete default
  mctx.fillRect(0, 0, W, H);

  let seed = style.split('').reduce((acc, ch) => acc * 31 + ch.charCodeAt(0), 17);
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  if (style === 'glass' || style === 'goldglass') {
    const isGold = style === 'goldglass';
    ctx.fillStyle = isGold ? '#a8884a' : '#4a6b8a';
    ctx.fillRect(0, 0, W, H);
    rctx.fillStyle = isGold ? '#1c1c1c' : '#202020'; // crisp curtain-wall reflective glass
    rctx.fillRect(0, 0, W, H);
    mctx.fillStyle = isGold ? '#c8c8c8' : '#b8b8b8'; // architectural glass metalness
    mctx.fillRect(0, 0, W, H);

    const cols = 8;
    const rows = 14;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      for (let col = 0; col < cols; col++) {
        const x = col * cw + 3;
        const y = r * rh + 4;
        const w = cw - 6;
        const h = rh - 8;
        const g = ctx.createLinearGradient(x, y, x, y + h);
        if (isGold) {
          g.addColorStop(0, '#f2d48c');
          g.addColorStop(0.5, '#cfa652');
          g.addColorStop(1, '#987634');
        } else {
          g.addColorStop(0, '#84b4dc');
          g.addColorStop(0.55, '#527ba0');
          g.addColorStop(1, '#395b7a');
        }
        ctx.fillStyle = g;
        ctx.fillRect(x, y, w, h);

        if (rnd() > 0.56) {
          const warm = rnd() > 0.42;
          ectx.fillStyle = warm ? '#ffd898' : '#aee0ff';
          ectx.fillRect(x + 2, y + 2, w - 4, h - 4);
        }
      }
      // Metallic anodized aluminum spandrel floor slab
      ctx.fillStyle = isGold ? '#4e3b1b' : '#182430';
      ctx.fillRect(0, r * rh, W, 6);
      rctx.fillStyle = '#525252';
      rctx.fillRect(0, r * rh, W, 6);
      mctx.fillStyle = '#999999';
      mctx.fillRect(0, r * rh, W, 6);
    }
  } else if (style === 'peninsula') {
    // Classic 1928 Hong Kong colonial cream granite & glossy arched windows
    ctx.fillStyle = '#ddd3be';
    ctx.fillRect(0, 0, W, H);
    const cols = 6;
    const rows = 8;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      ctx.fillStyle = '#cfc3aa';
      ctx.fillRect(0, r * rh, W, 8);
      for (let col = 0; col < cols; col++) {
        const cx = col * cw + cw * 0.5;
        const y = r * rh + 12;
        const ww = cw * 0.52;
        const wh = rh - 20;

        for (const [targetCtx, colStr] of [
          [ctx, '#2b3640'],
          [rctx, '#141414'], // crisp reflective glass panes
          [mctx, '#cfcfcf'],
        ] as [CanvasRenderingContext2D, string][]) {
          targetCtx.fillStyle = colStr;
          targetCtx.beginPath();
          targetCtx.arc(cx, y + ww * 0.5, ww * 0.5, Math.PI, 0);
          targetCtx.lineTo(cx + ww * 0.5, y + wh);
          targetCtx.lineTo(cx - ww * 0.5, y + wh);
          targetCtx.closePath();
          targetCtx.fill();
        }

        if (rnd() > 0.35) {
          ectx.fillStyle = '#ffcf86';
          ectx.fillRect(cx - ww * 0.4, y + 6, ww * 0.8, wh - 10);
        }

        // Classical stone pilasters
        ctx.fillStyle = '#e8dfc9';
        ctx.fillRect(col * cw, r * rh, 8, rh);
      }
    }
  } else if (style === 'clockbrick') {
    // Tsim Sha Tsui Red Brick & Granite Trim + Glass Clock Face
    ctx.fillStyle = '#994032';
    ctx.fillRect(0, 0, W, H);
    for (let y = 0; y < H; y += 14) {
      const off = ((y / 14) % 2) * 18;
      for (let x = -18; x < W; x += 36) {
        const d = Math.floor(rnd() * 24) - 12;
        ctx.fillStyle = `rgb(${152 + d},${63 + Math.floor(d * 0.4)},${48 + Math.floor(d * 0.4)})`;
        ctx.fillRect(x + off, y, 34, 12);
      }
    }
    ctx.fillStyle = '#d4cab6';
    for (let y = 0; y < H; y += 28) {
      ctx.fillRect(0, y, 26, 20);
      ctx.fillRect(W - 26, y, 26, 20);
    }
    const cx = W * 0.5;
    const cy = H * 0.24;
    const rad = 76;
    ctx.fillStyle = '#ece6d6';
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#332b24';
    ctx.lineWidth = 8;
    ctx.stroke();

    // Glossy glass cover over clock face
    rctx.fillStyle = '#181818';
    rctx.beginPath();
    rctx.arc(cx, cy, rad, 0, Math.PI * 2);
    rctx.fill();
    mctx.fillStyle = '#a0a0a0';
    mctx.beginPath();
    mctx.arc(cx, cy, rad, 0, Math.PI * 2);
    mctx.fill();

    ectx.fillStyle = '#ffe9bd';
    ectx.beginPath();
    ectx.arc(cx, cy, rad - 8, 0, Math.PI * 2);
    ectx.fill();

    ctx.strokeStyle = '#1b1b1b';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx - 34, cy - 26);
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + 46, cy - 34);
    ctx.stroke();
  } else if (style === 'brick') {
    // Hong Kong Polytechnic University (PolyU) & heritage red terracotta brick with reflective horizontal ribbon windows
    ctx.fillStyle = '#924234';
    ctx.fillRect(0, 0, W, H);
    for (let y = 0; y < H; y += 12) {
      const off = ((y / 12) % 2) * 16;
      for (let x = -16; x < W; x += 32) {
        const d = Math.floor(rnd() * 22) - 11;
        ctx.fillStyle = `rgb(${144 + d},${65 + Math.floor(d * 0.45)},${50 + Math.floor(d * 0.4)})`;
        ctx.fillRect(x + off, y, 30, 10);
      }
    }
    const cols = 6;
    const rows = 9;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      // Cream granite spandrel band
      ctx.fillStyle = '#c8bfb0';
      ctx.fillRect(0, r * rh, W, 6);
      for (let col = 0; col < cols; col++) {
        const x = col * cw + 9;
        const y = r * rh + 12;
        const w = cw - 18;
        const h = rh - 20;
        ctx.fillStyle = '#20303f';
        ctx.fillRect(x, y, w, h);
        rctx.fillStyle = '#141414';
        rctx.fillRect(x, y, w, h);
        mctx.fillStyle = '#d4d4d4';
        mctx.fillRect(x, y, w, h);
        ctx.strokeStyle = '#685e58';
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);
        if (rnd() > 0.52) {
          ectx.fillStyle = rnd() > 0.4 ? '#ffe0a6' : '#cbe8ff';
          ectx.fillRect(x + 2, y + 2, w - 4, h - 4);
        }
      }
    }
  } else if (style === 'podium') {
    // Luxury TST ground-floor retail storefronts with ultra-glossy display windows & metallic frames
    ctx.fillStyle = '#252930';
    ctx.fillRect(0, 0, W, H);
    const bays = 4;
    const bw = W / bays;
    const accents = ['#f7d38a', '#ffffff', '#94d9ff', '#ffcb7a'];
    for (let i = 0; i < bays; i++) {
      const x = i * bw + 12;
      const g = ctx.createLinearGradient(x, 120, x, H - 24);
      g.addColorStop(0, '#526a82');
      g.addColorStop(1, '#1d2936');
      ctx.fillStyle = g;
      ctx.fillRect(x, 120, bw - 24, H - 144);
      rctx.fillStyle = '#101010';
      rctx.fillRect(x, 120, bw - 24, H - 144);
      mctx.fillStyle = '#d8d8d8';
      mctx.fillRect(x, 120, bw - 24, H - 144);

      ectx.fillStyle = accents[i % accents.length];
      ectx.fillRect(x + 8, 134, bw - 40, H - 172);

      // Brushed metal fascia frame
      ctx.fillStyle = i % 2 === 0 ? '#11151c' : '#2d241c';
      ctx.fillRect(x, 26, bw - 24, 72);
      rctx.fillStyle = '#3c3c3c';
      rctx.fillRect(x, 26, bw - 24, 72);
      mctx.fillStyle = '#a8a8a8';
      mctx.fillRect(x, 26, bw - 24, 72);

      ectx.fillStyle = i % 2 === 0 ? '#ffe09e' : '#ffffff';
      ectx.fillRect(x + 18, 48, bw - 60, 26);
    }
  } else {
    // Authentic Kowloon Tong Lau & Residential High-Rise with glossy reflective windows & brushed AC boxes
    const isHigh = style === 'highrise';
    ctx.fillStyle = isHigh ? '#c9c6be' : '#b7ab98';
    ctx.fillRect(0, 0, W, H);
    const cols = isHigh ? 8 : 6;
    const rows = isHigh ? 14 : 10;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      ctx.fillStyle = isHigh ? '#a5a39c' : '#8d8171';
      ctx.fillRect(0, r * rh, W, 6);
      for (let col = 0; col < cols; col++) {
        const x = col * cw + 8;
        const y = r * rh + 10;
        const w = cw - 16;
        const h = rh - 18;
        ctx.fillStyle = '#263645';
        ctx.fillRect(x, y, w, h);
        // Glossy reflective window glass vs matte concrete facade
        rctx.fillStyle = '#141414';
        rctx.fillRect(x, y, w, h);
        mctx.fillStyle = '#d0d0d0';
        mctx.fillRect(x, y, w, h);

        // Aluminum window frame muntins
        ctx.strokeStyle = '#7c858e';
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);

        // Iconic HK metallic AC box unit
        if (rnd() > 0.35) {
          ctx.fillStyle = '#d5d2c8';
          ctx.fillRect(x + w - 16, y + h - 13, 14, 11);
          rctx.fillStyle = '#585858';
          rctx.fillRect(x + w - 16, y + h - 13, 14, 11);
          mctx.fillStyle = '#909090';
          mctx.fillRect(x + w - 16, y + h - 13, 14, 11);
          ctx.fillStyle = '#555b62';
          ctx.fillRect(x + w - 14, y + h - 11, 8, 7);
        }

        if (rnd() > 0.58) {
          ectx.fillStyle = rnd() > 0.35 ? '#ffd485' : '#d2eeff';
          ectx.fillRect(x + 2, y + 2, w - 4, h - 4);
        }
      }
    }
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 8),
    emissiveMap: configureTexture(new THREE.CanvasTexture(ectx.canvas), 1, 1, true, 4),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rctx.canvas), 1, 1, false, 4),
    metalnessMap: configureTexture(new THREE.CanvasTexture(mctx.canvas), 1, 1, false, 4),
  };
}

/**
 * Soft physical radial halo texture for localized streetlight & red traffic light glows in daylight.
 */
export function createGlowHaloTexture(): THREE.CanvasTexture {
  const S = 128;
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);
  const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 2, S * 0.5, S * 0.5, S * 0.5);
  g.addColorStop(0.0, 'rgba(255,255,255,1.0)');
  g.addColorStop(0.22, 'rgba(255,255,255,0.65)');
  g.addColorStop(0.55, 'rgba(255,255,255,0.16)');
  g.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, S, S);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Authentic Hong Kong Transport Department Bilingual Overhead Road Sign:
 * - Blue (#0e4a8c): Kowloon urban district routes (旺角, 尖沙咀, 觀塘, 紅磡, 西九龍, 長沙灣, 美孚)
 * - Green (#0b5e36): Strategic expressway routes with yellow HK Route Number shield (Route 1, 3, 5, 7, 8)
 */
export function createHKSignboardTexture(
  line1Zh: string,
  line1En: string,
  line2Zh: string,
  line2En: string,
  blue = false,
  routeNumber?: '1' | '3' | '5' | '7' | '8',
): THREE.CanvasTexture {
  const W = 1024;
  const H = 320;
  const [c, ctx] = makeCanvas(W, H);
  ctx.fillStyle = blue ? '#0b4b8f' : '#0a5e36';
  ctx.fillRect(0, 0, W, H);

  // Crisp reflective white Hong Kong Transport Department border
  ctx.strokeStyle = '#f5f7fa';
  ctx.lineWidth = 12;
  ctx.strokeRect(12, 12, W - 24, H - 24);

  // Clean vertical center lane divider
  ctx.fillStyle = '#f5f7fa';
  ctx.fillRect(W * 0.5 - 3, 24, 6, H - 48);

  const hasShield = !blue && Boolean(routeNumber);
  // Optional authentic HK Yellow Route Number Shield on Green Expressway signs
  if (hasShield && routeNumber) {
    const sx = 72;
    const sy = 90;
    ctx.fillStyle = '#f6c81d';
    ctx.strokeStyle = '#111318';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(sx - 32, sy - 30);
    ctx.lineTo(sx + 32, sy - 30);
    ctx.lineTo(sx + 32, sy + 8);
    ctx.quadraticCurveTo(sx + 30, sy + 30, sx, sy + 40);
    ctx.quadraticCurveTo(sx - 30, sy + 30, sx - 32, sy + 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#111318';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 40px "Inter", "Helvetica Neue", sans-serif';
    ctx.fillText(routeNumber, sx, sy + 3);
    ctx.textBaseline = 'alphabetic';
  }

  // Left Destination Panel (with maxWidth clamping so text NEVER clips border, divider, or shield)
  const leftCx = hasShield ? 314 : 262;
  const leftMaxW = hasShield ? 356 : 446;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = '800 46px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText(line1Zh, leftCx, 104, leftMaxW);
  ctx.font = '700 28px "Inter", "Helvetica Neue", sans-serif';
  ctx.fillText(line1En, leftCx, 156, leftMaxW);

  // Crisp Transport-style downward lane arrow (left panel)
  const drawLaneArrow = (ax: number, ay: number, angled: boolean) => {
    ctx.save();
    ctx.translate(ax, ay);
    if (angled) ctx.rotate(-0.42);
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.moveTo(-10, -34);
    ctx.lineTo(10, -34);
    ctx.lineTo(10, 6);
    ctx.lineTo(26, 6);
    ctx.lineTo(0, 36);
    ctx.lineTo(-26, 6);
    ctx.lineTo(-10, 6);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  };
  drawLaneArrow(leftCx, 232, false);

  // Right Destination Panel
  const rightCx = 762;
  const rightMaxW = 446;
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = '800 46px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText(line2Zh, rightCx, 104, rightMaxW);
  ctx.font = '700 28px "Inter", "Helvetica Neue", sans-serif';
  ctx.fillText(line2En, rightCx, 156, rightMaxW);
  drawLaneArrow(rightCx, 232, true);

  return configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12);
}

/**
 * Hong Kong circular red-bordered speed limit sign (50 / 70 / 80 km/h).
 */
export function createSpeedLimitTexture(limit = '50'): THREE.CanvasTexture {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(128, 128, 120, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#d91f26';
  ctx.lineWidth = 24;
  ctx.beginPath();
  ctx.arc(128, 128, 106, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#111111';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 108px "Inter", sans-serif';
  ctx.fillText(limit, 128, 134);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Hong Kong circular red-bordered turn prohibition sign (No Right Turn / No Left Turn / No U-Turn).
 */
export function createTurnProhibitionTexture(
  kind: 'no_right' | 'no_left' | 'no_uturn',
): THREE.CanvasTexture {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);

  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(128, 128, 120, 0, Math.PI * 2);
  ctx.fill();

  // Black directional arrow glyph
  ctx.strokeStyle = '#111318';
  ctx.fillStyle = '#111318';
  ctx.lineWidth = 20;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (kind === 'no_right' || kind === 'no_left') {
    const dir = kind === 'no_right' ? 1 : -1;
    ctx.beginPath();
    ctx.moveTo(128 - dir * 24, 196);
    ctx.lineTo(128 - dir * 24, 106);
    ctx.quadraticCurveTo(128 - dir * 24, 82, 128, 82);
    ctx.lineTo(128 + dir * 42, 82);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(128 + dir * 68, 82);
    ctx.lineTo(128 + dir * 28, 52);
    ctx.lineTo(128 + dir * 28, 112);
    ctx.closePath();
    ctx.fill();
  } else {
    // No U-Turn
    ctx.beginPath();
    ctx.moveTo(164, 192);
    ctx.lineTo(164, 104);
    ctx.arc(128, 104, 36, 0, Math.PI, true);
    ctx.lineTo(92, 152);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(92, 182);
    ctx.lineTo(64, 140);
    ctx.lineTo(120, 140);
    ctx.closePath();
    ctx.fill();
  }

  // Red circular border + diagonal prohibition slash
  ctx.strokeStyle = '#d91f26';
  ctx.lineWidth = 24;
  ctx.beginPath();
  ctx.arc(128, 128, 106, 0, Math.PI * 2);
  ctx.stroke();

  ctx.lineWidth = 20;
  ctx.beginPath();
  ctx.moveTo(52, 52);
  ctx.lineTo(204, 204);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Red/white or yellow/black chevron diversion board for HK flyover splitters & sharp bends.
 */
export function createChevronBoardTexture(style: 'yellow_black' | 'red_white'): THREE.CanvasTexture {
  const W = 512;
  const H = 160;
  const [c, ctx] = makeCanvas(W, H);
  const bg = style === 'yellow_black' ? '#f5c518' : '#f4f6f8';
  const fg = style === 'yellow_black' ? '#14161b' : '#d91f26';

  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  ctx.fillStyle = fg;
  const count = 4;
  const step = W / count;
  for (let i = 0; i < count; i++) {
    const x0 = i * step + 14;
    ctx.beginPath();
    ctx.moveTo(x0, 12);
    ctx.lineTo(x0 + 48, 12);
    ctx.lineTo(x0 + 96, H * 0.5);
    ctx.lineTo(x0 + 48, H - 12);
    ctx.lineTo(x0, H - 12);
    ctx.lineTo(x0 + 48, H * 0.5);
    ctx.closePath();
    ctx.fill();
  }

  ctx.strokeStyle = fg;
  ctx.lineWidth = 8;
  ctx.strokeRect(4, 4, W - 8, H - 8);

  return configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 8);
}

/**
 * Iconic Kowloon overhanging Neon / Tong Lau Sign texture (glows via emissiveMap + UnrealBloomPass).
 */
export function createNeonSignTexture(
  titleZh: string,
  subEn: string,
  borderColor: string,
  bgColor: string,
  textColor: string,
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(512, 192);
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, 512, 192);

  // Double neon tube border
  ctx.strokeStyle = borderColor;
  ctx.lineWidth = 10;
  ctx.strokeRect(10, 10, 492, 172);
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 3;
  ctx.strokeRect(22, 22, 468, 148);

  ctx.textAlign = 'center';
  ctx.fillStyle = textColor;
  ctx.font = '900 72px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText(titleZh, 256, 102);

  ctx.fillStyle = '#ffffff';
  ctx.font = '800 30px "Inter", sans-serif';
  ctx.fillText(subEn, 256, 152);

  return configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 8);
}

/**
 * Crisp Hong Kong Front (White) or Rear (Yellow) License Plate.
 */
export function createLicensePlateTexture(text: string, isRear: boolean): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(256, 64);
  ctx.fillStyle = isRear ? '#f4c824' : '#f4f6f8';
  ctx.fillRect(0, 0, 256, 64);
  ctx.strokeStyle = '#14161a';
  ctx.lineWidth = 4;
  ctx.strokeRect(3, 3, 250, 58);

  ctx.fillStyle = '#101216';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 42px "Inter", monospace';
  ctx.fillText(text, 128, 34);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

/**
 * Crisp Steering Wheel Center Hub Emblem Texture (Nissan GT-R metallic/crimson badge or BMW roundel).
 */
export function createSteeringEmblemTexture(isGTR: boolean): THREE.CanvasTexture {
  const S = 128;
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);

  if (isGTR) {
    ctx.fillStyle = '#181c22';
    ctx.beginPath();
    ctx.arc(64, 64, 58, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#cfd6df';
    ctx.lineWidth = 6;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e5ebf2';
    ctx.font = '900 34px "Inter", sans-serif';
    ctx.fillText('GT', 64, 46);
    ctx.fillStyle = '#e11d2a';
    ctx.font = '900 44px "Inter", sans-serif';
    ctx.fillText('R', 64, 84);
  } else {
    ctx.fillStyle = '#101318';
    ctx.beginPath();
    ctx.arc(64, 64, 58, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#d4dbe4';
    ctx.lineWidth = 6;
    ctx.stroke();

    const r = 36;
    ctx.fillStyle = '#1a75d2';
    ctx.beginPath();
    ctx.moveTo(64, 64);
    ctx.arc(64, 64, r, Math.PI, Math.PI * 1.5);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(64, 64);
    ctx.arc(64, 64, r, 0, Math.PI * 0.5);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#f8fafc';
    ctx.beginPath();
    ctx.moveTo(64, 64);
    ctx.arc(64, 64, r, Math.PI * 1.5, Math.PI * 2);
    ctx.closePath();
    ctx.fill();
    ctx.beginPath();
    ctx.moveTo(64, 64);
    ctx.arc(64, 64, r, Math.PI * 0.5, Math.PI);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

/**
 * Lush subtropical Hong Kong highway central median greenery texture (dense tropical green hedge
 * shrubs accented with warm red-orange Ixora / Bougainvillea blossoms, matching HK highways).
 */
export function createMedianHedgeTexture(): THREE.CanvasTexture {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = '#1f461d';
  ctx.fillRect(0, 0, S, S);

  let seed = 7331;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Deep shadow leaf clusters
  const darkGreens = ['#173616', '#1c4119', '#214c1e', '#265821'];
  for (let i = 0; i < 650; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const r = 8 + rnd() * 14;
    ctx.fillStyle = darkGreens[Math.floor(rnd() * darkGreens.length)];
    ctx.beginPath();
    ctx.ellipse(x, y, r * 1.15, r * 0.72, rnd() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }

  // Sunlit Hong Kong tropical roadside foliage blades (banyan / ficus / duranta hedge)
  const midGreens = ['#2f6827', '#3a7a2e', '#468a34', '#559c3c', '#69ad44', '#2e6325'];
  for (let i = 0; i < 1200; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const lw = 5 + rnd() * 7;
    const lh = 10 + rnd() * 12;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rnd() * Math.PI * 2);
    ctx.fillStyle = midGreens[Math.floor(rnd() * midGreens.length)];
    ctx.beginPath();
    ctx.moveTo(0, -lh * 0.5);
    ctx.quadraticCurveTo(lw * 0.9, 0, 0, lh * 0.5);
    ctx.quadraticCurveTo(-lw * 0.9, 0, 0, -lh * 0.5);
    ctx.fill();
    ctx.restore();
  }

  // Subtle scattered Hong Kong highway planter tropical red/coral-orange blossom tufts (Ixora / Bougainvillea)
  const blossoms = ['#d94126', '#ea5828', '#c82b2b', '#f07132', '#df3b44'];
  for (let i = 0; i < 72; i++) {
    const bx = rnd() * S;
    const by = rnd() * S;
    const col = blossoms[Math.floor(rnd() * blossoms.length)];
    for (let p = 0; p < 5; p++) {
      ctx.fillStyle = col;
      ctx.beginPath();
      ctx.arc(bx + (rnd() - 0.5) * 14, by + (rnd() - 0.5) * 14, 2.2 + rnd() * 2.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  return configureTexture(new THREE.CanvasTexture(c), 2, 1, true, 8);
}

/**
 * Weathered Hong Kong precast concrete central median curb & New Jersey barrier PBR texture set.
 */
export function createMedianConcreteTextures(): PBRTextureSet {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);

  // Warm HK weathered highway concrete
  const grad = ctx.createLinearGradient(0, 0, 0, S);
  grad.addColorStop(0, '#c8c5bc');
  grad.addColorStop(0.55, '#b6b3aa');
  grad.addColorStop(1, '#8c8a83'); // Road-level spray weathering along base
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#888888';
  hctx.fillRect(0, 0, S, S);

  let seed = 4919;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 4500; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const v = 138 + Math.floor(rnd() * 58);
    ctx.fillStyle = `rgba(${v},${v - 2},${v - 6},0.35)`;
    ctx.fillRect(x, y, 2, 2);
    const hv = 104 + Math.floor(rnd() * 54);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 2, 2);
  }

  // Vertical precast concrete expansion joints every 64px
  ctx.strokeStyle = 'rgba(54, 56, 60, 0.55)';
  ctx.lineWidth = 3;
  hctx.strokeStyle = '#383838';
  hctx.lineWidth = 4;
  for (let x = 64; x < S; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, S);
    ctx.stroke();
    hctx.beginPath();
    hctx.moveTo(x, 0);
    hctx.lineTo(x, S);
    hctx.stroke();
  }

  // Subtle yellow-white highway curb reflector stripe along upper chamfer
  ctx.fillStyle = 'rgba(232, 234, 238, 0.45)';
  ctx.fillRect(0, 6, S, 8);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 8),
    normalMap: heightCanvasToNormalTexture(hc, 1.5, 1, 1),
  };
}

/**
 * Hong Kong 70/80 km/h Expressway & Elevated Flyover Asphalt PBR texture set:
 * - Solid white shoulder edge lines (no urban yellow curbs)
 * - Double white solid center barrier stripes & crisp multi-lane broken white dividers
 */
export function createExpresswayAsphaltTextures(): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 6151, 50);

  // Subtle high-speed rubber wear tracks
  for (const lx of [S * 0.19, S * 0.36, S * 0.64, S * 0.81]) {
    const g = ctx.createLinearGradient(lx - 48, 0, lx + 48, 0);
    g.addColorStop(0, 'rgba(12,14,18,0)');
    g.addColorStop(0.5, 'rgba(12,14,18,0.22)');
    g.addColorStop(1, 'rgba(12,14,18,0)');
    ctx.fillStyle = g;
    ctx.fillRect(lx - 48, 0, 96, S);
  }

  // Solid white expressway shoulder lines
  ctx.fillStyle = '#eff3f7';
  ctx.fillRect(28, 0, 14, S);
  ctx.fillRect(S - 42, 0, 14, S);

  // Double white median + central concrete barrier shadow strip
  ctx.fillStyle = '#555b64';
  ctx.fillRect(S * 0.5 - 24, 0, 48, S);
  ctx.fillStyle = '#f2f5fa';
  ctx.fillRect(S * 0.5 - 36, 0, 10, S);
  ctx.fillRect(S * 0.5 + 26, 0, 10, S);

  // Broken white expressway lane dividers
  ctx.fillStyle = '#ebeef3';
  for (let y = 32; y < S; y += 224) {
    ctx.fillRect(S * 0.27 - 6, y, 12, 112);
    ctx.fillRect(S * 0.73 - 6, y, 12, 112);
  }

  weatherPaintedMarkings(ctx, S, 6997);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 16),
    normalMap: heightCanvasToNormalTexture(hc, 3.0, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 12),
  };
}

/**
 * Clockwise Hong Kong Roundabout circulating lane asphalt (coarse aggregate + 2 concentric dashed lanes + outer double yellow).
 */
export function createRoundaboutAsphaltTextures(): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 9187, 48);

  // Outer (left) double yellow curb line; inner (right, next to central island) white edge line
  ctx.fillStyle = '#e7b51c';
  ctx.fillRect(20, 0, 12, S);
  ctx.fillRect(40, 0, 12, S);
  ctx.fillStyle = '#edf1f7';
  ctx.fillRect(S - 36, 0, 12, S);

  // Dashed circulating lane divider
  ctx.fillStyle = '#eef2f6';
  for (let y = 40; y < S; y += 192) {
    ctx.fillRect(S * 0.5 - 8, y, 16, 104);
  }

  // Clockwise directional arrows painted on both circulating lanes
  ctx.fillStyle = 'rgba(242, 245, 250, 0.88)';
  for (const ax of [S * 0.28, S * 0.72]) {
    ctx.beginPath();
    ctx.moveTo(ax, 380);
    ctx.lineTo(ax - 44, 490);
    ctx.lineTo(ax - 16, 490);
    ctx.lineTo(ax - 16, 650);
    ctx.lineTo(ax + 16, 650);
    ctx.lineTo(ax + 16, 490);
    ctx.lineTo(ax + 44, 490);
    ctx.closePath();
    ctx.fill();
  }

  weatherPaintedMarkings(ctx, S, 9419);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 2.9, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Two-lane Hong Kong minor urban street asphalt (coarse crushed-stone aggregate + single/double yellow curb lines).
 */
export function createMinorRoadTextures(singleYellow = false): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, singleYellow ? 5113 : 4099, 49);

  // Subtle tire wear tracks in both lanes
  for (const lx of [S * 0.27, S * 0.73]) {
    const gA = ctx.createLinearGradient(lx - 68, 0, lx + 68, 0);
    gA.addColorStop(0, 'rgba(14,16,20,0)');
    gA.addColorStop(0.5, 'rgba(14,16,20,0.24)');
    gA.addColorStop(1, 'rgba(14,16,20,0)');
    ctx.fillStyle = gA;
    ctx.fillRect(lx - 68, 0, 136, S);

    const gR = rctx.createLinearGradient(lx - 68, 0, lx + 68, 0);
    gR.addColorStop(0, 'rgba(148,148,148,0)');
    gR.addColorStop(0.5, 'rgba(148,148,148,0.48)');
    gR.addColorStop(1, 'rgba(148,148,148,0)');
    rctx.fillStyle = gR;
    rctx.fillRect(lx - 68, 0, 136, S);
  }

  // HK single yellow (restricted hours) or double yellow (24-hour no stopping) curb lines
  ctx.fillStyle = '#e5b828';
  const edgeCols = singleYellow ? [32, S - 44] : [24, 44, S - 52, S - 32];
  for (const ex of edgeCols) {
    ctx.fillRect(ex, 0, 12, S);
  }

  // Dashed white center divider
  ctx.fillStyle = '#e8ecf0';
  for (let y = 48; y < S; y += 256) {
    ctx.fillRect(S * 0.5 - 8, y, 16, 136);
  }

  weatherPaintedMarkings(ctx, S, singleYellow ? 5779 : 4663);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 2.9, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Plain unstriped Hong Kong junction tarmac with coarse mineral aggregate grain.
 */
export function createJunctionAsphaltTextures(): PBRTextureSet {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 8821, 47);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 2.8, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Authentic Hong Kong white pedestrian zebra crossing stripes (transparent background).
 */
export function createZebraCrossingTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 128;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(242, 245, 248, 0.94)';
  const stripes = 11;
  const step = W / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillRect(i * step + step * 0.18, 12, step * 0.56, H - 24);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Authentic Hong Kong White Zig-Zag Approach Lines before pedestrian zebra crossings
 * (strict no-overtaking & no-parking control zone per HK Transport Dept regulations).
 */
export function createZigZagLinesTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(244, 247, 250, 0.92)';
  ctx.lineWidth = 10;
  ctx.lineJoin = 'miter';

  const drawZigZag = (baseX: number, amp: number) => {
    ctx.beginPath();
    const zigs = 6;
    const stepY = H / zigs;
    for (let i = 0; i <= zigs; i++) {
      const y = i * stepY;
      const x = baseX + (i % 2 === 0 ? -amp : amp);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  };

  drawZigZag(24, 12);
  drawZigZag(W * 0.5, 11);
  drawZigZag(W - 24, 12);

  // Give-way dotted line across crossing entry
  ctx.fillStyle = 'rgba(244, 247, 250, 0.92)';
  for (let x = 36; x < W - 36; x += 36) {
    ctx.fillRect(x, 6, 20, 10);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Authentic Hong Kong "SLOW / 慢駛" road surface thermoplastic stencil marking (white or yellow).
 */
export function createSlowMarkingTexture(color: 'white' | 'yellow' = 'white'): THREE.CanvasTexture {
  const W = 256;
  const H = 384;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  ctx.fillStyle = color === 'yellow' ? 'rgba(245, 204, 34, 0.94)' : 'rgba(244, 247, 250, 0.94)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Elongated HK tarmac lettering
  ctx.save();
  ctx.translate(W * 0.5, 118);
  ctx.scale(0.85, 1.55);
  ctx.font = '900 84px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText('慢駛', 0, 0);
  ctx.restore();

  ctx.save();
  ctx.translate(W * 0.5, 282);
  ctx.scale(0.82, 1.55);
  ctx.font = '900 72px "Inter", sans-serif';
  ctx.fillText('SLOW', 0, 0);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Authentic Hong Kong Yellow Tactile Paving (黃色觸覺引路帶) for sidewalk curb ramps.
 */
export function createTactilePavingTexture(): THREE.CanvasTexture {
  const S = 128;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = '#eab714';
  ctx.fillRect(0, 0, S, S);

  // Raised blister dome grid
  for (let y = 12; y < S; y += 24) {
    for (let x = 12; x < S; x += 24) {
      ctx.fillStyle = '#c29208';
      ctx.beginPath();
      ctx.arc(x + 1.5, y + 1.5, 6.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffe052';
      ctx.beginPath();
      ctx.arc(x, y, 5.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  return configureTexture(new THREE.CanvasTexture(c), 4, 1, true, 8);
}

/**
 * Green Filter Arrow traffic signal lens texture (left or right arrow on black mask).
 */
export function createFilterArrowTexture(dir: 'left' | 'right' = 'left'): THREE.CanvasTexture {
  const S = 128;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = '#06080b';
  ctx.fillRect(0, 0, S, S);

  ctx.fillStyle = '#ffffff';
  ctx.save();
  ctx.translate(S * 0.5, S * 0.5);
  if (dir === 'right') ctx.scale(-1, 1);
  // Crisp left arrow
  ctx.beginPath();
  ctx.moveTo(-44, 0);
  ctx.lineTo(-4, -36);
  ctx.lineTo(-4, -14);
  ctx.lineTo(42, -14);
  ctx.lineTo(42, 14);
  ctx.lineTo(-4, 14);
  ctx.lineTo(-4, 36);
  ctx.closePath();
  ctx.fill();
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Synchronized Hong Kong Pedestrian Signal Lens Texture (Standing Red Man / Walking Green Man).
 */
export function createPedestrianFigureTexture(walking: boolean): THREE.CanvasTexture {
  const S = 128;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = '#05070a';
  ctx.fillRect(0, 0, S, S);

  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#ffffff';
  ctx.lineCap = 'round';
  ctx.lineWidth = 10;

  // Head
  ctx.beginPath();
  ctx.arc(64, 28, 11, 0, Math.PI * 2);
  ctx.fill();

  if (!walking) {
    // Standing Red Man figure
    ctx.fillRect(54, 42, 20, 34);
    ctx.beginPath();
    ctx.moveTo(48, 48);
    ctx.lineTo(46, 76);
    ctx.moveTo(80, 48);
    ctx.lineTo(82, 76);
    ctx.moveTo(58, 76);
    ctx.lineTo(56, 108);
    ctx.moveTo(70, 76);
    ctx.lineTo(72, 108);
    ctx.stroke();
  } else {
    // Walking Green Man figure
    ctx.beginPath();
    ctx.moveTo(64, 42);
    ctx.lineTo(60, 72);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(62, 48);
    ctx.lineTo(42, 64);
    ctx.moveTo(62, 48);
    ctx.lineTo(84, 62);
    ctx.moveTo(60, 72);
    ctx.lineTo(42, 106);
    ctx.moveTo(60, 72);
    ctx.lineTo(82, 106);
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Authentic Hong Kong Kowloon Transit Street Furniture Signboards:
 * - KMB Bus Stop, Green/Red Minibus Stand, Urban Taxi Stand, MTR Station Exit A/B/C Canopy
 */
export function createTransitSignTexture(
  kind: 'kmb_stop' | 'minibus_green' | 'minibus_red' | 'taxi_stand' | 'mtr_exit',
  labelZh: string,
  labelEn: string,
  exitCode = 'A',
): THREE.CanvasTexture {
  const W = 512;
  const H = 192;
  const [c, ctx] = makeCanvas(W, H);

  if (kind === 'mtr_exit') {
    // Iconic HK MTR Station Exit Canopy Fascia (Deep navy/charcoal + Crimson MTR emblem + Yellow Exit badge)
    ctx.fillStyle = '#182436';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#b91c2c';
    ctx.fillRect(0, 0, W, 22);

    // Stylized MTR emblem on left
    ctx.fillStyle = '#b91c2c';
    ctx.fillRect(24, 46, 92, 92);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 10;
    ctx.beginPath();
    ctx.arc(70, 72, 18, Math.PI * 0.15, Math.PI * 0.85);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(70, 112, 18, Math.PI * 1.15, Math.PI * 1.85);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(70, 58);
    ctx.lineTo(70, 126);
    ctx.stroke();

    // Station bilingual name
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.font = '800 44px "PingFang HK", "Noto Sans TC", sans-serif';
    ctx.fillText(labelZh, 134, 96);
    ctx.font = '700 28px "Inter", sans-serif';
    ctx.fillStyle = '#dbeafe';
    ctx.fillText(labelEn, 134, 140);

    // Yellow MTR Exit A/B/C Badge on right
    ctx.fillStyle = '#facc15';
    ctx.fillRect(W - 114, 44, 88, 102);
    ctx.fillStyle = '#111827';
    ctx.textAlign = 'center';
    ctx.font = '800 20px "Inter", sans-serif';
    ctx.fillText('EXIT', W - 70, 74);
    ctx.font = '900 58px "Inter", sans-serif';
    ctx.fillText(exitCode, W - 70, 132);
  } else if (kind === 'kmb_stop') {
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#c81d25';
    ctx.fillRect(0, 0, W, 72);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.font = '900 38px "PingFang HK", sans-serif';
    ctx.fillText('KMB 九巴巴士站', 26, 50);
    ctx.fillStyle = '#111827';
    ctx.font = '800 34px "PingFang HK", sans-serif';
    ctx.fillText(labelZh, 26, 122);
    ctx.fillStyle = '#b91c1c';
    ctx.font = '800 28px "Inter", sans-serif';
    ctx.fillText(labelEn, 26, 164);
  } else if (kind === 'minibus_green' || kind === 'minibus_red') {
    const isGreen = kind === 'minibus_green';
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = isGreen ? '#0c6b3b' : '#b91c2c';
    ctx.fillRect(0, 0, W, 72);
    ctx.fillStyle = '#fde047';
    ctx.fillRect(0, 72, W, 12);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'left';
    ctx.font = '900 36px "PingFang HK", sans-serif';
    ctx.fillText(isGreen ? '專線小巴站 GREEN MINIBUS' : '公共小巴站 RED MINIBUS', 22, 48);
    ctx.fillStyle = '#111827';
    ctx.font = '800 32px "PingFang HK", sans-serif';
    ctx.fillText(labelZh, 24, 132);
    ctx.font = '700 24px "Inter", sans-serif';
    ctx.fillText(labelEn, 24, 168);
  } else {
    // HK Blue & White Urban Taxi Stand
    ctx.fillStyle = '#0e4d92';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, W - 16, H - 16);
    ctx.fillStyle = '#ef4444';
    ctx.fillRect(22, 26, 124, 140);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '900 42px "PingFang HK", sans-serif';
    ctx.fillText('的士', 84, 88);
    ctx.font = '900 32px "Inter", sans-serif';
    ctx.fillText('TAXI', 84, 138);
    ctx.textAlign = 'left';
    ctx.font = '800 36px "PingFang HK", sans-serif';
    ctx.fillText(labelZh, 166, 94);
    ctx.font = '700 26px "Inter", sans-serif';
    ctx.fillText(labelEn, 166, 140);
  }

  return configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 8);
}

/**
 * Weathered Hong Kong concrete skyscraper roof deck with waterproofing panels & drainage grid.
 */
export function createRoofTexture(): PBRTextureSet {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);

  ctx.fillStyle = '#6c7076';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#808080';
  hctx.fillRect(0, 0, S, S);

  let seed = 7717;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let y = 0; y < S; y += 32) {
    for (let x = 0; x < S; x += 32) {
      const shade = 94 + Math.floor(rnd() * 24);
      ctx.fillStyle = `rgb(${shade},${shade + 2},${shade + 5})`;
      ctx.fillRect(x + 1, y + 1, 30, 30);
      hctx.strokeStyle = '#484848';
      hctx.lineWidth = 2;
      hctx.strokeRect(x, y, 32, 32);
    }
  }
  // Subtle perimeter parapet shadow
  ctx.strokeStyle = 'rgba(24,28,34,0.38)';
  ctx.lineWidth = 10;
  ctx.strokeRect(5, 5, S - 10, S - 10);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 4),
    normalMap: heightCanvasToNormalTexture(hc, 1.8, 1, 1),
  };
}

/**
 * Seamless tileable multi-octave ocean wave ripple normal map for animated Victoria Harbour water.
 */
export function createWaterNormalTexture(): THREE.CanvasTexture {
  const S = 256;
  const [hc, hctx] = makeCanvas(S, S);
  const img = hctx.createImageData(S, S);
  const data = img.data;
  const TAU = Math.PI * 2;

  for (let y = 0; y < S; y++) {
    const v = y / S;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const h =
        Math.sin(TAU * (u * 2 + v * 1)) * 0.28 +
        Math.sin(TAU * (u * 3 - v * 2) + 1.1) * 0.22 +
        Math.sin(TAU * (u * 5 + v * 4) + 2.4) * 0.16 +
        Math.sin(TAU * (u * 7 - v * 6) + 0.7) * 0.12 +
        Math.sin(TAU * (u * 11 + v * 9) + 3.1) * 0.08 +
        Math.cos(TAU * (u * 13 - v * 11) + 1.7) * 0.06;
      const val = Math.max(0, Math.min(255, Math.round((h * 0.5 + 0.5) * 255)));
      const idx = (y * S + x) * 4;
      data[idx] = val;
      data[idx + 1] = val;
      data[idx + 2] = val;
      data[idx + 3] = 255;
    }
  }
  hctx.putImageData(img, 0, 0);
  return heightCanvasToNormalTexture(hc, 2.6, 48, 48);
}

