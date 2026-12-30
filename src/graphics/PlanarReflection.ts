import * as THREE from 'three';

export interface PlanarReflectionHandle {
  texture: THREE.Texture;
  dummyTexture: THREE.Texture;
  matrix: THREE.Matrix4;
  setEnabled: (enabled: boolean) => void;
  isEnabled: () => boolean;
  getStrength: () => number;
  render: (params: {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    mainCamera: THREE.PerspectiveCamera;
    planeY: number;
    wetness: number;
    isNight: boolean;
    inTunnel: boolean;
    hiddenObjects?: THREE.Object3D[];
  }) => void;
  dispose: () => void;
}

/**
 * Real-Time Hardware Planar Reflection Engine:
 * Mirrors a virtual camera across the active Hong Kong road plane (Y = planeY) and renders
 * the actual 3D skyline, cantilevered neon signs, viaduct trusses, streetlamps, and vehicles
 * into a 512x288 half-resolution render target (updated every 2 frames with zero shadow-pass duplication).
 * Sampled via exact projective reflection UVs in RoadShaderUpgrade.ts!
 */
export function createPlanarReflectionSystem(): PlanarReflectionHandle {
  const rt = new THREE.WebGLRenderTarget(512, 288, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
    type: THREE.HalfFloatType,
  });

  // 1x1 black dummy texture bound to road materials during the reflection pass to guarantee zero WebGL2 feedback loop!
  const dummyTexture = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1, THREE.RGBAFormat);
  dummyTexture.needsUpdate = true;

  const reflCam = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2800);
  const matrix = new THREE.Matrix4();
  const clipPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

  const tmpPos = new THREE.Vector3();
  const tmpDir = new THREE.Vector3();
  const tmpLook = new THREE.Vector3();
  const tmpTarget = new THREE.Vector3();

  let enabled = true;
  let frameTick = 0;
  let activeStrength = 0;

  function render({
    renderer,
    scene,
    mainCamera,
    planeY,
    wetness,
    isNight,
    inTunnel,
    hiddenObjects = [],
  }: {
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    mainCamera: THREE.PerspectiveCamera;
    planeY: number;
    wetness: number;
    isNight: boolean;
    inTunnel: boolean;
    hiddenObjects?: THREE.Object3D[];
  }): void {
    // Only spend GPU reflection pass when roads have meaningful wet/night sheen and camera is above plane
    const wantRefl = enabled && !inTunnel && (wetness > 0.08 || isNight) && mainCamera.position.y > planeY + 0.12;
    if (!wantRefl) {
      activeStrength = 0;
      return;
    }

    activeStrength = Math.min(1.0, wetness * 0.92 + (isNight ? 0.36 : 0.0));

    // Mirror main camera position and look target cleanly across Y = planeY
    tmpPos.copy(mainCamera.position);
    mainCamera.getWorldDirection(tmpDir);

    const reflPosY = 2 * planeY - tmpPos.y;
    reflCam.position.set(tmpPos.x, reflPosY, tmpPos.z);

    tmpLook.copy(tmpPos).addScaledVector(tmpDir, 60.0);
    tmpTarget.set(tmpLook.x, 2 * planeY - tmpLook.y, tmpLook.z);

    reflCam.up.set(0, 1, 0);
    reflCam.fov = mainCamera.fov;
    reflCam.aspect = mainCamera.aspect;
    reflCam.near = 0.5;
    reflCam.far = 2600;
    reflCam.lookAt(tmpTarget);
    reflCam.updateMatrixWorld(true);
    reflCam.updateProjectionMatrix();

    // Exact world-to-reflection-clip matrix for projective shader sampling
    matrix.multiplyMatrices(reflCam.projectionMatrix, reflCam.matrixWorldInverse);

    // Throttle actual RT redraw to every 2nd frame (~30 Hz reflection update) while matrix stays 60 Hz locked!
    frameTick++;
    if (frameTick % 2 !== 0) return;

    // Clip geometry below the active road plane so under-viaduct objects never bleed upward
    clipPlane.setComponents(0, 1, 0, -(planeY - 0.05));

    const prevRT = renderer.getRenderTarget();
    const prevClip = renderer.clippingPlanes;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;
    const prevVis: boolean[] = [];
    for (let i = 0; i < hiddenObjects.length; i++) {
      prevVis.push(hiddenObjects[i].visible);
      hiddenObjects[i].visible = false;
    }

    renderer.shadowMap.autoUpdate = false;
    renderer.clippingPlanes = [clipPlane];
    renderer.setRenderTarget(rt);
    renderer.clear();
    renderer.render(scene, reflCam);

    // Restore renderer state cleanly
    renderer.setRenderTarget(prevRT);
    renderer.clippingPlanes = prevClip;
    renderer.shadowMap.autoUpdate = prevShadowAuto;
    for (let i = 0; i < hiddenObjects.length; i++) {
      hiddenObjects[i].visible = prevVis[i];
    }
  }

  return {
    texture: rt.texture,
    dummyTexture,
    matrix,
    setEnabled(next: boolean) {
      enabled = next;
      if (!next) activeStrength = 0;
    },
    isEnabled: () => enabled,
    getStrength: () => activeStrength,
    render,
    dispose() {
      rt.dispose();
      dummyTexture.dispose();
    },
  };
}
