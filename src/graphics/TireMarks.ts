import * as THREE from 'three';

export interface TireMarksHandle {
  mesh: THREE.Mesh;
  update: (
    carPos: THREE.Vector3,
    carQuat: THREE.Quaternion,
    wheelRestLocal: THREE.Vector3[],
    slipRatio: number,
    braking: boolean,
    speedMs: number,
    groundClearance: number,
  ) => void;
  clear: () => void;
  dispose: () => void;
}

/**
 * Single-draw-call pooled 3D Tire Skid-Mark Ribbon System.
 * Lays crisp dark rubber tracks directly onto road asphalt beneath all 4 tires
 * during handbrake drifts, hard cornering, and ABS lockup braking.
 */
export function createTireMarksSystem(): TireMarksHandle {
  const MAX_QUADS = 360;
  const VERTS_PER_QUAD = 6; // 2 triangles per quad
  const totalVerts = MAX_QUADS * VERTS_PER_QUAD;

  const positions = new Float32Array(totalVerts * 3);
  const alphas = new Float32Array(totalVerts);
  positions.fill(-9999);

  const geo = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(positions, 3);
  posAttr.setUsage(THREE.DynamicDrawUsage);
  const alphaAttr = new THREE.BufferAttribute(alphas, 1);
  alphaAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('aAlpha', alphaAttr);

  const mat = new THREE.ShaderMaterial({
    vertexShader: /* glsl */ `
      attribute float aAlpha;
      varying float vAlpha;
      void main() {
        vAlpha = aAlpha;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      varying float vAlpha;
      void main() {
        if (vAlpha < 0.01) discard;
        gl_FragColor = vec4(0.05, 0.05, 0.06, vAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -4,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'HK_Tire_Skid_Marks';
  mesh.frustumCulled = false;

  let cursor = 0;
  const prevPts: (THREE.Vector3 | null)[] = [null, null, null, null];
  const tmpPt = new THREE.Vector3();
  const tmpRight = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();

  function addQuad(p0: THREE.Vector3, p1: THREE.Vector3, right: THREE.Vector3, alpha: number): void {
    const halfW = 0.135;
    const base = cursor * VERTS_PER_QUAD;
    cursor = (cursor + 1) % MAX_QUADS;

    const ax = p0.x - right.x * halfW, ay = p0.y, az = p0.z - right.z * halfW;
    const bx = p0.x + right.x * halfW, by = p0.y, bz = p0.z + right.z * halfW;
    const cx = p1.x + right.x * halfW, cy = p1.y, cz = p1.z + right.z * halfW;
    const dx = p1.x - right.x * halfW, dy = p1.y, dz = p1.z - right.z * halfW;

    const v = [
      ax, ay, az,
      bx, by, bz,
      cx, cy, cz,
      ax, ay, az,
      cx, cy, cz,
      dx, dy, dz,
    ];
    for (let k = 0; k < 6; k++) {
      positions[(base + k) * 3 + 0] = v[k * 3 + 0];
      positions[(base + k) * 3 + 1] = v[k * 3 + 1];
      positions[(base + k) * 3 + 2] = v[k * 3 + 2];
      alphas[base + k] = alpha;
    }
    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
  }

  function update(
    carPos: THREE.Vector3,
    carQuat: THREE.Quaternion,
    wheelRestLocal: THREE.Vector3[],
    slipRatio: number,
    braking: boolean,
    speedMs: number,
    groundClearance: number,
  ): void {
    const intense = (slipRatio > 0.30 || (braking && speedMs > 12 && slipRatio > 0.15)) && speedMs > 2.2 && groundClearance < 0.14;
    if (!intense) {
      for (let i = 0; i < 4; i++) prevPts[i] = null;
      return;
    }

    const alpha = Math.min(0.62, Math.max(0.18, (slipRatio - 0.18) * 0.9));
    tmpRight.set(1, 0, 0).applyQuaternion(carQuat);

    for (let i = 0; i < Math.min(4, wheelRestLocal.length); i++) {
      const local = wheelRestLocal[i];
      tmpPt.set(local.x, 0.035, local.z).applyQuaternion(carQuat).add(carPos);
      const prev = prevPts[i];
      if (prev) {
        tmpDir.copy(tmpPt).sub(prev);
        const dist = tmpDir.length();
        if (dist > 0.22 && dist < 4.5) {
          addQuad(prev, tmpPt, tmpRight, alpha);
          prev.copy(tmpPt);
        } else if (dist >= 4.5) {
          prev.copy(tmpPt);
        }
      } else {
        prevPts[i] = tmpPt.clone();
      }
    }
  }

  function clear(): void {
    positions.fill(-9999);
    alphas.fill(0);
    posAttr.needsUpdate = true;
    alphaAttr.needsUpdate = true;
    for (let i = 0; i < 4; i++) prevPts[i] = null;
  }

  function dispose(): void {
    geo.dispose();
    mat.dispose();
  }

  return { mesh, update, clear, dispose };
}
