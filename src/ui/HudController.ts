import * as THREE from 'three';
import {
  CAR_SPECS,
  DISTRICT_LABELS,
  filterArrowForHeading,
  getNearestRoad,
  KOWLOON_LAND_POLY,
  KOWLOON_LANDMARKS,
  KOWLOON_SPOTS,
  MTR_LINES,
  MTR_STATIONS,
  PARK_ZONES,
  phaseForHeading,
  REAL_ROADS,
} from '../data/kowloonMap';
import type {
  AICarAgent,
  BuildingFootprint,
  CameraMode,
  CarType,
  DistrictSpot,
  InputState,
  LightPreset,
  SimState,
  TrafficLightController,
} from '../types';

export interface HudActions {
  onSelectCar: (type: CarType) => void;
  onSelectPaint: (idx: number) => void;
  onSetCamera: (mode: CameraMode) => void;
  onSetLight: (preset: LightPreset) => void;
  onTeleportSpot: (spot: DistrictSpot) => void;
  onTeleportWorldPoint: (wx: number, wz: number) => void;
  onToggleAudio: () => boolean;
  onHorn: () => void;
  onResetCar: () => void;
  onLoadGLB: (file: File) => Promise<void>;
  onFlipGLB: () => void;
}

const MAP_CELL = 256;
function mapCellKey(cx: number, cz: number): number {
  return ((cx + 32768) << 16) | ((cz + 32768) & 0xffff);
}

// World bounding box for the Full-Screen Kowloon Peninsula Map
const FULLMAP_BOUNDS = {
  minX: -4850,
  maxX: 2050,
  minZ: -5550,
  maxZ: 1020,
};

export class HudController {
  public readonly cockpitCanvas: HTMLCanvasElement;
  public readonly cockpitCtx: CanvasRenderingContext2D;
  public readonly cockpitTexture: THREE.CanvasTexture;

  private minimapCanvas: HTMLCanvasElement;
  private minimapCtx: CanvasRenderingContext2D;
  private fullMapOverlay: HTMLElement;
  private fullMapCanvas: HTMLCanvasElement;
  private fullMapCtx: CanvasRenderingContext2D;
  private fullMapBaseCanvas: HTMLCanvasElement | null = null;
  private minimapBaseCanvas: HTMLCanvasElement | null = null;
  private minimapBaseScale = 0.34;
  private minimapBaseOx = 0;
  private minimapBaseOz = 0;
  private fullMapOpen = false;
  private fullMapTransform = { scale: 0.14, ox: 0, oz: 0 };

  private tachCanvas: HTMLCanvasElement;
  private tachCtx: CanvasRenderingContext2D;

  private speedLimitBadge = document.getElementById('speedLimitBadge')!;
  private streetBadge = document.getElementById('streetNameBadge')!;
  private districtTag = document.getElementById('districtTag')!;
  private hudLampR = document.getElementById('hudLampR')!;
  private hudLampA = document.getElementById('hudLampA')!;
  private hudLampG = document.getElementById('hudLampG')!;
  private hudLampFilter = document.getElementById('hudLampFilter')!;
  private signalText = document.getElementById('signalText')!;
  private violationCounter = document.getElementById('violationCounter')!;
  private cameraFlash = document.getElementById('cameraFlash')!;
  private toastBanner = document.getElementById('toastBanner')!;
  private dropOverlay = document.getElementById('dropOverlay')!;
  private controlsHint = document.getElementById('controlsHint')!;
  private btnFlipGLB = document.getElementById('btnFlipGLB') as HTMLButtonElement;
  private btnAudio = document.getElementById('btnAudio') as HTMLButtonElement;
  private btnFullMap = document.getElementById('btnFullMap') as HTMLButtonElement;
  private glbFileInput = document.getElementById('glbFileInput') as HTMLInputElement;

  private toastTimer = 0;
  private buildingGrid: Map<number, BuildingFootprint[]> | null = null;
  private indexedBuildingCount = 0;
  private minimapTimer = 1;
  private tachTimer = 1;
  private cockpitTimer = 1;
  private domTimer = 1;
  private lastStreetText = '';
  private lastStreetCls = '';
  private lastDistrictText = '';
  private lastSpeedText = '';
  private lastSpeedCls = '';
  private lastFinesText = '';
  private lastSignalText = '';
  private lastLampKey = '';
  private cachedRoadZh = '';
  private cachedRoadEn = '';
  private cachedSpeedLimit = 50;
  private cachedSignalPhase = 'green';

  constructor(
    private state: SimState,
    private input: InputState,
    private actions: HudActions,
  ) {
    this.cockpitCanvas = document.createElement('canvas');
    this.cockpitCanvas.width = 1024;
    this.cockpitCanvas.height = 256;
    this.cockpitCtx = this.cockpitCanvas.getContext('2d')!;
    this.cockpitTexture = new THREE.CanvasTexture(this.cockpitCanvas);
    this.cockpitTexture.colorSpace = THREE.SRGBColorSpace;
    this.cockpitTexture.anisotropy = 4;

    this.minimapCanvas = document.getElementById('minimapCanvas') as HTMLCanvasElement;
    this.minimapCtx = this.minimapCanvas.getContext('2d')!;

    this.fullMapOverlay = document.getElementById('fullMapOverlay')!;
    this.fullMapCanvas = document.getElementById('fullMapCanvas') as HTMLCanvasElement;
    this.fullMapCtx = this.fullMapCanvas.getContext('2d')!;

    this.tachCanvas = document.getElementById('tachCanvas') as HTMLCanvasElement;
    this.tachCtx = this.tachCanvas.getContext('2d')!;

    this.bindUI();
    this.syncPaintSwatches();
  }

  public showToast(msg: string, duration = 3.2): void {
    this.toastBanner.textContent = msg;
    this.toastBanner.classList.add('show');
    this.toastTimer = duration;
  }

  public showFlipButton(visible: boolean): void {
    this.btnFlipGLB.style.display = visible ? 'inline-flex' : 'none';
  }

  public toggleFullMap(force?: boolean): void {
    this.fullMapOpen = force !== undefined ? force : !this.fullMapOpen;
    this.fullMapOverlay.classList.toggle('show', this.fullMapOpen);
    this.btnFullMap?.classList.toggle('active', this.fullMapOpen);
    if (this.fullMapOpen) {
      this.toastBanner.classList.remove('show');
      this.toastTimer = 0;
    }
  }

  public syncButtons(): void {
    const toggleActive = (id: string, on: boolean) => {
      document.getElementById(id)?.classList.toggle('active', on);
    };
    toggleActive('btnGTR', this.state.carType === 'gtr');
    toggleActive('btnX3', this.state.carType === 'x3');
    toggleActive('btnCamOut', this.state.camMode === 'outside');
    toggleActive('btnCamIn', this.state.camMode === 'interior');
    toggleActive('btnLightDay', this.state.lightPreset === 'day');
    toggleActive('btnLightSunset', this.state.lightPreset === 'sunset');
    toggleActive('btnLightNight', this.state.lightPreset === 'night');
    this.syncPaintSwatches();
  }

  private syncPaintSwatches(): void {
    const paints = CAR_SPECS[this.state.carType].paints;
    paints.forEach((p, idx) => {
      const el = document.getElementById(`paint${idx}`);
      if (!el) return;
      el.style.background = p.css;
      el.title = p.name;
      el.classList.toggle('active', idx === this.state.paintIdx);
    });
  }

  private bindUI(): void {
    const bindBtn = (id: string, fn: () => void) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener('click', () => {
        el.blur(); // Critical: prevent Space (handbrake) from re-triggering buttons!
        fn();
      });
    };

    bindBtn('btnGTR', () => {
      this.actions.onSelectCar('gtr');
      this.syncButtons();
    });
    bindBtn('btnX3', () => {
      this.actions.onSelectCar('x3');
      this.syncButtons();
    });
    bindBtn('btnLoadGLB', () => this.glbFileInput.click());
    bindBtn('btnFlipGLB', () => this.actions.onFlipGLB());

    for (let i = 0; i < 3; i++) {
      bindBtn(`paint${i}`, () => {
        this.actions.onSelectPaint(i);
        this.syncPaintSwatches();
      });
    }

    bindBtn('btnCamOut', () => {
      this.actions.onSetCamera('outside');
      this.syncButtons();
    });
    bindBtn('btnCamIn', () => {
      this.actions.onSetCamera('interior');
      this.syncButtons();
    });

    bindBtn('btnLightDay', () => {
      this.actions.onSetLight('day');
      this.syncButtons();
    });
    bindBtn('btnLightSunset', () => {
      this.actions.onSetLight('sunset');
      this.syncButtons();
    });
    bindBtn('btnLightNight', () => {
      this.actions.onSetLight('night');
      this.syncButtons();
    });

    const spots: [string, DistrictSpot][] = [
      ['btnSpotHighway', 'highway'],
      ['btnSpotMeiFoo', 'meifoo'],
      ['btnSpotLCK', 'lck'],
      ['btnSpotCSW', 'csw'],
      ['btnSpotSSP', 'ssp'],
      ['btnSpotPrinceEdward', 'princeedward'],
      ['btnSpotMongKok', 'mongkok'],
      ['btnSpotYauMaTei', 'yaumatei'],
      ['btnSpotNathan', 'nathan'],
      ['btnSpotHarbour', 'harbour'],
      ['btnSpotCanton', 'canton'],
      ['btnSpotWestKowloon', 'westkowloon'],
    ];
    for (const [id, spot] of spots) {
      bindBtn(id, () => {
        for (const [otherId] of spots) {
          document.getElementById(otherId)?.classList.toggle('active', otherId === id);
        }
        this.actions.onTeleportSpot(spot);
        this.showToast(`Teleported to ${KOWLOON_SPOTS[spot].label}`);
      });
    }

    bindBtn('btnFullMap', () => this.toggleFullMap());
    bindBtn('btnCloseFullMap', () => this.toggleFullMap(false));
    document.getElementById('minimapWrap')?.addEventListener('click', () => {
      this.toggleFullMap(true);
    });
    this.fullMapOverlay.addEventListener('click', (e) => {
      if (e.target === this.fullMapOverlay) this.toggleFullMap(false);
    });

    // Click anywhere on full-screen Hong Kong map to teleport onto the nearest Kowloon road!
    this.fullMapCanvas.addEventListener('click', (e) => {
      const rect = this.fullMapCanvas.getBoundingClientRect();
      const cx = ((e.clientX - rect.left) / rect.width) * this.fullMapCanvas.width;
      const cy = ((e.clientY - rect.top) / rect.height) * this.fullMapCanvas.height;
      const { scale, ox, oz } = this.fullMapTransform;
      const wx = (cx - ox) / scale;
      const wz = (cy - oz) / scale;
      this.actions.onTeleportWorldPoint(wx, wz);
      this.toggleFullMap(false);
    });

    bindBtn('btnAudio', () => {
      const on = this.actions.onToggleAudio();
      this.btnAudio.textContent = on ? 'Sound: On' : 'Sound: Off';
      this.btnAudio.classList.toggle('active', on);
    });

    bindBtn('btnHelp', () => {
      this.controlsHint.classList.toggle('hidden');
    });

    // File input & Drag-and-Drop .GLB CAD car import
    this.glbFileInput.addEventListener('change', async () => {
      const file = this.glbFileInput.files?.[0];
      if (!file) return;
      await this.actions.onLoadGLB(file);
      this.glbFileInput.value = '';
    });

    window.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.dropOverlay.classList.add('show');
    });
    window.addEventListener('dragleave', (e) => {
      if (e.relatedTarget === null) this.dropOverlay.classList.remove('show');
    });
    window.addEventListener('drop', async (e) => {
      e.preventDefault();
      this.dropOverlay.classList.remove('show');
      const file = e.dataTransfer?.files?.[0];
      if (file && /\.(glb|gltf)$/i.test(file.name)) {
        await this.actions.onLoadGLB(file);
      } else if (file) {
        this.showToast('Please drop a .GLB or .GLTF 3D car model');
      }
    });

    // Keyboard input with zero stuck-key bugs
    window.addEventListener('keydown', (e) => {
      if (e.code === 'Space' || e.code.startsWith('Arrow')) {
        e.preventDefault();
        (document.activeElement as HTMLElement | null)?.blur?.();
      }
      this.input.keys[e.code] = true;

      if (e.repeat) return;
      switch (e.code) {
        case 'KeyN':
          this.toggleFullMap();
          break;
        case 'Escape':
          if (this.fullMapOpen) this.toggleFullMap(false);
          break;
        case 'KeyC':
          this.actions.onSetCamera(this.state.camMode === 'outside' ? 'interior' : 'outside');
          this.syncButtons();
          break;
        case 'Digit1':
          this.actions.onSelectCar('gtr');
          this.syncButtons();
          break;
        case 'Digit2':
          this.actions.onSelectCar('x3');
          this.syncButtons();
          break;
        case 'KeyT': {
          const order: LightPreset[] = ['day', 'sunset', 'night'];
          const next = order[(order.indexOf(this.state.lightPreset) + 1) % order.length];
          this.actions.onSetLight(next);
          this.syncButtons();
          break;
        }
        case 'KeyL':
          this.state.headlights = !this.state.headlights;
          this.showToast(`Headlights: ${this.state.headlights ? 'ON' : 'AUTO'}`);
          break;
        case 'KeyZ':
          this.state.signalLeft = !this.state.signalLeft;
          if (this.state.signalLeft) this.state.signalRight = false;
          break;
        case 'KeyX':
          this.state.signalRight = !this.state.signalRight;
          if (this.state.signalRight) this.state.signalLeft = false;
          break;
        case 'KeyH':
          this.actions.onHorn();
          break;
        case 'KeyM':
          this.state.autoGear = !this.state.autoGear;
          this.showToast(`Transmission: ${this.state.autoGear ? 'Automatic (AT)' : 'Manual (Q/E Shift)'}`);
          break;
        case 'KeyE':
          if (!this.state.autoGear) {
            const maxG = CAR_SPECS[this.state.carType].gears.length;
            this.state.gear = this.state.gear === -1 ? 1 : Math.min(maxG, this.state.gear + 1);
          }
          break;
        case 'KeyQ':
          if (!this.state.autoGear) {
            this.state.gear = this.state.gear <= 1 ? -1 : this.state.gear - 1;
          }
          break;
        case 'KeyR':
          this.actions.onResetCar();
          this.showToast('Car reset onto nearest Kowloon road');
          break;
        case 'KeyB':
          this.state.lookBack = true;
          break;
      }
    });

    window.addEventListener('keyup', (e) => {
      this.input.keys[e.code] = false;
      if (e.code === 'KeyB') this.state.lookBack = false;
    });

    const clearKeys = () => {
      for (const k of Object.keys(this.input.keys)) this.input.keys[k] = false;
      this.input.touch.left = false;
      this.input.touch.right = false;
      this.input.touch.gas = false;
      this.input.touch.brake = false;
      this.state.lookBack = false;
      this.state.isDragging = false;
    };
    window.addEventListener('blur', clearKeys);
    document.addEventListener('visibilitychange', clearKeys);

    // Mouse-drag orbit camera in Outside view
    let lastX = 0;
    let lastY = 0;
    const appEl = document.getElementById('app')!;
    appEl.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      this.state.isDragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
    });
    window.addEventListener('pointermove', (e) => {
      if (!this.state.isDragging) return;
      const dx = e.clientX - lastX;
      const dy = e.clientY - lastY;
      lastX = e.clientX;
      lastY = e.clientY;
      this.state.orbitYaw -= dx * 0.0055;
      this.state.orbitPitch = Math.max(-0.22, Math.min(0.65, this.state.orbitPitch + dy * 0.004));
    });
    window.addEventListener('pointerup', () => {
      this.state.isDragging = false;
    });

    // Mobile touch pads
    const bindTouch = (id: string, key: keyof InputState['touch']) => {
      const el = document.getElementById(id);
      if (!el) return;
      const on = (e: Event) => {
        e.preventDefault();
        this.input.touch[key] = true;
      };
      const off = (e: Event) => {
        e.preventDefault();
        this.input.touch[key] = false;
      };
      el.addEventListener('pointerdown', on);
      el.addEventListener('pointerup', off);
      el.addEventListener('pointerleave', off);
      el.addEventListener('pointercancel', off);
    };
    bindTouch('touchLeft', 'left');
    bindTouch('touchRight', 'right');
    bindTouch('touchGas', 'gas');
    bindTouch('touchBrake', 'brake');
  }

  private ensureBuildingIndex(buildings: BuildingFootprint[]): void {
    if (this.buildingGrid && this.indexedBuildingCount === buildings.length) return;
    this.buildingGrid = new Map();
    this.indexedBuildingCount = buildings.length;
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      const k = mapCellKey(Math.floor(b.x / MAP_CELL), Math.floor(b.z / MAP_CELL));
      let arr = this.buildingGrid.get(k);
      if (!arr) {
        arr = [];
        this.buildingGrid.set(k, arr);
      }
      arr.push(b);
    }
  }

  public update(
    dt: number,
    buildings: BuildingFootprint[],
    trafficLights: TrafficLightController[],
    aiAgents: AICarAgent[],
  ): void {
    this.ensureBuildingIndex(buildings);

    // Toast decay & Red-Light Camera Flash overlay
    if (this.toastTimer > 0) {
      this.toastTimer -= dt;
      if (this.toastTimer <= 0) this.toastBanner.classList.remove('show');
    }
    if (this.state.flashAlpha > 0) {
      this.state.flashAlpha = Math.max(0, this.state.flashAlpha - dt * 2.6);
      this.cameraFlash.style.opacity = String(this.state.flashAlpha * 0.85);
    }

    // Nearest Road (elevation-aware), HK Speed Limit Zone & Traffic Signal Status HUD (~12 Hz, DOM-cached!)
    this.domTimer += dt;
    if (this.domTimer >= 0.085) {
      this.domTimer = 0;
      const road = getNearestRoad(this.state.x, this.state.z, this.state.y);
      this.cachedRoadZh = road.nameZh;
      this.cachedRoadEn = road.nameEn;
      this.cachedSpeedLimit = road.speedLimit;

      const isExpressway = road.kind === 'highway' || road.kind === 'flyover' || Boolean(road.routeNumber);
      const streetTxt = road.routeNumber
        ? `[${road.routeNumber}] ${road.nameZh} ${road.nameEn}`
        : `${road.nameZh} ${road.nameEn}`;
      const streetCls = `hk-sign-badge${isExpressway ? ' expressway' : ''}`;
      if (streetTxt !== this.lastStreetText) {
        this.streetBadge.textContent = streetTxt;
        this.lastStreetText = streetTxt;
      }
      if (streetCls !== this.lastStreetCls) {
        this.streetBadge.className = streetCls;
        this.lastStreetCls = streetCls;
      }
      if (road.district !== this.lastDistrictText) {
        this.districtTag.textContent = road.district;
        this.lastDistrictText = road.district;
      }

      const spTxt = String(road.speedLimit);
      const spCls = `hk-speed-badge${this.state.overspeeding ? ' overspeed' : ''}`;
      if (spTxt !== this.lastSpeedText) {
        this.speedLimitBadge.textContent = spTxt;
        this.lastSpeedText = spTxt;
      }
      if (spCls !== this.lastSpeedCls) {
        this.speedLimitBadge.className = spCls;
        this.lastSpeedCls = spCls;
      }
      const fineTxt = `HK$${this.state.finesHKD}`;
      if (fineTxt !== this.lastFinesText) {
        this.violationCounter.textContent = fineTxt;
        this.lastFinesText = fineTxt;
      }

      // Find closest ground signal ahead along vehicle heading (skipped when cruising elevated flyovers)
      const fx = -Math.sin(this.state.yaw);
      const fz = -Math.cos(this.state.yaw);
      let bestTL: TrafficLightController | null = null;
      let bestDist = 140;

      if (!this.state.onFlyover) {
        for (let i = 0; i < trafficLights.length; i++) {
          const tl = trafficLights[i];
          const dx = tl.x - this.state.x;
          const dz = tl.z - this.state.z;
          const fwd = dx * fx + dz * fz;
          const dist = Math.hypot(dx, dz);
          if (fwd > -6 && dist < bestDist) {
            bestDist = dist;
            bestTL = tl;
          }
        }
      }

      const phase = bestTL ? phaseForHeading(bestTL, fx, fz) : 'green';
      this.cachedSignalPhase = phase;
      const filter = bestTL ? filterArrowForHeading(bestTL, fx, fz) : 'off';
      const rOn = phase === 'red' || phase === 'red_amber';
      const aOn = phase === 'amber' || phase === 'red_amber';
      const gOn = phase === 'green';
      const lampKey = `${rOn ? 1 : 0}${aOn ? 1 : 0}${gOn ? 1 : 0}${filter !== 'off' ? 1 : 0}`;
      if (lampKey !== this.lastLampKey) {
        this.hudLampR.className = `lamp-dot${rOn ? ' red' : ''}`;
        this.hudLampA.className = `lamp-dot${aOn ? ' amber' : ''}`;
        this.hudLampG.className = `lamp-dot${gOn ? ' green' : ''}`;
        this.hudLampFilter.className = `lamp-arrow${filter !== 'off' ? ' on-filter' : ''}`;
        this.lastLampKey = lampKey;
      }

      const sigTxt = this.state.onFlyover
        ? `Flyover · ${road.speedLimit} km/h`
        : bestTL
          ? `${Math.round(bestDist)}m · ${
              phase === 'red'
                ? 'STOP'
                : phase === 'red_amber'
                  ? 'RED+AMBER'
                  : phase === 'amber'
                    ? 'CAUTION'
                    : filter !== 'off'
                      ? 'GREEN + FILTER'
                      : 'CLEAR'
            }`
          : `${road.speedLimit} km/h · Kowloon LHT`;
      if (sigTxt !== this.lastSignalText) {
        this.signalText.textContent = sigTxt;
        this.lastSignalText = sigTxt;
      }
    }

    // Throttle 2D canvas redraws cleanly (minimap now uses cached 2048x2048 static base blit = ~0.15ms!)
    this.minimapTimer += dt;
    if (this.minimapTimer >= 0.045) {
      this.minimapTimer = 0;
      this.drawAppleDarkMinimap(buildings, trafficLights, aiAgents);
      if (this.fullMapOpen) {
        this.drawFullMapOverlay(buildings, trafficLights, aiAgents);
      }
    }

    this.tachTimer += dt;
    if (this.tachTimer >= 0.032) {
      this.tachTimer = 0;
      this.drawAnalogTachometer();
    }

    if (this.state.camMode === 'interior') {
      this.cockpitTimer += dt;
      if (this.cockpitTimer >= 0.050) {
        this.cockpitTimer = 0;
        this.drawCockpitDisplay(
          this.cachedRoadZh,
          this.cachedRoadEn,
          this.cachedSignalPhase,
          this.cachedSpeedLimit,
        );
      }
    }
  }

  /**
   * Pre-renders the static Kowloon Peninsula Apple-Maps dark base (harbour, land, parks,
   * all 4,748 purple buildings, all 179 roads, flyovers & MTR lines) ONCE into an offscreen
   * 2048x2048 canvas so every minimap update is a single hardware-accelerated drawImage() blit!
   */
  private ensureMinimapBase(buildings: BuildingFootprint[]): void {
    if (this.minimapBaseCanvas) return;
    const S = 2048;
    const base = document.createElement('canvas');
    base.width = S;
    base.height = S;
    const ctx = base.getContext('2d')!;

    const spanX = FULLMAP_BOUNDS.maxX - FULLMAP_BOUNDS.minX;
    const spanZ = FULLMAP_BOUNDS.maxZ - FULLMAP_BOUNDS.minZ;
    const scale = Math.min(S / spanX, S / spanZ);
    const ox = (S - spanX * scale) * 0.5 - FULLMAP_BOUNDS.minX * scale;
    const oz = (S - spanZ * scale) * 0.5 - FULLMAP_BOUNDS.minZ * scale;
    this.minimapBaseScale = scale;
    this.minimapBaseOx = ox;
    this.minimapBaseOz = oz;

    // 1. Victoria Harbour Deep Navy Water
    ctx.fillStyle = '#0d1d34';
    ctx.fillRect(0, 0, S, S);

    ctx.save();
    ctx.translate(ox, oz);
    ctx.scale(scale, scale);

    // 2. Kowloon Peninsula Land Mass
    ctx.beginPath();
    for (let i = 0; i < KOWLOON_LAND_POLY.length; i++) {
      const [x, z] = KOWLOON_LAND_POLY[i];
      if (i === 0) ctx.moveTo(x, z);
      else ctx.lineTo(x, z);
    }
    ctx.closePath();
    ctx.fillStyle = '#1b2638';
    ctx.fill();
    ctx.strokeStyle = '#2d405e';
    ctx.lineWidth = 5;
    ctx.stroke();

    // 3. Parks & Hills
    ctx.fillStyle = '#144c3f';
    ctx.strokeStyle = '#1d6554';
    ctx.lineWidth = 2.5;
    for (let i = 0; i < PARK_ZONES.length; i++) {
      const poly = PARK_ZONES[i].poly;
      ctx.beginPath();
      for (let k = 0; k < poly.length; k++) {
        if (k === 0) ctx.moveTo(poly[k][0], poly[k][1]);
        else ctx.lineTo(poly[k][0], poly[k][1]);
      }
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    // 4. All 4,748 Purple Kowloon Building Footprints (baked ONCE!)
    ctx.fillStyle = '#363458';
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      ctx.save();
      ctx.translate(b.x, b.z);
      ctx.rotate(-b.yaw);
      ctx.fillRect(-b.w * 0.5, -b.d * 0.5, b.w, b.d);
      ctx.restore();
    }

    // 5. All Real Hong Kong Roads (ground first, elevated flyovers on top)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    const drawStaticRoad = (r: (typeof REAL_ROADS)[number]) => {
      ctx.beginPath();
      for (let k = 0; k < r.pts.length; k++) {
        if (k === 0) ctx.moveTo(r.pts[k][0], r.pts[k][1]);
        else ctx.lineTo(r.pts[k][0], r.pts[k][1]);
      }
      if (r.kind === 'flyover') {
        ctx.strokeStyle = '#182233';
        ctx.lineWidth = r.width + 6;
        ctx.stroke();
        ctx.strokeStyle = '#6c84a8';
        ctx.lineWidth = r.width;
        ctx.stroke();
      } else if (r.kind === 'highway') {
        ctx.strokeStyle = '#253347';
        ctx.lineWidth = r.width + 4;
        ctx.stroke();
        ctx.strokeStyle = '#566987';
        ctx.lineWidth = r.width;
        ctx.stroke();
      } else if (r.major) {
        ctx.strokeStyle = '#253244';
        ctx.lineWidth = r.width + 3;
        ctx.stroke();
        ctx.strokeStyle = '#44556e';
        ctx.lineWidth = r.width;
        ctx.stroke();
      } else {
        ctx.strokeStyle = '#313f53';
        ctx.lineWidth = r.width;
        ctx.stroke();
      }
    };
    for (let i = 0; i < REAL_ROADS.length; i++) {
      if (!REAL_ROADS[i].elevated) drawStaticRoad(REAL_ROADS[i]);
    }
    for (let i = 0; i < REAL_ROADS.length; i++) {
      if (REAL_ROADS[i].elevated) drawStaticRoad(REAL_ROADS[i]);
    }

    // 6. Authentic MTR Transit Lines
    ctx.lineWidth = 6.5;
    for (let i = 0; i < MTR_LINES.length; i++) {
      const line = MTR_LINES[i];
      ctx.strokeStyle = line.color;
      ctx.beginPath();
      for (let k = 0; k < line.pts.length; k++) {
        if (k === 0) ctx.moveTo(line.pts[k][0], line.pts[k][1]);
        else ctx.lineTo(line.pts[k][0], line.pts[k][1]);
      }
      ctx.stroke();
    }

    ctx.restore();
    this.minimapBaseCanvas = base;
  }

  /**
   * Draws an authentic Apple Maps Dark-Mode heading-up Hong Kong Kowloon minimap
   * via a single cached static-base blit + lightweight live signals, AI traffic & labels.
   */
  private drawAppleDarkMinimap(
    buildings: BuildingFootprint[],
    trafficLights: TrafficLightController[],
    aiAgents: AICarAgent[],
  ): void {
    this.ensureMinimapBase(buildings);
    const ctx = this.minimapCtx;
    const W = this.minimapCanvas.width;
    const H = this.minimapCanvas.height;
    const scale = 0.44; // pixels per meter (~600m tactical view)
    const px = this.state.x;
    const pz = this.state.z;
    const yaw = this.state.yaw;

    // 1. Victoria Harbour Deep Navy Water backdrop
    ctx.fillStyle = '#0d1d34';
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(W * 0.5, H * 0.56);
    // Heading-up rotation: car's forward vector always points straight UP on the minimap!
    ctx.rotate(yaw);
    ctx.scale(scale, scale);
    ctx.translate(-px, -pz);

    // 2-6. Single fast blit of pre-baked Kowloon city map (land, parks, 4,748 buildings, 179 roads & MTR!)
    const invBase = 1 / this.minimapBaseScale;
    const baseW = this.minimapBaseCanvas!.width * invBase;
    const baseH = this.minimapBaseCanvas!.height * invBase;
    ctx.drawImage(
      this.minimapBaseCanvas!,
      -this.minimapBaseOx * invBase,
      -this.minimapBaseOz * invBase,
      baseW,
      baseH,
    );

    // 7. Traffic Signals (colored by player's current heading phase)
    const fx = -Math.sin(yaw);
    const fz = -Math.cos(yaw);
    for (let i = 0; i < trafficLights.length; i++) {
      const tl = trafficLights[i];
      if (Math.abs(tl.x - px) > 460 || Math.abs(tl.z - pz) > 460) continue;
      const ph = phaseForHeading(tl, fx, fz);
      ctx.fillStyle = ph === 'red' ? '#ef4444' : ph === 'green' ? '#22c55e' : '#f59e0b';
      ctx.beginPath();
      ctx.arc(tl.x, tl.z, 6.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // 8. AI Taxis, KMB Buses & Green/Red Minibuses
    for (let i = 0; i < aiAgents.length; i++) {
      const a = aiAgents[i];
      if (Math.abs(a.x - px) > 460 || Math.abs(a.z - pz) > 460) continue;
      ctx.fillStyle =
        a.type === 'bus'
          ? '#f59e0b'
          : a.type === 'minibus_green'
            ? '#22c55e'
            : a.type === 'minibus_red'
              ? '#fb7185'
              : a.type === 'taxi'
                ? '#f43f5e'
                : '#94a3b8';
      ctx.beginPath();
      ctx.arc(a.x, a.z, a.type === 'bus' ? 6.8 : 4.8, 0, Math.PI * 2);
      ctx.fill();
    }

    // 9. Upright MTR Stations & District Labels
    for (let i = 0; i < MTR_STATIONS.length; i++) {
      const st = MTR_STATIONS[i];
      if (Math.abs(st.x - px) > 430 || Math.abs(st.z - pz) > 430) continue;
      ctx.save();
      ctx.translate(st.x, st.z);
      ctx.rotate(-yaw);
      ctx.scale(1 / scale, 1 / scale);
      ctx.fillStyle = '#c81e2b';
      ctx.fillRect(-5, -5, 10, 10);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(-3, -1, 6, 2);
      ctx.font = '700 9px "Inter", sans-serif';
      ctx.textAlign = 'left';
      ctx.fillStyle = '#f1f5f9';
      ctx.fillText(st.name, 7, 3);
      ctx.restore();
    }

    for (let i = 0; i < DISTRICT_LABELS.length; i++) {
      const dl = DISTRICT_LABELS[i];
      if (Math.abs(dl.x - px) > 520 || Math.abs(dl.z - pz) > 520) continue;
      ctx.save();
      ctx.translate(dl.x, dl.z);
      ctx.rotate(-yaw);
      ctx.scale(1 / scale, 1 / scale);
      ctx.font = '800 9px "Inter", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(186, 206, 232, 0.72)';
      ctx.fillText(dl.name, 0, 0);
      ctx.restore();
    }

    ctx.restore();

    // 10. Player Navigation Chevron (always centered pointing UP)
    ctx.save();
    ctx.translate(W * 0.5, H * 0.56);
    ctx.fillStyle = '#38bdf8';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();

    // 11. Live Rotating Apple Maps Compass Badge (top-right corner)
    ctx.save();
    ctx.translate(W - 22, 22);
    ctx.fillStyle = 'rgba(13, 24, 42, 0.85)';
    ctx.strokeStyle = 'rgba(164, 190, 224, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(0, 0, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.rotate(yaw);
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.moveTo(0, -10);
    ctx.lineTo(3.5, -2);
    ctx.lineTo(-3.5, -2);
    ctx.closePath();
    ctx.fill();
    ctx.rotate(-yaw);
    ctx.fillStyle = '#f1f5f9';
    ctx.font = '800 8px "Inter", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('N', 0, 3);
    ctx.restore();
  }

  /**
   * Pre-renders the static 5.7km x 5.8km Apple Maps Dark-Mode Hong Kong Kowloon Peninsula base map ONCE.
   */
  private ensureFullMapBase(buildings: BuildingFootprint[]): void {
    if (this.fullMapBaseCanvas) return;
    const W = this.fullMapCanvas.width;
    const H = this.fullMapCanvas.height;
    const base = document.createElement('canvas');
    base.width = W;
    base.height = H;
    const ctx = base.getContext('2d')!;

    const spanX = FULLMAP_BOUNDS.maxX - FULLMAP_BOUNDS.minX;
    const spanZ = FULLMAP_BOUNDS.maxZ - FULLMAP_BOUNDS.minZ;
    const pad = 28;
    const scale = Math.min((W - pad * 2) / spanX, (H - pad * 2) / spanZ);
    const ox = (W - spanX * scale) * 0.5 - FULLMAP_BOUNDS.minX * scale;
    const oz = (H - spanZ * scale) * 0.5 - FULLMAP_BOUNDS.minZ * scale;
    this.fullMapTransform = { scale, ox, oz };

    // Water background
    ctx.fillStyle = '#0c1a30';
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(ox, oz);
    ctx.scale(scale, scale);

    // Kowloon Land Polygon
    ctx.beginPath();
    for (let i = 0; i < KOWLOON_LAND_POLY.length; i++) {
      const [x, z] = KOWLOON_LAND_POLY[i];
      if (i === 0) ctx.moveTo(x, z);
      else ctx.lineTo(x, z);
    }
    ctx.closePath();
    ctx.fillStyle = '#1b2638';
    ctx.fill();
    ctx.strokeStyle = '#334866';
    ctx.lineWidth = 10;
    ctx.stroke();

    // Parks & hills
    ctx.fillStyle = '#144c3f';
    for (const z of PARK_ZONES) {
      ctx.beginPath();
      z.poly.forEach(([x, y], idx) => (idx === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
      ctx.closePath();
      ctx.fill();
    }

    // All 5,000 purple Kowloon building blocks
    ctx.fillStyle = '#37345a';
    for (let i = 0; i < buildings.length; i++) {
      const b = buildings[i];
      ctx.save();
      ctx.translate(b.x, b.z);
      ctx.rotate(-b.yaw);
      ctx.fillRect(-b.w * 0.5, -b.d * 0.5, b.w, b.d);
      ctx.restore();
    }

    // All roads (minor -> major -> highways)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const r of REAL_ROADS) {
      ctx.beginPath();
      r.pts.forEach(([x, z], idx) => (idx === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
      ctx.strokeStyle = r.kind === 'highway' ? '#60789a' : r.major ? '#485b75' : '#2f3d52';
      ctx.lineWidth = r.major ? Math.max(r.width * 1.15, 22) : Math.max(r.width, 11);
      ctx.stroke();
    }

    // MTR Lines
    ctx.lineWidth = 20;
    for (const line of MTR_LINES) {
      ctx.strokeStyle = line.color;
      ctx.beginPath();
      line.pts.forEach(([x, z], idx) => (idx === 0 ? ctx.moveTo(x, z) : ctx.lineTo(x, z)));
      ctx.stroke();
    }

    ctx.restore();

    // Crisp screen-space labels for MTR stations, Landmarks, and Districts
    const toScreen = (wx: number, wz: number): [number, number] => [wx * scale + ox, wz * scale + oz];

    // Landmarks
    ctx.font = '600 10px "Inter", sans-serif';
    ctx.textAlign = 'left';
    for (const lm of KOWLOON_LANDMARKS) {
      const [sx, sy] = toScreen(lm.x, lm.z);
      ctx.fillStyle = '#f59e0b';
      ctx.beginPath();
      ctx.arc(sx, sy, 3.2, 0, Math.PI * 2);
      ctx.fill();
    }

    // District Headers
    ctx.font = '800 11px "Inter", sans-serif';
    ctx.textAlign = 'center';
    for (const dl of DISTRICT_LABELS) {
      const [sx, sy] = toScreen(dl.x, dl.z);
      ctx.fillStyle = 'rgba(203, 219, 240, 0.72)';
      ctx.fillText(dl.name, sx, sy);
    }

    // MTR Station Badges
    ctx.font = '700 10px "Inter", sans-serif';
    ctx.textAlign = 'left';
    for (const st of MTR_STATIONS) {
      const [sx, sy] = toScreen(st.x, st.z);
      ctx.fillStyle = '#c81e2b';
      ctx.fillRect(sx - 4.5, sy - 4.5, 9, 9);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(sx - 2.5, sy - 1, 5, 2);
      ctx.fillStyle = '#f8fafc';
      ctx.fillText(st.name, sx + 7, sy + 3.5);
    }

    // North Compass indicator
    ctx.fillStyle = 'rgba(13, 24, 42, 0.85)';
    ctx.strokeStyle = 'rgba(164, 190, 224, 0.4)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(W - 34, 34, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#ef4444';
    ctx.beginPath();
    ctx.moveTo(W - 34, 20);
    ctx.lineTo(W - 30, 30);
    ctx.lineTo(W - 38, 30);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#f8fafc';
    ctx.font = '800 10px "Inter", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('N', W - 34, 42);

    this.fullMapBaseCanvas = base;
  }

  private drawFullMapOverlay(
    buildings: BuildingFootprint[],
    trafficLights: TrafficLightController[],
    aiAgents: AICarAgent[],
  ): void {
    this.ensureFullMapBase(buildings);
    const ctx = this.fullMapCtx;
    const W = this.fullMapCanvas.width;
    const H = this.fullMapCanvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(this.fullMapBaseCanvas!, 0, 0);

    const { scale, ox, oz } = this.fullMapTransform;
    const toScreen = (wx: number, wz: number): [number, number] => [wx * scale + ox, wz * scale + oz];

    // Live traffic lights
    for (let i = 0; i < trafficLights.length; i++) {
      const tl = trafficLights[i];
      const [sx, sy] = toScreen(tl.x, tl.z);
      ctx.fillStyle = tl.aState === 'red' ? '#ef4444' : tl.aState === 'green' ? '#22c55e' : '#f59e0b';
      ctx.beginPath();
      ctx.arc(sx, sy, 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Live AI traffic dots
    for (let i = 0; i < aiAgents.length; i++) {
      const a = aiAgents[i];
      const [sx, sy] = toScreen(a.x, a.z);
      ctx.fillStyle = a.type === 'bus' ? '#fbbf24' : '#f43f5e';
      ctx.beginPath();
      ctx.arc(sx, sy, a.type === 'bus' ? 3.2 : 2.3, 0, Math.PI * 2);
      ctx.fill();
    }

    // Pulsing Player Location Marker
    const [px, py] = toScreen(this.state.x, this.state.z);
    const pulse = 10 + Math.sin(this.state.simTime * 5) * 4;
    ctx.save();
    ctx.translate(px, py);
    ctx.fillStyle = 'rgba(56, 189, 248, 0.25)';
    ctx.beginPath();
    ctx.arc(0, 0, pulse, 0, Math.PI * 2);
    ctx.fill();

    ctx.rotate(-this.state.yaw);
    ctx.fillStyle = '#38bdf8';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(0, -11);
    ctx.lineTo(7, 8);
    ctx.lineTo(0, 4);
    ctx.lineTo(-7, 8);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  /**
   * Draws the Motorsport Circular Analog Tachometer Dial with Digital Speed & Gear.
   */
  private drawAnalogTachometer(): void {
    const ctx = this.tachCtx;
    const W = this.tachCanvas.width;
    const H = this.tachCanvas.height;
    const cx = W * 0.5;
    const cy = H * 0.5;
    const r = W * 0.44;
    const spec = CAR_SPECS[this.state.carType];
    const kmh = Math.round(Math.hypot(this.state.vx, this.state.vz) * 3.6);

    ctx.clearRect(0, 0, W, H);

    // Metallic dark outer bezel
    const bg = ctx.createRadialGradient(cx, cy, r * 0.15, cx, cy, r + 8);
    bg.addColorStop(0, 'rgba(18, 22, 30, 0.94)');
    bg.addColorStop(0.86, 'rgba(10, 12, 17, 0.96)');
    bg.addColorStop(1, 'rgba(210, 220, 235, 0.35)');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.arc(cx, cy, r + 6, 0, Math.PI * 2);
    ctx.fill();

    // Sweeping RPM arc & redline sector
    const startA = Math.PI * 0.75;
    const sweep = Math.PI * 1.5;
    const maxK = 8;
    const redStart = startA + (spec.redline / 8000) * sweep;

    ctx.strokeStyle = 'rgba(255,255,255,0.16)';
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 10, startA, startA + sweep);
    ctx.stroke();

    ctx.strokeStyle = '#ff2a3c';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(cx, cy, r - 10, redStart, startA + sweep);
    ctx.stroke();

    // Tick marks & numerals 0..8
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (let i = 0; i <= maxK; i++) {
      const a = startA + (i / maxK) * sweep;
      const isRed = i * 1000 >= spec.redline;
      ctx.strokeStyle = isRed ? '#ff3c4c' : '#e6ecf5';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (r - 17), cy + Math.sin(a) * (r - 17));
      ctx.lineTo(cx + Math.cos(a) * (r - 4), cy + Math.sin(a) * (r - 4));
      ctx.stroke();

      ctx.fillStyle = isRed ? '#ff4d5c' : '#e6ecf5';
      ctx.font = '700 14px "Inter", sans-serif';
      ctx.fillText(String(i), cx + Math.cos(a) * (r - 30), cy + Math.sin(a) * (r - 30));
    }

    // Glowing Red Tachometer Needle
    const rpmFrac = Math.max(0, Math.min(1, this.state.rpm / 8000));
    const needleA = startA + rpmFrac * sweep;
    ctx.save();
    ctx.strokeStyle = '#ff2a3c';
    ctx.shadowColor = '#ff2a3c';
    ctx.shadowBlur = 10;
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(needleA) * 14, cy - Math.sin(needleA) * 14);
    ctx.lineTo(cx + Math.cos(needleA) * (r - 18), cy + Math.sin(needleA) * (r - 18));
    ctx.stroke();
    ctx.restore();

    // Center hub cap
    ctx.fillStyle = '#1b2029';
    ctx.beginPath();
    ctx.arc(cx, cy, 24, 0, Math.PI * 2);
    ctx.fill();

    // Digital Speed & Gear readout
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 32px "Inter", sans-serif';
    ctx.fillText(String(kmh), cx, cy + 44);
    ctx.fillStyle = 'rgba(200,212,230,0.68)';
    ctx.font = '700 10px "Inter", sans-serif';
    ctx.fillText('KM/H', cx, cy + 63);

    const gearTxt = this.state.gear === -1 ? 'R' : `${this.state.autoGear ? 'D' : 'M'}${this.state.gear}`;
    ctx.fillStyle = this.state.gear === -1 ? '#ff4b5c' : '#38bdf8';
    ctx.font = '800 17px "Inter", sans-serif';
    ctx.fillText(gearTxt, cx, cy - 1);

    // Boost bar & ABS pill
    ctx.fillStyle = 'rgba(255,255,255,0.6)';
    ctx.font = '700 10px "Inter", sans-serif';
    ctx.fillText(`${this.state.boostBar.toFixed(1)} BAR`, cx, cy + 79);

    if (this.state.absActive) {
      ctx.fillStyle = '#facc15';
      ctx.font = '900 11px "Inter", sans-serif';
      ctx.fillText('ABS', cx, cy - 38);
    }
  }

  /**
   * Renders the Live 1024x256 Interior Cockpit Screen (modeled on the 2022 Nissan GT-R T-Spec cockpit):
   * - Left Half: Hooded Center GT-R Multi-Function Telemetry & Nav Display
   * - Right Half: RHD Driver Blue-Lit Ringed Analog Speedometer & Tachometer + Red Needles + Live Gear
   */
  private drawCockpitDisplay(roadZh: string, roadEn: string, signalPhase: string, speedLimit: number): void {
    const ctx = this.cockpitCtx;
    const W = 1024;
    const H = 256;
    const kmh = Math.round(Math.hypot(this.state.vx, this.state.vz) * 3.6);
    const isGTR = this.state.carType === 'gtr';

    ctx.fillStyle = '#070a0f';
    ctx.fillRect(0, 0, W, H);

    // --- LEFT HALF (Center Multi-Function GT-R Telemetry + Nav Display: x = 14..458) ---
    ctx.save();
    ctx.fillStyle = '#0c1118';
    ctx.fillRect(16, 16, 440, 224);
    ctx.strokeStyle = '#3b4656';
    ctx.lineWidth = 4;
    ctx.strokeRect(16, 16, 440, 224);

    // Top Header Bar with GT-R / BMW M40i Badge + Active Road Name
    ctx.fillStyle = '#161f2c';
    ctx.fillRect(20, 20, 432, 46);
    ctx.fillStyle = isGTR ? '#d91f26' : '#1d6ce0';
    ctx.fillRect(26, 26, 72, 34);
    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.font = '900 20px "Inter", sans-serif';
    ctx.fillText(isGTR ? 'GT-R' : 'M40i', 62, 50);

    ctx.textAlign = 'left';
    ctx.fillStyle = '#f1f5f9';
    ctx.font = '800 19px "PingFang HK", sans-serif';
    ctx.fillText(`${roadZh} · ${roadEn}`, 110, 50, 332);

    // Left Telemetry Pod: Turbo Boost Bar + Oil/Water Temp + Speed Limit Circle
    const boostFrac = Math.max(0, Math.min(1, this.state.boostBar / 1.5));
    ctx.fillStyle = '#141c28';
    ctx.fillRect(28, 76, 186, 152);
    ctx.fillStyle = '#94a3b8';
    ctx.font = '700 13px "Inter", sans-serif';
    ctx.fillText('TURBO BOOST', 38, 98);
    ctx.fillStyle = '#38bdf8';
    ctx.font = '900 24px "Inter", sans-serif';
    ctx.fillText(`${this.state.boostBar.toFixed(2)} BAR`, 38, 126);

    ctx.fillStyle = '#1e293b';
    ctx.fillRect(38, 138, 164, 14);
    ctx.fillStyle = boostFrac > 0.78 ? '#ef4444' : '#38bdf8';
    ctx.fillRect(38, 138, 164 * boostFrac, 14);

    // Oil & Coolant Temps
    ctx.fillStyle = '#cbd5e1';
    ctx.font = '700 13px "Inter", sans-serif';
    ctx.fillText('OIL  94°C', 38, 182);
    ctx.fillText('H2O  88°C', 124, 182);
    ctx.fillStyle = '#22c55e';
    ctx.fillText('AWD TORQUE  35/65', 38, 212);

    // Right Nav Preview Panel + HK Speed Limit Sign + Traffic Signal Dot
    ctx.fillStyle = '#111a27';
    ctx.fillRect(226, 76, 218, 152);
    ctx.fillStyle = '#24354a';
    ctx.beginPath();
    ctx.moveTo(278, 224);
    ctx.lineTo(324, 88);
    ctx.lineTo(346, 88);
    ctx.lineTo(392, 224);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(335, 224);
    ctx.lineTo(335, 96);
    ctx.stroke();

    // Live HK Circular Speed Limit Sign
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(262, 114, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#d91f26';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = '#111318';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '900 20px "Inter", sans-serif';
    ctx.fillText(String(speedLimit), 262, 116);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';

    // Ahead Signal Status Indicator
    ctx.fillStyle = signalPhase === 'red' ? '#ef4444' : signalPhase === 'green' ? '#22c55e' : '#f59e0b';
    ctx.beginPath();
    ctx.arc(414, 112, 14, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // --- RIGHT HALF (RHD Driver Blue-Lit Multi-Dial Instrument Binnacle: x = 490..1006) ---
    const drawClusterDial = (
      cx: number,
      cy: number,
      rad: number,
      frac: number,
      title: string,
      maxTicks: number,
      redStartFrac: number,
    ) => {
      // Deep black face + signature GT-R metallic blue outer ring
      ctx.fillStyle = '#090d14';
      ctx.beginPath();
      ctx.arc(cx, cy, rad + 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 4;
      ctx.stroke();

      const startA = Math.PI * 0.75;
      const sweep = Math.PI * 1.5;

      // Subtle dark dial arc + redline band
      ctx.strokeStyle = 'rgba(148, 163, 184, 0.25)';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.arc(cx, cy, rad - 8, startA, startA + sweep);
      ctx.stroke();

      if (redStartFrac < 1) {
        ctx.strokeStyle = '#ef4444';
        ctx.lineWidth = 8;
        ctx.beginPath();
        ctx.arc(cx, cy, rad - 8, startA + sweep * redStartFrac, startA + sweep);
        ctx.stroke();
      }

      // Crisp radial tick marks
      for (let t = 0; t <= maxTicks; t++) {
        const tf = t / maxTicks;
        const a = startA + tf * sweep;
        ctx.strokeStyle = tf >= redStartFrac ? '#ff4444' : '#e2e8f0';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(a) * (rad - 18), cy + Math.sin(a) * (rad - 18));
        ctx.lineTo(cx + Math.cos(a) * (rad - 4), cy + Math.sin(a) * (rad - 4));
        ctx.stroke();
      }

      // Glowing Crimson GT-R Needle
      const needleA = startA + Math.max(0, Math.min(1, frac)) * sweep;
      ctx.strokeStyle = '#ff2636';
      ctx.lineWidth = 4.5;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(cx - Math.cos(needleA) * 14, cy - Math.sin(needleA) * 14);
      ctx.lineTo(cx + Math.cos(needleA) * (rad - 14), cy + Math.sin(needleA) * (rad - 14));
      ctx.stroke();

      // Center cap
      ctx.fillStyle = '#1e293b';
      ctx.beginPath();
      ctx.arc(cx, cy, 12, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#93c5fd';
      ctx.textAlign = 'center';
      ctx.font = '800 14px "Inter", sans-serif';
      ctx.fillText(title, cx, cy + 48);
    };

    drawClusterDial(606, 134, 80, kmh / 280, 'KM/H', 10, 1.0);
    drawClusterDial(894, 134, 80, this.state.rpm / 8000, 'RPM x1000', 8, 0.86);

    // Center Driver Digital Gear & Speed LCD between the two dials
    ctx.fillStyle = '#0e1624';
    ctx.fillRect(700, 62, 100, 142);
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2;
    ctx.strokeRect(700, 62, 100, 142);

    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 44px "Inter", sans-serif';
    ctx.fillText(String(kmh), 750, 124);

    const gearStr = this.state.gear === -1 ? 'R' : `${this.state.autoGear ? 'D' : 'M'}${this.state.gear}`;
    ctx.fillStyle = this.state.gear === -1 ? '#ff4b5c' : '#f59e0b';
    ctx.font = '900 34px "Inter", sans-serif';
    ctx.fillText(gearStr, 750, 180);

    const blink = Math.floor(this.state.simTime * 2.4) % 2 === 0;
    if (this.state.signalLeft && blink) {
      ctx.fillStyle = '#22c55e';
      ctx.font = '900 32px sans-serif';
      ctx.fillText('◀', 716, 46);
    }
    if (this.state.signalRight && blink) {
      ctx.fillStyle = '#22c55e';
      ctx.font = '900 32px sans-serif';
      ctx.fillText('▶', 784, 46);
    }

    this.cockpitTexture.needsUpdate = true;
  }
}
