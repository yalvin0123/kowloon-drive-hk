import * as THREE from 'three';
import { ll, obbClearanceFromRoads } from '../data/kowloonMap';
import type { FacadeStyleName } from '../types';
import { createHelipadTexture, createNeonSignTexture } from './Textures';

export interface HeroLandmarkContext {
  scene: THREE.Scene;
  isSoftwareGPU: boolean;
  poleMat: THREE.MeshStandardMaterial;
  concretePierMat: THREE.MeshStandardMaterial;
  getLandmarkFacadeMat: (style: FacadeStyleName, repX: number, repY: number) => THREE.MeshStandardMaterial;
  registerLandmarkFootprint: (
    x: number,
    z: number,
    w: number,
    d: number,
    h: number,
    yaw: number,
    style: FacadeStyleName,
  ) => void;
  neonMats: THREE.MeshStandardMaterial[];
}

/**
 * Builds high-detail, reference-photo-accurate bespoke 3D Hero Landmarks across all 10 Kowloon corridors:
 * - TST Waterfront: Star Ferry Pier & Vessels, Former KCR Clock Tower (with granite quoins & 4 clock faces),
 *   Hong Kong Cultural Centre (sweeping tiled roof & colonnade), HK Space Museum (geodesic paneled dome),
 *   1881 Heritage, The Peninsula HK (H-wings, turquoise canopy, fountain, twin helipads), Harbour City &
 *   Ocean Terminal pier, K11 MUSEA / Victoria Dockside, Signal Hill Tower, Centenary Garden & Science Museum.
 * - Yau Ma Tei / Jordan: Yaumatei Tin Hau Temple (green ceramic Lingnan roofs & courtyard),
 *   Kowloon Methodist Church (red brick gables, lancet windows & spire), Yaumatei Ambulance Depot (FSD bays).
 * - Mong Kok / Prince Edward: HSBC Building Mong Kok, Langham Place, Allied/Golden Plaza, Royal Plaza Hotel,
 *   Yuen Po Street Bird Garden (Lingnan ceramic pavilions & moon gates).
 * - NW Kowloon & Highway: Mei Foo Sun Chuen (articulated cruciform towers), Manhattan Hill, Mei Foo Bus Terminus,
 *   KMB HQ & Multi-Storey KMB Bus Depot (with spiral concrete bus ramp & rooftop bus staging), PCCW Centre,
 *   One West Kowloon, Hoi Lai Estate, Aqua Marine / Liberté, HK Industrial Centre (loading docks),
 *   Cheung Sha Wan Estates & Kwai Chung Container Terminal gantry cranes.
 */
export function buildKowloonHeroLandmarks(ctx: HeroLandmarkContext): void {
  const {
    scene,
    isSoftwareGPU,
    poleMat,
    concretePierMat,
    getLandmarkFacadeMat,
    registerLandmarkFootprint,
    neonMats,
  } = ctx;

  const isLandmarkClear = (x: number, z: number, w: number, d: number, yaw: number): boolean => {
    const clr = obbClearanceFromRoads(x, z, w, d, yaw, true);
    return clr.minClear >= 1.5 && clr.minElevatedClear >= 3.0;
  };

  // Shared high-fidelity architectural materials for hero landmarks
  const graniteTrimMat = new THREE.MeshStandardMaterial({ color: 0xe6e0d4, roughness: 0.72, metalness: 0.06 });
  const darkGraniteMat = new THREE.MeshStandardMaterial({ color: 0x6c6e72, roughness: 0.78, metalness: 0.08 });
  const ceramicGreenRoofMat = new THREE.MeshPhysicalMaterial({
    color: 0x165e3a,
    roughness: 0.24,
    metalness: 0.14,
    clearcoat: 0.65,
    clearcoatRoughness: 0.18,
  });
  const ceramicGoldRidgeMat = new THREE.MeshStandardMaterial({ color: 0xd4a438, roughness: 0.34, metalness: 0.42 });
  const redBrickMat = new THREE.MeshStandardMaterial({ color: 0x8f3a2c, roughness: 0.84, metalness: 0.04 });
  const vermilionMat = new THREE.MeshStandardMaterial({ color: 0xa82020, roughness: 0.48, metalness: 0.08 });
  const copperMat = new THREE.MeshStandardMaterial({ color: 0x3b6e5c, metalness: 0.62, roughness: 0.34 });
  const darkGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x142434,
    roughness: 0.10,
    metalness: 0.45,
    clearcoat: 0.8,
  });
  const kmbRedMat = new THREE.MeshPhysicalMaterial({ color: 0xc82026, roughness: 0.25, clearcoat: 0.75 });
  const kmbGoldMat = new THREE.MeshPhysicalMaterial({ color: 0xd0a860, roughness: 0.25, clearcoat: 0.75 });
  const whiteStuccoMat = new THREE.MeshStandardMaterial({ color: 0xf0ece2, roughness: 0.68, metalness: 0.04 });

  // =========================================================================
  // 1. TST WATERFRONT: STAR FERRY PIER, CLOCK TOWER, CULTURAL CENTRE, SPACE MUSEUM
  // =========================================================================

  // 1A. Star Ferry Pier (Twin Green-Roofed Covered Finger Piers + Star Ferry Boat)
  {
    const [sx, sz] = ll(22.2934, 114.1684);
    const g = new THREE.Group();
    g.position.set(sx, 0, sz);

    const concourse = new THREE.Mesh(new THREE.BoxGeometry(26, 4.6, 14), whiteStuccoMat);
    concourse.position.set(0, 2.3, 0);
    concourse.receiveShadow = true;
    g.add(concourse);

    const greenRoofMat = new THREE.MeshStandardMaterial({ color: 0x185c3e, roughness: 0.46, metalness: 0.18 });
    const mainRoof = new THREE.Mesh(new THREE.BoxGeometry(28, 0.75, 16), greenRoofMat);
    mainRoof.position.set(0, 4.95, 0);
    g.add(mainRoof);

    // Twin projecting finger piers over Victoria Harbour
    for (const fx of [-8.5, 8.5]) {
      const deck = new THREE.Mesh(new THREE.BoxGeometry(7.2, 1.4, 24), darkGraniteMat);
      deck.position.set(fx, 0.7, 17);
      g.add(deck);
      const canopy = new THREE.Mesh(new THREE.BoxGeometry(7.6, 0.55, 22), greenRoofMat);
      canopy.position.set(fx, 4.5, 17);
      g.add(canopy);
      for (const pz of [9, 17, 25]) {
        const pL = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 3.2, 6), whiteStuccoMat);
        pL.position.set(fx - 3.1, 2.9, pz);
        const pR = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.16, 3.2, 6), whiteStuccoMat);
        pR.position.set(fx + 3.1, 2.9, pz);
        g.add(pL, pR);
      }
    }

    // Iconic Star Ferry double-ended vessel moored alongside western finger pier
    const ferry = new THREE.Group();
    ferry.position.set(-15.5, -0.5, 20);
    const hull = new THREE.Mesh(new THREE.BoxGeometry(6.8, 1.6, 19.5), greenRoofMat);
    hull.position.y = 0.8;
    const upperDeck = new THREE.Mesh(new THREE.BoxGeometry(6.2, 2.2, 16.5), whiteStuccoMat);
    upperDeck.position.y = 2.6;
    const fRoof = new THREE.Mesh(new THREE.BoxGeometry(6.5, 0.35, 17.0), greenRoofMat);
    fRoof.position.y = 3.85;
    const funnel = new THREE.Mesh(new THREE.CylinderGeometry(0.65, 0.75, 2.4, 10), new THREE.MeshStandardMaterial({ color: 0xe6b830, roughness: 0.4 }));
    funnel.position.y = 5.0;
    ferry.add(hull, upperDeck, fRoof, funnel);
    g.add(ferry);

    scene.add(g);
    registerLandmarkFootprint(sx, sz, 26, 16, 6, 0, 'peninsula');
  }

  // 1B. Former KCR Clock Tower (1915 Red Brick & White Granite Quoins, 4 Illuminated Clock Faces & Copper Cupola)
  {
    const [x, z] = ll(22.2935, 114.1694);
    const g = new THREE.Group();
    g.position.set(x, 0, z);

    // Granite plinth base
    const plinth = new THREE.Mesh(new THREE.BoxGeometry(11.6, 6.2, 11.6), graniteTrimMat);
    plinth.position.y = 3.1;
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    g.add(plinth);

    // Red-brick main shaft
    const shaft = new THREE.Mesh(new THREE.BoxGeometry(9.8, 34.0, 9.8), getLandmarkFacadeMat('clockbrick', 1, 2));
    shaft.position.y = 23.2;
    shaft.castShadow = true;
    shaft.receiveShadow = true;
    g.add(shaft);

    // White granite corner quoins & horizontal string courses
    for (const qx of [-4.95, 4.95]) {
      for (const qz of [-4.95, 4.95]) {
        const quoin = new THREE.Mesh(new THREE.BoxGeometry(0.95, 34.0, 0.95), graniteTrimMat);
        quoin.position.set(qx, 23.2, qz);
        g.add(quoin);
      }
    }
    for (const cy of [15.5, 28.0, 39.8]) {
      const band = new THREE.Mesh(new THREE.BoxGeometry(10.8, 0.95, 10.8), graniteTrimMat);
      band.position.y = cy;
      g.add(band);
    }

    // 4 Illuminated White Circular Clock Faces (one on each face at y = 34.0m)
    const clockFaceMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: new THREE.Color(0xfff5dc),
      emissiveIntensity: 0.45,
      roughness: 0.25,
    });
    const clockRimMat = new THREE.MeshStandardMaterial({ color: 0x262a30, roughness: 0.4, metalness: 0.7 });
    const faceDirs: [number, number, number][] = [
      [0, 5.02, 0],
      [0, -5.02, Math.PI],
      [5.02, 0, Math.PI / 2],
      [-5.02, 0, -Math.PI / 2],
    ];
    for (const [fx, fz, rotY] of faceDirs) {
      const cf = new THREE.Group();
      cf.position.set(fx, 34.0, fz);
      cf.rotation.y = rotY;
      const rim = new THREE.Mesh(new THREE.CylinderGeometry(2.35, 2.35, 0.22, 20), clockRimMat);
      rim.rotation.x = Math.PI / 2;
      const face = new THREE.Mesh(new THREE.CircleGeometry(2.1, 20), clockFaceMat);
      face.position.z = 0.14;
      const handH = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.25, 0.08), clockRimMat);
      handH.position.set(0.2, 0.35, 0.18);
      handH.rotation.z = -0.6;
      const handM = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.7, 0.08), clockRimMat);
      handM.position.set(-0.35, 0.55, 0.19);
      handM.rotation.z = 0.45;
      cf.add(rim, face, handH, handM);
      g.add(cf);
    }

    // Open octagonal lantern + weathered copper cupola + lightning spire (total ~44m + 7m spire)
    const lantern = new THREE.Mesh(new THREE.CylinderGeometry(3.8, 4.2, 4.4, 8), graniteTrimMat);
    lantern.position.y = 42.2;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(3.8, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.55), copperMat);
    dome.position.y = 44.2;
    const spire = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.28, 7.2, 8), copperMat);
    spire.position.y = 51.0;
    g.add(lantern, dome, spire);

    scene.add(g);
    registerLandmarkFootprint(x, z, 12, 12, 44, 0, 'clockbrick');
  }

  // 1C. Hong Kong Cultural Centre (Sweeping Concave Pinkish-Beige Tiled Roof + Deep Waterfront Colonnade)
  {
    const [x, z] = ll(22.2937, 114.1705);
    const g = new THREE.Group();
    g.position.set(x, 0, z);

    const tileMat = new THREE.MeshStandardMaterial({ color: 0xd1bfb0, roughness: 0.68, metalness: 0.08 });
    const shape = new THREE.Shape();
    shape.moveTo(-27, 4.8);
    shape.lineTo(27, 4.8);
    shape.lineTo(24, 24.5);
    shape.quadraticCurveTo(0, 12.5, -24, 25.5);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: 26, bevelEnabled: false });
    geo.translate(0, 0, -13);
    const roofMesh = new THREE.Mesh(geo, tileMat);
    roofMesh.castShadow = true;
    roofMesh.receiveShadow = true;
    g.add(roofMesh);

    // Recessed glazed foyer core + rhythmic perimeter granite colonnade piers (deep sheltered arcade!)
    const core = new THREE.Mesh(new THREE.BoxGeometry(48, 5.0, 20), darkGlassMat);
    core.position.y = 2.5;
    g.add(core);
    for (let px = -24; px <= 24; px += 6) {
      for (const pz of [-12.2, 12.2]) {
        const col = new THREE.Mesh(new THREE.BoxGeometry(1.1, 5.4, 1.1), graniteTrimMat);
        col.position.set(px, 2.7, pz);
        g.add(col);
      }
    }
    // Stepped waterfront terrace plinth
    const plaza = new THREE.Mesh(new THREE.BoxGeometry(58, 0.45, 30), graniteTrimMat);
    plaza.position.y = 0.22;
    plaza.receiveShadow = true;
    g.add(plaza);

    scene.add(g);
    registerLandmarkFootprint(x, z, 56, 28, 25, 0, 'peninsula');
  }

  // 1D. Hong Kong Space Museum (Iconic White Geodesic Paneled Egg Dome + Angular Museum Wings)
  {
    const [x, z] = ll(22.2942, 114.1719);
    const g = new THREE.Group();
    g.position.set(x, 0, z);

    const domeMat = new THREE.MeshPhysicalMaterial({
      color: 0xf0ece2,
      roughness: 0.34,
      metalness: 0.08,
      clearcoat: 0.45,
      envMapIntensity: 1.5,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(15.2, 24, 14, 0, Math.PI * 2, 0, Math.PI * 0.56), domeMat);
    dome.scale.set(1.24, 0.88, 1.0);
    dome.position.set(0, 3.2, 0);
    dome.castShadow = true;
    dome.receiveShadow = true;
    g.add(dome);

    // Geodesic exterior seam ribs on the white egg dome
    const ribMat = new THREE.MeshStandardMaterial({ color: 0xb6b2a8, roughness: 0.5, wireframe: true });
    const seamDome = new THREE.Mesh(new THREE.SphereGeometry(15.32, 16, 10, 0, Math.PI * 2, 0, Math.PI * 0.55), ribMat);
    seamDome.scale.set(1.24, 0.88, 1.0);
    seamDome.position.set(0, 3.2, 0);
    g.add(seamDome);

    // Angular stepped podium base & glazed lobby wing
    const base = new THREE.Mesh(new THREE.BoxGeometry(38, 4.6, 26), graniteTrimMat);
    base.position.set(0, 2.3, 0);
    base.receiveShadow = true;
    const eastWing = new THREE.Mesh(new THREE.BoxGeometry(16, 9.5, 22), graniteTrimMat);
    eastWing.position.set(18, 4.75, 0);
    const lobbyGlass = new THREE.Mesh(new THREE.BoxGeometry(18, 3.8, 0.4), darkGlassMat);
    lobbyGlass.position.set(0, 2.2, -13.05);
    g.add(base, eastWing, lobbyGlass);

    scene.add(g);
    registerLandmarkFootprint(x, z, 42, 26, 17, 0, 'peninsula');
  }

  // 1E. 1881 Heritage (Former Marine Police HQ — Raised Granite Terrace + Colonial Arched Verandas)
  {
    const [x, z] = ll(22.2953, 114.1696);
    if (isLandmarkClear(x, z, 34, 24, 0)) {
      const g = new THREE.Group();
      g.position.set(x, 0, z);
      const wallBase = new THREE.Mesh(new THREE.BoxGeometry(34, 4.2, 24), darkGraniteMat);
      wallBase.position.y = 2.1;
      g.add(wallBase);
      const colonial = new THREE.Mesh(new THREE.BoxGeometry(28, 10.5, 18), whiteStuccoMat);
      colonial.position.y = 9.45;
      colonial.castShadow = !isSoftwareGPU;
      g.add(colonial);
      // Terracotta pitched colonial roof
      const roof = new THREE.Mesh(
        new THREE.ConeGeometry(18, 4.2, 4),
        new THREE.MeshStandardMaterial({ color: 0xa44c34, roughness: 0.72 }),
      );
      roof.rotation.y = Math.PI * 0.25;
      roof.scale.set(1.25, 1, 0.82);
      roof.position.y = 16.8;
      g.add(roof);
      // Colonial veranda pilasters along Salisbury Rd facade
      for (let vx = -12; vx <= 12; vx += 4) {
        const pil = new THREE.Mesh(new THREE.BoxGeometry(0.55, 10.2, 0.9), graniteTrimMat);
        pil.position.set(vx, 9.3, 9.2);
        g.add(pil);
      }
      scene.add(g);
      registerLandmarkFootprint(x, z, 34, 24, 18, 0, 'peninsula');
    }
  }

  // 1F. The Peninsula Hong Kong (H-Shaped Neoclassical Wings + Turquoise Canopy + Fountain + Twin Helipads)
  {
    const [x, z] = ll(22.2955, 114.1711);
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    const penMat = getLandmarkFacadeMat('peninsula', 3, 2);

    // Classic H-shaped heritage low-rise body (recessed central court + projecting east & west wings)
    const centerBlock = new THREE.Mesh(new THREE.BoxGeometry(26, 24, 14), penMat);
    centerBlock.position.set(0, 12, -2);
    centerBlock.castShadow = true;
    centerBlock.receiveShadow = true;
    g.add(centerBlock);
    for (const wx of [-18.5, 18.5]) {
      const wing = new THREE.Mesh(new THREE.BoxGeometry(11.5, 25, 22), penMat);
      wing.position.set(wx, 12.5, 1);
      wing.castShadow = true;
      wing.receiveShadow = true;
      g.add(wing);
      // Classical parapet cornice
      const cap = new THREE.Mesh(new THREE.BoxGeometry(12.3, 1.0, 22.8), graniteTrimMat);
      cap.position.set(wx, 25.3, 1);
      g.add(cap);
    }

    // Iconic Peninsula turquoise-green porte-cochère canopy & forecourt fountain
    const canopyMat = new THREE.MeshStandardMaterial({ color: 0x2b8c7c, roughness: 0.42, metalness: 0.25 });
    const canopy = new THREE.Mesh(new THREE.BoxGeometry(24, 1.1, 6.2), canopyMat);
    canopy.position.set(0, 5.4, 8.2);
    g.add(canopy);
    const fountainBase = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 3.5, 0.65, 18), graniteTrimMat);
    fountainBase.position.set(0, 0.32, 12.0);
    const fountainWater = new THREE.Mesh(new THREE.CylinderGeometry(2.7, 2.7, 0.72, 18), new THREE.MeshStandardMaterial({ color: 0x32a8c8, roughness: 0.12, metalness: 0.25 }));
    fountainWater.position.set(0, 0.34, 12.0);
    g.add(fountainBase, fountainWater);

    // Tall rear tower with stepped neoclassical crown + twin circular green rooftop helipads
    const rearTower = new THREE.Mesh(new THREE.BoxGeometry(32, 92, 15), getLandmarkFacadeMat('peninsula', 2, 5));
    rearTower.position.set(0, 46, -6.5);
    rearTower.castShadow = true;
    const crown = new THREE.Mesh(new THREE.BoxGeometry(33.2, 2.0, 16.2), graniteTrimMat);
    crown.position.set(0, 92.2, -6.5);
    g.add(rearTower, crown);

    const heliMat = new THREE.MeshStandardMaterial({ map: createHelipadTexture(), transparent: true, roughness: 0.6 });
    for (const hx of [-7.5, 7.5]) {
      const pad = new THREE.Mesh(new THREE.PlaneGeometry(11.5, 11.5), heliMat);
      pad.rotation.x = -Math.PI / 2;
      pad.position.set(hx, 93.3, -6.5);
      g.add(pad);
    }
    scene.add(g);
    registerLandmarkFootprint(x, z, 48, 24, 93, 0, 'peninsula');
  }

  // 1G. K11 MUSEA, Victoria Dockside, Signal Hill Tower, Centenary Garden & HK Science Museum
  {
    const [kx, kz] = ll(22.2948, 114.1745);
    const k11Grp = new THREE.Group();
    k11Grp.position.set(kx, 0, kz);
    const museaBase = new THREE.Mesh(new THREE.BoxGeometry(54, 24, 38), getLandmarkFacadeMat('goldglass', 3, 2));
    museaBase.position.y = 12;
    museaBase.castShadow = true;
    museaBase.receiveShadow = true;
    const museaTerrace = new THREE.Mesh(new THREE.BoxGeometry(44, 12, 30), getLandmarkFacadeMat('goldglass', 3, 1));
    museaTerrace.position.y = 30;
    const goldSphere = new THREE.Mesh(
      new THREE.SphereGeometry(5.5, 16, 12),
      new THREE.MeshPhysicalMaterial({ color: 0xdcb464, roughness: 0.22, metalness: 0.72, clearcoat: 0.6 }),
    );
    goldSphere.position.set(-14, 14, 19.5);
    k11Grp.add(museaBase, museaTerrace, goldSphere);
    scene.add(k11Grp);
    registerLandmarkFootprint(kx, kz, 54, 38, 36, 0, 'goldglass');

    const [vx, vz] = ll(22.2952, 114.1753);
    const vdGrp = new THREE.Group();
    vdGrp.position.set(vx, 0, vz);
    const dockLower = new THREE.Mesh(new THREE.BoxGeometry(36, 145, 34), getLandmarkFacadeMat('glass', 3, 7));
    dockLower.position.y = 72.5;
    dockLower.castShadow = true;
    const dockMid = new THREE.Mesh(new THREE.BoxGeometry(31, 68, 29), getLandmarkFacadeMat('glass', 3, 4));
    dockMid.position.y = 179;
    const dockTop = new THREE.Mesh(new THREE.BoxGeometry(25, 42, 24), getLandmarkFacadeMat('goldglass', 2, 2));
    dockTop.position.y = 234;
    vdGrp.add(dockLower, dockMid, dockTop);
    scene.add(vdGrp);
    registerLandmarkFootprint(vx, vz, 36, 34, 255, 0, 'glass');

    // Signal Hill Tower (1907 Red Brick Edwardian Timeball Tower atop Blackhead Point)
    const [shX, shZ] = ll(22.2964, 114.1741);
    const shGrp = new THREE.Group();
    shGrp.position.set(shX, 0, shZ);
    const hillock = new THREE.Mesh(new THREE.CylinderGeometry(16, 22, 7.5, 14), darkGraniteMat);
    hillock.position.y = 3.75;
    const sigTower = new THREE.Mesh(new THREE.BoxGeometry(5.2, 16.5, 5.2), redBrickMat);
    sigTower.position.y = 15.5;
    const sigDome = new THREE.Mesh(new THREE.SphereGeometry(2.6, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.55), copperMat);
    sigDome.position.y = 23.7;
    shGrp.add(hillock, sigTower, sigDome);
    scene.add(shGrp);

    // Urban Council Centenary Garden (Circular Fountain + 6 Historic Kowloon Station Granite Columns)
    const [cgX, cgZ] = ll(22.2996, 114.1779);
    const cgGrp = new THREE.Group();
    cgGrp.position.set(cgX, 0, cgZ);
    const poolRim = new THREE.Mesh(new THREE.CylinderGeometry(10.5, 11.2, 0.8, 24), graniteTrimMat);
    poolRim.position.y = 0.4;
    const poolWater = new THREE.Mesh(new THREE.CylinderGeometry(9.6, 9.6, 0.85, 24), new THREE.MeshStandardMaterial({ color: 0x2da8c4, roughness: 0.14 }));
    poolWater.position.y = 0.42;
    cgGrp.add(poolRim, poolWater);
    for (let ci = 0; ci < 6; ci++) {
      const a = (ci / 6) * Math.PI * 2;
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.45, 0.52, 6.8, 10), graniteTrimMat);
      col.position.set(Math.cos(a) * 12.2, 3.4, Math.sin(a) * 12.2);
      cgGrp.add(col);
    }
    scene.add(cgGrp);
  }

  // 1H. Harbour City & Ocean Terminal Pier + China Hong Kong City Golden Twin Towers
  {
    const [hx, hz] = ll(22.2970, 114.1678);
    const hcGrp = new THREE.Group();
    hcGrp.position.set(hx, 0, hz);
    const hcMain = new THREE.Mesh(new THREE.BoxGeometry(32, 30, 120), getLandmarkFacadeMat('podium', 6, 2));
    hcMain.position.y = 15;
    hcMain.castShadow = true;
    hcMain.receiveShadow = true;
    hcGrp.add(hcMain);
    // Projecting Ocean Terminal Cruise Pier jutting west into Victoria Harbour
    const otPier = new THREE.Mesh(new THREE.BoxGeometry(115, 11.5, 28), whiteStuccoMat);
    otPier.position.set(-72, 5.75, 42);
    const otDeck = new THREE.Mesh(new THREE.BoxGeometry(36, 4.5, 22), darkGlassMat);
    otDeck.position.set(-116, 13.5, 42);
    hcGrp.add(otPier, otDeck);
    scene.add(hcGrp);
    registerLandmarkFootprint(hx, hz, 32, 120, 30, 0, 'podium');

    const [cx, cz] = ll(22.2995, 114.1680);
    const goldMat = getLandmarkFacadeMat('goldglass', 2, 5);
    const chkPodium = new THREE.Mesh(new THREE.BoxGeometry(28, 16, 62), goldMat);
    chkPodium.position.set(cx, 8, cz);
    scene.add(chkPodium);
    for (const dz of [-18, 18]) {
      const t = new THREE.Mesh(new THREE.BoxGeometry(24, 68, 22), goldMat);
      t.position.set(cx, 50, cz + dz);
      t.castShadow = true;
      scene.add(t);
    }
    registerLandmarkFootprint(cx, cz, 28, 62, 84, 0, 'goldglass');
  }

  // 1I. Kowloon Mosque, ICC (484m), M+ Museum, HK Palace Museum, HK Coliseum & PolyU
  {
    const [mx, mz] = ll(22.2992, 114.1714);
    const marbleMat = new THREE.MeshPhysicalMaterial({ color: 0xf4f1ea, roughness: 0.34, clearcoat: 0.35, envMapIntensity: 1.4 });
    const g = new THREE.Group();
    g.position.set(mx, 0, mz);
    const body = new THREE.Mesh(new THREE.BoxGeometry(26, 13, 24), marbleMat);
    body.position.y = 6.5;
    body.castShadow = true;
    const dome = new THREE.Mesh(new THREE.SphereGeometry(7.2, 20, 14, 0, Math.PI * 2, 0, Math.PI * 0.55), marbleMat);
    dome.position.y = 13;
    g.add(body, dome);
    for (const [sx, sz] of [[-12, -11], [12, -11], [-12, 11], [12, 11]]) {
      const m = new THREE.Mesh(new THREE.CylinderGeometry(0.9, 1.15, 22, 10), marbleMat);
      m.position.set(sx, 11, sz);
      g.add(m);
    }
    scene.add(g);
    registerLandmarkFootprint(mx, mz, 28, 26, 22, 0, 'peninsula');

    const [ix, iz] = ll(22.3025, 114.1608);
    const iccG = new THREE.Group();
    iccG.position.set(ix, 0, iz);
    const iccMat = getLandmarkFacadeMat('glass', 4, 22);
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(26, 36, 464, 4), iccMat);
    shaft.rotation.y = Math.PI * 0.25;
    shaft.position.y = 232;
    shaft.castShadow = true;
    const skirt = new THREE.Mesh(new THREE.CylinderGeometry(36, 46, 34, 4), iccMat);
    skirt.rotation.y = Math.PI * 0.25;
    skirt.position.y = 17;
    const crown = new THREE.Mesh(new THREE.BoxGeometry(36, 22, 36), getLandmarkFacadeMat('glass', 3, 2));
    crown.position.y = 473;
    iccG.add(shaft, skirt, crown);
    scene.add(iccG);
    registerLandmarkFootprint(ix, iz, 66, 66, 484, 0, 'glass');

    const [mpx, mpz] = ll(22.3003, 114.1600);
    const mpG = new THREE.Group();
    mpG.position.set(mpx, 0, mpz);
    const horiz = new THREE.Mesh(new THREE.BoxGeometry(118, 16, 46), new THREE.MeshStandardMaterial({ color: 0xc2c5c8, roughness: 0.72, metalness: 0.12 }));
    horiz.position.y = 8;
    const vert = new THREE.Mesh(new THREE.BoxGeometry(72, 68, 14), getLandmarkFacadeMat('glass', 5, 4));
    vert.position.y = 44;
    mpG.add(horiz, vert);
    scene.add(mpG);
    registerLandmarkFootprint(mpx, mpz, 118, 46, 78, 0, 'glass');

    const [pmx, pmz] = ll(22.3014, 114.1570);
    const pm = new THREE.Mesh(
      new THREE.CylinderGeometry(32, 24, 30, 4),
      new THREE.MeshPhysicalMaterial({ color: 0xc9b489, metalness: 0.42, roughness: 0.36, clearcoat: 0.4, envMapIntensity: 1.5 }),
    );
    pm.rotation.y = Math.PI * 0.25;
    pm.position.set(pmx, 15, pmz);
    scene.add(pm);
    registerLandmarkFootprint(pmx, pmz, 46, 46, 30, 0, 'goldglass');

    const [colx, colz] = ll(22.3020, 114.1816);
    const arena = new THREE.Mesh(
      new THREE.CylinderGeometry(42, 26, 30, 4),
      new THREE.MeshPhysicalMaterial({ color: 0xd0d4dc, roughness: 0.42, metalness: 0.25, clearcoat: 0.35 }),
    );
    arena.rotation.y = Math.PI * 0.25;
    arena.position.set(colx, 15, colz);
    scene.add(arena);
    registerLandmarkFootprint(colx, colz, 56, 56, 30, 0, 'highrise');

    const [pux, puz] = ll(22.3042, 114.1795);
    const brickMat = getLandmarkFacadeMat('brick', 3, 2);
    for (const [ox, oz, w, d, h] of [[-28, -20, 32, 24, 34], [24, -18, 34, 24, 42], [0, 22, 46, 22, 30]] as const) {
      const b = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), brickMat);
      b.position.set(pux + ox, h * 0.5, puz + oz);
      b.castShadow = !isSoftwareGPU;
      scene.add(b);
      registerLandmarkFootprint(pux + ox, puz + oz, w, d, h, 0, 'brick');
    }
  }

  // =========================================================================
  // 2. YAU MA TEI & JORDAN HERO LANDMARKS (TIN HAU TEMPLE, METHODIST CHURCH, AMBULANCE DEPOT)
  // =========================================================================

  // 2A. Yaumatei Tin Hau Temple Complex (1864 — Multi-Bay Green-Glazed Ceramic Lingnan Roofs & Granite Courtyard!)
  {
    const [tx, tz] = ll(22.3103, 114.1705);
    if (isLandmarkClear(tx, tz, 34, 28, 0.10)) {
      const g = new THREE.Group();
      g.position.set(tx, 0, tz);
      g.rotation.y = 0.10;

      // Stone paved temple courtyard & traditional granite perimeter walls
      const court = new THREE.Mesh(new THREE.BoxGeometry(36, 0.22, 28), graniteTrimMat);
      court.position.y = 0.11;
      court.receiveShadow = true;
      g.add(court);

      // Perimeter wall with green ceramic coping tiles
      const wallSpecs: [number, number, number, number][] = [
        [0, -13.6, 36, 0.6],
        [-17.6, 0, 0.6, 27.2],
        [17.6, 0, 0.6, 27.2],
        [-11.5, 13.6, 12.5, 0.6],
        [11.5, 13.6, 12.5, 0.6],
      ];
      for (const [wx, wz, ww, wd] of wallSpecs) {
        const wMesh = new THREE.Mesh(new THREE.BoxGeometry(ww, 2.8, wd), graniteTrimMat);
        wMesh.position.set(wx, 1.4, wz);
        const cap = new THREE.Mesh(new THREE.BoxGeometry(ww + 0.3, 0.35, wd + 0.3), ceramicGreenRoofMat);
        cap.position.set(wx, 2.95, wz);
        g.add(wMesh, cap);
      }

      // 3 Parallel Traditional Lingnan Temple Halls (Main Tin Hau Hall + Flanking Kwun Yum & Shing Wong Halls)
      const hallSpecs: [number, number, number, number, number][] = [
        [0, -2.5, 11.5, 16.0, 5.2],      // Main central Tin Hau Temple hall
        [-11.2, -2.0, 7.6, 13.5, 4.4],   // West hall
        [11.2, -2.0, 7.6, 13.5, 4.4],    // East hall
      ];
      for (const [hx, hz, hw, hd, hh] of hallSpecs) {
        const hall = new THREE.Mesh(new THREE.BoxGeometry(hw, hh, hd), graniteTrimMat);
        hall.position.set(hx, hh * 0.5, hz);
        hall.castShadow = !isSoftwareGPU;
        hall.receiveShadow = true;
        g.add(hall);

        // Vermilion temple doorway & carved granite columns
        const door = new THREE.Mesh(new THREE.BoxGeometry(2.6, 3.2, 0.25), vermilionMat);
        door.position.set(hx, 1.6, hz + hd * 0.5 + 0.08);
        g.add(door);

        // Sweeping double-pitched Lingnan green-glazed ceramic roof
        const rLen = hd + 1.8;
        const slopeW = hw * 0.66;
        for (const side of [-1, 1]) {
          const slope = new THREE.Mesh(new THREE.BoxGeometry(slopeW, 0.34, rLen), ceramicGreenRoofMat);
          slope.position.set(hx + side * (hw * 0.28), hh + 1.45, hz);
          slope.rotation.z = -side * 0.46;
          slope.castShadow = !isSoftwareGPU;
          g.add(slope);
        }
        // Ornate Shek Wan ceramic ridge beam with upturned dragon finials
        const ridge = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.68, rLen + 0.6), ceramicGoldRidgeMat);
        ridge.position.set(hx, hh + 2.85, hz);
        g.add(ridge);
      }

      // Traditional bronze incense burner in front courtyard
      const burner = new THREE.Mesh(new THREE.CylinderGeometry(1.1, 0.9, 1.5, 10), copperMat);
      burner.position.set(0, 0.95, 8.2);
      g.add(burner);

      scene.add(g);
      registerLandmarkFootprint(tx, tz, 36, 28, 9, 0.10, 'peninsula');
    }
  }

  // 2B. Kowloon Methodist Church (Gascoigne Rd — Red-Brick Gabled Sanctuary, Lancet Arches & Church Spire!)
  {
    const [mx, mz] = ll(22.3077, 114.1728);
    if (isLandmarkClear(mx, mz, 30, 24, -0.35)) {
      const g = new THREE.Group();
      g.position.set(mx, 0, mz);
      g.rotation.y = -0.35;

      // Red-brick nave & side aisles
      const nave = new THREE.Mesh(new THREE.BoxGeometry(16, 13.5, 24), redBrickMat);
      nave.position.set(-4, 6.75, 0);
      nave.castShadow = !isSoftwareGPU;
      nave.receiveShadow = true;
      g.add(nave);

      // Pitched slate/tile gable roof
      const gableShape = new THREE.Shape();
      gableShape.moveTo(-9.2, 0);
      gableShape.lineTo(9.2, 0);
      gableShape.lineTo(0, 6.8);
      gableShape.closePath();
      const gableGeo = new THREE.ExtrudeGeometry(gableShape, { depth: 25.4, bevelEnabled: false });
      gableGeo.translate(0, 0, -12.7);
      const roofMat = new THREE.MeshStandardMaterial({ color: 0x3b444e, roughness: 0.72 });
      const gableRoof = new THREE.Mesh(gableGeo, roofMat);
      gableRoof.position.set(-4, 13.3, 0);
      g.add(gableRoof);

      // White stone gable trim & lancet window strips
      for (const lz of [-8, -4, 0, 4, 8]) {
        const winL = new THREE.Mesh(new THREE.BoxGeometry(0.25, 5.2, 1.3), darkGlassMat);
        winL.position.set(-12.1, 7.2, lz);
        const winR = new THREE.Mesh(new THREE.BoxGeometry(0.25, 5.2, 1.3), darkGlassMat);
        winR.position.set(4.1, 7.2, lz);
        g.add(winL, winR);
      }

      // Prominent Red-Brick Bell Tower + Steep Octagonal Church Spire + Cross
      const bellTower = new THREE.Mesh(new THREE.BoxGeometry(6.2, 24.0, 6.2), redBrickMat);
      bellTower.position.set(6.5, 12.0, 7.5);
      bellTower.castShadow = !isSoftwareGPU;
      const belfryBand = new THREE.Mesh(new THREE.BoxGeometry(6.8, 0.85, 6.8), graniteTrimMat);
      belfryBand.position.set(6.5, 23.8, 7.5);
      const spireCone = new THREE.Mesh(new THREE.ConeGeometry(3.5, 13.5, 8), copperMat);
      spireCone.position.set(6.5, 30.8, 7.5);
      const crossV = new THREE.Mesh(new THREE.BoxGeometry(0.22, 2.8, 0.22), ceramicGoldRidgeMat);
      crossV.position.set(6.5, 38.6, 7.5);
      const crossH = new THREE.Mesh(new THREE.BoxGeometry(1.5, 0.22, 0.22), ceramicGoldRidgeMat);
      crossH.position.set(6.5, 39.2, 7.5);
      g.add(bellTower, belfryBand, spireCone, crossV, crossH);

      scene.add(g);
      registerLandmarkFootprint(mx, mz, 30, 26, 39, -0.35, 'brick');
    }
  }

  // 2C. Yaumatei Ambulance Depot (Waterloo Rd — Open FSD Emergency Bays, Red/White Trim & Parked Ambulances)
  {
    const [ax, az] = ll(22.3135, 114.1713);
    if (isLandmarkClear(ax, az, 26, 18, 0.12)) {
      const g = new THREE.Group();
      g.position.set(ax, 0, az);
      g.rotation.y = 0.12;
      const depotBlock = new THREE.Mesh(new THREE.BoxGeometry(24, 14, 16), whiteStuccoMat);
      depotBlock.position.set(0, 7, 0);
      depotBlock.castShadow = !isSoftwareGPU;
      const redFascia = new THREE.Mesh(new THREE.BoxGeometry(24.4, 1.4, 16.4), kmbRedMat);
      redFascia.position.set(0, 5.2, 0);
      g.add(depotBlock, redFascia);
      // 3 Open FSD Ambulance Bay Doors + Parked White/Yellow-Stripe HK FSD Ambulances
      const ambMat = new THREE.MeshStandardMaterial({ color: 0xf8fafc, roughness: 0.25 });
      const stripeMat = new THREE.MeshStandardMaterial({ color: 0xfacc15, roughness: 0.35 });
      for (const bx of [-7.0, 0, 7.0]) {
        const bayRecess = new THREE.Mesh(new THREE.BoxGeometry(4.8, 4.2, 0.6), darkGlassMat);
        bayRecess.position.set(bx, 2.1, 8.05);
        const amb = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.5, 5.4), ambMat);
        amb.position.set(bx, 1.45, 7.2);
        const ambStrip = new THREE.Mesh(new THREE.BoxGeometry(2.26, 0.35, 5.45), stripeMat);
        ambStrip.position.set(bx, 1.35, 7.2);
        g.add(bayRecess, amb, ambStrip);
      }
      scene.add(g);
      registerLandmarkFootprint(ax, az, 24, 16, 14, 0.12, 'podium');
    }
  }

  // =========================================================================
  // 3. MONG KOK & PRINCE EDWARD HERO LANDMARKS
  // =========================================================================

  // 3A. Langham Place (255m Mong Kok Glass Tower + Illuminated Pyramid Crown)
  {
    const [lx, lz] = ll(22.3182, 114.1688);
    const lp = new THREE.Mesh(new THREE.BoxGeometry(34, 255, 34), getLandmarkFacadeMat('glass', 3, 12));
    lp.position.set(lx, 127.5, lz);
    lp.castShadow = true;
    scene.add(lp);
    const crown = new THREE.Mesh(new THREE.ConeGeometry(24, 28, 4), getLandmarkFacadeMat('goldglass', 2, 2));
    crown.rotation.y = Math.PI * 0.25;
    crown.position.set(lx, 268, lz);
    scene.add(crown);
    registerLandmarkFootprint(lx, lz, 36, 36, 255, 0, 'glass');
  }

  // 3B. HSBC Building Mong Kok (Nathan Rd × Argyle St Corner Landmark)
  {
    const [hx, hz] = ll(22.3198, 114.1700);
    if (isLandmarkClear(hx, hz, 26, 24, 0.14)) {
      const g = new THREE.Group();
      g.position.set(hx, 0, hz);
      g.rotation.y = 0.14;
      const pod = new THREE.Mesh(new THREE.BoxGeometry(26, 12, 24), getLandmarkFacadeMat('podium', 2, 1));
      pod.position.y = 6;
      const shaft = new THREE.Mesh(new THREE.BoxGeometry(24, 78, 22), getLandmarkFacadeMat('glass', 3, 5));
      shaft.position.y = 51;
      shaft.castShadow = !isSoftwareGPU;
      // Red HSBC rooftop corporate fascia sign
      const hsbcTex = createNeonSignTexture('匯豐銀行 HSBC', 'MONG KOK BRANCH', '#ef4444', '#18181b', '#ffffff');
      const hsbcMat = new THREE.MeshStandardMaterial({
        map: hsbcTex,
        emissive: new THREE.Color(0xffffff),
        emissiveMap: hsbcTex,
        emissiveIntensity: 0.0,
        roughness: 0.28,
      });
      neonMats.push(hsbcMat);
      const sign = new THREE.Mesh(new THREE.BoxGeometry(16, 4.2, 0.45), hsbcMat);
      sign.position.set(0, 92.2, 11.1);
      g.add(pod, shaft, sign);
      scene.add(g);
      registerLandmarkFootprint(hx, hz, 26, 24, 94, 0.14, 'glass');
    }
  }

  // 3C. Royal Plaza Hotel (Prince Edward / Mong Kok East — Sandstone Grand Hotel Wings from PE Photo 05!)
  {
    const [rx, rz] = ll(22.3241, 114.1729);
    if (isLandmarkClear(rx, rz, 44, 28, 0.12)) {
      const g = new THREE.Group();
      g.position.set(rx, 0, rz);
      g.rotation.y = 0.12;
      const sandstoneMat = getLandmarkFacadeMat('peninsula', 3, 3);
      const pod = new THREE.Mesh(new THREE.BoxGeometry(44, 14, 28), sandstoneMat);
      pod.position.y = 7;
      const main = new THREE.Mesh(new THREE.BoxGeometry(42, 48, 22), sandstoneMat);
      main.position.y = 38;
      main.castShadow = !isSoftwareGPU;
      const crown = new THREE.Mesh(new THREE.BoxGeometry(43.2, 2.2, 23.2), graniteTrimMat);
      crown.position.y = 63;
      g.add(pod, main, crown);
      scene.add(g);
      registerLandmarkFootprint(rx, rz, 44, 28, 64, 0.12, 'peninsula');
    }
  }

  // 3D. Yuen Po Street Bird Garden (Prince Edward — Lingnan Ceramic Pavilions, Moon Gates & Courtyard!)
  {
    const [bx, bz] = ll(22.3257, 114.1745);
    if (isLandmarkClear(bx, bz, 42, 24, 0.12)) {
      const g = new THREE.Group();
      g.position.set(bx, 0, bz);
      g.rotation.y = 0.12;

      const courtyard = new THREE.Mesh(new THREE.BoxGeometry(42, 0.22, 24), graniteTrimMat);
      courtyard.position.y = 0.11;
      courtyard.receiveShadow = true;
      g.add(courtyard);

      // Traditional White-Washed Lingnan Courtyard Wall with Green Ceramic Tile Coping & Circular Moon Gate
      const frontWallL = new THREE.Mesh(new THREE.BoxGeometry(16, 3.2, 0.55), whiteStuccoMat);
      frontWallL.position.set(-13, 1.6, 11.5);
      const frontWallR = new THREE.Mesh(new THREE.BoxGeometry(16, 3.2, 0.55), whiteStuccoMat);
      frontWallR.position.set(13, 1.6, 11.5);
      const moonGateArch = new THREE.Mesh(new THREE.TorusGeometry(2.1, 0.35, 8, 18, Math.PI), vermilionMat);
      moonGateArch.position.set(0, 1.8, 11.5);
      g.add(frontWallL, frontWallR, moonGateArch);

      // 3 Chinese Lingnan Bird-Viewing Pavilions with Hexagonal Green Ceramic Roofs & Vermilion Columns
      for (const [px, pz, rad] of [[-12, 0, 4.6], [0, -2, 5.8], [12, 0, 4.6]] as const) {
        const base = new THREE.Mesh(new THREE.CylinderGeometry(rad, rad + 0.4, 0.55, 6), graniteTrimMat);
        base.position.set(px, 0.35, pz);
        g.add(base);
        for (let ci = 0; ci < 6; ci++) {
          const a = (ci / 6) * Math.PI * 2;
          const col = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 3.8, 8), vermilionMat);
          col.position.set(px + Math.cos(a) * (rad * 0.78), 2.4, pz + Math.sin(a) * (rad * 0.78));
          g.add(col);
        }
        const roofLow = new THREE.Mesh(new THREE.ConeGeometry(rad + 1.3, 2.2, 6), ceramicGreenRoofMat);
        roofLow.position.set(px, 5.2, pz);
        const roofTop = new THREE.Mesh(new THREE.ConeGeometry(rad * 0.62, 1.8, 6), ceramicGreenRoofMat);
        roofTop.position.set(px, 6.9, pz);
        const finial = new THREE.Mesh(new THREE.SphereGeometry(0.38, 8, 8), ceramicGoldRidgeMat);
        finial.position.set(px, 7.95, pz);
        g.add(roofLow, roofTop, finial);
      }

      scene.add(g);
      registerLandmarkFootprint(bx, bz, 42, 24, 8, 0.12, 'peninsula');
    }
  }

  // =========================================================================
  // 4. MEI FOO, LAI CHI KOK, CHEUNG SHA WAN & HIGHWAY CORRIDOR HERO LANDMARKS
  // =========================================================================

  // 4A. Mei Foo Sun Chuen (Articulated Cruciform 20-Storey Towers with Balconies, Tile Bands & Water Tanks)
  {
    const mfWallMat = getLandmarkFacadeMat('highrise', 2, 4);
    const mfGreenRoofMat = new THREE.MeshStandardMaterial({ color: 0x4f7a4c, roughness: 0.85 });
    const mfGreyRoofMat = new THREE.MeshStandardMaterial({ color: 0x7a8088, roughness: 0.88 });
    const mfPodiumMat = getLandmarkFacadeMat('podium', 2, 1);

    const buildCruciformTower = (lat: number, lon: number, h: number, yaw: number, greenRoof: boolean) => {
      const [tx, tz] = ll(lat, lon);
      if (!isLandmarkClear(tx, tz, 24, 24, yaw)) return;
      const grp = new THREE.Group();
      grp.position.set(tx, 0, tz);
      grp.rotation.y = yaw;

      // Ground-level commercial podium + recessed colonnade canopy
      const pod = new THREE.Mesh(new THREE.BoxGeometry(23.5, 6.2, 23.5), mfPodiumMat);
      pod.position.y = 3.1;
      pod.castShadow = !isSoftwareGPU;
      pod.receiveShadow = true;
      const canopy = new THREE.Mesh(new THREE.BoxGeometry(25.0, 0.55, 25.0), graniteTrimMat);
      canopy.position.y = 4.65;
      grp.add(pod, canopy);

      // Authentic Mei Foo '+' Cruciform Tower Wings + horizontal balcony floor bands
      const armA = new THREE.Mesh(new THREE.BoxGeometry(24, h - 6.2, 10.5), mfWallMat);
      armA.position.y = 6.2 + (h - 6.2) * 0.5;
      armA.castShadow = !isSoftwareGPU;
      armA.receiveShadow = true;
      const armB = new THREE.Mesh(new THREE.BoxGeometry(10.5, h - 6.2, 24), mfWallMat);
      armB.position.y = 6.2 + (h - 6.2) * 0.5;
      armB.castShadow = !isSoftwareGPU;
      armB.receiveShadow = true;
      grp.add(armA, armB);

      // Distinct horizontal concrete balcony ledges every 12m
      for (let by = 14; by < h - 4; by += 12) {
        const ledgeA = new THREE.Mesh(new THREE.BoxGeometry(24.7, 0.35, 11.1), graniteTrimMat);
        ledgeA.position.y = by;
        const ledgeB = new THREE.Mesh(new THREE.BoxGeometry(11.1, 0.35, 24.7), graniteTrimMat);
        ledgeB.position.y = by;
        grp.add(ledgeA, ledgeB);
      }

      // Iconic green/grey cruciform rooftop cap + central penthouse + rooftop water tank
      const rMat = greenRoof ? mfGreenRoofMat : mfGreyRoofMat;
      const capA = new THREE.Mesh(new THREE.BoxGeometry(23.8, 0.9, 10.3), rMat);
      capA.position.y = h + 0.45;
      const capB = new THREE.Mesh(new THREE.BoxGeometry(10.3, 0.9, 23.8), rMat);
      capB.position.y = h + 0.45;
      const pent = new THREE.Mesh(new THREE.BoxGeometry(7.2, 3.6, 7.2), graniteTrimMat);
      pent.position.y = h + 2.2;
      grp.add(capA, capB, pent);

      scene.add(grp);
      registerLandmarkFootprint(tx, tz, 24, 24, h, yaw, 'highrise');
    };

    const mfTowers: [number, number, number, number, boolean][] = [
      [22.3357, 114.1407, 60, 0.08, false],
      [22.3356, 114.1398, 62, 0.08, true],
      [22.3356, 114.1389, 60, 0.10, false],
      [22.3355, 114.1380, 64, 0.12, true],
      [22.3352, 114.1393, 60, 0.10, false],
      [22.3352, 114.1383, 62, 0.12, true],
      [22.3354, 114.1370, 58, 0.16, true],
      [22.3360, 114.1365, 60, 0.15, false],
      [22.3366, 114.1388, 60, 0.08, false],
      [22.3367, 114.1378, 62, 0.10, true],
      [22.3380, 114.1400, 62, 0.10, false],
      [22.3388, 114.1391, 60, 0.12, true],
      [22.3393, 114.1386, 64, 0.14, false],
      [22.3389, 114.1381, 60, 0.10, true],
      [22.3378, 114.1375, 62, 0.12, false],
      [22.3391, 114.1378, 58, 0.14, true],
    ];
    for (const [lat, lon, h, yaw, gr] of mfTowers) {
      buildCruciformTower(lat, lon, h, yaw, gr);
    }

    // Manhattan Hill (Twin 150m Luxury Glass Residential Towers at 1 Po Lun St)
    const [mhX, mhZ] = ll(22.3350, 114.1411);
    if (isLandmarkClear(mhX, mhZ, 38, 24, 0.08)) {
      const mhGrp = new THREE.Group();
      mhGrp.position.set(mhX, 0, mhZ);
      mhGrp.rotation.y = 0.08;
      const pod = new THREE.Mesh(new THREE.BoxGeometry(38, 12, 24), getLandmarkFacadeMat('podium', 3, 1));
      pod.position.y = 6;
      mhGrp.add(pod);
      for (const tx of [-9.5, 9.5]) {
        const tw = new THREE.Mesh(new THREE.BoxGeometry(15, 142, 16), getLandmarkFacadeMat('glass', 2, 7));
        tw.position.set(tx, 83, 0);
        tw.castShadow = !isSoftwareGPU;
        const fin = new THREE.Mesh(new THREE.BoxGeometry(16, 8, 2.2), getLandmarkFacadeMat('goldglass', 1, 1));
        fin.position.set(tx, 156, 0);
        mhGrp.add(tw, fin);
      }
      scene.add(mhGrp);
      registerLandmarkFootprint(mhX, mhZ, 38, 24, 158, 0.08, 'glass');
    }
  }

  // 4B. Mei Foo Bus Terminus (Directly underneath Kwai Chung Rd Flyover / Lai Chi Kok Bridge!)
  {
    const [bx, bz] = ll(22.3368, 114.1400);
    const termGrp = new THREE.Group();
    termGrp.position.set(bx, 0, bz);
    termGrp.rotation.y = 0.08;

    const bayRoofMat = new THREE.MeshStandardMaterial({ color: 0xd6dbe2, roughness: 0.45, metalness: 0.4 });
    const apron = new THREE.Mesh(new THREE.BoxGeometry(34, 0.16, 22), new THREE.MeshStandardMaterial({ color: 0x353942, roughness: 0.85 }));
    apron.position.y = 0.08;
    termGrp.add(apron);

    for (const rz of [-6.5, 0, 6.5]) {
      const canopy = new THREE.Mesh(new THREE.BoxGeometry(24, 0.18, 1.8), bayRoofMat);
      canopy.position.set(0, 2.85, rz);
      termGrp.add(canopy);
      for (const px of [-9, 0, 9]) {
        const post = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 2.8, 6), poleMat);
        post.position.set(px, 1.4, rz);
        termGrp.add(post);
      }
    }

    for (const [px, pz, isRed] of [[-6, -3.4, true], [6, -3.4, false], [-5, 3.4, false], [7, 3.4, true]] as const) {
      const b = new THREE.Group();
      b.position.set(px, 0.18, pz);
      const body = new THREE.Mesh(new THREE.BoxGeometry(10.4, 3.6, 2.5), isRed ? kmbRedMat : kmbGoldMat);
      body.position.y = 2.05;
      body.castShadow = !isSoftwareGPU;
      const win = new THREE.Mesh(new THREE.BoxGeometry(9.6, 1.7, 2.55), darkGlassMat);
      win.position.y = 2.6;
      b.add(body, win);
      termGrp.add(b);
    }
    scene.add(termGrp);
  }

  // 4C. KMB Headquarters, Multi-Storey KMB Lai Chi Kok Bus Depot (with Spiral Bus Ramp & Rooftop Buses!), PCCW & One West Kowloon
  {
    const [hqX, hqZ] = ll(22.3356, 114.1418);
    if (isLandmarkClear(hqX, hqZ, 34, 26, 0)) {
      const kmbHq = new THREE.Mesh(new THREE.BoxGeometry(34, 48, 26), getLandmarkFacadeMat('highrise', 3, 3));
      kmbHq.position.set(hqX, 24, hqZ);
      kmbHq.castShadow = !isSoftwareGPU;
      kmbHq.receiveShadow = true;
      scene.add(kmbHq);
      const kmbStrip = new THREE.Mesh(new THREE.BoxGeometry(34.6, 2.6, 26.6), kmbRedMat);
      kmbStrip.position.set(hqX, 46.5, hqZ);
      scene.add(kmbStrip);
      registerLandmarkFootprint(hqX, hqZ, 34, 26, 48, 0, 'highrise');
    }

    // KMB Lai Chi Kok Bus Depot: Multi-deck open concrete bus staging structure + External Spiral Ramp + Rooftop Parked Buses!
    const [dpX, dpZ] = ll(22.3352, 114.1432);
    if (isLandmarkClear(dpX, dpZ, 54, 38, 0)) {
      const dpGrp = new THREE.Group();
      dpGrp.position.set(dpX, 0, dpZ);
      // 4 stacked open-sided reinforced concrete parking slabs
      for (let fl = 0; fl < 4; fl++) {
        const slab = new THREE.Mesh(new THREE.BoxGeometry(52, 1.2, 36), concretePierMat);
        slab.position.y = 5.5 + fl * 5.6;
        slab.castShadow = !isSoftwareGPU;
        slab.receiveShadow = true;
        dpGrp.add(slab);
      }
      // Core concrete wall + perimeter structural columns
      const core = new THREE.Mesh(new THREE.BoxGeometry(44, 22, 28), new THREE.MeshStandardMaterial({ color: 0xc8ccd2, roughness: 0.82 }));
      core.position.y = 11;
      dpGrp.add(core);
      // Bold KMB Red Crown Fascia
      const depotRedBand = new THREE.Mesh(new THREE.BoxGeometry(52.8, 2.0, 36.8), kmbRedMat);
      depotRedBand.position.y = 22.8;
      dpGrp.add(depotRedBand);
      // Iconic cylindrical concrete double-decker spiral bus ramp drum at SW corner
      const rampDrum = new THREE.Mesh(new THREE.CylinderGeometry(8.5, 8.8, 22.4, 18), concretePierMat);
      rampDrum.position.set(-20.5, 11.2, 12.5);
      dpGrp.add(rampDrum);
      // Rooftop staged KMB double-decker buses (signature aerial detail from LCK photos 04 & 05!)
      for (let bi = 0; bi < 6; bi++) {
        const bus = new THREE.Mesh(new THREE.BoxGeometry(10.2, 3.6, 2.5), bi % 2 === 0 ? kmbRedMat : kmbGoldMat);
        bus.position.set(-14 + (bi % 3) * 14, 24.6, bi < 3 ? -7 : 7);
        dpGrp.add(bus);
      }
      scene.add(dpGrp);
      registerLandmarkFootprint(dpX, dpZ, 54, 38, 24, 0, 'highrise');
    }

    const [pcX, pcZ] = ll(22.3349, 114.1441);
    if (isLandmarkClear(pcX, pcZ, 30, 28, 0)) {
      const pccw = new THREE.Mesh(new THREE.BoxGeometry(30, 36, 28), getLandmarkFacadeMat('highrise', 2, 2));
      pccw.position.set(pcX, 18, pcZ);
      pccw.castShadow = !isSoftwareGPU;
      scene.add(pccw);
      registerLandmarkFootprint(pcX, pcZ, 30, 28, 36, 0, 'highrise');
    }

    // One West Kowloon (Twin 135m Glass Curtain-Wall Residential Towers)
    const [owkX, owkZ] = ll(22.3342, 114.1438);
    if (isLandmarkClear(owkX, owkZ, 34, 24, 0.1)) {
      const owk = new THREE.Group();
      owk.position.set(owkX, 0, owkZ);
      owk.rotation.y = 0.1;
      const pod = new THREE.Mesh(new THREE.BoxGeometry(34, 11, 24), getLandmarkFacadeMat('podium', 2, 1));
      pod.position.y = 5.5;
      owk.add(pod);
      for (const tx of [-8.5, 8.5]) {
        const t = new THREE.Mesh(new THREE.BoxGeometry(13.5, 124, 15), getLandmarkFacadeMat('glass', 2, 6));
        t.position.set(tx, 73, 0);
        owk.add(t);
      }
      scene.add(owk);
      registerLandmarkFootprint(owkX, owkZ, 34, 24, 135, 0.1, 'glass');
    }

    const [mgX, mgZ] = ll(22.3375, 114.1419);
    if (isLandmarkClear(mgX, mgZ, 30, 22, 0.35)) {
      const mfGovt = new THREE.Mesh(new THREE.BoxGeometry(30, 26, 22), getLandmarkFacadeMat('peninsula', 2, 2));
      mfGovt.position.set(mgX, 13, mgZ);
      mfGovt.rotation.y = 0.35;
      mfGovt.castShadow = !isSoftwareGPU;
      scene.add(mfGovt);
      registerLandmarkFootprint(mgX, mgZ, 30, 22, 26, 0.35, 'peninsula');
    }

    const [rcX, rcZ] = ll(22.3377, 114.1436);
    if (isLandmarkClear(rcX, rcZ, 38, 26, 0)) {
      const rcBldg = new THREE.Mesh(new THREE.BoxGeometry(38, 22, 26), getLandmarkFacadeMat('highrise', 2, 2));
      rcBldg.position.set(rcX, 11, rcZ);
      scene.add(rcBldg);
      registerLandmarkFootprint(rcX, rcZ, 38, 26, 22, 0, 'highrise');
    }
  }

  // 4D. Lai Chi Kok & Cheung Sha Wan Commercial, Industrial & Waterfront High-Rise Estates
  {
    const lckTowers: [number, number, number, number, number, number, FacadeStyleName][] = [
      [22.3383, 114.1476, 44, 30, 54, 0.14, 'industrial'], // Hong Kong Industrial Centre
      [22.3367, 114.1486, 32, 26, 48, 0.14, 'industrial'], // Cheung Kong Factory Building
      [22.3367, 114.1456, 26, 26, 96, 0.08, 'glass'],      // Grandion Plaza
      [22.3372, 114.1505, 28, 26, 108, 0.22, 'goldglass'], // Billion Plaza 2
      // Hoi Lai Estate (Concord/Harmony 120m Public Housing Towers along Sham Mong Rd)
      [22.3335, 114.1462, 24, 24, 120, 0.12, 'highrise'],
      [22.3330, 114.1469, 24, 24, 122, 0.12, 'highrise'],
      // Aqua Marine / Liberté Towers (146m Private High-Rises)
      [22.3333, 114.1473, 24, 24, 146, 0.10, 'glass'],
      [22.3333, 114.1480, 24, 24, 148, 0.10, 'glass'],
      [22.3333, 114.1487, 24, 24, 144, 0.10, 'glass'],
      // Un Chau Estate & Cheung Sha Wan Estate
      [22.3368, 114.1558, 26, 26, 88, 0.68, 'highrise'],
      [22.3376, 114.1566, 26, 26, 92, 0.68, 'highrise'],
      [22.3360, 114.1571, 26, 26, 86, 0.68, 'highrise'],
      [22.3337, 114.1565, 28, 24, 94, 0.68, 'highrise'],
      [22.3333, 114.1571, 28, 24, 90, 0.68, 'highrise'],
      [22.3376, 114.1546, 26, 22, 18, 0.68, 'podium'],
      [22.3315, 114.1604, 34, 26, 62, 0.68, 'glass'],
    ];

    for (const [lat, lon, w, d, h, yaw, style] of lckTowers) {
      const [x, z] = ll(lat, lon);
      if (!isLandmarkClear(x, z, w, d, yaw)) continue;
      const g = new THREE.Group();
      g.position.set(x, 0, z);
      g.rotation.y = yaw;
      if (style === 'highrise' && h > 80) {
        // Articulated Hong Kong Harmony/Cruciform Public Housing Profile
        const pod = new THREE.Mesh(new THREE.BoxGeometry(w, 7, d), getLandmarkFacadeMat('podium', 2, 1));
        pod.position.y = 3.5;
        const a1 = new THREE.Mesh(new THREE.BoxGeometry(w, h - 7, d * 0.52), getLandmarkFacadeMat(style, 2, Math.round(h / 20)));
        a1.position.y = 7 + (h - 7) * 0.5;
        const a2 = new THREE.Mesh(new THREE.BoxGeometry(w * 0.52, h - 7, d), getLandmarkFacadeMat(style, 2, Math.round(h / 20)));
        a2.position.y = 7 + (h - 7) * 0.5;
        g.add(pod, a1, a2);
      } else {
        const podH = Math.min(8, h * 0.25);
        const pod = new THREE.Mesh(new THREE.BoxGeometry(w + 0.6, podH, d + 0.6), getLandmarkFacadeMat('podium', 2, 1));
        pod.position.y = podH * 0.5;
        const main = new THREE.Mesh(new THREE.BoxGeometry(w, h - podH, d), getLandmarkFacadeMat(style, 2, Math.max(2, Math.round(h / 20))));
        main.position.y = podH + (h - podH) * 0.5;
        main.castShadow = !isSoftwareGPU;
        main.receiveShadow = true;
        const crown = new THREE.Mesh(new THREE.BoxGeometry(w * 0.72, 3.2, d * 0.72), graniteTrimMat);
        crown.position.y = h + 1.6;
        g.add(pod, main, crown);
      }
      scene.add(g);
      registerLandmarkFootprint(x, z, w, d, h, yaw, style);
    }
  }

  // 4E. Kwai Chung Container Terminal Gantry Cranes & Container Stacks along Tsing Kwai Highway (Highway Photos 02-05!)
  {
    const craneRedMat = new THREE.MeshStandardMaterial({ color: 0xc42828, roughness: 0.45, metalness: 0.52 });
    const containerColors = [0x1e40af, 0xb91c1c, 0x15803d, 0xd97706, 0x334155];
    const containerMats = containerColors.map((c) => new THREE.MeshStandardMaterial({ color: c, roughness: 0.68, metalness: 0.25 }));

    const craneSpots: [number, number][] = [
      [22.3360, 114.1268],
      [22.3382, 114.1258],
      [22.3408, 114.1248],
    ];
    for (let ci = 0; ci < craneSpots.length; ci++) {
      const [cx, cz] = ll(craneSpots[ci][0], craneSpots[ci][1]);
      const g = new THREE.Group();
      g.position.set(cx, 0, cz);
      g.rotation.y = 0.4;
      for (const lx of [-6, 6]) {
        for (const lz of [-5, 5]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(1.1, 36, 1.1), craneRedMat);
          leg.position.set(lx, 18, lz);
          g.add(leg);
        }
      }
      const boom = new THREE.Mesh(new THREE.BoxGeometry(46, 2.2, 4.5), craneRedMat);
      boom.position.set(-6, 36, 0);
      const portal = new THREE.Mesh(new THREE.BoxGeometry(14, 2.5, 11), craneRedMat);
      portal.position.set(0, 26, 0);
      g.add(boom, portal);
      scene.add(g);

      // Colorful stacked shipping containers flanking the terminal apron
      for (let si = 0; si < 5; si++) {
        const stack = new THREE.Mesh(new THREE.BoxGeometry(12, 5.4 + (si % 3) * 2.6, 4.8), containerMats[(ci + si) % containerMats.length]);
        stack.position.set(cx + 24 + (si % 2) * 14, stack.geometry.parameters.height * 0.5, cz - 14 + si * 7);
        scene.add(stack);
      }
    }
  }
}
