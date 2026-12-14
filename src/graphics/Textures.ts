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
 * Photorealistic Hong Kong asphalt road surface with Sobel normal map & glossy specular roughness variation
 * (polished tire tracks + subtle micro-sheen asphalt reflections).
 */
export function createAsphaltTextures(): PBRTextureSet {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  // Rich dark modern Hong Kong tarmac
  ctx.fillStyle = '#292d34';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#808080';
  hctx.fillRect(0, 0, S, S);
  rctx.fillStyle = '#8a8a8a'; // ~0.54 satin-asphalt base roughness for crisp sun & sky grazing sheen
  rctx.fillRect(0, 0, S, S);

  // Fine granite mineral aggregate noise
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 16000; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const v = 30 + Math.floor(rnd() * 34);
    const sz = rnd() > 0.7 ? 2 : 1.3;
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    ctx.fillRect(x, y, sz, sz);
    const hv = 95 + Math.floor(rnd() * 68);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, sz, sz);
  }

  // Subtle satin micro-sheen variation across Hong Kong tarmac so grazing sun & sky reflect smoothly without blotchy wet puddles
  for (let i = 0; i < 14; i++) {
    const px = rnd() * S;
    const py = rnd() * S;
    const rx = 44 + rnd() * 72;
    const ry = 70 + rnd() * 110;
    const gPatch = rctx.createRadialGradient(px, py, 8, px, py, Math.max(rx, ry));
    gPatch.addColorStop(0, 'rgba(92,92,92,0.55)'); // ~0.36 satin sheen
    gPatch.addColorStop(0.65, 'rgba(116,116,116,0.35)');
    gPatch.addColorStop(1, 'rgba(154,154,154,0)');
    rctx.fillStyle = gPatch;
    rctx.fillRect(px - rx, py - ry, rx * 2, ry * 2);
  }

  // Polished rubber tire tracks (darker bitumen + smooth satin specular bands)
  const lanes = [S * 0.2, S * 0.35, S * 0.65, S * 0.8];
  for (const lx of lanes) {
    const gA = ctx.createLinearGradient(lx - 28, 0, lx + 28, 0);
    gA.addColorStop(0, 'rgba(14,16,20,0)');
    gA.addColorStop(0.5, 'rgba(14,16,20,0.28)');
    gA.addColorStop(1, 'rgba(14,16,20,0)');
    ctx.fillStyle = gA;
    ctx.fillRect(lx - 28, 0, 56, S);

    const gR = rctx.createLinearGradient(lx - 28, 0, lx + 28, 0);
    gR.addColorStop(0, 'rgba(84,84,84,0)');
    gR.addColorStop(0.5, 'rgba(84,84,84,0.62)');
    gR.addColorStop(1, 'rgba(84,84,84,0)');
    rctx.fillStyle = gR;
    rctx.fillRect(lx - 28, 0, 56, S);
  }

  // Glossy sealed tar seams
  ctx.strokeStyle = 'rgba(12,14,18,0.68)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(S * 0.5, 0);
  ctx.lineTo(S * 0.5, S);
  ctx.stroke();
  rctx.fillStyle = '#202020';
  rctx.fillRect(S * 0.5 - 2, 0, 4, S);

  // Hong Kong Double Yellow No-Stopping Curb Lines
  ctx.fillStyle = '#eab920';
  ctx.fillRect(10, 0, 6, S);
  ctx.fillRect(20, 0, 6, S);
  ctx.fillRect(S - 26, 0, 6, S);
  ctx.fillRect(S - 16, 0, 6, S);

  // Center double white median
  ctx.fillStyle = '#eff2f6';
  ctx.fillRect(S * 0.5 - 6, 0, 4, S);
  ctx.fillRect(S * 0.5 + 2, 0, 4, S);

  // Dashed white HK lane dividers
  ctx.fillStyle = '#e2e6ed';
  for (let y = 18; y < S; y += 92) {
    ctx.fillRect(S * 0.275 - 3, y, 6, 48);
    ctx.fillRect(S * 0.725 - 3, y, 6, 48);
  }

  // Reflective thermoplastic road markings catch specular sunlight
  rctx.fillStyle = '#5a5a5a';
  rctx.fillRect(10, 0, 16, S);
  rctx.fillRect(S - 26, 0, 16, S);
  rctx.fillRect(S * 0.5 - 6, 0, 12, S);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 16),
    normalMap: heightCanvasToNormalTexture(hc, 2.0, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 12),
  };
}

/**
 * Hong Kong Yellow Box Junction PBR texture set with glossy specular roughness & normal relief.
 */
export function createYellowBoxTextures(): PBRTextureSet {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  ctx.fillStyle = '#282c33';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#808080';
  hctx.fillRect(0, 0, S, S);
  rctx.fillStyle = '#727272';
  rctx.fillRect(0, 0, S, S);

  // Grain + polished center intersection wear
  for (let i = 0; i < 6000; i++) {
    const x = (i * 73) % S;
    const y = (i * 137) % S;
    const v = 32 + ((i * 29) % 28);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    ctx.fillRect(x, y, 1.5, 1.5);
    const hv = 104 + ((i * 31) % 52);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 1.5, 1.5);
  }

  const gWear = rctx.createRadialGradient(S * 0.5, S * 0.5, 24, S * 0.5, S * 0.5, S * 0.45);
  gWear.addColorStop(0, 'rgba(36,36,36,0.75)');
  gWear.addColorStop(1, 'rgba(114,114,114,0)');
  rctx.fillStyle = gWear;
  rctx.fillRect(0, 0, S, S);

  // Crisp HK Yellow Box border & diagonal criss-cross
  const pad = 42;
  ctx.save();
  ctx.beginPath();
  ctx.rect(pad, pad, S - pad * 2, S - pad * 2);
  ctx.clip();

  ctx.strokeStyle = 'rgba(242, 194, 24, 0.90)';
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

  ctx.strokeStyle = 'rgba(245, 200, 30, 0.95)';
  ctx.lineWidth = 13;
  ctx.strokeRect(pad, pad, S - pad * 2, S - pad * 2);

  // White stop lines outside the box
  ctx.fillStyle = 'rgba(242,245,250,0.94)';
  ctx.fillRect(pad, 10, S - pad * 2, 11);
  ctx.fillRect(pad, S - 21, S - pad * 2, 11);
  ctx.fillRect(10, pad, 11, S - pad * 2);
  ctx.fillRect(S - 21, pad, 11, S - pad * 2);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 1.8, 1, 1),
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
 * Authentic Hong Kong Transport Department Bilingual Overhead Road Sign (Green / Blue).
 */
export function createHKSignboardTexture(
  line1Zh: string,
  line1En: string,
  line2Zh: string,
  line2En: string,
  blue = false,
): THREE.CanvasTexture {
  const [c, ctx] = makeCanvas(640, 224);
  ctx.fillStyle = blue ? '#0e4a8c' : '#0b5e36';
  ctx.fillRect(0, 0, 640, 224);

  // Crisp reflective white border
  ctx.strokeStyle = '#f5f7fa';
  ctx.lineWidth = 10;
  ctx.strokeRect(10, 10, 620, 204);

  // Vertical divider
  ctx.fillStyle = '#f5f7fa';
  ctx.fillRect(320, 20, 5, 184);

  // Left Destination
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.font = '800 42px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText(line1Zh, 165, 86);
  ctx.font = '700 28px "Inter", sans-serif';
  ctx.fillText(line1En, 165, 128);
  // Down-lane arrow
  ctx.font = '900 44px sans-serif';
  ctx.fillText('↓', 165, 186);

  // Right Destination
  ctx.font = '800 42px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText(line2Zh, 480, 86);
  ctx.font = '700 28px "Inter", sans-serif';
  ctx.fillText(line2En, 480, 128);
  ctx.font = '900 44px sans-serif';
  ctx.fillText('↘', 480, 186);

  return configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12);
}

/**
 * Hong Kong 50 km/h circular speed limit sign.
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
 * Iconic Kowloon overhanging Neon Sign texture (glows via emissiveMap + UnrealBloomPass).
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
 * Two-lane Hong Kong minor urban street asphalt (single dashed center line + double yellow edge lines + glossy tire tracks).
 */
export function createMinorRoadTextures(): PBRTextureSet {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  ctx.fillStyle = '#2d3138';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#808080';
  hctx.fillRect(0, 0, S, S);
  rctx.fillStyle = '#929292';
  rctx.fillRect(0, 0, S, S);

  let seed = 4099;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 12000; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const v = 32 + Math.floor(rnd() * 34);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 4})`;
    ctx.fillRect(x, y, 1.5, 1.5);
    const hv = 96 + Math.floor(rnd() * 64);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 1.5, 1.5);
  }

  // Polished tire tracks in both lanes
  for (const lx of [S * 0.27, S * 0.73]) {
    const gA = ctx.createLinearGradient(lx - 34, 0, lx + 34, 0);
    gA.addColorStop(0, 'rgba(14,16,20,0)');
    gA.addColorStop(0.5, 'rgba(14,16,20,0.32)');
    gA.addColorStop(1, 'rgba(14,16,20,0)');
    ctx.fillStyle = gA;
    ctx.fillRect(lx - 34, 0, 68, S);

    const gR = rctx.createLinearGradient(lx - 34, 0, lx + 34, 0);
    gR.addColorStop(0, 'rgba(42,42,42,0)');
    gR.addColorStop(0.5, 'rgba(42,42,42,0.75)');
    gR.addColorStop(1, 'rgba(42,42,42,0)');
    rctx.fillStyle = gR;
    rctx.fillRect(lx - 34, 0, 68, S);
  }

  // HK double yellow no-stopping curb lines
  ctx.fillStyle = '#e5b828';
  for (const ex of [12, 22, S - 26, S - 16]) {
    ctx.fillRect(ex, 0, 5, S);
  }

  // Dashed white center divider
  ctx.fillStyle = '#e8ecf0';
  for (let y = 24; y < S; y += 128) {
    ctx.fillRect(S * 0.5 - 4, y, 8, 68);
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 8),
    normalMap: heightCanvasToNormalTexture(hc, 1.7, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Plain unstriped Hong Kong junction tarmac with subtle bitumen specular variation.
 */
export function createJunctionAsphaltTextures(): PBRTextureSet {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  ctx.fillStyle = '#2a2e35';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#808080';
  hctx.fillRect(0, 0, S, S);
  rctx.fillStyle = '#848484';
  rctx.fillRect(0, 0, S, S);

  let seed = 8821;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 6000; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const v = 31 + Math.floor(rnd() * 30);
    ctx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    ctx.fillRect(x, y, 1.5, 1.5);
    const hv = 102 + Math.floor(rnd() * 54);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 1.5, 1.5);
  }

  for (let i = 0; i < 12; i++) {
    const px = rnd() * S;
    const py = rnd() * S;
    const rad = 22 + rnd() * 44;
    const g = rctx.createRadialGradient(px, py, 2, px, py, rad);
    g.addColorStop(0, 'rgba(30,30,30,0.7)');
    g.addColorStop(1, 'rgba(132,132,132,0)');
    rctx.fillStyle = g;
    rctx.fillRect(px - rad, py - rad, rad * 2, rad * 2);
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 8),
    normalMap: heightCanvasToNormalTexture(hc, 1.5, 1, 1),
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
  ctx.fillStyle = 'rgba(242, 245, 248, 0.92)';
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
      // Periodic trigonometric wave superposition (perfectly tileable across 0..1!)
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
