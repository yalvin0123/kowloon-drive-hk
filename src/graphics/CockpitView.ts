import * as THREE from 'three';

export interface CockpitTelemetry {
  speedKmh: number;
  rpm: number;
  redlineRpm: number;
  gear: number;
  boostBar: number;
  maxBoostBar: number;
  steerAngle: number;
  signalLeft: boolean;
  signalRight: boolean;
  headlights: boolean;
  braking: boolean;
  speedLimit: number;
  roadNameEn: string;
}

export interface CockpitViewHandle {
  root: THREE.Group;
  setVisible: (visible: boolean) => void;
  update: (params: {
    pos: THREE.Vector3;
    quat: THREE.Quaternion;
    telemetry: CockpitTelemetry;
    simTime: number;
    dt: number;
    isRain: boolean;
    isNight: boolean;
    renderer: THREE.WebGLRenderer;
    scene: THREE.Scene;
    heroRoot: THREE.Object3D;
  }) => void;
  dispose: () => void;
}

/**
 * Authentic Hong Kong Right-Hand Drive (RHD) 3D Interior Cockpit:
 * - Sculpted Alcantara/carbon dashboard, A-pillars, roofline & RHD driver ergonomics (right seat!)
 * - Live rotating 3D sport steering wheel with red 12-o'clock stripe & aluminum paddle shifters
 * - Real-time digital + analog instrument cluster (CanvasTexture) with RPM sweep, speed, gear & boost
 * - LIVE working rear-view mirror backed by a lightweight 256×84 WebGLRenderTarget (updated every 3 frames)
 * - Animated windshield wipers when HK Rain weather is active!
 */
export function createCockpitView(): CockpitViewHandle {
  const root = new THREE.Group();
  root.name = 'HK_RHD_Cockpit';
  root.visible = false;

  // Materials
  const alcantaraMat = new THREE.MeshStandardMaterial({ color: 0x15181e, roughness: 0.88, metalness: 0.06 });
  const carbonMat = new THREE.MeshStandardMaterial({ color: 0x1c2028, roughness: 0.34, metalness: 0.32 });
  const leatherMat = new THREE.MeshStandardMaterial({ color: 0x111317, roughness: 0.62, metalness: 0.08 });
  const chromeMat = new THREE.MeshStandardMaterial({ color: 0xc8d2de, roughness: 0.18, metalness: 0.88 });
  const redAccentMat = new THREE.MeshStandardMaterial({ color: 0xe11d2e, roughness: 0.35, metalness: 0.15 });
  const bladeMat = new THREE.MeshStandardMaterial({ color: 0x0b0d10, roughness: 0.55, metalness: 0.2 });

  // RHD driver eye sits at approx (+0.38, 1.16, 0.12) in vehicle (-Z forward) space.
  // All cockpit meshes are authored in vehicle local space (-Z forward, +X right, +Y up).

  // 1. Main Dashboard Upper Cowling & Carbon Trim Strip
  const dashUpper = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.16, 0.62), alcantaraMat);
  dashUpper.position.set(0, 0.84, -0.58);
  dashUpper.rotation.x = 0.06;
  root.add(dashUpper);

  const dashTrim = new THREE.Mesh(new THREE.BoxGeometry(1.60, 0.045, 0.04), carbonMat);
  dashTrim.position.set(0, 0.78, -0.28);
  root.add(dashTrim);

  // Instrument binnacle hood directly in front of RHD driver (+0.38 X)
  const hood = new THREE.Mesh(new THREE.CylinderGeometry(0.19, 0.21, 0.28, 16, 1, true, 0, Math.PI), alcantaraMat);
  hood.rotation.z = Math.PI / 2;
  hood.rotation.y = Math.PI / 2;
  hood.position.set(0.38, 0.90, -0.44);
  root.add(hood);

  // Center infotainment bezel (with subtle HK nav glow)
  const navFrame = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.16, 0.03), carbonMat);
  navFrame.position.set(-0.02, 0.88, -0.44);
  navFrame.rotation.y = -0.18;
  root.add(navFrame);

  // A-Pillars (Left & Right) + Roof Header
  const pillarGeo = new THREE.BoxGeometry(0.085, 0.78, 0.09);
  const pillarL = new THREE.Mesh(pillarGeo, alcantaraMat);
  pillarL.position.set(-0.78, 1.18, -0.46);
  pillarL.rotation.set(0.56, 0, -0.16);
  const pillarR = new THREE.Mesh(pillarGeo, alcantaraMat);
  pillarR.position.set(0.78, 1.18, -0.46);
  pillarR.rotation.set(0.56, 0, 0.16);
  root.add(pillarL, pillarR);

  const roofHeader = new THREE.Mesh(new THREE.BoxGeometry(1.52, 0.09, 0.28), alcantaraMat);
  roofHeader.position.set(0, 1.46, -0.16);
  root.add(roofHeader);

  // 2. Live Instrument Cluster Canvas (RPM + Speed + Gear + Boost + Turn Indicators)
  const dashCanvas = document.createElement('canvas');
  dashCanvas.width = 512;
  dashCanvas.height = 192;
  const dctx = dashCanvas.getContext('2d')!;
  const dashTex = new THREE.CanvasTexture(dashCanvas);
  dashTex.colorSpace = THREE.SRGBColorSpace;
  const clusterMat = new THREE.MeshBasicMaterial({ map: dashTex });
  const clusterScreen = new THREE.Mesh(new THREE.PlaneGeometry(0.32, 0.12), clusterMat);
  clusterScreen.position.set(0.38, 0.915, -0.47);
  clusterScreen.rotation.x = -0.16;
  root.add(clusterScreen);

  // 3. Live Rotating 3D RHD Sport Steering Wheel (centered at driver +0.38 X)
  const wheelPivot = new THREE.Group();
  wheelPivot.position.set(0.38, 0.85, -0.22);
  wheelPivot.rotation.x = -0.24;
  root.add(wheelPivot);

  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.162, 0.017, 12, 32), leatherMat);
  wheelPivot.add(rim);

  // Red 12-o'clock motorsport center stripe
  const stripe = new THREE.Mesh(new THREE.TorusGeometry(0.162, 0.0185, 8, 8, 0.16), redAccentMat);
  stripe.rotation.z = Math.PI * 0.5 - 0.08;
  wheelPivot.add(stripe);

  // 3 metallic spokes + center airbag hub + GT-R / sport badge
  const spokeL = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.026, 0.014), chromeMat);
  spokeL.position.set(-0.085, -0.006, -0.004);
  const spokeR = new THREE.Mesh(new THREE.BoxGeometry(0.13, 0.026, 0.014), chromeMat);
  spokeR.position.set(0.085, -0.006, -0.004);
  const spokeB = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.13, 0.014), chromeMat);
  spokeB.position.set(0, -0.085, -0.004);
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.052, 0.056, 0.026, 16), leatherMat);
  hub.rotation.x = Math.PI / 2;
  const badge = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.018, 0.029, 12), redAccentMat);
  badge.rotation.x = Math.PI / 2;

  // Shift paddles behind wheel
  const paddleL = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.085, 0.008), chromeMat);
  paddleL.position.set(-0.105, 0.022, -0.028);
  const paddleR = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.085, 0.008), chromeMat);
  paddleR.position.set(0.105, 0.022, -0.028);
  wheelPivot.add(spokeL, spokeR, spokeB, hub, badge, paddleL, paddleR);

  // 4. LIVE Rear-View Mirror (real 3D rear camera rendered to lightweight RT!)
  const mirrorRT = new THREE.WebGLRenderTarget(256, 84, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: true,
    stencilBuffer: false,
  });
  // Flip U horizontally so mirror reflects left/right like a real car mirror!
  mirrorRT.texture.wrapS = THREE.RepeatWrapping;
  mirrorRT.texture.repeat.x = -1;
  mirrorRT.texture.offset.x = 1;

  const mirrorGroup = new THREE.Group();
  mirrorGroup.position.set(0.04, 1.35, -0.34);
  mirrorGroup.rotation.y = 0.22; // Angled toward RHD driver on the right!
  mirrorGroup.rotation.x = 0.08;
  root.add(mirrorGroup);

  const mirrorHousing = new THREE.Mesh(new THREE.BoxGeometry(0.245, 0.078, 0.022), leatherMat);
  mirrorHousing.position.z = -0.012;
  const mirrorGlass = new THREE.Mesh(
    new THREE.PlaneGeometry(0.23, 0.066),
    new THREE.MeshBasicMaterial({ map: mirrorRT.texture }),
  );
  const mirrorStem = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.10, 6), leatherMat);
  mirrorStem.position.set(0, 0.07, -0.02);
  mirrorGroup.add(mirrorHousing, mirrorGlass, mirrorStem);

  const rearCam = new THREE.PerspectiveCamera(46, 256 / 84, 0.6, 480);

  // 5. Animated Windshield Wipers (mounted outside lower windscreen, active in Rain!)
  const wiperGroupL = new THREE.Group();
  wiperGroupL.position.set(-0.18, 0.87, -0.84);
  const wiperArmL = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.016, 0.016), bladeMat);
  wiperArmL.position.set(0.26, 0.02, 0);
  wiperGroupL.add(wiperArmL);

  const wiperGroupR = new THREE.Group();
  wiperGroupR.position.set(0.46, 0.87, -0.84);
  const wiperArmR = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.016, 0.016), bladeMat);
  wiperArmR.position.set(0.24, 0.02, 0);
  wiperGroupR.add(wiperArmR);
  root.add(wiperGroupL, wiperGroupR);

  let frameCounter = 0;
  let wiperPhase = 0;
  const tmpBack = new THREE.Vector3();
  const tmpUp = new THREE.Vector3();
  const tmpLook = new THREE.Vector3();

  function drawInstrumentCluster(t: CockpitTelemetry, isNight: boolean, simTime: number): void {
    const W = 512, H = 192;
    dctx.fillStyle = isNight ? '#040811' : '#0b111c';
    dctx.fillRect(0, 0, W, H);

    // Subtle carbon grid backdrop
    dctx.strokeStyle = 'rgba(56,189,248,0.14)';
    dctx.lineWidth = 1.5;
    dctx.strokeRect(4, 4, W - 8, H - 8);

    // Left Gauge: Analog-style Digital Tachometer Arc
    const cx = 136, cy = 104, rad = 68;
    const startA = Math.PI * 0.78;
    const spanA = Math.PI * 1.44;
    const rpmNorm = Math.max(0, Math.min(1, t.rpm / Math.max(1000, t.redlineRpm)));

    dctx.beginPath();
    dctx.arc(cx, cy, rad, startA, startA + spanA);
    dctx.strokeStyle = 'rgba(148,163,184,0.22)';
    dctx.lineWidth = 12;
    dctx.stroke();

    dctx.beginPath();
    dctx.arc(cx, cy, rad, startA, startA + spanA * rpmNorm);
    dctx.strokeStyle = rpmNorm > 0.85 ? '#ef4444' : rpmNorm > 0.65 ? '#f59e0b' : '#38bdf8';
    dctx.lineWidth = 12;
    dctx.stroke();

    // Gear center readout
    const gStr = t.gear === -1 ? 'R' : t.gear === 0 ? 'N' : String(t.gear);
    dctx.fillStyle = rpmNorm > 0.86 ? '#ef4444' : '#38bdf8';
    dctx.font = '900 54px sans-serif';
    dctx.textAlign = 'center';
    dctx.textBaseline = 'middle';
    dctx.fillText(gStr, cx, cy + 2);
    dctx.fillStyle = '#94a3b8';
    dctx.font = '700 15px sans-serif';
    dctx.fillText(`${Math.round(t.rpm)} RPM`, cx, cy + 44);

    // Center Digital Speed Readout
    dctx.fillStyle = '#ffffff';
    dctx.font = '900 72px sans-serif';
    dctx.textAlign = 'center';
    dctx.fillText(String(Math.round(t.speedKmh)), 292, 92);
    dctx.fillStyle = '#94a3b8';
    dctx.font = '800 18px sans-serif';
    dctx.fillText('KM/H', 292, 134);

    // Turn indicator arrows
    const blink = Math.floor(simTime * 2.4) % 2 === 0;
    dctx.font = '900 26px sans-serif';
    dctx.fillStyle = t.signalLeft && blink ? '#22c55e' : 'rgba(148,163,184,0.18)';
    dctx.fillText('◀', 238, 34);
    dctx.fillStyle = t.signalRight && blink ? '#22c55e' : 'rgba(148,163,184,0.18)';
    dctx.fillText('▶', 346, 34);

    // Right Gauge: HK Speed Limit Circle + Turbo Boost Bar
    const rx = 432, ry = 76;
    dctx.beginPath();
    dctx.arc(rx, ry, 34, 0, Math.PI * 2);
    dctx.fillStyle = '#ffffff';
    dctx.fill();
    dctx.lineWidth = 7;
    dctx.strokeStyle = '#dc2626';
    dctx.stroke();
    dctx.fillStyle = '#0f172a';
    dctx.font = '900 30px sans-serif';
    dctx.fillText(String(t.speedLimit), rx, ry + 2);

    // Boost bar
    const boostPct = t.maxBoostBar > 0 ? Math.max(0, Math.min(1, t.boostBar / t.maxBoostBar)) : 0;
    dctx.fillStyle = '#94a3b8';
    dctx.font = '800 13px sans-serif';
    dctx.fillText('BOOST', rx, 134);
    dctx.fillStyle = 'rgba(255,255,255,0.14)';
    dctx.fillRect(386, 146, 92, 12);
    dctx.fillStyle = '#38bdf8';
    dctx.fillRect(386, 146, 92 * boostPct, 12);

    // Headlight indicator
    dctx.fillStyle = t.headlights ? '#38bdf8' : 'rgba(148,163,184,0.22)';
    dctx.font = '800 14px sans-serif';
    dctx.fillText(t.headlights ? 'HL ON' : 'HL OFF', 292, 168);

    dashTex.needsUpdate = true;
  }

  return {
    root,
    setVisible(v: boolean) {
      root.visible = v;
    },
    update({ pos, quat, telemetry, simTime, dt, isRain, isNight, renderer, scene, heroRoot }) {
      if (!root.visible) return;

      root.position.copy(pos);
      root.quaternion.copy(quat);

      // Rotate RHD steering wheel smoothly with steering input
      wheelPivot.rotation.z = telemetry.steerAngle * 2.55;

      // Animate windshield wipers smoothly during rain, park neatly when dry
      if (isRain) {
        wiperPhase += dt * 4.2;
        const sweep = 0.08 + (0.5 - 0.5 * Math.cos(wiperPhase)) * 1.18;
        wiperGroupL.rotation.z = sweep;
        wiperGroupR.rotation.z = sweep;
      } else {
        wiperGroupL.rotation.z += (0.04 - wiperGroupL.rotation.z) * Math.min(1, dt * 6);
        wiperGroupR.rotation.z += (0.04 - wiperGroupR.rotation.z) * Math.min(1, dt * 6);
      }

      frameCounter++;
      // Redraw digital instrument cluster every 2 frames (~30 Hz)
      if (frameCounter % 2 === 0) {
        drawInstrumentCluster(telemetry, isNight, simTime);
      }

      // Render LIVE Rear-View Mirror every 3 frames (20 Hz, 256×84px -> negligible GPU overhead!)
      if (frameCounter % 3 === 0) {
        tmpUp.set(0, 1, 0).applyQuaternion(quat);
        // Rear camera mounted near rear window facing backward (+Z in vehicle space)
        tmpBack.set(0, 1.38, 1.35).applyQuaternion(quat).add(pos);
        tmpLook.set(0, 1.28, 30.0).applyQuaternion(quat).add(pos);
        rearCam.position.copy(tmpBack);
        rearCam.up.copy(tmpUp);
        rearCam.lookAt(tmpLook);

        const prevHeroVis = heroRoot.visible;
        const prevCockpitVis = root.visible;
        heroRoot.visible = false;
        root.visible = false;

        const prevRT = renderer.getRenderTarget();
        renderer.setRenderTarget(mirrorRT);
        renderer.render(scene, rearCam);
        renderer.setRenderTarget(prevRT);

        heroRoot.visible = prevHeroVis;
        root.visible = prevCockpitVis;
      }
    },
    dispose() {
      dashTex.dispose();
      mirrorRT.dispose();
      alcantaraMat.dispose();
      carbonMat.dispose();
      leatherMat.dispose();
      chromeMat.dispose();
      redAccentMat.dispose();
      bladeMat.dispose();
      clusterMat.dispose();
      (mirrorGlass.material as THREE.Material).dispose();
    },
  };
}
