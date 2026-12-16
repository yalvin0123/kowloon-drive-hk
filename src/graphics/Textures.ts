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

function makeSeededRandom(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/**
 * Converts a grayscale height canvas into a tangent-space normal map using a fast direct-indexed 3x3 Sobel kernel.
 * Caps normal-map dimensions at 512px (hardware bilinear/anisotropic filtering keeps relief razor-sharp while cutting
 * startup CPU time & VRAM by >10x!).
 */
export function heightCanvasToNormalTexture(
  heightCanvas: HTMLCanvasElement,
  strength = 2.4,
  repeatX = 1,
  repeatY = 1,
): THREE.CanvasTexture {
  const srcW = heightCanvas.width;
  const srcH = heightCanvas.height;
  const w = Math.min(512, srcW);
  const h = Math.min(512, srcH);

  let workCanvas = heightCanvas;
  if (w !== srcW || h !== srcH) {
    const [scaled, sctx] = makeCanvas(w, h);
    sctx.drawImage(heightCanvas, 0, 0, w, h);
    workCanvas = scaled;
  }

  const srcCtx = workCanvas.getContext('2d')!;
  const src = srcCtx.getImageData(0, 0, w, h).data;

  const [outCanvas, outCtx] = makeCanvas(w, h);
  const dstImg = outCtx.createImageData(w, h);
  const dst = dstImg.data;

  const scale = strength / 255;
  const wm1 = w - 1;
  const hm1 = h - 1;

  for (let y = 0; y < h; y++) {
    const yPrev = (y === 0 ? hm1 : y - 1) * w;
    const yCurr = y * w;
    const yNext = (y === hm1 ? 0 : y + 1) * w;

    for (let x = 0; x < w; x++) {
      const xPrev = x === 0 ? wm1 : x - 1;
      const xNext = x === wm1 ? 0 : x + 1;

      const tl = src[(yPrev + xPrev) << 2];
      const t = src[(yPrev + x) << 2];
      const tr = src[(yPrev + xNext) << 2];
      const l = src[(yCurr + xPrev) << 2];
      const r = src[(yCurr + xNext) << 2];
      const bl = src[(yNext + xPrev) << 2];
      const b = src[(yNext + x) << 2];
      const br = src[(yNext + xNext) << 2];

      const dx = (tr + (r << 1) + br - (tl + (l << 1) + bl)) * scale;
      const dy = (bl + (b << 1) + br - (tl + (t << 1) + tr)) * scale;

      const nx = -dx;
      const ny = -dy;
      const invLen = 127.5 / Math.sqrt(nx * nx + ny * ny + 1.0);

      const idx = (yCurr + x) << 2;
      dst[idx] = (nx * invLen + 127.5) | 0;
      dst[idx + 1] = (ny * invLen + 127.5) | 0;
      dst[idx + 2] = (invLen + 127.5) | 0;
      dst[idx + 3] = 255;
    }
  }

  outCtx.putImageData(dstImg, 0, 0);
  return configureTexture(new THREE.CanvasTexture(outCanvas), repeatX, repeatY, false, 8);
}

/**
 * Seamless 1:1 tileable 256x256 world-space micro-asphalt aggregate detail texture:
 * Packed with ~65,000 tiny 1-pixel mineral grains (dark bitumen pores, mid-grey crushed granite,
 * and dense pale quartz micro-specks) sampled in world space at ~1.1m/tile (~4mm per particle!).
 * R = albedo grain modulation around 0.5 neutral; G = subtle mineral crystal specular glint.
 */
export function createMicroAsphaltDetailTexture(): THREE.CanvasTexture {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const img = ctx.createImageData(S, S);
  const d = img.data;

  let seed = 424242;
  const nextInt = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return seed >>> 0;
  };

  for (let i = 0, n = S * S; i < n; i++) {
    const r0 = nextInt();
    const r1 = nextInt();
    const kind = r0 & 31;
    let grain: number;
    let glint = 0;

    if (kind < 7) {
      // Tiny dark bitumen micro-pore / basalt speck
      grain = 72 + ((r0 >>> 8) & 34);
    } else if (kind < 22) {
      // Dense fine dark-to-mid granite grit
      grain = 108 + ((r0 >>> 8) & 40);
    } else if (kind < 29) {
      // Crisp light-grey crushed stone micro-chip
      grain = 148 + ((r0 >>> 8) & 42);
      glint = 75 + ((r1 >>> 8) & 60);
    } else {
      // Tiny bright silica / quartz mineral fleck
      grain = 188 + ((r0 >>> 8) & 54);
      glint = 155 + ((r1 >>> 8) & 85);
    }

    const p = i * 4;
    d[p] = grain;
    d[p + 1] = glint;
    d[p + 2] = grain;
    d[p + 3] = 255;
  }

  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Paints photorealistic weathered Hong Kong tarmac base into albedo/height/roughness buffers:
 * sun-weathered mid-grey asphalt with coarse/medium aggregate variation, subtle resurfaced utility
 * patches, and organic tar-sealed micro-cracks matching the upscaled Kowloon aerial photos.
 */
function paintCoarseAsphaltBase(
  ctx: CanvasRenderingContext2D,
  hctx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D | null,
  S: number,
  seedInit: number,
  baseLuma = 66,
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
  const rnd = () => nextInt() / 4294967296;

  // Low-frequency mottled asphalt weathering wave (periodic in S so tiling is 100% seamless!)
  const TAU = Math.PI * 2;
  for (let y = 0; y < S; y++) {
    const v = y / S;
    const wy = Math.sin(TAU * v * 2 + 0.4) * 3.2 + Math.cos(TAU * v * 5 - 1.1) * 1.8;
    for (let x = 0; x < S; x++) {
      const u = x / S;
      const r0 = nextInt();
      const fine = ((r0 & 255) - 128) * 0.11;
      const micro = (((r0 >>> 8) & 255) - 128) * 0.07;
      const mottle = Math.sin(TAU * (u * 3 + v * 2)) * 2.6 + Math.cos(TAU * (u * 2 - v * 3)) * 2.1 + wy;
      const l = Math.max(32, Math.min(122, baseLuma + mottle + fine + micro));
      const p = (y * S + x) * 4;
      // Subtle warm-neutral Kowloon granite bitumen tone
      cd[p] = l + 2;
      cd[p + 1] = l + 2;
      cd[p + 2] = l + 4;
      cd[p + 3] = 255;

      const hv = Math.max(58, Math.min(198, 128 + fine * 2.6 + micro * 1.4));
      hd[p] = hv;
      hd[p + 1] = hv;
      hd[p + 2] = hv;
      hd[p + 3] = 255;

      if (rd) {
        const rv = Math.max(182, Math.min(246, 222 - mottle * 1.4 - fine * 0.9));
        rd[p] = rv;
        rd[p + 1] = rv;
        rd[p + 2] = rv;
        rd[p + 3] = 255;
      }
    }
  }

  ctx.putImageData(cImg, 0, 0);
  hctx.putImageData(hImg, 0, 0);
  if (rctx && rImg) rctx.putImageData(rImg, 0, 0);

  // Subtle darker resurfaced utility trench repair patches (seen across Nathan Rd, CSW Rd & SSP aerials!)
  const patchCount = S >= 1024 ? 5 : 2;
  for (let i = 0; i < patchCount; i++) {
    const px = S * (0.12 + rnd() * 0.68);
    const py = S * (0.08 + rnd() * 0.72);
    const pw = S * (0.07 + rnd() * 0.11);
    const ph = S * (0.09 + rnd() * 0.16);
    const darker = rnd() > 0.35;
    ctx.fillStyle = darker ? 'rgba(28,31,36,0.22)' : 'rgba(104,108,114,0.16)';
    ctx.fillRect(px, py, pw, ph);
    ctx.strokeStyle = 'rgba(18,20,24,0.42)';
    ctx.lineWidth = Math.max(1.5, S * 0.0022);
    ctx.strokeRect(px, py, pw, ph);

    hctx.strokeStyle = '#404040';
    hctx.lineWidth = Math.max(1.5, S * 0.0024);
    hctx.strokeRect(px, py, pw, ph);
    if (rctx) {
      rctx.fillStyle = darker ? 'rgba(175,175,175,0.25)' : 'rgba(232,232,232,0.20)';
      rctx.fillRect(px, py, pw, ph);
    }
  }

  // Subtle organic bitumen tar-sealed micro-cracks
  const crackCount = S >= 1024 ? 6 : 3;
  ctx.strokeStyle = 'rgba(20,22,26,0.38)';
  ctx.lineWidth = Math.max(1.2, S * 0.0018);
  hctx.strokeStyle = '#484848';
  hctx.lineWidth = Math.max(1.2, S * 0.0018);
  for (let c = 0; c < crackCount; c++) {
    let cx = S * (0.14 + rnd() * 0.72);
    let cy = S * (0.08 + rnd() * 0.78);
    ctx.beginPath();
    hctx.beginPath();
    ctx.moveTo(cx, cy);
    hctx.moveTo(cx, cy);
    const segs = 5 + Math.floor(rnd() * 5);
    for (let s = 0; s < segs; s++) {
      cx += (rnd() - 0.5) * S * 0.055;
      cy += (rnd() - 0.35) * S * 0.065;
      ctx.lineTo(cx, cy);
      hctx.lineTo(cx, cy);
    }
    ctx.stroke();
    hctx.stroke();
  }
}

/**
 * Lightly speckles fine tarmac grain through painted thermoplastic road markings.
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
    const v = 52 + Math.floor(rnd() * 34);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 4},0.26)`;
    ctx.fillRect(x, y, 1.3, 1.3);
  }
}

/**
 * Draws realistic twin rubber wheel-rut wear tracks (left + right tire paths) for a driving lane.
 */
function paintLaneWheelTracks(
  ctx: CanvasRenderingContext2D,
  rctx: CanvasRenderingContext2D,
  laneCenterX: number,
  trackHalfSep: number,
  trackWidth: number,
  S: number,
  intensity = 0.24,
): void {
  for (const offset of [-trackHalfSep, trackHalfSep]) {
    const tx = laneCenterX + offset;
    const gA = ctx.createLinearGradient(tx - trackWidth, 0, tx + trackWidth, 0);
    gA.addColorStop(0, 'rgba(20,22,26,0)');
    gA.addColorStop(0.5, `rgba(20,22,26,${intensity})`);
    gA.addColorStop(1, 'rgba(20,22,26,0)');
    ctx.fillStyle = gA;
    ctx.fillRect(tx - trackWidth, 0, trackWidth * 2, S);

    // Polished rubber wheel paths have visibly lower roughness than unworn shoulder asphalt
    const gR = rctx.createLinearGradient(tx - trackWidth, 0, tx + trackWidth, 0);
    gR.addColorStop(0, 'rgba(148,148,148,0)');
    gR.addColorStop(0.5, 'rgba(148,148,148,0.48)');
    gR.addColorStop(1, 'rgba(148,148,148,0)');
    rctx.fillStyle = gR;
    rctx.fillRect(tx - trackWidth, 0, trackWidth * 2, S);
  }
}

/**
 * Photorealistic Hong Kong urban avenue asphalt (1024x1024 PBR albedo + normal + roughness):
 * Matched to upscaled Salisbury Rd, Nathan Rd, Cheung Sha Wan Rd & Lai Chi Kok Rd aerial photos.
 */
export function createAsphaltTextures(): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 1337, 66);

  // Subtle dark drainage gutter shadow strip along both kerbs
  const gLeft = ctx.createLinearGradient(0, 0, 56, 0);
  gLeft.addColorStop(0, 'rgba(18,20,24,0.46)');
  gLeft.addColorStop(1, 'rgba(18,20,24,0)');
  ctx.fillStyle = gLeft;
  ctx.fillRect(0, 0, 56, S);
  const gRight = ctx.createLinearGradient(S - 56, 0, S, 0);
  gRight.addColorStop(0, 'rgba(18,20,24,0)');
  gRight.addColorStop(1, 'rgba(18,20,24,0.46)');
  ctx.fillStyle = gRight;
  ctx.fillRect(S - 56, 0, 56, S);

  // Twin worn rubber wheel-rut tracks along all 4 HK urban lanes (2 per carriageway)
  for (const lx of [S * 0.165, S * 0.38, S * 0.62, S * 0.835]) {
    paintLaneWheelTracks(ctx, rctx, lx, 34, 30, S, 0.25);
  }

  // Bitumen longitudinal paver seams between lanes
  ctx.strokeStyle = 'rgba(22,25,30,0.52)';
  ctx.lineWidth = 3.5;
  for (const seamX of [S * 0.275, S * 0.5, S * 0.725]) {
    ctx.beginPath();
    ctx.moveTo(seamX, 0);
    ctx.lineTo(seamX, S);
    ctx.stroke();
    hctx.strokeStyle = '#4c4c4c';
    hctx.lineWidth = 3;
    hctx.beginPath();
    hctx.moveTo(seamX, 0);
    hctx.lineTo(seamX, S);
    hctx.stroke();
  }

  // Detailed cast-iron Hong Kong stormwater gully grates along both road gutters
  const drawGullyGrate = (gx: number, gy: number) => {
    ctx.fillStyle = '#20242a';
    ctx.fillRect(gx, gy, 22, 42);
    ctx.strokeStyle = '#5a626e';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(gx, gy, 22, 42);
    ctx.fillStyle = '#0c0f14';
    for (let bar = gy + 5; bar < gy + 38; bar += 5.5) {
      ctx.fillRect(gx + 3, bar, 16, 2.8);
    }
    // Subtle dark water-runoff stain downstream of gully
    ctx.fillStyle = 'rgba(16,18,22,0.22)';
    ctx.fillRect(gx - 2, gy + 42, 26, 28);

    hctx.fillStyle = '#2c2c2c';
    hctx.fillRect(gx, gy, 22, 42);
    hctx.fillStyle = '#707070';
    for (let bar = gy + 5; bar < gy + 38; bar += 5.5) {
      hctx.fillRect(gx + 3, bar, 16, 2.8);
    }
    rctx.fillStyle = '#747474';
    rctx.fillRect(gx, gy, 22, 42);
  };
  for (const gy of [160, 670]) {
    drawGullyGrate(2, gy);
    drawGullyGrate(S - 24, gy);
  }

  // Cast-iron circular & rectangular DSD utility manhole covers
  for (const [mx, my] of [[S * 0.145, 420], [S * 0.855, 860]]) {
    ctx.fillStyle = '#3c424c';
    ctx.beginPath();
    ctx.arc(mx, my, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#626a76';
    ctx.lineWidth = 2.5;
    ctx.stroke();
    // Cross-hatch iron lid texture
    ctx.strokeStyle = '#252930';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(mx - 12, my);
    ctx.lineTo(mx + 12, my);
    ctx.moveTo(mx, my - 12);
    ctx.lineTo(mx, my + 12);
    ctx.stroke();
    hctx.fillStyle = '#565656';
    hctx.beginPath();
    hctx.arc(mx, my, 18, 0, Math.PI * 2);
    hctx.fill();
    rctx.fillStyle = '#808080';
    rctx.beginPath();
    rctx.arc(mx, my, 18, 0, Math.PI * 2);
    rctx.fill();
  }

  // Hong Kong 24-Hour Double Yellow No-Stopping Kerb Lines
  ctx.fillStyle = '#edb91a';
  ctx.fillRect(26, 0, 10, S);
  ctx.fillRect(42, 0, 10, S);
  ctx.fillRect(S - 52, 0, 10, S);
  ctx.fillRect(S - 36, 0, 10, S);

  // Center double white solid divider
  ctx.fillStyle = '#eef2f7';
  ctx.fillRect(S * 0.5 - 12, 0, 8, S);
  ctx.fillRect(S * 0.5 + 4, 0, 8, S);

  // Crisp HK dashed white lane dividers + subtle reflective cat's-eye studs between dashes
  ctx.fillStyle = '#eaedf2';
  for (let y = 32; y < S; y += 172) {
    ctx.fillRect(S * 0.275 - 5.5, y, 11, 88);
    ctx.fillRect(S * 0.725 - 5.5, y, 11, 88);
    // Cat's-eye road stud centered in gap
    ctx.fillStyle = '#d4dbe4';
    ctx.fillRect(S * 0.275 - 4, y + 126, 8, 8);
    ctx.fillRect(S * 0.725 - 4, y + 126, 8, 8);
    ctx.fillStyle = '#eaedf2';
  }

  weatherPaintedMarkings(ctx, S, 7711);

  // Subtle damp/worn specular sheen patches along wheel ruts & drainage gutters (Forza/ETS2 dusk & night sheen!)
  const srnd = makeSeededRandom(4409);
  for (let i = 0; i < 18; i++) {
    const px = 44 + srnd() * (S - 88);
    const py = srnd() * S;
    const rx = 22 + srnd() * 44;
    const ry = 48 + srnd() * 96;
    const grad = rctx.createRadialGradient(px, py, 2, px, py, Math.max(rx, ry));
    grad.addColorStop(0, 'rgba(72,72,72,0.52)');
    grad.addColorStop(1, 'rgba(72,72,72,0)');
    rctx.fillStyle = grad;
    rctx.beginPath();
    rctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
    rctx.fill();
  }

  // Thermoplastic markings are slightly smoother than bare stone aggregate
  rctx.fillStyle = '#b4b4b4';
  rctx.fillRect(26, 0, 28, S);
  rctx.fillRect(S - 54, 0, 28, S);
  rctx.fillRect(S * 0.5 - 12, 0, 24, S);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 16),
    normalMap: heightCanvasToNormalTexture(hc, 1.85, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Authentic Hong Kong Arterial Asphalt with Dedicated Kerbside LHT BUS LANE / 巴士線
 * (Nathan Road Prince Edward -> Mong Kok -> Yau Ma Tei -> TST & KMB Depot approaches):
 * terracotta-red high-friction surface, solid white boundary lines, and directional bilingual stencils.
 */
export function createBusLaneAsphaltTextures(): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 2468, 66);

  // Subtle dark drainage gutter shadow strip along both kerbs
  const gLeft = ctx.createLinearGradient(0, 0, 56, 0);
  gLeft.addColorStop(0, 'rgba(18,20,24,0.46)');
  gLeft.addColorStop(1, 'rgba(18,20,24,0)');
  ctx.fillStyle = gLeft;
  ctx.fillRect(0, 0, 56, S);
  const gRight = ctx.createLinearGradient(S - 56, 0, S, 0);
  gRight.addColorStop(0, 'rgba(18,20,24,0)');
  gRight.addColorStop(1, 'rgba(18,20,24,0.46)');
  ctx.fillStyle = gRight;
  ctx.fillRect(S - 56, 0, 56, S);

  // Dedicated HK terracotta-red high-friction thermal surface on both kerbside LHT bus lanes
  ctx.fillStyle = 'rgba(148, 46, 40, 0.36)';
  ctx.fillRect(54, 0, S * 0.275 - 60, S);
  ctx.fillRect(S * 0.725 + 6, 0, S - 54 - (S * 0.725 + 6), S);

  // Twin worn wheel-rut tracks along all 4 lanes
  for (const lx of [S * 0.165, S * 0.38, S * 0.62, S * 0.835]) {
    paintLaneWheelTracks(ctx, rctx, lx, 34, 30, S, 0.28);
  }

  // HK 24-Hour Double Yellow No-Stopping Kerb Lines
  ctx.fillStyle = '#edb91a';
  ctx.fillRect(26, 0, 10, S);
  ctx.fillRect(42, 0, 10, S);
  ctx.fillRect(S - 52, 0, 10, S);
  ctx.fillRect(S - 36, 0, 10, S);

  // Center double white solid divider
  ctx.fillStyle = '#eef2f7';
  ctx.fillRect(S * 0.5 - 12, 0, 8, S);
  ctx.fillRect(S * 0.5 + 4, 0, 8, S);

  // Continuous thick solid white HK BUS LANE demarcation lines (250mm statutory width!)
  ctx.fillStyle = '#f2f5fa';
  ctx.fillRect(S * 0.275 - 7, 0, 14, S);
  ctx.fillRect(S * 0.725 - 7, 0, 14, S);

  // Bilingual "BUS LANE / 巴士線" stencils oriented strictly in each LHT travel direction!
  const drawBusStencil = (cx: number, cy: number, flip180: boolean) => {
    ctx.save();
    ctx.translate(cx, cy);
    if (flip180) ctx.rotate(Math.PI);
    ctx.fillStyle = 'rgba(244,247,252,0.92)';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // Elongated vertically for authentic foreshortened driver perspective
    ctx.save();
    ctx.scale(0.86, 1.85);
    ctx.font = '900 44px "Noto Sans TC","PingFang HK","Microsoft JhengHei",sans-serif';
    ctx.fillText('巴士線', 0, -56);
    ctx.font = '900 36px "Helvetica Neue",Arial,sans-serif';
    ctx.fillText('BUS', 0, 12);
    ctx.fillText('LANE', 0, 52);
    ctx.restore();
    ctx.restore();
  };

  // Left lane travels Bottom->Top (upright); Right lane travels Top->Bottom (rotated 180 deg)
  drawBusStencil(S * 0.165, S * 0.5, false);
  drawBusStencil(S * 0.835, S * 0.5, true);

  weatherPaintedMarkings(ctx, S, 8821);

  // Damp/worn specular sheen patches
  const srnd = makeSeededRandom(5512);
  for (let i = 0; i < 16; i++) {
    const px = 48 + srnd() * (S - 96);
    const py = srnd() * S;
    const rx = 24 + srnd() * 40;
    const ry = 50 + srnd() * 90;
    const grad = rctx.createRadialGradient(px, py, 2, px, py, Math.max(rx, ry));
    grad.addColorStop(0, 'rgba(68,68,68,0.54)');
    grad.addColorStop(1, 'rgba(68,68,68,0)');
    rctx.fillStyle = grad;
    rctx.beginPath();
    rctx.ellipse(px, py, rx, ry, 0, 0, Math.PI * 2);
    rctx.fill();
  }

  rctx.fillStyle = '#b0b0b0';
  rctx.fillRect(S * 0.275 - 7, 0, 14, S);
  rctx.fillRect(S * 0.725 - 7, 0, 14, S);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 16),
    normalMap: heightCanvasToNormalTexture(hc, 1.85, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Hong Kong Yellow Box Junction overlay texture (1024x1024, transparent between painted markings
 * so it composites seamlessly over weathered junction tarmac without hard square edges!).
 */
export function createYellowBoxTextures(): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);

  const pad = 74;
  ctx.save();
  ctx.beginPath();
  ctx.rect(pad, pad, S - pad * 2, S - pad * 2);
  ctx.clip();

  // Crisp HK Transport Dept amber-yellow cross-hatch lattice
  ctx.strokeStyle = 'rgba(245, 196, 22, 0.90)';
  ctx.lineWidth = 17;
  for (let k = -S; k < S * 2; k += 108) {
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

  // Bold outer yellow box boundary border
  ctx.strokeStyle = 'rgba(248, 202, 26, 0.95)';
  ctx.lineWidth = 22;
  ctx.strokeRect(pad, pad, S - pad * 2, S - pad * 2);

  // Crisp HK double white stop lines set outside the yellow box
  ctx.fillStyle = 'rgba(242,246,250,0.92)';
  ctx.fillRect(pad, 16, S - pad * 2, 16);
  ctx.fillRect(pad, S - 32, S - pad * 2, 16);
  ctx.fillRect(16, pad, 16, S - pad * 2);
  ctx.fillRect(S - 32, pad, 16, S - pad * 2);

  // Subtle tire-scuff wear transparency punch-through
  let seed = 3191;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
    return (seed >>> 0) / 4294967296;
  };
  ctx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 6500; i++) {
    ctx.fillStyle = `rgba(0,0,0,${0.12 + rnd() * 0.22})`;
    ctx.fillRect(rnd() * S, rnd() * S, 2.5, 2.5);
  }
  ctx.globalCompositeOperation = 'source-over';

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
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
 * Lush Kowloon Park & roadside verge subtropical manicured lawn texture (512x512).
 */
export function createGrassTexture(): THREE.CanvasTexture {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  ctx.fillStyle = '#3f6f2c';
  ctx.fillRect(0, 0, S, S);
  let seed = 881;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  // Soft organic sunlight & clover patches
  for (let i = 0; i < 48; i++) {
    const px = rnd() * S;
    const py = rnd() * S;
    const pr = 24 + rnd() * 52;
    const gr = ctx.createRadialGradient(px, py, 2, px, py, pr);
    const bright = rnd() > 0.45;
    gr.addColorStop(0, bright ? 'rgba(104,158,56,0.22)' : 'rgba(34,68,24,0.20)');
    gr.addColorStop(1, 'rgba(63,111,44,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
  }
  // Dense crisp grass blades
  for (let i = 0; i < 18000; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const g = 78 + Math.floor(rnd() * 76);
    ctx.fillStyle = `rgb(${Math.floor(g * 0.56)},${g},${Math.floor(g * 0.32)})`;
    ctx.fillRect(x, y, 2, 4 + rnd() * 3);
  }
  return configureTexture(new THREE.CanvasTexture(c), 12, 12, true, 12);
}

/**
 * Authentic Hong Kong interlocking concrete eco-paver sidewalk texture (1024x1024) + Sobel normal map.
 * Standard 200x100mm HK eco-paver running bond with pale terracotta/buff accent band courses,
 * subtle concrete expansion joints, weathered mineral grit, and recessed utility inspection hatches.
 */
export function createSidewalkTextures(): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);

  ctx.fillStyle = '#8b867e';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#4e4e4e';
  hctx.fillRect(0, 0, S, S);

  let seed = 5519;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  const bw = 64;
  const bh = 32;
  for (let row = 0; row < S / bh; row++) {
    const y = row * bh;
    const offX = (row % 2) * (bw * 0.5);
    const isBandRow = row % 8 === 0;
    const isDarkBorder = row % 16 === 0;
    for (let col = -1; col <= S / bw; col++) {
      const x = col * bw + offX;
      const v = rnd();
      let r: number, g: number, b: number;
      if (isDarkBorder) {
        const sh = 128 + Math.floor(v * 18);
        r = sh + 4;
        g = sh + 1;
        b = sh - 4;
      } else if (isBandRow) {
        // Signature HK pale terracotta/buff accent band paver row
        r = 172 + Math.floor(v * 18);
        g = 144 + Math.floor(v * 15);
        b = 124 + Math.floor(v * 13);
      } else {
        const shade = 152 + Math.floor(v * 24);
        r = shade + 3;
        g = shade + 1;
        b = shade - 4;
      }
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(x + 2, y + 2, bw - 4, bh - 4);

      // Subtle top bevel & bottom shadow per brick
      ctx.fillStyle = 'rgba(255,255,255,0.10)';
      ctx.fillRect(x + 2, y + 2, bw - 4, 3);
      ctx.fillStyle = 'rgba(20,18,16,0.08)';
      ctx.fillRect(x + 2, y + bh - 5, bw - 4, 3);

      const hv = 178 + Math.floor(v * 28);
      hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
      hctx.fillRect(x + 2, y + 2, bw - 4, bh - 4);
    }
  }

  // Occasional recessed Hong Kong WSD / CLP / HKT cast-iron sidewalk inspection covers
  for (const [ix, iy] of [[212, 340], [724, 812]]) {
    ctx.fillStyle = '#5a5f66';
    ctx.fillRect(ix, iy, 68, 52);
    ctx.strokeStyle = '#383c42';
    ctx.lineWidth = 4;
    ctx.strokeRect(ix, iy, 68, 52);
    ctx.strokeStyle = '#757b84';
    ctx.lineWidth = 2;
    ctx.strokeRect(ix + 6, iy + 6, 56, 40);
    hctx.fillStyle = '#909090';
    hctx.fillRect(ix, iy, 68, 52);
    hctx.strokeStyle = '#303030';
    hctx.lineWidth = 4;
    hctx.strokeRect(ix, iy, 68, 52);
  }

  // Fine weathered mineral paver grit & subtle rain mottling
  for (let i = 0; i < 16000; i++) {
    const gx = rnd() * S;
    const gy = rnd() * S;
    const dark = rnd() > 0.48;
    ctx.fillStyle = dark ? 'rgba(38,36,34,0.10)' : 'rgba(248,244,238,0.09)';
    ctx.fillRect(gx, gy, 2, 2);
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 16),
    normalMap: heightCanvasToNormalTexture(hc, 1.65, 1, 1),
  };
}

/**
 * Authentic Hong Kong cut-granite roadside kerb blocks (256x256 PBR albedo + Sobel normal map)
 * with 1m block expansion joints, top chamfer highlight, and dark gutter splash weathering.
 */
export function createGraniteKerbTextures(): PBRTextureSet {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);

  const grad = ctx.createLinearGradient(0, 0, 0, S);
  grad.addColorStop(0.0, '#d2cec6');
  grad.addColorStop(0.22, '#c0bcb4');
  grad.addColorStop(0.75, '#a6a39c');
  grad.addColorStop(1.0, '#6e6c68'); // road gutter splash grime along bottom
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#a0a0a0';
  hctx.fillRect(0, 0, S, S);

  let seed = 6397;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 4200; i++) {
    const x = rnd() * S;
    const y = rnd() * S;
    const v = 110 + Math.floor(rnd() * 90);
    ctx.fillStyle = `rgba(${v},${v - 1},${v - 4},0.28)`;
    ctx.fillRect(x, y, 2, 2);
    const hv = 128 + Math.floor((rnd() - 0.5) * 44);
    hctx.fillStyle = `rgb(${hv},${hv},${hv})`;
    hctx.fillRect(x, y, 2, 2);
  }

  // Granite kerb block vertical mortar joints every 64px (~1m per block)
  ctx.strokeStyle = 'rgba(42,42,44,0.62)';
  ctx.lineWidth = 3;
  hctx.strokeStyle = '#363636';
  hctx.lineWidth = 4;
  for (let x = 0; x < S; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, S);
    ctx.stroke();
    hctx.beginPath();
    hctx.moveTo(x, 0);
    hctx.lineTo(x, S);
    hctx.stroke();
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 1.8, 1, 1),
  };
}

export type FacadeStyle = FacadeStyleName;

/**
 * Authentic Hong Kong architectural building facade PBR textures (albedo + normal + roughness
 * + metalness + night emissive), directly matched to the upscaled Kowloon aerial imagery.
 */
export function createFacadeTextureSet(style: FacadeStyle): PBRTextureSet {
  const W = style === 'podium' ? 1024 : 512;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);
  const [hc, hctx] = makeCanvas(W, H);
  const [ec, ectx] = makeCanvas(W, H);
  const [rc, rctx] = makeCanvas(W, H);
  const [mc, mctx] = makeCanvas(W, H);

  hctx.fillStyle = '#b4b4b4'; // raised concrete/masonry wall plane default
  hctx.fillRect(0, 0, W, H);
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
    ctx.fillStyle = isGold ? '#9c7e42' : '#3d5d7a';
    ctx.fillRect(0, 0, W, H);
    hctx.fillStyle = '#787878';
    hctx.fillRect(0, 0, W, H);
    rctx.fillStyle = isGold ? '#1c1c1c' : '#202020';
    rctx.fillRect(0, 0, W, H);
    mctx.fillStyle = isGold ? '#c8c8c8' : '#b8b8b8';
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
        const shadeShift = rnd() > 0.72;
        if (isGold) {
          g.addColorStop(0, shadeShift ? '#f6dc9a' : '#ecd084');
          g.addColorStop(0.5, '#caa04e');
          g.addColorStop(1, '#8e6d2c');
        } else {
          g.addColorStop(0, shadeShift ? '#94c0e6' : '#7baad4');
          g.addColorStop(0.55, '#4b7398');
          g.addColorStop(1, '#325270');
        }
        ctx.fillStyle = g;
        ctx.fillRect(x, y, w, h);

        // Subtle interior venetian blind / ceiling drop hint inside office panes
        if (rnd() > 0.55) {
          ctx.fillStyle = 'rgba(220,234,248,0.16)';
          ctx.fillRect(x + 2, y + 2, w - 4, h * (0.28 + rnd() * 0.35));
        }

        // Raised metallic vertical mullions in height map
        hctx.fillStyle = '#dcdcdc';
        hctx.fillRect(col * cw, r * rh, 3, rh);
        hctx.fillRect((col + 1) * cw - 3, r * rh, 3, rh);

        if (rnd() > 0.56) {
          const warm = rnd() > 0.42;
          ectx.fillStyle = warm ? '#ffd898' : '#aee0ff';
          ectx.fillRect(x + 2, y + 2, w - 4, h - 4);
        }
      }
      // Anodized aluminum spandrel floor slab
      ctx.fillStyle = isGold ? '#4e3b1b' : '#182430';
      ctx.fillRect(0, r * rh, W, 6);
      hctx.fillStyle = '#e8e8e8';
      hctx.fillRect(0, r * rh, W, 6);
      rctx.fillStyle = '#525252';
      rctx.fillRect(0, r * rh, W, 6);
      mctx.fillStyle = '#999999';
      mctx.fillRect(0, r * rh, W, 6);
    }
  } else if (style === 'peninsula') {
    // Classic 1928 Hong Kong colonial cream granite & glossy arched windows (IMG_4842!)
    ctx.fillStyle = '#e2d9c6';
    ctx.fillRect(0, 0, W, H);
    const cols = 6;
    const rows = 8;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      ctx.fillStyle = '#d0c4aa';
      ctx.fillRect(0, r * rh, W, 9);
      hctx.fillStyle = '#e6e6e6';
      hctx.fillRect(0, r * rh, W, 9);
      for (let col = 0; col < cols; col++) {
        const cx = col * cw + cw * 0.5;
        const y = r * rh + 13;
        const ww = cw * 0.52;
        const wh = rh - 21;

        for (const [targetCtx, colStr] of [
          [ctx, '#28333e'],
          [hctx, '#424242'],
          [rctx, '#141414'],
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

        // Classical fluted stone pilasters
        ctx.fillStyle = '#ebe3cf';
        ctx.fillRect(col * cw, r * rh, 9, rh);
        hctx.fillStyle = '#dedede';
        hctx.fillRect(col * cw, r * rh, 9, rh);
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
        hctx.fillStyle = '#c8c8c8';
        hctx.fillRect(x + off, y, 34, 12);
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
    // Hong Kong Polytechnic University (PolyU) & heritage red terracotta brick with reflective ribbon windows
    ctx.fillStyle = '#924234';
    ctx.fillRect(0, 0, W, H);
    for (let y = 0; y < H; y += 12) {
      const off = ((y / 12) % 2) * 16;
      for (let x = -16; x < W; x += 32) {
        const d = Math.floor(rnd() * 22) - 11;
        ctx.fillStyle = `rgb(${144 + d},${65 + Math.floor(d * 0.45)},${50 + Math.floor(d * 0.4)})`;
        ctx.fillRect(x + off, y, 30, 10);
        hctx.fillStyle = '#c4c4c4';
        hctx.fillRect(x + off, y, 30, 10);
      }
    }
    const cols = 6;
    const rows = 9;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      ctx.fillStyle = '#c8bfb0';
      ctx.fillRect(0, r * rh, W, 6);
      hctx.fillStyle = '#e0e0e0';
      hctx.fillRect(0, r * rh, W, 6);
      for (let col = 0; col < cols; col++) {
        const x = col * cw + 9;
        const y = r * rh + 12;
        const w = cw - 18;
        const h = rh - 20;
        ctx.fillStyle = '#20303f';
        ctx.fillRect(x, y, w, h);
        hctx.fillStyle = '#484848';
        hctx.fillRect(x, y, w, h);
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
    // Authentic Kowloon Street-Level Commercial Shopfronts (1024x512):
    // Granite/tile colonnade piers, colorful bilingual HK shopfront fascia signboards,
    // corrugated roller-shutter housings, glazed display windows & warm lit shop interiors!
    ctx.fillStyle = '#cfc9be'; // Upper podium stone/tile cladding
    ctx.fillRect(0, 0, W, H);
    hctx.fillStyle = '#c4c4c4';
    hctx.fillRect(0, 0, W, H);

    // Upper mezzanine ribbon band (2nd floor commercial windows above street shopfronts)
    ctx.fillStyle = '#b9b3a7';
    ctx.fillRect(0, 0, W, 148);
    ctx.fillStyle = '#8b877e';
    ctx.fillRect(0, 142, W, 10);
    hctx.fillStyle = '#e8e8e8';
    hctx.fillRect(0, 142, W, 10);

    for (let m = 0; m < 8; m++) {
      const mx = m * 128 + 10;
      ctx.fillStyle = '#243544';
      ctx.fillRect(mx, 20, 108, 102);
      hctx.fillStyle = '#4e4e4e';
      hctx.fillRect(mx, 20, 108, 102);
      rctx.fillStyle = '#161616';
      rctx.fillRect(mx, 20, 108, 102);
      mctx.fillStyle = '#c8c8c8';
      mctx.fillRect(mx, 20, 108, 102);
      ctx.strokeStyle = '#8e969e';
      ctx.lineWidth = 3;
      ctx.strokeRect(mx, 20, 108, 102);
      if (rnd() > 0.45) {
        ectx.fillStyle = rnd() > 0.4 ? '#ffe2a8' : '#d6eeff';
        ectx.fillRect(mx + 4, 24, 100, 94);
      }
    }

    // 4 Authentic Hong Kong Street-Level Shop Bays (with bilingual fascia signs!)
    const shops: [string, string, string, string, string][] = [
      ['藥房參茸', 'PHARMACY', '#b81d24', '#fff5cc', '#222b38'],
      ['冰室茶餐廳', 'HK CAFE', '#135c3e', '#ffffff', '#2d241b'],
      ['珠寶鐘錶', 'JEWELLERY', '#182438', '#f6d17a', '#1d222a'],
      ['餅店超市', 'BAKERY · MART', '#c86a18', '#ffffff', '#242930'],
    ];
    const bays = shops.length;
    const bw = W / bays;

    for (let i = 0; i < bays; i++) {
      const [zh, en, signBg, signFg, frameCol] = shops[i];
      const bx = i * bw;

      // Polished granite/tiled structural shopfront pier between bays
      ctx.fillStyle = '#a8a298';
      ctx.fillRect(bx, 152, 18, H - 152);
      ctx.fillRect(bx + bw - 18, 152, 18, H - 152);
      hctx.fillStyle = '#dedede';
      hctx.fillRect(bx, 152, 18, H - 152);
      hctx.fillRect(bx + bw - 18, 152, 18, H - 152);

      // Bold Illuminated Hong Kong Shopfront Fascia Signboard (y = 160..248)
      const sx = bx + 18;
      const sw = bw - 36;
      ctx.fillStyle = signBg;
      ctx.fillRect(sx, 160, sw, 86);
      ctx.strokeStyle = '#eef2f6';
      ctx.lineWidth = 3;
      ctx.strokeRect(sx + 4, 164, sw - 8, 78);
      hctx.fillStyle = '#f0f0f0';
      hctx.fillRect(sx, 160, sw, 86);
      rctx.fillStyle = '#484848';
      rctx.fillRect(sx, 160, sw, 86);

      ctx.fillStyle = signFg;
      ctx.textAlign = 'center';
      ctx.font = '900 32px "PingFang HK", "Noto Sans TC", sans-serif';
      ctx.fillText(zh, sx + sw * 0.5, 200, sw - 20);
      ctx.font = '800 18px "Inter", sans-serif';
      ctx.fillText(en, sx + sw * 0.5, 230, sw - 20);

      // Fascia night glow
      ectx.fillStyle = signBg;
      ectx.fillRect(sx + 6, 168, sw - 12, 70);
      ectx.fillStyle = signFg;
      ectx.fillRect(sx + 24, 182, sw - 48, 38);

      // Rolled-up metallic shutter box directly under fascia (y = 248..274)
      ctx.fillStyle = '#737982';
      ctx.fillRect(sx, 248, sw, 26);
      ctx.fillStyle = '#525860';
      for (let sy = 252; sy < 274; sy += 6) {
        ctx.fillRect(sx, sy, sw, 2);
      }

      // Glossy Display Window + Aluminum Door Frame + Warm Interior Shop Shelves
      const wy = 276;
      const wh = H - wy - 14;
      const wg = ctx.createLinearGradient(sx, wy, sx, wy + wh);
      wg.addColorStop(0, '#5a748c');
      wg.addColorStop(0.35, '#2b3e50');
      wg.addColorStop(1, '#1a2530');
      ctx.fillStyle = wg;
      ctx.fillRect(sx + 4, wy, sw - 8, wh);

      // Subtle interior warm merchandise / counter glow visible behind glass
      ctx.fillStyle = 'rgba(255, 224, 168, 0.22)';
      ctx.fillRect(sx + 16, wy + 24, sw * 0.52, wh * 0.42);
      ctx.fillStyle = 'rgba(255, 244, 214, 0.16)';
      ctx.fillRect(sx + 16, wy + wh * 0.58, sw * 0.52, 16);

      hctx.fillStyle = '#404040';
      hctx.fillRect(sx + 4, wy, sw - 8, wh);
      rctx.fillStyle = '#121212';
      rctx.fillRect(sx + 4, wy, sw - 8, wh);
      mctx.fillStyle = '#d4d4d4';
      mctx.fillRect(sx + 4, wy, sw - 8, wh);

      // Shop glass entrance door + metallic mullions
      ctx.strokeStyle = frameCol;
      ctx.lineWidth = 6;
      ctx.strokeRect(sx + 4, wy, sw - 8, wh);
      ctx.beginPath();
      ctx.moveTo(sx + sw * 0.68, wy);
      ctx.lineTo(sx + sw * 0.68, wy + wh);
      ctx.stroke();
      // Stainless steel door push-handle
      ctx.fillStyle = '#dce2e8';
      ctx.fillRect(sx + sw * 0.72, wy + wh * 0.48, 5, 34);

      ectx.fillStyle = i % 2 === 0 ? '#ffe4ad' : '#e4f4ff';
      ectx.fillRect(sx + 12, wy + 12, sw - 24, wh - 24);

      // Dark granite kickplate at sidewalk level
      ctx.fillStyle = '#30343a';
      ctx.fillRect(bx, H - 14, bw, 14);
    }
  } else if (style === 'industrial') {
    // Authentic Lai Chi Kok / Cheung Sha Wan Flatted Factory & Industrial Block (IMG_4853 & IMG_4856!):
    // Heavy protruding horizontal concrete sun-shading bands, continuous dark multi-pane industrial
    // ribbon windows, structural vertical concrete columns, and subtle tropical rain-stain patina.
    ctx.fillStyle = '#cfc9c0';
    ctx.fillRect(0, 0, W, H);
    const floors = 9;
    const fh = H / floors;

    // Subtle concrete vertical weathering streaks
    for (let s = 0; s < 40; s++) {
      const sx = rnd() * W;
      ctx.fillStyle = 'rgba(65,62,58,0.08)';
      ctx.fillRect(sx, 0, 4 + rnd() * 10, H);
    }

    for (let f = 0; f < floors; f++) {
      const y = f * fh;
      // Protruding concrete sun-breaker slab eyebrow + under-slab shadow
      ctx.fillStyle = '#dedad2';
      ctx.fillRect(0, y, W, 11);
      ctx.fillStyle = '#7e7d78';
      ctx.fillRect(0, y + 11, W, 5);
      hctx.fillStyle = '#f2f2f2';
      hctx.fillRect(0, y, W, 11);

      // Wide continuous industrial ribbon window band
      const wy = y + 16;
      const wh = fh - 26;
      ctx.fillStyle = '#22303c';
      ctx.fillRect(0, wy, W, wh);
      hctx.fillStyle = '#404040';
      hctx.fillRect(0, wy, W, wh);
      rctx.fillStyle = '#181818';
      rctx.fillRect(0, wy, W, wh);
      mctx.fillStyle = '#c4c4c4';
      mctx.fillRect(0, wy, W, wh);

      // Dense industrial steel hopper window mullions
      ctx.strokeStyle = '#8b9198';
      ctx.lineWidth = 2;
      const panes = 16;
      const pw = W / panes;
      for (let p = 0; p < panes; p++) {
        ctx.strokeRect(p * pw, wy, pw, wh);
        if (rnd() > 0.62) {
          ectx.fillStyle = rnd() > 0.35 ? '#eef6ff' : '#ffdf9e';
          ectx.fillRect(p * pw + 2, wy + 2, pw - 4, wh - 4);
        }
      }
      // Horizontal transom rail across hopper windows
      ctx.fillStyle = '#7e848c';
      ctx.fillRect(0, wy + wh * 0.42, W, 2);

      // Structural vertical concrete pilasters every 4 window bays
      for (let cCol = 0; cCol < 4; cCol++) {
        const cx = cCol * (W / 4);
        ctx.fillStyle = '#c8c3ba';
        ctx.fillRect(cx, y, 16, fh);
        hctx.fillStyle = '#e0e0e0';
        hctx.fillRect(cx, y, 16, fh);
        rctx.fillStyle = '#dadada';
        rctx.fillRect(cx, y, 16, fh);
        mctx.fillStyle = '#0c0c0c';
        mctx.fillRect(cx, y, 16, fh);
      }

      // Lower concrete spandrel apron + occasional industrial exhaust louver / AC unit
      ctx.fillStyle = '#bfb9ae';
      ctx.fillRect(0, y + fh - 10, W, 10);
    }
  } else if (style === 'school') {
    // Authentic Hong Kong Millennium / Standard School facade (IMG_4846, 204311, 204319, 204334)
    ctx.fillStyle = '#ecebe5';
    ctx.fillRect(0, 0, W, H);
    const floors = 6;
    const fh = H / floors;
    for (let f = 0; f < floors; f++) {
      const y = f * fh;
      ctx.fillStyle = '#e5e7e3';
      ctx.fillRect(0, y + fh - 26, W, 26);
      ctx.fillStyle = '#5a9db6';
      ctx.fillRect(0, y + fh - 10, W, 6);
      ctx.fillStyle = '#8b939b';
      ctx.fillRect(0, y, W, 12);
      hctx.fillStyle = '#e2e2e2';
      hctx.fillRect(0, y + fh - 26, W, 26);

      const bays = 6;
      const bw = W / bays;
      for (let b = 0; b < bays; b++) {
        const bx = b * bw;
        ctx.fillStyle = '#dfe1dc';
        ctx.fillRect(bx, y, 11, fh);
        hctx.fillStyle = '#dadada';
        hctx.fillRect(bx, y, 11, fh);

        const wx = bx + 11;
        const ww = bw - 14;
        const wy = y + 12;
        const wh = fh - 38;
        ctx.fillStyle = '#2d465a';
        ctx.fillRect(wx, wy, ww, wh);
        hctx.fillStyle = '#484848';
        hctx.fillRect(wx, wy, ww, wh);
        rctx.fillStyle = '#181818';
        rctx.fillRect(wx, wy, ww, wh);
        mctx.fillStyle = '#c0c0c0';
        mctx.fillRect(wx, wy, ww, wh);

        ctx.strokeStyle = '#cfd6de';
        ctx.lineWidth = 2;
        ctx.strokeRect(wx, wy, ww, wh);
        ctx.beginPath();
        ctx.moveTo(wx + ww * 0.5, wy);
        ctx.lineTo(wx + ww * 0.5, wy + wh);
        ctx.moveTo(wx, wy + 12);
        ctx.lineTo(wx + ww, wy + 12);
        ctx.stroke();

        if (rnd() > 0.35) {
          ectx.fillStyle = rnd() > 0.25 ? '#eef6ff' : '#ffebb5';
          ectx.fillRect(wx + 2, wy + 2, ww - 4, wh - 4);
        }
      }
      ctx.fillStyle = '#b4bcc4';
      ctx.fillRect(0, y + fh - 28, W, 2);
    }
  } else {
    // Authentic Kowloon Tong Lau (IMG_4860) & Mei Foo / HK Residential High-Rise (IMG_4857):
    // Exterior mosaic/ceramic tiles, rain-streak weathering under sills, recessed bay windows,
    // aluminum window grilles, and protruding metallic split-unit AC condenser boxes!
    const isHigh = style === 'highrise';
    ctx.fillStyle = isHigh ? '#dad7cf' : '#c6bcb0';
    ctx.fillRect(0, 0, W, H);

    // Subtle HK exterior ceramic tile grid lines
    ctx.strokeStyle = isHigh ? 'rgba(92,90,86,0.10)' : 'rgba(72,66,58,0.14)';
    ctx.lineWidth = 1;
    const tileStep = isHigh ? 16 : 12;
    for (let ty = 0; ty < H; ty += tileStep) {
      ctx.beginPath();
      ctx.moveTo(0, ty);
      ctx.lineTo(W, ty);
      ctx.stroke();
    }

    const cols = isHigh ? 8 : 6;
    const rows = isHigh ? 14 : 10;
    const cw = W / cols;
    const rh = H / rows;
    for (let r = 0; r < rows; r++) {
      // Concrete floor slab / drip ledge band
      ctx.fillStyle = isHigh ? '#b2afa7' : '#948a7c';
      ctx.fillRect(0, r * rh, W, 6);
      hctx.fillStyle = '#e8e8e8';
      hctx.fillRect(0, r * rh, W, 6);

      for (let col = 0; col < cols; col++) {
        // Mei Foo / HK estate alternating recessed vertical service lightwell column
        const isServiceSlot = isHigh && col % 4 === 3;
        const x = col * cw + (isServiceSlot ? 14 : 7);
        const y = r * rh + 9;
        const w = cw - (isServiceSlot ? 28 : 14);
        const h = rh - 16;

        // Subtle dark concrete rain-stain streak underneath window sill (signature HK weathering!)
        if (!isHigh && rnd() > 0.35) {
          const stainG = ctx.createLinearGradient(0, y + h, 0, y + h + 14);
          stainG.addColorStop(0, 'rgba(46,42,38,0.34)');
          stainG.addColorStop(1, 'rgba(46,42,38,0)');
          ctx.fillStyle = stainG;
          ctx.fillRect(x, y + h, w, 14);
        }

        // Deeply recessed window bay shadow + reflective glass pane
        ctx.fillStyle = isServiceSlot ? '#1d2630' : '#243546';
        ctx.fillRect(x, y, w, h);
        hctx.fillStyle = '#383838';
        hctx.fillRect(x, y, w, h);
        rctx.fillStyle = '#141414';
        rctx.fillRect(x, y, w, h);
        mctx.fillStyle = '#d0d0d0';
        mctx.fillRect(x, y, w, h);

        // Aluminum window frame + center mullion bar + subtle HK window grille bars
        ctx.strokeStyle = isHigh ? '#8f98a2' : '#7b838b';
        ctx.lineWidth = 2;
        ctx.strokeRect(x, y, w, h);
        ctx.beginPath();
        ctx.moveTo(x + w * 0.5, y);
        ctx.lineTo(x + w * 0.5, y + h);
        ctx.stroke();

        // Iconic HK protruding white/beige metallic window AC box unit + dark louver grille
        if (!isServiceSlot && rnd() > 0.30) {
          const acW = isHigh ? 13 : 16;
          const acH = isHigh ? 10 : 12;
          const acX = x + w - acW - 2;
          const acY = y + h - acH - 1;
          ctx.fillStyle = '#dddad0';
          ctx.fillRect(acX, acY, acW, acH);
          hctx.fillStyle = '#f8f8f8';
          hctx.fillRect(acX, acY, acW, acH);
          rctx.fillStyle = '#585858';
          rctx.fillRect(acX, acY, acW, acH);
          mctx.fillStyle = '#909090';
          mctx.fillRect(acX, acY, acW, acH);
          ctx.fillStyle = '#4c525a';
          ctx.fillRect(acX + 2, acY + 2, acW - 6, acH - 4);
        }

        if (rnd() > 0.58) {
          ectx.fillStyle = rnd() > 0.35 ? '#ffd485' : '#d2eeff';
          ectx.fillRect(x + 2, y + 2, w - 4, h - 4);
        }
      }
    }
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 10),
    normalMap: heightCanvasToNormalTexture(hc, 1.8, 1, 1),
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
 * Hong Kong 70/80 km/h Expressway & Elevated Flyover Asphalt PBR texture set (1024x1024):
 * Matched to Kwai Chung Rd Flyover (IMG_4857) & Tsing Sha Hwy Route 8 (IMG_4854):
 * - 3+3 lanes separated by central barrier strip & double white edge lines
 * - Twin tire-rut wear tracks per lane, transverse metallic bridge expansion joints & drainage scuppers
 */
export function createExpresswayAsphaltTextures(): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 6151, 70);

  // Subtle concrete-edge shoulder wash along both parapets
  for (const sx of [0, S - 36]) {
    ctx.fillStyle = 'rgba(130,132,136,0.22)';
    ctx.fillRect(sx, 0, 36, S);
  }

  // Twin high-speed rubber wheel-rut tracks across all 6 lanes (3 per carriageway!)
  const laneCenters = [S * 0.115, S * 0.255, S * 0.395, S * 0.605, S * 0.745, S * 0.885];
  for (const lx of laneCenters) {
    paintLaneWheelTracks(ctx, rctx, lx, 22, 22, S, 0.24);
  }

  // Transverse metallic bridge deck expansion joint across full carriageway (IMG_4854 & IMG_4857!)
  const jointY = S * 0.5;
  ctx.fillStyle = '#3b4048';
  ctx.fillRect(0, jointY - 5, S, 10);
  ctx.fillStyle = '#8b929c';
  ctx.fillRect(0, jointY - 1.5, S, 3);
  hctx.fillStyle = '#3c3c3c';
  hctx.fillRect(0, jointY - 5, S, 10);
  rctx.fillStyle = '#686868';
  rctx.fillRect(0, jointY - 5, S, 10);

  // Parapet stormwater drainage scupper grates along both outer shoulders
  for (const gy of [220, 760]) {
    for (const gx of [4, S - 24]) {
      ctx.fillStyle = '#242830';
      ctx.fillRect(gx, gy, 20, 34);
      ctx.fillStyle = '#0d1015';
      for (let b = gy + 4; b < gy + 30; b += 5) {
        ctx.fillRect(gx + 3, b, 14, 2.5);
      }
      hctx.fillStyle = '#343434';
      hctx.fillRect(gx, gy, 20, 34);
    }
  }

  // Solid white expressway shoulder lines
  ctx.fillStyle = '#eff3f7';
  ctx.fillRect(28, 0, 11, S);
  ctx.fillRect(S - 39, 0, 11, S);

  // Double white median + central concrete Jersey barrier base shadow strip
  ctx.fillStyle = '#5c626a';
  ctx.fillRect(S * 0.5 - 24, 0, 48, S);
  ctx.fillStyle = '#f2f5fa';
  ctx.fillRect(S * 0.5 - 34, 0, 9, S);
  ctx.fillRect(S * 0.5 + 25, 0, 9, S);

  // Crisp HK 3-lane broken white expressway dividers (2 dashed lines per carriageway) + cat's-eye studs
  const dividers = [S * 0.185, S * 0.325, S * 0.675, S * 0.815];
  ctx.fillStyle = '#ebeef3';
  for (let y = 24; y < S; y += 170) {
    for (const dx of dividers) {
      ctx.fillRect(dx - 4.5, y, 9, 76);
      ctx.fillStyle = '#cfd7e0';
      ctx.fillRect(dx - 3.5, y + 118, 7, 7);
      ctx.fillStyle = '#ebeef3';
    }
  }

  weatherPaintedMarkings(ctx, S, 6997);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 16),
    normalMap: heightCanvasToNormalTexture(hc, 1.8, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Clockwise Hong Kong Roundabout circulating lane asphalt (1024x1024 PBR + world-space micro-asphalt detail).
 */
export function createRoundaboutAsphaltTextures(): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 9187, 65);

  for (const lx of [S * 0.27, S * 0.73]) {
    paintLaneWheelTracks(ctx, rctx, lx, 52, 42, S, 0.24);
  }

  // Outer (left) double yellow kerb line; inner (right, next to central island) white edge line
  ctx.fillStyle = '#ecb81c';
  ctx.fillRect(20, 0, 11, S);
  ctx.fillRect(38, 0, 11, S);
  ctx.fillStyle = '#edf1f7';
  ctx.fillRect(S - 34, 0, 11, S);

  // Dashed circulating lane divider
  ctx.fillStyle = '#eef2f6';
  for (let y = 32; y < S; y += 172) {
    ctx.fillRect(S * 0.5 - 6, y, 12, 92);
  }

  // Clockwise directional arrows painted on both circulating lanes
  ctx.fillStyle = 'rgba(242, 245, 250, 0.88)';
  for (const ax of [S * 0.28, S * 0.72]) {
    ctx.beginPath();
    ctx.moveTo(ax, 360);
    ctx.lineTo(ax - 42, 465);
    ctx.lineTo(ax - 15, 465);
    ctx.lineTo(ax - 15, 640);
    ctx.lineTo(ax + 15, 640);
    ctx.lineTo(ax + 15, 465);
    ctx.lineTo(ax + 42, 465);
    ctx.closePath();
    ctx.fill();
  }

  weatherPaintedMarkings(ctx, S, 9419);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 1.7, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Two-lane Hong Kong minor urban street asphalt (1024x1024 PBR — Sham Shui Po / Mong Kok / TST side streets).
 */
export function createMinorRoadTextures(singleYellow = false): PBRTextureSet {
  const S = 1024;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, singleYellow ? 5113 : 4099, 68);

  // Gutter shadow & twin wheel tracks in both lanes
  const gL = ctx.createLinearGradient(0, 0, 48, 0);
  gL.addColorStop(0, 'rgba(18,20,24,0.44)');
  gL.addColorStop(1, 'rgba(18,20,24,0)');
  ctx.fillStyle = gL;
  ctx.fillRect(0, 0, 48, S);
  const gR = ctx.createLinearGradient(S - 48, 0, S, 0);
  gR.addColorStop(0, 'rgba(18,20,24,0)');
  gR.addColorStop(1, 'rgba(18,20,24,0.44)');
  ctx.fillStyle = gR;
  ctx.fillRect(S - 48, 0, 48, S);

  for (const lx of [S * 0.27, S * 0.73]) {
    paintLaneWheelTracks(ctx, rctx, lx, 52, 42, S, 0.23);
  }

  // Kerbside cast-iron stormwater gully grates on minor streets
  for (const gy of [240, 740]) {
    for (const gx of [4, S - 26]) {
      ctx.fillStyle = '#22262d';
      ctx.fillRect(gx, gy, 22, 40);
      ctx.strokeStyle = '#565e6a';
      ctx.lineWidth = 2;
      ctx.strokeRect(gx, gy, 22, 40);
      ctx.fillStyle = '#0d1015';
      for (let b = gy + 5; b < gy + 36; b += 5.5) {
        ctx.fillRect(gx + 3, b, 16, 2.5);
      }
      hctx.fillStyle = '#323232';
      hctx.fillRect(gx, gy, 22, 40);
    }
  }

  // HK single yellow (restricted hours) or double yellow (24-hour no stopping) kerb lines
  ctx.fillStyle = '#eab820';
  const edgeCols = singleYellow ? [30, S - 42] : [26, 44, S - 56, S - 38];
  for (const ex of edgeCols) {
    ctx.fillRect(ex, 0, 11, S);
  }

  // Dashed white center divider
  ctx.fillStyle = '#eaeef3';
  for (let y = 36; y < S; y += 224) {
    ctx.fillRect(S * 0.5 - 6, y, 12, 120);
  }

  weatherPaintedMarkings(ctx, S, singleYellow ? 5779 : 4663);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 1.75, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Weathered Hong Kong junction tarmac (512x512 PBR) with subtle curved turning-arc tire scrub marks
 * and recessed utility manhole covers matching IMG_4842 & IMG_4847 aerial junction views.
 */
export function createJunctionAsphaltTextures(): PBRTextureSet {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);
  const [rc, rctx] = makeCanvas(S, S);

  paintCoarseAsphaltBase(ctx, hctx, rctx, S, 8821, 67);

  // Subtle curved turning-traffic rubber scrub arcs across the junction
  ctx.strokeStyle = 'rgba(24,26,30,0.16)';
  ctx.lineWidth = 22;
  rctx.strokeStyle = 'rgba(154,154,154,0.28)';
  rctx.lineWidth = 22;
  const corners: [number, number][] = [[0, 0], [S, 0], [S, S], [0, S]];
  for (const [cx, cy] of corners) {
    ctx.beginPath();
    ctx.arc(cx, cy, S * 0.58, 0, Math.PI * 2);
    ctx.stroke();
    rctx.beginPath();
    rctx.arc(cx, cy, S * 0.58, 0, Math.PI * 2);
    rctx.stroke();
  }

  // Center DSD utility manhole cover
  ctx.fillStyle = '#3d424b';
  ctx.beginPath();
  ctx.arc(S * 0.5, S * 0.5, 13, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#666e7a';
  ctx.lineWidth = 2;
  ctx.stroke();
  hctx.fillStyle = '#585858';
  hctx.beginPath();
  hctx.arc(S * 0.5, S * 0.5, 13, 0, Math.PI * 2);
  hctx.fill();

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 1.65, 1, 1),
    roughnessMap: configureTexture(new THREE.CanvasTexture(rc), 1, 1, false, 8),
  };
}

/**
 * Crisp Hong Kong white solid stop line + pedestrian crossing give-way bar (256x64 transparent)
 * placed ahead of every signalized yellow pedestrian crossing (IMG_4842 & IMG_4847).
 */
export function createRoadStopLineTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 64;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);
  // Thick solid white stop bar on approaching half + subtle worn thermoplastic texture
  ctx.fillStyle = 'rgba(244, 247, 250, 0.94)';
  ctx.fillRect(10, 14, W - 20, 22);
  // Secondary thinner pre-stop guide line
  ctx.fillStyle = 'rgba(240, 244, 248, 0.72)';
  for (let x = 14; x < W - 24; x += 48) {
    ctx.fillRect(x, 44, 26, 8);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Authentic Hong Kong elongated bilingual tarmac destination stencil (e.g. "美孚 MEI FOO",
 * "青山道 CASTLE PEAK RD") directly matching IMG_4854 & IMG_4857 road surface markings!
 */
export function createRoadDestinationStencilTexture(
  zh: string,
  enLine1: string,
  enLine2 = '',
): THREE.CanvasTexture {
  const W = 256;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(242, 246, 250, 0.90)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  // Top elongated English destination text
  ctx.save();
  ctx.translate(W * 0.5, enLine2 ? 96 : 128);
  ctx.scale(0.68, 1.65);
  ctx.font = '900 44px "Inter", "Helvetica Neue", sans-serif';
  ctx.fillText(enLine1, 0, 0, W * 1.35);
  ctx.restore();

  if (enLine2) {
    ctx.save();
    ctx.translate(W * 0.5, 194);
    ctx.scale(0.68, 1.65);
    ctx.font = '900 42px "Inter", "Helvetica Neue", sans-serif';
    ctx.fillText(enLine2, 0, 0, W * 1.35);
    ctx.restore();
  }

  // Bottom elongated Traditional Chinese characters
  ctx.save();
  ctx.translate(W * 0.5, 354);
  ctx.scale(0.84, 1.55);
  ctx.font = '900 68px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText(zh, 0, 0, W * 1.1);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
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
 * Weathered Hong Kong concrete building roof deck (512x512 PBR) with waterproof membrane panels,
 * tropical rainwater weathering stains, drainage grilles, and parapet edge shadow (IMG_4847 / IMG_4860).
 */
export function createRoofTexture(): PBRTextureSet {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);

  ctx.fillStyle = '#8b8a84';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#888888';
  hctx.fillRect(0, 0, S, S);

  let seed = 7717;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Waterproofed concrete roof tile grid
  for (let y = 0; y < S; y += 32) {
    for (let x = 0; x < S; x += 32) {
      const shade = 114 + Math.floor(rnd() * 34);
      ctx.fillStyle = `rgb(${shade + 4},${shade + 3},${shade})`;
      ctx.fillRect(x + 1, y + 1, 30, 30);
      hctx.strokeStyle = '#505050';
      hctx.lineWidth = 2;
      hctx.strokeRect(x, y, 32, 32);
    }
  }

  // Weathered dark rainwater & moss drainage patches seen in Kowloon aerial photos
  for (let i = 0; i < 24; i++) {
    const px = rnd() * S;
    const py = rnd() * S;
    const pr = 22 + rnd() * 64;
    const g = ctx.createRadialGradient(px, py, 3, px, py, pr);
    g.addColorStop(0, rnd() > 0.35 ? 'rgba(54,52,48,0.34)' : 'rgba(62,84,64,0.22)');
    g.addColorStop(1, 'rgba(54,52,48,0)');
    ctx.fillStyle = g;
    ctx.fillRect(px - pr, py - pr, pr * 2, pr * 2);
  }

  // Perimeter parapet wall shadow & recessed scupper border
  ctx.strokeStyle = 'rgba(28,30,34,0.44)';
  ctx.lineWidth = 14;
  ctx.strokeRect(7, 7, S - 14, S - 14);
  hctx.strokeStyle = '#d8d8d8';
  hctx.lineWidth = 10;
  hctx.strokeRect(5, 5, S - 10, S - 10);

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 8),
    normalMap: heightCanvasToNormalTexture(hc, 2.0, 1, 1),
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

/**
 * Authentic Hong Kong terracotta-red & buff interlocking brick footpath texture (512x512 + Sobel normal map)
 * seen in Nam Cheong Park, Lai Chi Kok Park, Cheung Sha Wan Playground, and Kowloon Park walkways.
 */
export function createTerracottaPathTextures(): PBRTextureSet {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);
  const [hc, hctx] = makeCanvas(S, S);

  ctx.fillStyle = '#6f554c';
  ctx.fillRect(0, 0, S, S);
  hctx.fillStyle = '#484848';
  hctx.fillRect(0, 0, S, S);

  let seed = 8321;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };

  // Granite kerb trim along both path edges (left/right U edges)
  const kerbW = 30;
  for (let y = 0; y < S; y += 64) {
    const kShade = 186 + Math.floor(rnd() * 16);
    ctx.fillStyle = `rgb(${kShade},${kShade - 2},${kShade - 5})`;
    ctx.fillRect(0, y + 2, kerbW - 2, 60);
    ctx.fillRect(S - kerbW + 2, y + 2, kerbW - 2, 60);
    hctx.fillStyle = '#d8d8d8';
    hctx.fillRect(0, y + 2, kerbW - 2, 60);
    hctx.fillRect(S - kerbW + 2, y + 2, kerbW - 2, 60);
  }

  // Interlocking terracotta-red Hong Kong park pavers in center strip
  const bw = 46;
  const bh = 24;
  for (let row = 0; row < S / bh; row++) {
    const y = row * bh;
    const offX = (row % 2) * (bw * 0.5);
    for (let x = kerbW - bw; x < S - kerbW + bw; x += bw) {
      const bx = x + offX;
      const clipL = Math.max(kerbW + 2, bx + 2);
      const clipR = Math.min(S - kerbW - 2, bx + bw - 2);
      if (clipR <= clipL) continue;
      const v = rnd();
      const r = 164 + Math.floor(v * 28);
      const g = 92 + Math.floor(v * 20);
      const b = 78 + Math.floor(v * 16);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(clipL, y + 2, clipR - clipL, bh - 4);
      hctx.fillStyle = `rgb(${176 + Math.floor(v * 26)},${176 + Math.floor(v * 26)},${176 + Math.floor(v * 26)})`;
      hctx.fillRect(clipL, y + 2, clipR - clipL, bh - 4);
    }
  }

  return {
    map: configureTexture(new THREE.CanvasTexture(c), 1, 1, true, 12),
    normalMap: heightCanvasToNormalTexture(hc, 1.5, 1, 1),
  };
}

/**
 * Iconic Hong Kong bright amber-yellow striped signalized pedestrian crossing (512x128, transparent)
 * seen prominently across Salisbury Rd, Nathan Rd, Mong Kok, Cheung Sha Wan & Lai Chi Kok photos.
 */
export function createYellowSignalCrossingTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 128;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  // Subtle dark crossing edge guide borders
  ctx.fillStyle = 'rgba(246, 198, 22, 0.94)';
  const stripes = 14;
  const step = W / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillRect(i * step + step * 0.16, 10, step * 0.56, H - 20);
  }
  // Crisp yellow crossing boundary studs along both top & bottom sides
  ctx.fillStyle = 'rgba(255, 224, 96, 0.96)';
  for (let x = 10; x < W - 10; x += 26) {
    ctx.fillRect(x, 2, 12, 5);
    ctx.fillRect(x, H - 7, 12, 5);
  }
  weatherPaintedMarkings(ctx, W, 6203);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 12;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Authentic Hong Kong "望左 LOOK LEFT" / "望右 LOOK RIGHT" white thermoplastic tarmac stencil.
 */
export function createLookLeftRightTexture(dir: 'left' | 'right'): THREE.CanvasTexture {
  const W = 256;
  const H = 128;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  ctx.fillStyle = 'rgba(244, 247, 250, 0.92)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 32px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText(dir === 'left' ? '望 左' : '望 右', W * 0.5, 32);
  ctx.font = '900 28px "Inter", sans-serif';
  ctx.fillText(dir === 'left' ? 'LOOK LEFT' : 'LOOK RIGHT', W * 0.5, 70);

  // Directional arrow beneath text
  ctx.beginPath();
  if (dir === 'left') {
    ctx.moveTo(64, 104);
    ctx.lineTo(96, 90);
    ctx.lineTo(96, 99);
    ctx.lineTo(192, 99);
    ctx.lineTo(192, 109);
    ctx.lineTo(96, 109);
    ctx.lineTo(96, 118);
  } else {
    ctx.moveTo(192, 104);
    ctx.lineTo(160, 90);
    ctx.lineTo(160, 99);
    ctx.lineTo(64, 99);
    ctx.lineTo(64, 109);
    ctx.lineTo(160, 109);
    ctx.lineTo(160, 118);
  }
  ctx.closePath();
  ctx.fill();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Crisp Hong Kong white thermoplastic lane directional arrow (straight, left, right, straight+left).
 */
export function createLaneArrowTexture(
  kind: 'straight' | 'left' | 'right' | 'straight_left',
): THREE.CanvasTexture {
  const W = 256;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);
  ctx.fillStyle = 'rgba(242, 246, 250, 0.90)';

  const drawStraight = (cx: number) => {
    ctx.beginPath();
    ctx.moveTo(cx, 38);
    ctx.lineTo(cx - 48, 165);
    ctx.lineTo(cx - 18, 165);
    ctx.lineTo(cx - 18, 470);
    ctx.lineTo(cx + 18, 470);
    ctx.lineTo(cx + 18, 165);
    ctx.lineTo(cx + 48, 165);
    ctx.closePath();
    ctx.fill();
  };

  if (kind === 'straight') {
    drawStraight(W * 0.5);
  } else if (kind === 'left' || kind === 'right') {
    ctx.save();
    if (kind === 'right') {
      ctx.translate(W, 0);
      ctx.scale(-1, 1);
    }
    ctx.beginPath();
    ctx.moveTo(160, 470);
    ctx.lineTo(160, 210);
    ctx.quadraticCurveTo(160, 155, 112, 155);
    ctx.lineTo(94, 155);
    ctx.lineTo(94, 110);
    ctx.lineTo(30, 178);
    ctx.lineTo(94, 246);
    ctx.lineTo(94, 200);
    ctx.lineTo(116, 200);
    ctx.quadraticCurveTo(126, 200, 126, 218);
    ctx.lineTo(126, 470);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  } else {
    drawStraight(164);
    ctx.beginPath();
    ctx.moveTo(148, 285);
    ctx.lineTo(92, 215);
    ctx.lineTo(92, 178);
    ctx.lineTo(30, 232);
    ctx.lineTo(92, 288);
    ctx.lineTo(92, 252);
    ctx.lineTo(148, 322);
    ctx.closePath();
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Elongated Hong Kong road surface speed limit numeral ("50", "70", "80") painted directly on asphalt.
 */
export function createRoadSpeedStencilTexture(limit: '50' | '70' | '80'): THREE.CanvasTexture {
  const W = 256;
  const H = 384;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(242, 246, 250, 0.88)';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.ellipse(W * 0.5, H * 0.5, 108, 166, 0, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = 'rgba(244, 247, 250, 0.92)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.save();
  ctx.translate(W * 0.5, H * 0.5 + 4);
  ctx.scale(0.86, 1.48);
  ctx.font = '900 132px "Inter", sans-serif';
  ctx.fillText(limit, 0, 0);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Diagonal hatched road chevron gore zone (white for highway merges, yellow for Route 8 bridge deck hatching).
 */
export function createRoadChevronGoreTexture(color: 'white' | 'yellow'): THREE.CanvasTexture {
  const W = 256;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  const col = color === 'yellow' ? 'rgba(244, 196, 26, 0.90)' : 'rgba(240, 244, 248, 0.88)';
  ctx.strokeStyle = col;
  ctx.fillStyle = col;

  // Solid boundary rails
  ctx.fillRect(10, 0, 12, H);
  ctx.fillRect(W - 22, 0, 12, H);

  ctx.lineWidth = 18;
  for (let y = 24; y < H; y += 58) {
    ctx.beginPath();
    if (color === 'yellow') {
      // Horizontal ladder bars as seen on Route 8 Tsing Sha Hwy in Screenshot 204451!
      ctx.moveTo(22, y);
      ctx.lineTo(W - 22, y);
    } else {
      // Classic HK chevron V-hatching for expressway gore points
      ctx.moveTo(24, y + 32);
      ctx.lineTo(W * 0.5, y);
      ctx.lineTo(W - 24, y + 32);
    }
    ctx.stroke();
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Hong Kong kerbside yellow "巴士站 BUS STOP" bay box marking (localized at KMB stops — zero bus lanes!).
 */
export function createBusStopRoadBoxTexture(): THREE.CanvasTexture {
  const W = 256;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);
  ctx.clearRect(0, 0, W, H);

  ctx.strokeStyle = 'rgba(242, 194, 24, 0.92)';
  ctx.lineWidth = 10;
  ctx.setLineDash([28, 16]);
  ctx.strokeRect(14, 14, W - 28, H - 28);
  ctx.setLineDash([]);

  ctx.fillStyle = 'rgba(244, 198, 28, 0.94)';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.save();
  ctx.translate(W * 0.5, H * 0.34);
  ctx.scale(0.85, 1.45);
  ctx.font = '900 54px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText('巴士站', 0, 0);
  ctx.restore();

  ctx.save();
  ctx.translate(W * 0.5, H * 0.68);
  ctx.scale(0.75, 1.45);
  ctx.font = '900 44px "Inter", sans-serif';
  ctx.fillText('BUS STOP', 0, 0);
  ctx.restore();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Ultra-detailed 1024x512 Sham Shui Po Sports Ground 400m 8-lane tartan athletics track + mowed grass FIFA pitch
 * matching Screenshot 204334 with crisp white lane dividers, stagger marks, D-zones, and checkered turf.
 */
export function createAthleticsTrackAndPitchTexture(): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);

  // Outer concrete stadium perimeter apron
  ctx.fillStyle = '#9aa0a6';
  ctx.fillRect(0, 0, W, H);

  const cx = W * 0.5;
  const cy = H * 0.5;
  const straightHalf = 225;
  const outerR = 226;
  const innerR = 148;

  const stadiumPath = (r: number) => {
    ctx.beginPath();
    ctx.moveTo(cx - straightHalf, cy - r);
    ctx.lineTo(cx + straightHalf, cy - r);
    ctx.arc(cx + straightHalf, cy, r, -Math.PI / 2, Math.PI / 2, false);
    ctx.lineTo(cx - straightHalf, cy + r);
    ctx.arc(cx - straightHalf, cy, r, Math.PI / 2, -Math.PI / 2, false);
    ctx.closePath();
  };

  // Outer perimeter curb & terracotta tartan 8-lane athletics track
  stadiumPath(outerR + 8);
  ctx.fillStyle = '#d4d8dd';
  ctx.fill();

  stadiumPath(outerR);
  ctx.fillStyle = '#b94c3a';
  ctx.fill();

  // Subtle rubber tartan grain speckles
  let seed = 4111;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  ctx.save();
  stadiumPath(outerR);
  ctx.clip();
  for (let i = 0; i < 6000; i++) {
    const gx = rnd() * W;
    const gy = rnd() * H;
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,215,195,0.08)' : 'rgba(72,22,16,0.12)';
    ctx.fillRect(gx, gy, 2, 2);
  }
  ctx.restore();

  // 8 crisp white running lanes
  const lanes = 8;
  ctx.strokeStyle = 'rgba(248,250,252,0.88)';
  ctx.lineWidth = 2.0;
  for (let l = 0; l <= lanes; l++) {
    const r = innerR + (l / lanes) * (outerR - innerR);
    stadiumPath(r);
    ctx.stroke();
  }

  // Finish line & 100m sprint chute markings on top straight
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(cx + straightHalf - 30, cy - innerR);
  ctx.lineTo(cx + straightHalf - 30, cy - outerR);
  ctx.stroke();
  // Staggered lane start ticks
  ctx.lineWidth = 2.5;
  for (let l = 0; l < lanes; l++) {
    const r0 = innerR + (l / lanes) * (outerR - innerR);
    const r1 = innerR + ((l + 1) / lanes) * (outerR - innerR);
    const sx = cx - straightHalf + 24 + l * 10;
    ctx.beginPath();
    ctx.moveTo(sx, cy - r0);
    ctx.lineTo(sx, cy - r1);
    ctx.stroke();
  }

  // Inner D-zones (concrete/tartan field event aprons) + concrete drainage rail
  stadiumPath(innerR);
  ctx.fillStyle = '#337a3c';
  ctx.fill();
  stadiumPath(innerR);
  ctx.strokeStyle = '#dfe4ea';
  ctx.lineWidth = 4;
  ctx.stroke();

  // Long jump sand pit & tartan runway in left D-zone
  ctx.fillStyle = '#b94c3a';
  ctx.fillRect(cx - straightHalf - 115, cy - 12, 95, 24);
  ctx.fillStyle = '#d8c39a';
  ctx.fillRect(cx - straightHalf - 138, cy - 16, 30, 32);

  // Checkered mowed natural grass FIFA football pitch in center
  const px = cx - straightHalf + 4;
  const py = cy - innerR + 12;
  const pw = (straightHalf - 4) * 2;
  const ph = (innerR - 12) * 2;
  const stripes = 14;
  const sw = pw / stripes;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#31843e' : '#3c9649';
    ctx.fillRect(px + i * sw, py, sw + 0.5, ph);
  }
  // Cross-mow faint bands
  ctx.fillStyle = 'rgba(255,255,255,0.035)';
  for (let r = 0; r < 6; r += 2) {
    ctx.fillRect(px, py + (r / 6) * ph, pw, ph / 6);
  }

  // Crisp white FIFA football pitch lines
  ctx.strokeStyle = 'rgba(248,252,250,0.95)';
  ctx.lineWidth = 3.2;
  ctx.strokeRect(px + 6, py + 6, pw - 12, ph - 12);
  // Halfway line & center circle
  ctx.beginPath();
  ctx.moveTo(cx, py + 6);
  ctx.lineTo(cx, py + ph - 6);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 42, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = '#ffffff';
  ctx.beginPath();
  ctx.arc(cx, cy, 4, 0, Math.PI * 2);
  ctx.fill();
  // Penalty areas & 6-yard boxes
  const penW = 72;
  const penH = 152;
  const sixW = 26;
  const sixH = 74;
  ctx.strokeRect(px + 6, cy - penH * 0.5, penW, penH);
  ctx.strokeRect(px + pw - 6 - penW, cy - penH * 0.5, penW, penH);
  ctx.strokeRect(px + 6, cy - sixH * 0.5, sixW, sixH);
  ctx.strokeRect(px + pw - 6 - sixW, cy - sixH * 0.5, sixW, sixH);
  // Penalty arcs
  ctx.beginPath();
  ctx.arc(px + 6 + 50, cy, 34, -0.82, 0.82);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(px + pw - 6 - 50, cy, 34, Math.PI - 0.82, Math.PI + 0.82);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Mowed-stripe FIFA stadium natural grass pitch (1024x512) for Mong Kok Stadium.
 */
export function createStadiumPitchTexture(): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);

  ctx.fillStyle = '#297036';
  ctx.fillRect(0, 0, W, H);
  const padX = 48;
  const padY = 34;
  const pw = W - padX * 2;
  const ph = H - padY * 2;
  const stripes = 16;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#2e823c' : '#3a9447';
    ctx.fillRect(padX + (i / stripes) * pw, padY, pw / stripes + 1, ph);
  }
  const cx = W * 0.5;
  const cy = H * 0.5;
  ctx.strokeStyle = 'rgba(248,252,250,0.95)';
  ctx.lineWidth = 4;
  ctx.strokeRect(padX, padY, pw, ph);
  ctx.beginPath();
  ctx.moveTo(cx, padY);
  ctx.lineTo(cx, padY + ph);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 62, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeRect(padX, cy - 118, 128, 236);
  ctx.strokeRect(padX + pw - 128, cy - 118, 128, 236);
  ctx.strokeRect(padX, cy - 54, 44, 108);
  ctx.strokeRect(padX + pw - 44, cy - 54, 44, 108);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 16;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Authentic Hong Kong LCSD hard-surface 7-a-side football pitch with terracotta-red surround & crisp white markings
 * seen in Hing Wah St Playground, Cheung Sha Wan Playground, Lai Chi Kok Park & IMG_4848.
 */
export function createHardCourtFootballTexture(darkGreen = false): THREE.CanvasTexture {
  const W = 1024;
  const H = 512;
  const [c, ctx] = makeCanvas(W, H);

  // Terracotta-red hard perimeter runoff apron
  ctx.fillStyle = '#a8443d';
  ctx.fillRect(0, 0, W, H);

  const padX = 56;
  const padY = 44;
  const pw = W - padX * 2;
  const ph = H - padY * 2;

  ctx.fillStyle = darkGreen ? '#1f6448' : '#3f9658';
  ctx.fillRect(padX, padY, pw, ph);

  // Subtle painted acrylic grain
  let seed = darkGreen ? 9013 : 7127;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 4500; i++) {
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.05)';
    ctx.fillRect(rnd() * W, rnd() * H, 3, 3);
  }

  const cx = W * 0.5;
  const cy = H * 0.5;
  ctx.strokeStyle = 'rgba(248,250,252,0.95)';
  ctx.lineWidth = 5;
  ctx.strokeRect(padX + 10, padY + 10, pw - 20, ph - 20);
  ctx.beginPath();
  ctx.moveTo(cx, padY + 10);
  ctx.lineTo(cx, padY + ph - 10);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 58, 0, Math.PI * 2);
  ctx.stroke();
  // Penalty semicircles & boxes
  ctx.strokeRect(padX + 10, cy - 106, 110, 212);
  ctx.strokeRect(padX + pw - 120, cy - 106, 110, 212);
  ctx.strokeRect(padX + 10, cy - 48, 38, 96);
  ctx.strokeRect(padX + pw - 48, cy - 48, 38, 96);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 12;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Iconic Hong Kong School & LCSD outdoor acrylic basketball/volleyball court texture (512x512)
 * directly matching IMG_4846, IMG_4848, 204311, 204319 & 204334 colorways!
 */
export function createBasketballCourtTexture(
  theme: 'blue_red' | 'green_red' | 'red_dark',
): THREE.CanvasTexture {
  const W = 512;
  const H = 320;
  const [c, ctx] = makeCanvas(W, H);

  const outerCol = theme === 'blue_red' ? '#b83c3e' : theme === 'green_red' ? '#aa443c' : '#2f5d4e';
  const innerCol = theme === 'blue_red' ? '#1f88b8' : theme === 'green_red' ? '#2e8c58' : '#b24246';
  const keyCol = theme === 'blue_red' ? '#d4423e' : theme === 'green_red' ? '#c8483c' : '#8d2e35';

  ctx.fillStyle = outerCol;
  ctx.fillRect(0, 0, W, H);

  const px = 30;
  const py = 24;
  const pw = W - px * 2;
  const ph = H - py * 2;
  const cx = W * 0.5;
  const cy = H * 0.5;

  ctx.fillStyle = innerCol;
  ctx.fillRect(px, py, pw, ph);

  // Colored key/paint rectangles & center circle
  ctx.fillStyle = keyCol;
  ctx.fillRect(px, cy - 42, 86, 84);
  ctx.fillRect(px + pw - 86, cy - 42, 86, 84);
  ctx.beginPath();
  ctx.arc(cx, cy, 34, 0, Math.PI * 2);
  ctx.fill();

  // Crisp white basketball court lines
  ctx.strokeStyle = 'rgba(250,252,255,0.96)';
  ctx.lineWidth = 4;
  ctx.strokeRect(px, py, pw, ph);
  ctx.beginPath();
  ctx.moveTo(cx, py);
  ctx.lineTo(cx, py + ph);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cx, cy, 34, 0, Math.PI * 2);
  ctx.stroke();
  // Keys & free-throw circles
  ctx.strokeRect(px, cy - 42, 86, 84);
  ctx.strokeRect(px + pw - 86, cy - 42, 86, 84);
  ctx.beginPath();
  ctx.arc(px + 86, cy, 34, -Math.PI / 2, Math.PI / 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(px + pw - 86, cy, 34, Math.PI / 2, (Math.PI * 3) / 2);
  ctx.stroke();
  // 3-point arcs
  ctx.beginPath();
  ctx.arc(px + 26, cy, 108, -1.25, 1.25);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(px + pw - 26, cy, 108, Math.PI - 1.25, Math.PI + 1.25);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 12;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Sparkling Hong Kong LCSD outdoor 50m swimming pool tiled water texture with floating lane dividers (IMG_4847).
 */
export function createSwimmingPoolTexture(): THREE.CanvasTexture {
  const W = 512;
  const H = 256;
  const [c, ctx] = makeCanvas(W, H);

  const grad = ctx.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#1aa9d4');
  grad.addColorStop(0.5, '#26bce6');
  grad.addColorStop(1, '#1498c4');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // Subtle caustic water shimmer grid
  ctx.strokeStyle = 'rgba(180,242,255,0.22)';
  ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 16) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = 0; y < H; y += 16) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // 8 swimming lanes: dark bottom T-lines + floating red/white/blue lane divider ropes
  const lanes = 8;
  const lh = H / lanes;
  for (let i = 0; i < lanes; i++) {
    const cy = (i + 0.5) * lh;
    ctx.fillStyle = 'rgba(10,36,64,0.68)';
    ctx.fillRect(36, cy - 2, W - 72, 4);
    ctx.fillRect(36, cy - 9, 5, 18);
    ctx.fillRect(W - 41, cy - 9, 5, 18);
  }
  for (let i = 1; i < lanes; i++) {
    const y = i * lh;
    for (let x = 0; x < W; x += 14) {
      const isEnd = x < 56 || x > W - 56;
      ctx.fillStyle = isEnd ? '#ef4444' : (x / 14) % 2 === 0 ? '#ffffff' : '#0ea5e9';
      ctx.fillRect(x, y - 2, 12, 4);
    }
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Colorful Hong Kong LCSD EPDM rubberized children's playground safety mat (IMG_4846 Nam Cheong Park, 204530 LCK Park).
 */
export function createPlaygroundMatTexture(): THREE.CanvasTexture {
  const S = 512;
  const [c, ctx] = makeCanvas(S, S);

  ctx.fillStyle = '#5c4b5c';
  ctx.fillRect(0, 0, S, S);

  // Curved safety-mat color zones (plum, terracotta, sky blue, golden yellow)
  ctx.fillStyle = '#8b4656';
  ctx.beginPath();
  ctx.arc(165, 175, 145, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#3886a8';
  ctx.beginPath();
  ctx.arc(355, 330, 130, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#d49a34';
  ctx.beginPath();
  ctx.arc(335, 150, 74, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#4c945c';
  ctx.beginPath();
  ctx.arc(150, 365, 84, 0, Math.PI * 2);
  ctx.fill();

  // Rubber granule speckle
  let seed = 3311;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 6000; i++) {
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)';
    ctx.fillRect(rnd() * S, rnd() * S, 2, 2);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Bilingual Hong Kong School Campus Gatehouse Signboard (512x128).
 */
export function createSchoolSignTexture(
  nameZh: string,
  nameEn: string,
  accentHex: number,
): THREE.CanvasTexture {
  const W = 512;
  const H = 128;
  const [c, ctx] = makeCanvas(W, H);
  const acc = `#${accentHex.toString(16).padStart(6, '0')}`;

  ctx.fillStyle = '#f8fafc';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = acc;
  ctx.fillRect(0, 0, W, 14);
  ctx.fillRect(0, H - 10, W, 10);
  ctx.strokeStyle = acc;
  ctx.lineWidth = 6;
  ctx.strokeRect(4, 4, W - 8, H - 8);

  // School crest badge on left
  ctx.fillStyle = acc;
  ctx.beginPath();
  ctx.arc(54, H * 0.5, 30, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.fillStyle = '#1e293b';
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.font = '900 34px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText(nameZh, 98, 48);
  ctx.fillStyle = '#475569';
  ctx.font = '700 18px "Inter", sans-serif';
  ctx.fillText(nameEn, 98, 88);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Authentic Hong Kong white-and-black bilingual Street Name Plaque (256x128).
 */
export function createStreetNamePlaqueTexture(nameZh: string, nameEn: string): THREE.CanvasTexture {
  const W = 256;
  const H = 128;
  const [c, ctx] = makeCanvas(W, H);

  ctx.fillStyle = '#f4f6f8';
  ctx.fillRect(0, 0, W, H);
  ctx.strokeStyle = '#14171c';
  ctx.lineWidth = 8;
  ctx.strokeRect(6, 6, W - 12, H - 12);

  ctx.fillStyle = '#111418';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.font = '900 42px "PingFang HK", "Noto Sans TC", sans-serif';
  ctx.fillText(nameZh, W * 0.5, 46);
  ctx.font = '800 22px "Inter", sans-serif';
  ctx.fillText(nameEn.toUpperCase(), W * 0.5, 92);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Iconic green circular rooftop helipad ("H") for The Peninsula Hong Kong twin helipads (IMG_4842 / IMG_4843).
 */
export function createHelipadTexture(): THREE.CanvasTexture {
  const S = 256;
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);

  ctx.fillStyle = '#2d8a4e';
  ctx.beginPath();
  ctx.arc(S * 0.5, S * 0.5, S * 0.47, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.arc(S * 0.5, S * 0.5, S * 0.41, 0, Math.PI * 2);
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(88, 66, 20, 124);
  ctx.fillRect(148, 66, 20, 124);
  ctx.fillRect(88, 118, 80, 20);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  tex.needsUpdate = true;
  return tex;
}

/**
 * Seamless green PVC-coated diamond chain-link wire fence texture (128x128) for sports courts & schools.
 */
export function createChainLinkFenceTexture(): THREE.CanvasTexture {
  const S = 128;
  const [c, ctx] = makeCanvas(S, S);
  ctx.clearRect(0, 0, S, S);

  ctx.strokeStyle = 'rgba(42, 96, 68, 0.85)';
  ctx.lineWidth = 2.4;
  const step = 16;
  for (let k = -S; k < S * 2; k += step) {
    ctx.beginPath();
    ctx.moveTo(k, 0);
    ctx.lineTo(k + S, S);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(k + S, 0);
    ctx.lineTo(k, S);
    ctx.stroke();
  }
  return configureTexture(new THREE.CanvasTexture(c), 12, 3, true, 4);
}


