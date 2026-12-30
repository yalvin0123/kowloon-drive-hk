import type { VehicleTelemetry } from '../physics/RaycastVehicle';
import type { RoadQueryResult, RoadSegmentData } from '../physics/SpatialRoadTracker';
import type { CameraViewMode, VehicleManifestEntry } from '../graphics/HeroVehicleLoader';
import type { LightPreset } from '../types';
import { DEFAULT_VEHICLE_SPEC, VEHICLE_SPECS, type VehicleSpec } from '../data/vehicleSpecs';

export interface FleetEntry {
  id: string;
  name: string;
  labelZh: string;
  category: string;
  drivetrain: string;
  powerHp?: number;
  ready: boolean;
  milestone: number;
  glbUrl?: string;
}

export interface MinimapData {
  tileSize: number;
  tiles: Record<string, [number, [number, number][]][]>;
  coastlines: [number, number][][];
  mtrStations: { name: string; nameZh: string; x: number; z: number }[];
  speedCameras: { id: string; x: number; z: number; speedLimit: number }[];
}

export interface SpawnSpot {
  id: string;
  label: string;
  labelZh: string;
  lat: number;
  lon: number;
  y?: number;
  yawDeg?: number;
  m1?: boolean;
}

const ORIGIN_LAT = 22.315;
const ORIGIN_LON = 114.165;
const METERS_PER_LON = 102983.5;
const METERS_PER_LAT = 110735.0;

function llToWorld(lat: number, lon: number): [number, number] {
  return [(lon - ORIGIN_LON) * METERS_PER_LON, -(lat - ORIGIN_LAT) * METERS_PER_LAT];
}

// Audited all 14 spots against rebuilt road_network.json (21,151 segments, L0 subsea bores to -16.00m)
export const SPAWN_SPOTS: SpawnSpot[] = [
  { id: 'mei_foo',        label: 'Mei Foo (R5)',           labelZh: '美孚 (Exits 9/9A)', lat: 22.338159, lon: 114.134421, y: 10.91, yawDeg: -107.3, m1: true },
  { id: 'mei_foo_bus',    label: 'Mei Foo Bus Terminus',   labelZh: '美孚巴士總站 · 美荔道', lat: 22.33716,  lon: 114.14068,  y: 4.8,   yawDeg: 10.0,   m1: true },
  { id: 'mei_foo_truss',  label: 'Mei Foo Truss Bridge',   labelZh: '美孚天橋 · 長沙灣道',   lat: 22.33722,  lon: 114.14098,  y: 4.7,   yawDeg: -72.0 },
  { id: 'west_kowloon',   label: 'West Kowloon (R3)',      labelZh: '西九龍 (ICC/R3)',   lat: 22.316164, lon: 114.16058,  y: 12.49, yawDeg: -158.5, m1: true },
  { id: 'whc',            label: 'WHC Tunnel (R3)',        labelZh: '西隧入口',          lat: 22.303452, lon: 114.158675, y: 5.99,  yawDeg: 146.6,  m1: true },
  { id: 'lai_chi_kok',    label: 'Lai Chi Kok Rd',         labelZh: '荔枝角',     lat: 22.33654,  lon: 114.14124,  y: 4.63 },
  { id: 'cheung_sha_wan', label: 'Cheung Sha Wan',         labelZh: '長沙灣',     lat: 22.33651,  lon: 114.15495,  y: 4.5,   yawDeg: -129.9 },
  { id: 'sham_shui_po',   label: 'Sham Shui Po',           labelZh: '深水埗',     lat: 22.33124,  lon: 114.16175,  y: 4.5,   yawDeg: -129.8 },
  { id: 'prince_edward',  label: 'Prince Edward',          labelZh: '太子',       lat: 22.3248,   lon: 114.1684,   y: 4.5 },
  { id: 'mong_kok',       label: 'Mong Kok',               labelZh: '旺角',       lat: 22.3189,   lon: 114.16955,  y: 4.5 },
  { id: 'yau_ma_tei',     label: 'Yau Ma Tei',             labelZh: '油麻地',     lat: 22.31355,  lon: 114.17060,  y: 4.5,   yawDeg: -169.4 },
  { id: 'tst',            label: 'Tsim Sha Tsui',          labelZh: '尖沙咀',     lat: 22.29539,  lon: 114.17238,  y: 4.5,   yawDeg: -176.0 },
  { id: 'sai_ying_pun',   label: 'Sai Ying Pun (WHC)',     labelZh: '西營盤',     lat: 22.289427, lon: 114.143337, y: 4.5,   yawDeg: -106.0 },
  { id: 'sheung_wan',     label: 'Sheung Wan (Connaught)', labelZh: '上環信德',   lat: 22.28746,  lon: 114.15199,  y: 4.5,   yawDeg: -108.6 },
  { id: 'tsing_ma',       label: 'Tsing Ma Bridge (R8)',   labelZh: '青馬大橋',   lat: 22.351775, lon: 114.076727, y: 62.00, yawDeg: 106.4 },
  { id: 'ting_kau',       label: 'Ting Kau Bridge (R3)',   labelZh: '汀九橋',     lat: 22.362970, lon: 114.080254, y: 54.00, yawDeg: 26.5 },
];

export interface HudCallbacks {
  onTeleportSpot: (spot: SpawnSpot) => void;
  onTeleportWorld: (x: number, z: number) => void;
  onSelectVehicle?: (vehicleId: string) => void;
  onSetLight: (preset: LightPreset) => void;
  onSetWeather?: (weather: 'clear' | 'overcast' | 'rain') => void;
  onSetCamera: (mode: CameraViewMode) => void;
  onSetTraffic: (density: number) => void;
  onSetQuality: (q: 'low' | 'med' | 'high') => void;
  onToggleABS: () => boolean;
  onToggleTCS: () => boolean;
  onTogglePatrol: () => boolean;
  onToggleAudio: () => boolean;
  onToggleAutoGear: () => boolean;
  onToggleHeadlights: () => boolean;
  onTogglePostFx?: () => boolean;
  onTogglePlanarRefl?: () => boolean;
  onToggleMotionBlur?: () => boolean;
  onToggleStreetProps?: () => boolean;
  onTogglePhotoMode?: () => boolean;
  onToggleTouchControls?: () => boolean;
}

const SPEED_SIGN_SRC: Record<number, string> = {
  50: './assets/signs/TD52_Speed_Limit_50_Urban.png',
  70: './assets/signs/TD52_Speed_Limit_70_Arterial.png',
  80: './assets/signs/TD52_Speed_Limit_80_Expressway.png',
  100: './assets/signs/TD52_Speed_Limit_100_Highway.png',
};

const ROUTE_COLORS: Record<string, string> = {
  '3': '#06b6d4', // cyan
  '4': '#f59e0b', // amber
  '5': '#10b981', // emerald
  '7': '#8b5cf6', // violet
  '8': '#14b8a6', // teal
};

export class DrivingHud {
  private speedEl = document.getElementById('hudSpeed')!;
  private gearEl = document.getElementById('hudGear')!;
  private rpmBarEl = document.getElementById('hudRpmBar')!;
  private boostBarEl = document.getElementById('hudBoostBar');
  private boostValEl = document.getElementById('hudBoostVal');
  private shiftLeds = Array.from(document.querySelectorAll<HTMLElement>('#hudShiftLeds i'));
  private routeShieldEl = document.getElementById('hudRouteShield');
  private roadEnEl = document.getElementById('hudRoadEn')!;
  private roadZhEl = document.getElementById('hudRoadZh')!;
  private districtEl = document.getElementById('hudDistrict')!;
  private layerEl = document.getElementById('hudLayer')!;
  private miniDistrictEl = document.getElementById('minimapDistrictTag');
  private td52Img = document.getElementById('hudTd52') as HTMLImageElement;
  private camAlertEl = document.getElementById('hudCamAlert')!;
  private wrongWayEl = document.getElementById('hudWrongWay')!;
  private indAbs = document.getElementById('indAbs')!;
  private indTcs = document.getElementById('indTcs')!;
  private indLights = document.getElementById('indLights')!;
  private indPatrol = document.getElementById('indPatrol')!;
  private indMode = document.getElementById('indMode')!;
  private indSigL = document.getElementById('indSigL')!;
  private indSigR = document.getElementById('indSigR')!;
  private telEl = document.getElementById('hudTelemetry')!;
  private perfPillEl = document.getElementById('hudPerfPill');
  private perfFpsValEl = document.getElementById('hudFpsVal');
  private perfDcValEl = document.getElementById('hudDcVal');
  private perfFpsDotEl = document.getElementById('perfFpsDot');
  private perfDcDotEl = document.getElementById('perfDcDot');
  private fineEl = document.getElementById('hudFines')!;
  private flashEl = document.getElementById('cameraFlash')!;
  private minimap = document.getElementById('minimapCanvas') as HTMLCanvasElement;
  private mctx = this.minimap.getContext('2d')!;
  private fullOverlay = document.getElementById('fullMapOverlay')!;
  private fullCanvas = document.getElementById('fullMapCanvas') as HTMLCanvasElement;
  private fctx = this.fullCanvas.getContext('2d')!;
  private fullOpen = false;
  private fleetEntries: FleetEntry[] = [];
  private activeVehicleId = DEFAULT_VEHICLE_SPEC.id;

  private lastSpeedLimit = -1;
  private lastRoadKey = '';
  private domAccum = 1;
  private mapAccum = 1;
  private finesHKD = 0;
  private flashAlpha = 0;
  private fullBounds = { minX: -12000, maxX: 3500, minZ: -6400, maxZ: 4200 };
  private miniCssW = 260;
  private miniCssH = 220;
  private miniDpr = 1;
  private lastPlayerX = 0;
  private lastPlayerZ = 0;
  private lastPlayerYaw = 0;
  private routeSegments: RoadSegmentData[] = [];
  private preloadedSigns: HTMLImageElement[] = [];

  constructor(private minimapData: MinimapData, roadSegments: RoadSegmentData[], private cb: HudCallbacks) {
    this.routeSegments = roadSegments.filter((s) => Boolean(s.route && ROUTE_COLORS[s.route]));
    // Preload all 4 TD52 PNGs so rapid teleports never log net::ERR_ABORTED
    for (const src of Object.values(SPEED_SIGN_SRC)) {
      const img = new Image();
      img.src = src;
      this.preloadedSigns.push(img);
    }
    this.setupMinimapHiDpi();
    this.buildSpotButtons();
    this.renderFleetList(this.specsToFleet(VEHICLE_SPECS));
    void this.loadFleetManifest();
    this.bindControls();
  }

  private specsToFleet(specs: VehicleSpec[]): FleetEntry[] {
    return specs.map((s) => ({
      id: s.id,
      name: s.shortName,
      labelZh: s.labelZh,
      category: s.category,
      drivetrain: s.drivetrain,
      powerHp: s.powerHp,
      ready: s.ready,
      milestone: s.milestone,
      glbUrl: s.glbUrl,
    }));
  }

  private async loadFleetManifest(): Promise<void> {
    try {
      const res = await fetch('./assets/vehicles/vehicles_manifest.json');
      if (!res.ok) return;
      const raw = await res.json();
      const rawList: unknown[] = Array.isArray(raw)
        ? raw
        : Array.isArray(raw?.vehicles)
          ? raw.vehicles
          : [];
      if (rawList.length === 0) return;

      const parsed: FleetEntry[] = rawList.map((item, idx) => {
        const rec = (item ?? {}) as Record<string, unknown>;
        const id = String(rec.id ?? VEHICLE_SPECS[idx]?.id ?? `vehicle_${idx}`);
        const spec = VEHICLE_SPECS.find((s) => s.id === id);
        const ready = Boolean(rec.ready ?? spec?.ready ?? false);
        const milestone = Number(rec.milestone ?? spec?.milestone ?? (ready ? 1 : 2));
        const powerRaw = rec.powerHp ?? rec.hp ?? spec?.powerHp;
        return {
          id,
          name: String(rec.name ?? rec.label ?? spec?.shortName ?? id),
          labelZh: String(rec.labelZh ?? rec.nameZh ?? spec?.labelZh ?? ''),
          category: String(rec.category ?? spec?.category ?? 'Vehicle'),
          drivetrain: String(rec.drivetrain ?? spec?.drivetrain ?? ''),
          powerHp: typeof powerRaw === 'number' ? powerRaw : spec?.powerHp,
          ready,
          milestone,
          glbUrl: typeof rec.glbUrl === 'string' ? rec.glbUrl : spec?.glbUrl,
        };
      });

      this.renderFleetList(parsed);
    } catch {
      // Fallback already populated from VEHICLE_SPECS
    }
  }

  public setActiveVehicle(id: string): void {
    if (this.activeVehicleId === id) return;
    this.activeVehicleId = id;
    this.renderFleetList(this.fleetEntries);
  }

  public getFleetEntries(): FleetEntry[] {
    return this.fleetEntries;
  }

  public setManifestEntries(rawList: VehicleManifestEntry[]): void {
    if (!rawList.length) return;
    const parsed: FleetEntry[] = rawList.map((rec, idx) => {
      const id = String(rec.id ?? VEHICLE_SPECS[idx]?.id ?? `vehicle_${idx}`);
      const spec = VEHICLE_SPECS.find((s) => s.id === id);
      const ready = Boolean(rec.ready ?? spec?.ready ?? false);
      const milestone = Number(rec.milestone ?? spec?.milestone ?? (ready ? 1 : 2));
      return {
        id,
        name: String(rec.name ?? rec.shortName ?? spec?.shortName ?? id),
        labelZh: String(rec.labelZh ?? spec?.labelZh ?? ''),
        category: String(rec.category ?? spec?.category ?? 'Vehicle'),
        drivetrain: String(spec?.drivetrain ?? ''),
        powerHp: spec?.powerHp,
        ready,
        milestone,
        glbUrl: typeof rec.glbUrl === 'string' ? rec.glbUrl : spec?.glbUrl,
      };
    });
    this.renderFleetList(parsed);
  }

  private renderFleetList(entries: FleetEntry[]): void {
    this.fleetEntries = entries;
    const listEl = document.getElementById('fleetList');
    if (!listEl) return;
    listEl.innerHTML = '';

    entries.forEach((v, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isActive = v.ready && (v.id === this.activeVehicleId || (!entries.some((e) => e.id === this.activeVehicleId && e.ready) && v.id === entries.find((e) => e.ready)?.id));
      if (isActive) this.activeVehicleId = v.id;
      btn.className = `fleet-item${isActive ? ' active' : ''}`;
      btn.dataset.vehicle = v.id;
      btn.disabled = !v.ready;
      const specLine = [v.labelZh, v.category, v.drivetrain, v.powerHp ? `${v.powerHp} hp` : '']
        .filter(Boolean)
        .join(' · ');
      const badgeText = v.ready ? (isActive ? 'ACTIVE' : `KEY ${idx + 1}`) : `M${v.milestone}`;
      const badgeCls = v.ready ? 'live' : 'm2';
      btn.innerHTML = `
        <div class="fleet-meta">
          <strong>${idx + 1}. ${v.name}</strong>
          <span>${specLine}</span>
        </div>
        <span class="fleet-badge ${badgeCls}">${badgeText}</span>
      `;
      if (v.ready) {
        btn.addEventListener('click', (e) => {
          e.stopPropagation();
          btn.blur();
          this.activeVehicleId = v.id;
          this.cb.onSelectVehicle?.(v.id);
          this.renderFleetList(this.fleetEntries);
        });
      }
      listEl.appendChild(btn);
    });
  }

  private setupMinimapHiDpi(): void {
    // B050 / B098: HiDPI crisp canvas scaling
    this.miniDpr = Math.min(window.devicePixelRatio || 1, 2);
    this.minimap.width = Math.round(this.miniCssW * this.miniDpr);
    this.minimap.height = Math.round(this.miniCssH * this.miniDpr);
    this.mctx.setTransform(this.miniDpr, 0, 0, this.miniDpr, 0, 0);
  }

  private buildSpotButtons(): void {
    const m1Row = document.getElementById('teleportM1Row');
    const grid = document.getElementById('teleportGrid');
    if (!grid) return;
    if (m1Row) m1Row.innerHTML = '';
    grid.innerHTML = '';
    for (const sp of SPAWN_SPOTS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `tp-btn${sp.m1 ? ' m1' : ''}`;
      btn.dataset.spot = sp.id;
      btn.innerHTML = `${sp.m1 ? '<span class="tp-badge">M1</span>' : ''}<strong>${sp.label}</strong><span>${sp.labelZh}</span>`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        btn.blur();
        this.cb.onTeleportSpot(sp);
        document.getElementById('teleportDrawer')?.classList.remove('open');
      });
      if (sp.m1 && m1Row) {
        m1Row.appendChild(btn);
      } else {
        grid.appendChild(btn);
      }
    }
  }

  private closeDrawers(): void {
    document.getElementById('fleetDrawer')?.classList.remove('open');
    document.getElementById('teleportDrawer')?.classList.remove('open');
    document.getElementById('settingsDrawer')?.classList.remove('open');
  }

  private bindControls(): void {
    // Mutually exclusive drawers AND close Full Map when opening any drawer!
    const flDrawer = document.getElementById('fleetDrawer');
    const tpDrawer = document.getElementById('teleportDrawer');
    const stDrawer = document.getElementById('settingsDrawer');
    document.getElementById('btnFleetToggle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLElement).blur();
      const willOpen = !flDrawer?.classList.contains('open');
      tpDrawer?.classList.remove('open');
      stDrawer?.classList.remove('open');
      if (willOpen && this.fullOpen) this.toggleFullMap(false);
      flDrawer?.classList.toggle('open', willOpen);
    });
    document.getElementById('btnTeleportToggle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLElement).blur();
      const willOpen = !tpDrawer?.classList.contains('open');
      flDrawer?.classList.remove('open');
      stDrawer?.classList.remove('open');
      if (willOpen && this.fullOpen) this.toggleFullMap(false);
      tpDrawer?.classList.toggle('open', willOpen);
    });
    document.getElementById('btnSettingsToggle')?.addEventListener('click', (e) => {
      e.stopPropagation();
      (e.currentTarget as HTMLElement).blur();
      const willOpen = !stDrawer?.classList.contains('open');
      flDrawer?.classList.remove('open');
      tpDrawer?.classList.remove('open');
      if (willOpen && this.fullOpen) this.toggleFullMap(false);
      stDrawer?.classList.toggle('open', willOpen);
    });

    document.getElementById('minimapWrap')?.addEventListener('click', () => this.toggleFullMap(true));
    document.getElementById('btnCloseFullMap')?.addEventListener('click', () => this.toggleFullMap(false));

    this.fullCanvas.addEventListener('click', (e) => {
      const rect = this.fullCanvas.getBoundingClientRect();
      const nx = (e.clientX - rect.left) / rect.width;
      const ny = (e.clientY - rect.top) / rect.height;
      const wx = this.fullBounds.minX + nx * (this.fullBounds.maxX - this.fullBounds.minX);
      const wz = this.fullBounds.minZ + ny * (this.fullBounds.maxZ - this.fullBounds.minZ);

      // B098: Check if user clicked a curated Spawn Spot pin on the full map!
      const sx = rect.width / (this.fullBounds.maxX - this.fullBounds.minX);
      const sz = rect.height / (this.fullBounds.maxZ - this.fullBounds.minZ);
      const cx = e.clientX - rect.left;
      const cy = e.clientY - rect.top;
      for (const sp of SPAWN_SPOTS) {
        const [px, pz] = llToWorld(sp.lat, sp.lon);
        const pinX = (px - this.fullBounds.minX) * sx;
        const pinY = (pz - this.fullBounds.minZ) * sz;
        if (Math.hypot(cx - pinX, cy - pinY) < 16) {
          this.cb.onTeleportSpot(sp);
          this.toggleFullMap(false);
          return;
        }
      }

      this.cb.onTeleportWorld(wx, wz);
      this.toggleFullMap(false);
    });

    const bindGroup = (selector: string, key: string, fn: (val: string) => void) => {
      document.querySelectorAll<HTMLButtonElement>(selector).forEach((btn) => {
        btn.addEventListener('click', () => {
          document.querySelectorAll(selector).forEach((b) => b.classList.remove('active'));
          btn.classList.add('active');
          btn.blur();
          fn(btn.dataset[key] ?? '');
        });
      });
    };
    bindGroup('[data-light]', 'light', (v) => this.cb.onSetLight(v as LightPreset));
    bindGroup('[data-weather]', 'weather', (v) => this.cb.onSetWeather?.(v as 'clear' | 'overcast' | 'rain'));
    bindGroup('[data-cam]', 'cam', (v) => this.cb.onSetCamera(v as CameraViewMode));
    bindGroup('[data-qual]', 'qual', (v) => this.cb.onSetQuality(v as 'low' | 'med' | 'high'));

    document.getElementById('trafficSlider')?.addEventListener('input', (e) => {
      const v = Number((e.target as HTMLInputElement).value);
      const lbl = document.getElementById('trafficVal');
      if (lbl) lbl.textContent = String(v);
      this.cb.onSetTraffic(v);
    });

    const bindToggle = (id: string, fn: () => boolean) => {
      document.getElementById(id)?.addEventListener('click', (e) => {
        const b = e.currentTarget as HTMLButtonElement;
        b.blur();
        b.classList.toggle('active', fn());
      });
    };
    bindToggle('togAbs', () => this.cb.onToggleABS());
    bindToggle('togTcs', () => this.cb.onToggleTCS());
    bindToggle('togPatrol', () => this.cb.onTogglePatrol());
    bindToggle('togAudio', () => this.cb.onToggleAudio());
    bindToggle('togAuto', () => this.cb.onToggleAutoGear());
    bindToggle('togLights', () => this.cb.onToggleHeadlights());
    bindToggle('togPostFx', () => this.cb.onTogglePostFx?.() ?? true);
    bindToggle('togPlanarRefl', () => this.cb.onTogglePlanarRefl?.() ?? true);
    bindToggle('togMotionBlur', () => this.cb.onToggleMotionBlur?.() ?? true);
    bindToggle('togStreetProps', () => this.cb.onToggleStreetProps?.() ?? true);
    bindToggle('togPhoto', () => this.cb.onTogglePhotoMode?.() ?? false);
    bindToggle('togTouch', () => this.cb.onToggleTouchControls?.() ?? false);
  }

  /** Syncs segmented buttons when triggered via keyboard shortcuts (KeyT / KeyC / KeyG). */
  public syncModeButtons(lightPreset: LightPreset, camMode: CameraViewMode, weather?: 'clear' | 'overcast' | 'rain'): void {
    document.querySelectorAll<HTMLButtonElement>('[data-light]').forEach((b) => {
      b.classList.toggle('active', b.dataset.light === lightPreset);
    });
    document.querySelectorAll<HTMLButtonElement>('[data-cam]').forEach((b) => {
      b.classList.toggle('active', b.dataset.cam === camMode);
    });
    if (weather) {
      document.querySelectorAll<HTMLButtonElement>('[data-weather]').forEach((b) => {
        b.classList.toggle('active', b.dataset.weather === weather);
      });
    }
    document.getElementById('streetCamOverlay')?.classList.toggle('show', camMode === 'street');
  }

  public toggleFullMap(force?: boolean): void {
    this.fullOpen = force !== undefined ? force : !this.fullOpen;
    if (this.fullOpen) {
      // B196/B104: Auto-close Districts & Settings drawers when opening Full Map!
      this.closeDrawers();
    }
    this.fullOverlay.classList.toggle('show', this.fullOpen);
    if (this.fullOpen) {
      this.renderFullMap();
    }
  }

  public triggerCameraFlash(fineHKD = 450): void {
    this.finesHKD += fineHKD;
    this.flashAlpha = 0.85;
  }

  private renderFullMap(): void {
    const ctx = this.fctx;
    const W = this.fullCanvas.width;
    const H = this.fullCanvas.height;
    ctx.fillStyle = '#061426';
    ctx.fillRect(0, 0, W, H);
    const sx = W / (this.fullBounds.maxX - this.fullBounds.minX);
    const sz = H / (this.fullBounds.maxZ - this.fullBounds.minZ);
    const toX = (wx: number) => (wx - this.fullBounds.minX) * sx;
    const toY = (wz: number) => (wz - this.fullBounds.minZ) * sz;

    // Landmass fill + crisp coastline contour
    for (const c of this.minimapData.coastlines) {
      if (c.length < 3) continue;
      ctx.beginPath();
      c.forEach((p, idx) => (idx === 0 ? ctx.moveTo(toX(p[0]), toY(p[1])) : ctx.lineTo(toX(p[0]), toY(p[1]))));
      ctx.closePath();
      ctx.fillStyle = 'rgba(20, 38, 62, 0.72)';
      ctx.fill();
      ctx.strokeStyle = '#2c5282';
      ctx.lineWidth = 1.5;
      ctx.stroke();
    }

    // All roads from spatial tiles (base neutral tiers)
    const colors = ['#334155', '#64748b', '#94a3b8', '#94a3b8', '#94a3b8'];
    const widths = [0.6, 1.2, 1.6, 1.8, 1.8];
    for (const list of Object.values(this.minimapData.tiles)) {
      for (const [tier, pts] of list) {
        ctx.strokeStyle = colors[tier] ?? '#475569';
        ctx.lineWidth = widths[tier] ?? 0.8;
        ctx.beginPath();
        pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(toX(p[0]), toY(p[1])) : ctx.lineTo(toX(p[0]), toY(p[1]))));
        ctx.stroke();
      }
    }

    // B099/B197: Distinct Route colors (3 cyan, 4 amber, 5 emerald, 7 violet, 8 teal)
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const seg of this.routeSegments) {
      const col = ROUTE_COLORS[seg.route];
      if (!col || seg.pts.length < 2) continue;
      ctx.strokeStyle = col;
      ctx.lineWidth = seg.layer >= 2 ? 2.8 : 2.1;
      ctx.beginPath();
      seg.pts.forEach((p, idx) => (idx === 0 ? ctx.moveTo(toX(p[0]), toY(p[2])) : ctx.lineTo(toX(p[0]), toY(p[2]))));
      ctx.stroke();
    }

    // Label bounding-box de-collision helper (B099/B197: Lai Chi Kok vs Cheung Sha Wan never overlap!)
    const placedBoxes: { x0: number; y0: number; x1: number; y1: number }[] = [];
    const overlaps = (x0: number, y0: number, x1: number, y1: number) =>
      placedBoxes.some((b) => !(x1 < b.x0 || x0 > b.x1 || y1 < b.y0 || y0 > b.y1));

    const tryPlaceLabel = (
      px: number,
      py: number,
      text: string,
      font: string,
      bg: string,
      fg: string,
      offsets: [number, number][],
    ) => {
      ctx.font = font;
      const tw = ctx.measureText(text).width;
      const bw = tw + 8;
      const bh = 15;
      for (const [ox, oy] of offsets) {
        const bx = px + ox;
        const by = py + oy - bh * 0.5;
        if (bx < 4 || by < 4 || bx + bw > W - 4 || by + bh > H - 4) continue;
        if (!overlaps(bx - 2, by - 2, bx + bw + 2, by + bh + 2)) {
          placedBoxes.push({ x0: bx, y0: by, x1: bx + bw, y1: by + bh });
          ctx.fillStyle = bg;
          ctx.fillRect(bx, by, bw, bh);
          ctx.fillStyle = fg;
          ctx.fillText(text, bx + 4, by + bh * 0.5);
          return;
        }
      }
    };

    // Clickable Spawn Spot Pins with de-collided labels
    const pinFont = 'bold 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    ctx.font = pinFont;
    ctx.textBaseline = 'middle';
    for (const sp of SPAWN_SPOTS) {
      const [wx, wz] = llToWorld(sp.lat, sp.lon);
      const px = toX(wx);
      const py = toY(wz);
      ctx.fillStyle = '#0ea5e9';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.arc(px, py, 5.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      const lbl = sp.label.replace(/\s*\(.*?\)/, '');
      ctx.font = pinFont;
      const lblW = ctx.measureText(lbl).width;
      tryPlaceLabel(
        px,
        py,
        lbl,
        pinFont,
        'rgba(7, 20, 38, 0.88)',
        '#f1f5f9',
        [
          [9, 0],
          [-9 - lblW - 8, 0],
          [9, -18],
          [9, 18],
          [-lblW * 0.5, -18],
          [-lblW * 0.5, 18],
          [0, -28],
          [0, 28],
        ],
      );
    }

    // B197: MTR Stations + de-collided station name labels
    for (const st of this.minimapData.mtrStations) {
      const sxp = toX(st.x);
      const syp = toY(st.z);
      ctx.fillStyle = '#ef4444';
      ctx.beginPath();
      ctx.arc(sxp, syp, 3.0, 0, Math.PI * 2);
      ctx.fill();
      tryPlaceLabel(
        sxp,
        syp,
        st.name,
        '600 9.5px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
        'rgba(60, 12, 18, 0.72)',
        '#fecaca',
        [
          [6, 0],
          [-6 - st.name.length * 5.6 - 8, 0],
          [6, -13],
          [6, 13],
        ],
      );
    }

    // B098: Live Player Chevron on Full Map
    const ppx = toX(this.lastPlayerX);
    const ppy = toY(this.lastPlayerZ);
    ctx.save();
    ctx.translate(ppx, ppy);
    ctx.rotate(-this.lastPlayerYaw);
    ctx.fillStyle = '#38bdf8';
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.moveTo(0, -13);
    ctx.lineTo(9, 10);
    ctx.lineTo(0, 5);
    ctx.lineTo(-9, 10);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  private renderMinimap(px: number, pz: number, yaw: number, speedKmh: number): void {
    const ctx = this.mctx;
    const W = this.miniCssW;
    const H = this.miniCssH;
    ctx.save();
    // Deep Victoria Harbour water backdrop
    ctx.fillStyle = '#071c30';
    ctx.fillRect(0, 0, W, H);

    // Dynamic zoom: tighter in urban 50 km/h, wider lookahead at 100 km/h
    const scale = Math.max(0.16, Math.min(0.46, 0.42 - (speedKmh / 140) * 0.24));
    ctx.translate(W * 0.5, H * 0.58);
    // Rotate map heading-up (car forward = -Z points straight UP)
    ctx.rotate(yaw);

    const viewRange = (W / scale) * 0.95;

    // B050 / B098: Land/sea contrast fill polygons from coastline rings
    for (const c of this.minimapData.coastlines) {
      if (c.length < 3) continue;
      ctx.beginPath();
      for (let i = 0; i < c.length; i++) {
        const dx = (c[i][0] - px) * scale;
        const dz = (c[i][1] - pz) * scale;
        if (i === 0) ctx.moveTo(dx, dz);
        else ctx.lineTo(dx, dz);
      }
      ctx.closePath();
      ctx.fillStyle = '#122236';
      ctx.fill();
      ctx.strokeStyle = '#254a73';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    const t0x = Math.floor((px - viewRange) / 1000);
    const t1x = Math.floor((px + viewRange) / 1000);
    const t0z = Math.floor((pz - viewRange) / 1000);
    const t1z = Math.floor((pz + viewRange) / 1000);

    const colors = ['rgba(148,163,184,0.48)', 'rgba(226,232,240,0.9)', '#f59e0b', '#22d3ee', '#2dd4bf'];
    const widths = [1.0, 2.2, 3.2, 3.8, 3.5];

    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';

    // Pass 1: Dark road casings underneath arterial+ strokes for crisp GTA/Forza readability
    for (let tx = t0x; tx <= t1x; tx++) {
      for (let tz = t0z; tz <= t1z; tz++) {
        const list = this.minimapData.tiles[`${tx}_${tz}`];
        if (!list) continue;
        for (const [tier, pts] of list) {
          if (tier < 1) continue;
          ctx.strokeStyle = 'rgba(2, 6, 16, 0.72)';
          ctx.lineWidth = (widths[tier] ?? 1.0) + 2.2;
          ctx.beginPath();
          for (let i = 0; i < pts.length; i++) {
            const dx = (pts[i][0] - px) * scale;
            const dz = (pts[i][1] - pz) * scale;
            if (i === 0) ctx.moveTo(dx, dz);
            else ctx.lineTo(dx, dz);
          }
          ctx.stroke();
        }
      }
    }

    // Pass 2: Colored road fills
    for (let tx = t0x; tx <= t1x; tx++) {
      for (let tz = t0z; tz <= t1z; tz++) {
        const list = this.minimapData.tiles[`${tx}_${tz}`];
        if (!list) continue;
        for (const [tier, pts] of list) {
          ctx.strokeStyle = colors[tier] ?? '#64748b';
          ctx.lineWidth = widths[tier] ?? 1.0;
          ctx.beginPath();
          for (let i = 0; i < pts.length; i++) {
            const dx = (pts[i][0] - px) * scale;
            const dz = (pts[i][1] - pz) * scale;
            if (i === 0) ctx.moveTo(dx, dz);
            else ctx.lineTo(dx, dz);
          }
          ctx.stroke();
        }
      }
    }

    // B101/B204: Color-coded HK Route highways with subtle L2/L3 elevated casing on minimap!
    for (const seg of this.routeSegments) {
      if (seg.pts.length < 2) continue;
      const p0 = seg.pts[0];
      const p1 = seg.pts[seg.pts.length - 1];
      if (
        Math.min(p0[0], p1[0]) > px + viewRange &&
        Math.max(p0[0], p1[0]) < px - viewRange
      ) continue;
      if (Math.hypot((p0[0] + p1[0]) * 0.5 - px, (p0[2] + p1[2]) * 0.5 - pz) > viewRange + 800) continue;
      const col = ROUTE_COLORS[seg.route];
      if (seg.layer >= 2) {
        ctx.strokeStyle = 'rgba(2, 6, 16, 0.85)';
        ctx.lineWidth = 6.2;
        ctx.beginPath();
        for (let i = 0; i < seg.pts.length; i++) {
          const dx = (seg.pts[i][0] - px) * scale;
          const dz = (seg.pts[i][2] - pz) * scale;
          if (i === 0) ctx.moveTo(dx, dz);
          else ctx.lineTo(dx, dz);
        }
        ctx.stroke();
      }
      ctx.strokeStyle = col;
      ctx.lineWidth = seg.layer >= 2 ? 3.8 : 2.8;
      ctx.beginPath();
      for (let i = 0; i < seg.pts.length; i++) {
        const dx = (seg.pts[i][0] - px) * scale;
        const dz = (seg.pts[i][2] - pz) * scale;
        if (i === 0) ctx.moveTo(dx, dz);
        else ctx.lineTo(dx, dz);
      }
      ctx.stroke();
    }

    // Speed cameras
    for (const c of this.minimapData.speedCameras) {
      if (Math.hypot(c.x - px, c.z - pz) > viewRange) continue;
      ctx.fillStyle = '#fb7185';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.0;
      ctx.beginPath();
      ctx.arc((c.x - px) * scale, (c.z - pz) * scale, 4, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();

    // Player chevron
    ctx.save();
    ctx.translate(W * 0.5, H * 0.58);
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
  }

  public update(
    dt: number,
    tel: VehicleTelemetry,
    road: RoadQueryResult,
    lights: { headlights: boolean; patrol: boolean; sigL: boolean; sigR: boolean },
    stats: { fps: number; frameMs: number; drawCalls: number; chunks: number },
    assists: { absEnabled: boolean; tcsEnabled: boolean } = { absEnabled: true, tcsEnabled: true },
    forceImmediate = false,
    vehicleMeta: { redlineRpm: number; maxBoostBar: number; isElectric: boolean; gearCount: number } = {
      redlineRpm: 7000,
      maxBoostBar: 1.4,
      isElectric: false,
      gearCount: 6,
    },
  ): void {
    this.lastPlayerX = tel.position.x;
    this.lastPlayerZ = tel.position.z;
    this.lastPlayerYaw = tel.headingYaw;

    if (this.flashAlpha > 0) {
      this.flashAlpha = Math.max(0, this.flashAlpha - dt * 2.8);
      this.flashEl.style.opacity = String(this.flashAlpha);
    }
    if (road.cameraTriggered) {
      this.triggerCameraFlash(450);
    }

    this.domAccum += dt;
    if (forceImmediate || this.domAccum >= 0.066) {
      this.domAccum = 0;
      const spd = Math.round(tel.speedKmh);
      this.speedEl.textContent = String(spd);
      const gearTxt = tel.gear === -1 ? 'R' : tel.gear === 0 ? 'N' : vehicleMeta.isElectric ? 'D' : String(tel.gear);
      this.gearEl.textContent = gearTxt;
      const redline = Math.max(1000, vehicleMeta.redlineRpm);
      // Redline shift flash in forward gears below top gear
      this.gearEl.classList.toggle(
        'shift-flash',
        !vehicleMeta.isElectric && tel.rpm > redline * 0.90 && tel.gear >= 1 && tel.gear < vehicleMeta.gearCount,
      );

      const rpmPct = Math.max(0, Math.min(100, (tel.rpm / redline) * 100));
      this.rpmBarEl.style.width = `${rpmPct}%`;
      this.rpmBarEl.classList.toggle('redline', !vehicleMeta.isElectric && tel.rpm > redline * 0.88);

      // B099: Forza-style segmented shift LEDs
      const litCount = Math.round((rpmPct / 100) * this.shiftLeds.length);
      for (let i = 0; i < this.shiftLeds.length; i++) {
        const el = this.shiftLeds[i];
        const on = i < litCount;
        el.className = !on ? '' : i >= 9 ? 'on-r' : i >= 6 ? 'on-a' : 'on-g';
      }

      // Compact boost bar locked to 0 in Reverse / EV / NA vehicles
      const maxB = Math.max(0.1, vehicleMeta.maxBoostBar || 1.4);
      const boostVal = tel.gear === -1 ? 0 : tel.boostBar;
      const boostNorm = Math.max(0, Math.min(1, boostVal / maxB));
      if (this.boostBarEl) this.boostBarEl.style.width = `${(boostNorm * 100).toFixed(0)}%`;
      if (this.boostValEl) this.boostValEl.textContent = boostVal.toFixed(1);

      const overspeed = tel.speedKmh > road.speedLimit + 3;
      this.td52Img.classList.toggle('overspeed', overspeed);
      if (this.lastSpeedLimit !== road.speedLimit) {
        this.lastSpeedLimit = road.speedLimit;
        this.td52Img.src = SPEED_SIGN_SRC[road.speedLimit] ?? SPEED_SIGN_SRC[50];
      }

      const rk = `${road.roadNameEn}|${road.districtId}|${road.layer}|${road.tunnel}|${road.route}`;
      if (forceImmediate || rk !== this.lastRoadKey) {
        this.lastRoadKey = rk;
        this.roadEnEl.textContent = road.roadNameEn;
        this.roadZhEl.textContent = road.roadNameZh;
        this.districtEl.textContent = `${road.districtNameEn} · ${road.districtNameZh}`;
        this.layerEl.textContent = road.tunnel ? 'TUNNEL (L0)' : `L${road.layer}${road.route ? ' · R' + road.route : ''}`;
        if (this.miniDistrictEl) this.miniDistrictEl.textContent = road.districtNameEn;
        // Route 3/4/5/7/8 shield chip beside street name
        if (this.routeShieldEl) {
          if (road.route) {
            this.routeShieldEl.textContent = road.route;
            this.routeShieldEl.className = `route-shield show r${road.route}`;
          } else {
            this.routeShieldEl.className = 'route-shield';
          }
        }
      }

      this.camAlertEl.classList.toggle('show', road.cameraAlertDist !== null);
      if (road.cameraAlertDist !== null) {
        const dtSpan = this.camAlertEl.querySelector('span');
        // B096: Show speed limit inside red camera alert pill (e.g. CAMERA 50 · 67m)
        const limTxt = road.cameraAlertLimit !== null ? `${road.cameraAlertLimit} · ` : '';
        if (dtSpan) dtSpan.textContent = `CAMERA ${limTxt}${Math.round(road.cameraAlertDist)}m`;
      }
      this.wrongWayEl.classList.toggle('show', road.wrongWay);

      // B097: Distinct ABS/TCS states: armed (dim white/blue) vs intervening (amber) vs disabled (grey)
      this.indAbs.classList.toggle('active', assists.absEnabled && tel.absActive);
      this.indAbs.classList.toggle('armed', assists.absEnabled && !tel.absActive);
      this.indAbs.classList.toggle('disabled', !assists.absEnabled);

      this.indTcs.classList.toggle('active', assists.tcsEnabled && tel.tcsActive);
      this.indTcs.classList.toggle('armed', assists.tcsEnabled && !tel.tcsActive);
      this.indTcs.classList.toggle('disabled', !assists.tcsEnabled);

      this.indLights.classList.toggle('on', lights.headlights);
      document.getElementById('togLights')?.classList.toggle('active', lights.headlights);
      document.getElementById('togPatrol')?.classList.toggle('active', lights.patrol);
      document.getElementById('togAuto')?.classList.toggle('active', tel.autoGear);
      this.indPatrol.classList.toggle('on', lights.patrol);
      this.indMode.textContent = tel.autoGear ? 'AT' : 'MT';
      this.indSigL.classList.toggle('blink', lights.sigL);
      this.indSigR.classList.toggle('blink', lights.sigR);

      this.fineEl.textContent = `Fines HK$${this.finesHKD}`;
      const fpsRound = Math.round(stats.fps);
      const dcCount = Math.round(stats.drawCalls);
      this.telEl.textContent = `${fpsRound} FPS · ${stats.frameMs.toFixed(1)} ms · ${dcCount} dc · ${stats.chunks} chunks`;
      if (this.perfFpsValEl) this.perfFpsValEl.textContent = String(fpsRound);
      if (this.perfDcValEl) this.perfDcValEl.textContent = String(dcCount);
      if (this.perfFpsDotEl) {
        this.perfFpsDotEl.className = `perf-dot ${fpsRound >= 55 ? 'ok' : fpsRound >= 35 ? 'warn' : 'bad'}`;
      }
      if (this.perfDcDotEl) {
        this.perfDcDotEl.className = `perf-dot ${dcCount <= 150 ? 'ok' : 'bad'}`;
      }
      this.perfPillEl?.classList.toggle('over-budget', dcCount > 150);

      // Update live Hong Kong GPS & road telemetry for Real Street-View Dashcam mode
      const gpsEl = document.getElementById('dashcamGps');
      const metaEl = document.getElementById('dashcamMeta');
      if (gpsEl && metaEl) {
        const lat = ORIGIN_LAT - tel.position.z / METERS_PER_LAT;
        const lon = ORIGIN_LON + tel.position.x / METERS_PER_LON;
        gpsEl.textContent = `${lat.toFixed(4)}°N ${lon.toFixed(4)}°E`;
        metaEl.textContent = `${road.roadNameEn} · ${Math.round(tel.speedKmh)} KM/H`;
      }
    }

    this.mapAccum += dt;
    if (forceImmediate || this.mapAccum >= 0.033) {
      this.mapAccum = 0;
      this.renderMinimap(tel.position.x, tel.position.z, tel.headingYaw, tel.speedKmh);
      if (this.fullOpen) this.renderFullMap();
    }
  }
}
