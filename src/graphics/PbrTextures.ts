import * as THREE from 'three';

export interface ProceduralPbrPack {
  carFlakeNormal: THREE.CanvasTexture;
  brushedMetalNormal: THREE.CanvasTexture;
  brushedMetalRough: THREE.CanvasTexture;
  leafClusterAlbedo: THREE.CanvasTexture;
  leafClusterAlpha: THREE.CanvasTexture;
  wireMeshAlpha: THREE.CanvasTexture;
}

let cachedPack: ProceduralPbrPack | null = null;

/**
 * Generates and caches procedural PBR texture maps & Alpha-Mapped cutout textures:
 * 1. Metallic-flake automotive clearcoat micro-normal map (PBR Materials)
 * 2. Brushed galvanized steel / painted bridge metal normal + roughness maps (PBR Materials)
 * 3. Subtropical Hong Kong Banyan/Bauhinia serrated leaf-cluster albedo + alphaMap (Alpha Mapping)
 * 4. Mei Foo viaduct diamond safety wire-mesh screen alphaMap (Alpha Mapping — photo 097!)
 */
export function getProceduralPbrPack(): ProceduralPbrPack {
  if (cachedPack) return cachedPack;

  // --- 1. Automotive Metallic-Flake Normal Map (256x256 seamless) ---
  const flakeCanvas = document.createElement('canvas');
  flakeCanvas.width = 256;
  flakeCanvas.height = 256;
  const fctx = flakeCanvas.getContext('2d')!;
  const fImg = fctx.createImageData(256, 256);
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  for (let i = 0; i < 256 * 256; i++) {
    const isFlake = rnd() > 0.72;
    const nx = isFlake ? (rnd() - 0.5) * 0.42 : (rnd() - 0.5) * 0.04;
    const ny = isFlake ? (rnd() - 0.5) * 0.42 : (rnd() - 0.5) * 0.04;
    const nz = Math.sqrt(Math.max(0.1, 1.0 - nx * nx - ny * ny));
    const o = i * 4;
    fImg.data[o] = Math.round((nx * 0.5 + 0.5) * 255);
    fImg.data[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
    fImg.data[o + 2] = Math.round((nz * 0.5 + 0.5) * 255);
    fImg.data[o + 3] = 255;
  }
  fctx.putImageData(fImg, 0, 0);
  const carFlakeNormal = new THREE.CanvasTexture(flakeCanvas);
  carFlakeNormal.wrapS = THREE.RepeatWrapping;
  carFlakeNormal.wrapT = THREE.RepeatWrapping;
  carFlakeNormal.repeat.set(16, 16);
  carFlakeNormal.needsUpdate = true;

  // --- 2. Brushed Steel / Bridge Parapet PBR Normal + Roughness Maps (256x256) ---
  const mNormC = document.createElement('canvas');
  mNormC.width = 256;
  mNormC.height = 256;
  const mnCtx = mNormC.getContext('2d')!;
  const mRoughC = document.createElement('canvas');
  mRoughC.width = 256;
  mRoughC.height = 256;
  const mrCtx = mRoughC.getContext('2d')!;

  mnCtx.fillStyle = 'rgb(128,128,255)';
  mnCtx.fillRect(0, 0, 256, 256);
  mrCtx.fillStyle = 'rgb(112,112,112)';
  mrCtx.fillRect(0, 0, 256, 256);

  for (let y = 0; y < 256; y++) {
    const streak = (rnd() - 0.5) * 28;
    const ny = Math.max(96, Math.min(160, Math.round(128 + streak)));
    mnCtx.fillStyle = `rgb(128,${ny},250)`;
    mnCtx.fillRect(0, y, 256, 1);

    const rv = Math.max(68, Math.min(176, Math.round(118 + streak * 1.4)));
    mrCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    mrCtx.fillRect(0, y, 256, 1);
  }
  // Subtle welded seam & weathering patches
  for (let k = 0; k < 140; k++) {
    const x = rnd() * 256;
    const y = rnd() * 256;
    const r = 3 + rnd() * 14;
    mrCtx.fillStyle = rnd() > 0.5 ? 'rgba(180,180,180,0.18)' : 'rgba(60,60,60,0.15)';
    mrCtx.beginPath();
    mrCtx.arc(x, y, r, 0, Math.PI * 2);
    mrCtx.fill();
  }
  const brushedMetalNormal = new THREE.CanvasTexture(mNormC);
  brushedMetalNormal.wrapS = THREE.RepeatWrapping;
  brushedMetalNormal.wrapT = THREE.RepeatWrapping;
  brushedMetalNormal.repeat.set(3, 3);

  const brushedMetalRough = new THREE.CanvasTexture(mRoughC);
  brushedMetalRough.wrapS = THREE.RepeatWrapping;
  brushedMetalRough.wrapT = THREE.RepeatWrapping;
  brushedMetalRough.repeat.set(3, 3);

  // --- 3. Alpha-Mapped Subtropical HK Banyan / Bauhinia Leaf Cluster (512x512 Albedo + AlphaMap) ---
  const leafAlbC = document.createElement('canvas');
  leafAlbC.width = 512;
  leafAlbC.height = 512;
  const laCtx = leafAlbC.getContext('2d')!;

  const leafAlpC = document.createElement('canvas');
  leafAlpC.width = 512;
  leafAlpC.height = 512;
  const lpCtx = leafAlpC.getContext('2d')!;

  laCtx.fillStyle = '#244d28';
  laCtx.fillRect(0, 0, 512, 512);
  lpCtx.fillStyle = '#000000';
  lpCtx.fillRect(0, 0, 512, 512);

  // Draw crisp woody twigs first
  const drawBranch = (ctx: CanvasRenderingContext2D, color: string) => {
    ctx.strokeStyle = color;
    ctx.lineCap = 'round';
    for (let b = 0; b < 7; b++) {
      const ang = (b / 7) * Math.PI * 2 + 0.3;
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(256, 256);
      ctx.lineTo(256 + Math.cos(ang) * 165, 256 + Math.sin(ang) * 165);
      ctx.stroke();
    }
  };
  drawBranch(laCtx, '#4d3b2b');
  drawBranch(lpCtx, '#ffffff');

  // Draw 175 layered subtropical leaves with sunlit highlight veins + crisp silhouette alpha cutouts
  const greens = ['#1f5027', '#2b6732', '#377a3c', '#458d42', '#265c2e', '#529b45'];
  for (let i = 0; i < 175; i++) {
    const rad = Math.pow(rnd(), 0.62) * 198;
    const theta = rnd() * Math.PI * 2;
    const cx = 256 + Math.cos(theta) * rad;
    const cy = 256 + Math.sin(theta) * rad;
    const rx = 20 + rnd() * 22;
    const ry = 10 + rnd() * 11;
    const rot = theta + (rnd() - 0.5) * 1.1;
    const col = greens[Math.floor(rnd() * greens.length)];

    // Albedo leaf + central bright vein
    laCtx.save();
    laCtx.translate(cx, cy);
    laCtx.rotate(rot);
    laCtx.fillStyle = col;
    laCtx.beginPath();
    laCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    laCtx.fill();
    laCtx.strokeStyle = 'rgba(180,230,130,0.28)';
    laCtx.lineWidth = 1.6;
    laCtx.beginPath();
    laCtx.moveTo(-rx * 0.75, 0);
    laCtx.lineTo(rx * 0.75, 0);
    laCtx.stroke();
    laCtx.restore();

    // Alpha cutout mask
    lpCtx.save();
    lpCtx.translate(cx, cy);
    lpCtx.rotate(rot);
    lpCtx.fillStyle = '#ffffff';
    lpCtx.beginPath();
    lpCtx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    lpCtx.fill();
    lpCtx.restore();
  }

  const leafClusterAlbedo = new THREE.CanvasTexture(leafAlbC);
  leafClusterAlbedo.colorSpace = THREE.SRGBColorSpace;
  leafClusterAlbedo.anisotropy = 4;
  leafClusterAlbedo.needsUpdate = true;

  const leafClusterAlpha = new THREE.CanvasTexture(leafAlpC);
  leafClusterAlpha.anisotropy = 4;
  leafClusterAlpha.needsUpdate = true;

  // --- 4. Alpha-Mapped Mei Foo Viaduct Diamond Safety Wire-Mesh Screen (256x256, Photo 097!) ---
  const meshC = document.createElement('canvas');
  meshC.width = 256;
  meshC.height = 256;
  const mctx = meshC.getContext('2d')!;
  mctx.fillStyle = '#000000';
  mctx.fillRect(0, 0, 256, 256);
  mctx.strokeStyle = '#ffffff';
  mctx.lineWidth = 5;
  const step = 32;
  for (let i = -256; i <= 512; i += step) {
    mctx.beginPath();
    mctx.moveTo(i, 0);
    mctx.lineTo(i + 256, 256);
    mctx.stroke();

    mctx.beginPath();
    mctx.moveTo(i, 256);
    mctx.lineTo(i + 256, 0);
    mctx.stroke();
  }
  // Solid top & bottom steel frame borders
  mctx.fillStyle = '#ffffff';
  mctx.fillRect(0, 0, 256, 14);
  mctx.fillRect(0, 242, 256, 14);
  const wireMeshAlpha = new THREE.CanvasTexture(meshC);
  wireMeshAlpha.wrapS = THREE.RepeatWrapping;
  wireMeshAlpha.wrapT = THREE.RepeatWrapping;
  wireMeshAlpha.repeat.set(4, 1);
  wireMeshAlpha.anisotropy = 4;
  wireMeshAlpha.needsUpdate = true;

  cachedPack = {
    carFlakeNormal,
    brushedMetalNormal,
    brushedMetalRough,
    leafClusterAlbedo,
    leafClusterAlpha,
    wireMeshAlpha,
  };
  return cachedPack;
}
