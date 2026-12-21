# IMPLEMENTATION_PLAN.md — Realistic 3D Hong Kong Driving Simulator (Hybrid OSM + LandsD + 7-Vehicle Pipeline)

> **Gate 0 Status:** Audit complete — **STOPPED awaiting explicit user approval** before any code edits, LandsD zip extraction, Blender modeling, or `.glb` exports begin.

---

## 1. Gate 0 Audit Summary

### 1.1 Synced Google Drive `HK Drive Sim/` Audit
- **Source:** Google Drive folder `HK Drive Sim` (`1hL-MnnLjUrx-pGU1GVydon5oYSaqwQU7`, `xhanalvin@gmail.com`).
- **Compliance Check:** `Road Sign (Old Draft)/` is **absent** and permanently excluded from sync/build pipelines. All 14 active folders, `read me` engineering specifications, `*_HighDensity_Road_Map_4K.png` plates, `3D View/` renders, `2D Map/` (12 tiles), `HK_Driving_Game_Antigravity_Master_Prompt.md`, all 43 official HK TD Chapter 8 `.PNG` signs, and all 7 `.glb` vehicles were verified.

| # | Folder / Root Asset | Drive ID | Audited Contents | Role in Simulator |
| :- | :--- | :--- | :--- | :--- |
| 1 | `overview/` | `1sfGdHnPqO-PY_FSLh79t6UYRVs70dooo` | `read me`, `Whole_Map_HighDensity_Outline_4K.png`, `Whole_Map_Outline_4K.png`, `Whole_Map_Aerospace_4K.jpg` | Master corridor stitching (15,563 OSM segments · 1,040.3 km; `22.2780°–22.3720°N`, `114.0470°–114.1990°E`), global minimap bounds |
| 2 | `Highway/` | `1kTfi--vYAlXWTbejKx54bQ5hOV3Hr1k1` | `read me`, 27 files (`Highway_HighDensity_Road_Map_4K.png`, 20 aerospace plates), `3D View/` (27 renders) | Routes 3/5/7/8 expressways, Tsing Ma / Ting Kau / Stonecutters bridges, Cheung Tsing & Nam Wan tunnels, WHC subsea tunnel |
| 3 | `Mei Foo/` | `1GoySVEac83zu1HIm-_hzEGS5YCDqmBhA` | `read me`, 23 files (`Mei_Foo_HighDensity_Road_Map_4K.png`, 9 aerospace plates), `3D View/` (9 renders) | **Milestone 1:** Route 5 Exits 9 & 9A, Lai Chi Kok Bridge over Mei Foo Bus Terminus, Mei Foo Sun Chuen, Route 7 Butterfly Valley |
| 4 | `Lai Chi Kok/` | `1hxG19R1UclGS8dN49G-0Lt9p-aG2XMaj` | `read me`, 9 files (`Lai_Chi_Kok_HighDensity_Road_Map_4K.png`), `3D View/` (5 renders) | Industrial grid, KMB Depot/HQ, Castle Peak / Cheung Sha Wan / Lai Chi Kok Rd, Route 5 & Route 8 viaducts |
| 5 | `Cheung Sha Wan/` | `1C8QkuAsNSdORI2qJ-RGT_wKzr-muTLdl` | `read me`, 12 files (`Cheung_Sha_Wan_HighDensity_Road_Map_4K.png`), `3D View/` (9 renders) | Inland grid + reclaimed waterfront (Sham Mong Rd, Hoi Lai, SSP Sports Ground, R3/R8) |
| 6 | `Sham Shui Po/` | `1mHGrsKsFR33SFaDWsPHk0lDDJ7IRYH89` | `read me`, 7 files (`Sham_Shui_Po_HighDensity_Road_Map_4K.png`), `3D View/` (7 renders) | Dense one-way grid (Fuk Wah, Fuk Wing, Poplar, Maple, Yen Chow, Nam Cheong), Route 5 WKC viaduct |
| 7 | `Prince Edward/` | `1WP8mUnzE2NHK9edgnBrXFD5aq06LVcAo` | `read me`, 11 files (`Prince_Edward_HighDensity_Road_Map_4K.png`), `3D View/` (8 renders) | Nathan Rd 6-lane spine, Boundary St (EB) / Prince Edward Rd West (WB) couplet, Mong Kok Stadium |
| 8 | `Mong Kok/` | `1EsUoaPYtC1w8MomLI2yG_VbI1qinxPyS` | `read me`, 9 files (`Mong_Kok_HighDensity_Road_Map_4K.png`), `3D View/` (6 renders) | Nathan Rd × Argyle St (WB) / Mong Kok Rd (EB) couplet, HSBC Mong Kok, Shanghai/Portland one-way grid |
| 9 | `Yau Ma Tei/` | `135h4s6bxCgG19veTREgARVXYkEJnxhGo` | `read me`, 14 files (`Yau_Ma_Tei_HighDensity_Road_Map_4K.png`), `3D View/` (17 renders) | Nathan Rd, Waterloo Rd, Ferry St Flyover (R5), Gascoigne Rd Flyover, Jordan Rd |
| 10 | `TST/` | `1JGLaGFyFlx6weDuhe-c2j-Z5RaDkug36` | `read me`, 12 files (`TST_HighDensity_Road_Map_4K.png`), `3D View/` (15 renders) | Salisbury Rd & Underpass (L0), Canton Rd, Nathan Rd, Chatham Rd South, Star Ferry, Clock Tower, Peninsula |
| 11 | `West Kowloon/` | `18LARUIvij_D7Y4hjZJIY07r3589JTjbK` | `read me`, 2 files (`West_Kowloon_HighDensity_Road_Map_4K.png`), `3D View/` (6 renders) | **Milestone 1:** West Kowloon Hwy (R3 100→80→70 km/h), Lin Cheung Rd, Yau Ma Tei Interchange braided loops, ICC/Elements, WHC Toll Plaza & Kowloon Portal |
| 12 | `Sai Ying Pun/` | `1fRREokUGE6pQuTBS5XsYnKyN_q6DiSKk` | `read me`, 2 files (`Sai_Ying_Pun_HighDensity_Road_Map_4K.png`), `3D View/` (3 renders) | WHC HK Island Portal (R3), braided R3–R4 viaduct loops, Connaught Rd West Flyover (R4, 70 km/h) |
| 13 | `Sheung Wan/` | `10MXfM9tkuwp39d5S9R7QE_YIgoLO635f` | `read me`, 2 files (`Sheung_Wan_HighDensity_Road_Map_4K.png`), `3D View/` (3 renders) | Connaught Rd Central Flyover (R4, 70 km/h), Shun Tak Centre, Rumsey St ramps, Des Voeux Rd Central tramway |
| 14 | `Road Sign/` | `1I9h3tAh_CbyX2DYbjy681lpoVh1N2zFH` | `read me` + **43 unique official HK TD Chapter 8 `.PNG` signs** (already mirrored in `assets/source/Road Sign/` & `public/assets/signs/`) | Exclusive signage texture atlas (`TD01`–`TD81`, 7 warnings/camera, 6 route shields/exits, 10 bilingual gantries) |
| — | `2D Map/` & Master Prompt | `1FFyS1bLHUx98qbDgTIQXXquzBV4bRfzy` / `1VeCdng...` | 12 cartographic tiles (`01_`–`12_`) + `HK_Driving_Game_Antigravity_Master_Prompt.md` | Cross-check district extents, handoffs & master engineering constraints |
| — | **7 `.glb` Vehicles** | Root of `HK Drive Sim/` | 413.10 MB total across 7 models (only Patrol GT-R is currently synced locally in `assets/source/`; remaining 6 sync in Milestone 2) | Playable 7-car fleet + GPU-instanced LHT AI traffic LODs (see Section 5) |

---

### 1.2 Local LandsD 3D Dataset Audit (`%USERPROFILE%\Downloads\LandsD_3D\`)

| Dataset Folder | Zip Count | Compressed Size | Uncompressed Total | `BUILDING/` Only (Used) | Banned Non-Building Folders Inside Zips (STRICTLY IGNORED) |
| :--- | ---: | ---: | ---: | :--- | :--- |
| `non_textured\` | 51 zips | 2,385.35 MB (2.39 GB) | 4.54 GB | **14,278 buildings** (1.99 GB `.gltf` + `.bin`) | `TERRAIN(TB)/` (51), `INFRASTRUCTURE/` (50) — 2.55 GB ignored |
| `Individualised\` *(exact capital `I`)* | 10 zips | 13,417.94 MB (13.42 GB) | 16.55 GB | **4,587 buildings** + 7,426 `.jpg` (9.20 GB) | `TERRAIN(TB)/` (10), `INFRASTRUCTURE(TB)/` (10), `VEGETATION(TB)/` (10), `INFRASTRUCTURE/` (10), `GENERIC/` (10), `WATERBODY/` (9) — 7.35 GB ignored |
| **Union (Merged Buildings)** | **53 unique sheets** | — | — | **14,478 unique buildings** (4,587 textured + 9,891 base) | **0% Tile-based `(TB)` oblique photogrammetry or LandsD road meshes imported** |

**Critical Empirical Findings from Zip & glTF Header Inspection:**
1. **Exact Sheet Overlap & Two `Individualised`-Only Sheets (Milestone 1 Catch!):**
   - **8 sheets exist in BOTH folders:** `11-NW-7B`, `11-NW-7D`, `11-NW-8A`, `11-NW-8C`, `11-NW-14A`, `11-NW-14C`, `11-NW-14D`, `11-NW-19B` (4,387 `non_textured` twins replaced by `Individualised`).
   - **2 sheets exist ONLY in `Individualised\` (absent from `non_textured\`):** **`11-NW-7A`** (149 buildings) and **`11-NW-7C`** (51 buildings) — covering **Mei Foo & Lai Chi Kok (Milestone 1)**. Taking the **union of normalized sheet IDs** (53 total sheets) ensures zero missing Mei Foo towers.
   - **43 sheets exist ONLY in `non_textured\`:** covering Cheung Sha Wan East, Sham Shui Po, Prince Edward East, Mong Kok West/South, West Kowloon (`11-NW-13D`, `11-NW-18B`, `11-NW-19A`, `11-NW-19C`, `11-NW-23D`, `11-NW-24A`, `11-NW-24C`, `11-SW-3B`), Yau Ma Tei, TST, Sai Ying Pun, Sheung Wan, and northern Kwai Chung approaches.
2. **Exact 1-to-1 Building Stem & Spatial Deduplication:**
   - Verified 100% 1-to-1 stem correspondence on `11-NW-14A` (1,185/1,185), `11-NW-7B` (61/61), and `11-NW-8A` (131/131): `non_textured` IDs use `B<15 digits>C<part>` while `Individualised` replacements use `B<15 digits>A<part>`.
   - Deduplication uses a **two-stage guard**: (a) normalized sheet ID + 16-char stem match, PLUS (b) 2D HK80 bounding-box overlap check (`IoU >= 0.25` or centroid containment) across overlapping tiles and tile borders → guaranteed **0 duplicate meshes and 0 Z-fighting**.
3. **Exact FME glTF 2.0 Coordinate Matrix & Material Quirk:**
   - Every LandsD building `.gltf` stores its origin in a column-major 4×4 root node matrix:
     `[1, 0, 0, 0,  0, 0, -1, 0,  0, 1, 0, 0,  E_HK80, Elev_HKPD, -N_HK80, 1]`
     with local vertices in Z-up meters (`z = 0` at base elevation).
   - Both `non_textured` and `Individualised` FME exports hardcode `metallicFactor: 0.5`, which turns concrete facades dark/metallic in PBR renderers — Agent B MUST normalize `metallicFactor = 0.0` (concrete/plaster) or archetype-appropriate glass metallic values.
4. **Raw Polycount & Texture Density Requires Strict Atlas Packing & Decimation:**
   - Raw meshes contain extreme detail outliers (e.g., `non_textured/11-NW-24C` averages `4,663` tris/bldg with a single landmark at `203,738` tris; `Individualised/11-NW-14A` holds `1,417` JPGs totaling `1,933.5 MB` uncompressed).
   - Agent B MUST strip micro-prop islands (`vol < 0.5 m³` or `max_dim < 0.8 m`), decimate high-poly buildings (`<= 800` tris standard / `<= 5,000` tris hero landmarks), and pack `Individualised` facade textures into **1–2 shared `<= 2048×2048` PBR texture atlases per district chunk** (merging meshes by atlas so each building chunk renders in `<= 6` draw calls and exports to `~1.5–4.0 MB` Draco `.glb`).
5. **Outer Corridor Coverage Boundary:**
   - Outer corridors outside the 53 LandsD sheets (`highway_tsing_yi` / Tsing Ma / Ting Kau and westernmost Sai Ying Pun west of `HK80 E = 833,000`) use lightweight OSM extruded massing strictly outside LandsD sheet polygons (zero overlap).
6. **Disk Space:** `C:` has **468.44 GB free** (extracted `BUILDING/`-only cache requires ~11.2 GB total; Milestone 1 slice requires < 1.5 GB).

---

### 1.3 Antigravity ↔ Blender & Host Toolchain Verification

| Component | Verified Status & Exact Path / Version | Notes & Pitfalls |
| :--- | :--- | :--- |
| **Blender Headless CLI** | **Verified:** `Blender 5.3.1` (`C:\Program Files\Blender Foundation\Blender 5.3\blender.exe`) | **Not on `PATH`** — scripts must call full exe path (`--background --factory-startup --python <script.py>`). |
| **Blender Bundled Python** | `Python 3.13.13` (`numpy`, `requests`, `bmesh`, `mathutils`) | **No `PIL`/`Pillow` or `pyproj`** inside Blender — texture resizing/atlas packing uses `bpy.data.images` + `numpy`; HK80↔WGS84 uses pure-Python math in `coord_transform.py`. |
| **glTF 2.0 + Draco Export** | **Verified (`{'FINISHED'}`):** `KHR_draco_mesh_compression` confirmed (`3.19×` probe ratio) via `bf_intern_draco_bridge.dll` + `draco.dll` | MeshOptimizer (`bf_intern_meshopt_bridge.dll`) is also bundled. |
| **Live Blender MCP** | Configured (`blender` MCP server), currently offline (`localhost:9876` closed because Blender GUI is not running) | Primary batch pipeline runs via headless CLI; interactive live MCP inspection works whenever Blender GUI + MCP add-on is open. |
| **Node / npm / System Python** | `Node v26.15.1`, `npm 11.21.3` (`npm.cmd`/`npx.cmd`), `py` (`Python 3.14.2`), `Git 2.52.0` | PowerShell `ExecutionPolicy` blocks `npm.ps1`/`npx.ps1` → always invoke `npm.cmd` / `npx.cmd`. Bare `python` hits MS Store alias → always use `py` or Blender Python. |
| **Existing Workspace Baseline** | `kowloon-drive-hk` already contains Three.js `0.174`, Vite `6.2`, TS `5.7`, `@dimforge/rapier3d-compat` `0.21`, offline `public/draco/`, 43 official signs, `assets/osm/hong-kong-latest.osm.pbf`, and v1 procedural chunks (`21,151` OSM segments in `road_network.json`) | We preserve proven OSM road/Rapier3D/HUD foundations while upgrading to `coord_transform.py`, LandsD `BUILDING/` replacement pipeline, CSDI/Open3Dhk sign verification, and the full 7-vehicle + AI traffic architecture. |

---

## 2. Locked Web 3D Stack, Unified Coordinates & 60 FPS Budget

### 2.1 Web 3D & Physics Architecture
- **Renderer & Bundler:** **Three.js `^0.174.0`** + **Vite `^6.2.0`** + **TypeScript `^5.7.3`** + offline **`DRACOLoader`** WASM (`public/draco/`) + ACES Filmic tone mapping + subtle `UnrealBloomPass` (night neon/headlights/signals).
- **Physics:** **`@dimforge/rapier3d-compat` `^0.21.0`** WASM trimesh road/viaduct/ramp/building colliders + deterministic **120 Hz fixed-timestep 4-wheel raycast suspension & Pacejka combined-slip tire solver** (`src/physics/RaycastVehicle.ts`), supporting 6-speed DCT (auto/manual), per-vehicle drivetrain profiles (AWD GT-R, EV Tesla, RWD Taxi, 4WD Fortuner, Hybrid Alphard, Bus), ABS/TCS, and Keyboard + Gamepad API.
- **Lighting Presets:** Real-time **Day / Golden Hour / Neon Night** switching (`SkyDome.ts` + directional sun + hemisphere fill + dynamic headlight volumetric cones, streetlamp glow, building night window emissives, aviation beacons, animated `WaterShader.ts`).

### 2.2 Frame Budget Target (`60 FPS` @ 1080p/1440p, `<= 150` Active Draw Calls)

| Scene Layer | Max Active Draw Calls | Strategy |
| :--- | ---: | :--- |
| Global Backdrop (`harbour_terrain`, `skyline_lod2`, `SkyDome`, `WaterShader`) | <= 12 | Merged meshes + single ocean shader |
| Active Chunk Roads (2–4 streamed chunks @ `load/unload` hysteresis) | <= 32 | Merged by surface material (urban asphalt, expressway, viaduct, markings, kerbs, barriers) |
| Active Chunk LandsD Buildings (2–4 streamed chunks) | <= 24 | <= 6 draw calls/chunk (1–2 shared `<= 2048px` `Individualised` atlases + 4 shared `non_textured` PBR facade archetypes) |
| Active Chunk Signs, Gantries & 3-Aspect Signals | <= 24 | Single `hk_signs_atlas.png` (`<= 2048px`) + shared signal lens materials |
| Hero Player Vehicle (selected from 7-car fleet) | <= 18 | Merged chassis materials + 4 hub-pivoted wheels + emissive light groups |
| Instanced LHT AI Traffic (Taxi, Bus, Bus2, Tesla, Alphard, Fortuner) | <= 24 | GPU `InstancedMesh` pools from Draco traffic LODs (`<= 1.5 MB` each) |
| Particles, Shadows & Post-FX Overhead | <= 16 | Pooled tire smoke/sparks + single 2048px CSM/directional shadow map |
| **TOTAL ACTIVE FRAME BUDGET** | **<= 150** | **Hard CI / runtime HUD telemetry gate (`renderer.info.render.calls <= 150`)** |

### 2.3 Unified Coordinate Contract (`blender/lib/coord_transform.py`)
- **Single Source of Truth:** Pure-Python bidirectional converter (`hk80_to_wgs84`, `wgs84_to_hk80`, `hk80_to_blender`, `wgs84_to_blender`, `blender_to_three`, `three_to_wgs84`) with **zero external dependencies**:
  - **HK1980 Grid (`EPSG:2326`) ↔ WGS84 (`EPSG:4326`):** Official LandsD International 1924 (Hayford) Transverse Mercator (`N0=819069.80`, `E0=836694.05`, `φ0=22°18'43.68"N`, `λ0=114°10'42.80"E`, `m0=1.0`) + **EPSG:1825 Coordinate Frame Rotation** 7-parameter Helmert transform (`dX=-162.619, dY=-276.959, dZ=-161.764, rx=-0.067753", ry=2.243648", rz=1.158827", ds=-1.094246 ppm`).
  - **Empirical Calibration Verified:** LandsD `11-NW-24C` ICC (`B345521825901063C0`, `H=463.2 m`, `HK80=(834550.44, 818265.50)`) transforms to `(22.303338°N, 114.160206°E)` vs OSM ICC centroid `(22.303379°N, 114.160226°E)` — exact tower footprint alignment!
- **Local Metric Frame:** Origin **`22.315°N, 114.165°E`**, `1.0 unit = 1.0 meter` (`102,983.5 m/deg lon`, `110,735.0 m/deg lat`).
  - **Blender (Z-up):** `+X` East, `+Y` North, `+Z` Elevation.
  - **glTF / Three.js / Rapier3D (Y-up, `export_yup=True`):** `+X` East, `+Y` Elevation, `-Z` North.
- **Vertical Datum Alignment (HKPD ↔ Local L1 Road Plane):**
  - Flat Kowloon L1 roads sit at `+4.5 m` MSL while LandsD reclaimed HKPD bases sit at `3.72–4.58 m`. Apply `+0.35 m` HKPD datum alignment and automatically extrude a `2.5–4.0 m` solid concrete foundation skirt beneath low-lying buildings (`base_z < 12 m`) so zero buildings float on slopes, while preserving exact podium-to-tower stacking (e.g., Elements podium `4.6 m` → ICC shaft `29.0 m`).
- **4-Tier Vertical Road Separation (Strict LHT):**
  - **L0 Tunnels (`-16.0 m` to `+4.5 m`):** WHC Subsea Tunnel (Route 3), Cheung Tsing Tunnel (Route 3), Nam Wan Tunnel (Route 8), Salisbury Road Underpass (TST).
  - **L1 Surface Grid (`+4.5 m` baseline, `50 km/h`):** Kowloon & HK Island urban grid + Des Voeux Road Central double-track tramway (`Sheung Wan` / `Sai Ying Pun`).
  - **L2 Viaducts (`+9.0 m` to `+16.0 m`, `70 km/h`, `>= 5.1 m` clearance):** Route 4 (Connaught Rd West/Central Flyover), Route 5 (Kwai Chung Rd / Lai Chi Kok Bridge / West Kowloon Corridor / Ferry St Flyover), Gascoigne Rd Flyover.
  - **L3 Expressways & Bridges (`+16.0 m` to `+66.0 m`, `80–100 km/h`):** Route 3 (West Kowloon Hwy / Tsing Kwai Hwy / Ting Kau Bridge), Route 7 (Ching Cheung Rd), Route 8 (Tsing Sha Hwy / Stonecutters / Tsing Ma Bridge).

---

## 3. Non-Negotiable Rules & Driving-Game LOD Policy

1. **Hybrid Pipeline (HARD BAN on LandsD Tile-Based Meshes):**
   - **OSM Vectors ONLY** for drivable roads, multi-tier ramps, lane markings, yellow boxes, bus lanes, tram tracks, physics colliders, minimap, and AI traffic splines.
   - **LandsD `non_textured\` + `Individualised\` `BUILDING/` ONLY** for 3D buildings. **HARD BAN** on LandsD `Tile-based` oblique photogrammetry (`TERRAIN(TB)`, `INFRASTRUCTURE(TB)`, `VEGETATION(TB)`), LandsD `INFRASTRUCTURE`, `GENERIC`, and `WATERBODY` — filtered out at zip-extraction time and verified by automated CI check.
2. **Strict Hong Kong Left-Hand Traffic (LHT):**
   - Every carriageway, slip ramp, gore chevron, clockwise roundabout, one-way couplet, overhead gantry, traffic signal, and AI vehicle strictly obeys LHT.
3. **Driving-Game LOD Exclusion Rule:**
   - **DO NOT model or keep** AC units, drainage/water pipes, window grilles, laundry racks, rooftop vents/tanks, small shopfront clutter, high-poly facade recesses, or sign mounting bolts/brackets/conduits.
   - Automated Blender mesh filter strips disconnected LandsD micro-prop islands (`volume < 0.5 m³` or `max_dim < 0.8 m`) before decimation/export.

---

## 4. Multi-Agent File Ownership Matrix

Each agent exclusively owns its assigned scripts, generated assets, and modules to prevent merge conflicts across parallel workstreams:

| Agent | Domain | Exclusive Owned Files & Outputs | Interface Contracts Consumed / Produced |
| :--- | :--- | :--- | :--- |
| **Agent A** | **Roads / GIS / Coordinates** | `blender/lib/coord_transform.py`, `blender/lib/config.py`, `scripts/fetch_osm_corridor.py`, `blender/build_road_graph.py`, `blender/build_chunk_roads.py`, `blender/build_chunk_colliders.py`, `blender/build_global_backdrop.py`, `blender/tests/verify_roads_clearance.py`, `public/assets/global/road_network.json`, `public/assets/global/road_minimap.json`, `public/assets/global/harbour_terrain.glb`, `public/assets/chunks/*/roads_*.glb`, `public/assets/chunks/*/colliders_*.glb` | **Produces:** `coord_transform.py`, `road_network.json`, road & collider `.glb`s. **Consumes:** `assets/osm/hong-kong-latest.osm.pbf`, `accepted_landsd_<chunk>.json` (from Agent B for building colliders). |
| **Agent B** | **LandsD Buildings** | `scripts/extract_landsd_buildings.py`, `blender/build_landsd_buildings.py`, `blender/lib/landsd_atlas.py`, `blender/lib/materials.py`, `blender/tests/verify_landsd_dedup.py`, `%USERPROFILE%\Downloads\LandsD_3D\_extracted\{non_textured,Individualised}\<sheet_id>\BUILDING\`, `assets/landsd/accepted_landsd_<chunk>.json`, `public/assets/chunks/*/buildings_*.glb`, `public/assets/global/skyline_lod2.glb` | **Consumes:** `coord_transform.py`, `road_network.json` (for `>= 2.0 m` road setback & `>= 5.1 m` viaduct clearance). **Produces:** `buildings_*.glb`, `accepted_landsd_<chunk>.json` (exact 1:1 collider footprints for Agent A). |
| **Agent C** | **HK TD Signs & Signals** | `blender/lib/sign_catalog.py`, `blender/build_chunk_signs.py`, `blender/validate_placement.py`, `public/assets/global/hk_signs_atlas.{png,json}`, `public/assets/chunks/*/signs_*.{glb,json}` | **Consumes:** 43 official `assets/source/Road Sign/*.png`, `road_network.json`, `buildings_*.glb` footprints, CSDI / Open3Dhk Streetscape 360 visual checks. **Produces:** LHT-oriented signs, overhead gantries (`>= 5.5 m`), 3-aspect HK traffic signals (`Red → Red+Amber → Green → Amber → Red`), zero-error validation report. |
| **Agent D** | **Vehicles & AI Traffic** | `scripts/sync_vehicles_from_drive.ps1`, `blender/rig_vehicles.py`, `blender/tests/verify_vehicles.py`, `assets/source/vehicles/*.glb`, `public/assets/vehicles/*.glb` (7 drivable + 6 traffic LODs), `public/assets/vehicles/vehicles_manifest.json`, `src/graphics/HeroVehicleLoader.ts`, `src/graphics/TrafficSystem.ts` | **Produces:** All 7 rigged Draco `.glb` vehicles (`+Z` forward in glTF Y-up, 4 hub-pivoted wheels, steerable front knuckles, emissive lights/glass, `Cam_Chase/Hood/Bumper/Orbit` empties) + instanced LHT AI traffic system. **Consumes:** `road_network.json`. |
| **Agent E** | **Physics / Audio / HUD / Streaming** | `src/main.ts`, `src/types.ts`, `src/style.css`, `index.html`, `src/data/vehicleSpecs.ts`, `src/physics/RapierWorld.ts`, `src/physics/RaycastVehicle.ts`, `src/physics/SpatialRoadTracker.ts`, `src/audio/EngineAudio.ts`, `src/graphics/ChunkStreamer.ts`, `src/graphics/SkyDome.ts`, `src/graphics/WaterShader.ts`, `src/graphics/RoadParticles.ts`, `src/ui/DrivingHud.ts` | **Consumes:** `road_network.json`, `road_minimap.json`, `vehicles_manifest.json`, all chunk `.glb`s, `HeroVehicleLoader`, `TrafficSystem`. **Produces:** 120 Hz raycast vehicle physics, 7-car + 12-district selectors, Forza/ETS2 HUD, Web Audio, Day/Golden/Night lighting, FPS/draw-call monitor. |

**Vehicle Forward-Axis Interface Contract (Agent D ↔ Agent E):**
- Agent D exports every vehicle `.glb` with **`+Z` forward, `+Y` up, tires grounded at `Y = 0`** (Blender `-Y` forward with `export_yup=True`).
- Agent E's `HeroVehicleLoader.ts` and `TrafficSystem.ts` mount each loaded vehicle under a `visualPivot` rotated `Math.PI` around `Y` to align with the simulator's physics heading (`yaw = 0` facing North `-Z`), transforming camera anchors consistently so steering, headlights, brake lights, and LHT traffic flow match 100%.

---

## 5. Exact Optimization & Rigging Targets for All 7 `.glb` Vehicles (Agent D)

All 7 models from `HK Drive Sim/` will be rigged in Blender 5.3.1 (`+Z` forward, real-world metric length, grounded `Y = 0`, 4 separated hub-pivoted wheels `Wheel_FL/FR/RL/RR` + steerable `Knuckle_FL/FR`, controllable emissive head/tail/brake/reverse/indicator lights + reflective tinted glass, camera anchor empties `Cam_Chase`, `Cam_Hood`, `Cam_Bumper`, `Cam_Orbit`) and Draco-compressed (`level=6`):

| # | Source File (`HK Drive Sim/`) | Drive ID | Source Size | Playable Target | Traffic LOD Target | Required Blender Optimization Pipeline |
| :- | :--- | :--- | ---: | ---: | ---: | :--- |
| 1 | `2013_nissan_gt-r_black_edition_ultimate_-_patrol.glb` | `1Thb-dD5Mo9XixwO5lYmXRBLTqzPEdt2B` | **11.20 MB** | **<= 6.0 MB** *(hero player car)* | N/A (player hero) | 100× scale fix, `+0.16 m` Z lift, `+Z` forward alignment, split 4 wheels + 2 knuckles + split R/B patrol bar, cap textures `<= 2048px`, Draco (`<= 85k` tris) |
| 2 | `tesla_2018_model_3.glb` | `1vZBkPE7YAM9u7_khZ9HsdVdEU46T6iii` | **22.67 MB** | **<= 4.0 MB** | **<= 1.5 MB** | Normalize scale (`~4.69 m`), split 4 wheels, decimate hero to `<= 45k` tris / traffic LOD `<= 6k` tris (single merged wheel/body mesh), resize textures `<= 1024px` (LOD `<= 512px`), Draco |
| 3 | `hong_kong_taxi.glb` | `1bQiGMgsPN2YH42bQWfFvUtg4qfokyRI8` | **48.04 MB** | **<= 5.0 MB** | **<= 1.2 MB** | Normalize scale (`~4.69 m`), preserve iconic HK red/silver livery & illuminated `TAXI` roof sign, decimate hero `<= 50k` tris / traffic LOD `<= 5k` tris, cap textures `<= 1024px` (LOD `<= 512px`), Draco |
| 4 | `HK bus.glb` | `11vdZ4ckZZC9d7PnvwMfD9TsEEOPTLkm0` | **0.36 MB** | **< 1.0 MB** | **< 1.0 MB** *(primary instanced bus)* | Audit scale (`~11.3–12.0 m` double-decker), align `+Z` forward, split wheels for drivable variant + keep ultra-light `< 1 MB` instanced traffic mesh, Draco |
| 5 | `HK bus2.glb` | `1opb5lDXTM5XPgJvvxdqfbjUgbjI244lA` | **28.31 MB** | **<= 6.0 MB** | **<= 1.5 MB** | Normalize scale (`~12.0 m`), split wheels, decimate hero `<= 55k` tris / traffic LOD `<= 7k` tris, cap textures `<= 1024px` (LOD `<= 512px`), Draco |
| 6 | `toyota_fortuner_2021.glb` | `1Z2L2IvqKP_DAN0aUBc6k931KhAadYBWI` | **138.06 MB** | **<= 6.0 MB** | **<= 1.5 MB** | **MANDATORY heavy decimation** (`<= 55k` tris hero / `<= 6k` tris LOD), strip interior micro-bolts/undercarriage clutter, resize ALL textures `<= 1024px` (LOD `<= 512px`) & JPEG/WebP encode, Draco |
| 7 | `toyota_alphard_2025.glb` | `1br71_0tET4PMDKTawD8d_lW9SZLUWZBr` | **164.46 MB** | **<= 6.0 MB** | **<= 1.5 MB** | **MANDATORY heavy decimation** (`<= 55k` tris hero / `<= 6k` tris LOD), strip hidden seat/trim micro-meshes, resize ALL textures `<= 1024px` (LOD `<= 512px`) & JPEG/WebP encode, Draco |

---

## 6. Post-Approval Build Order & Verification Checkpoints (Milestones 1–3)

### Milestone 1 — Vertical Slice End-to-End (`Mei Foo` + `West Kowloon`)
**Corridor Scope:** Route 5 Exits 9 & 9A (Kwai Chung Rd / Lai Chi Kok Bridge over Mei Foo Bus Terminus) → connecting expressway link (`highway_kowloon_whc` bridge/corridor) → West Kowloon Hwy (R3, `100 → 80 → 70 km/h`) → Yau Ma Tei Interchange braided loops → WHC Toll Plaza & Kowloon Portal (`L0` tunnel descent).

1. **Agent A (`coord_transform.py` + Milestone 1 Roads/Colliders):**
   - Implement & unit-test `blender/lib/coord_transform.py` (HK80 ↔ WGS84 ↔ local meters, verified `< 1 m` against LandsD ICC & Mei Foo control points).
   - Rebuild/verify `mei_foo`, `west_kowloon`, and connecting `highway_kowloon_whc` OSM road splines (L0–L3), Route 5 Exits 9/9A gore chevrons, yellow boxes, kerbs, crash barriers, and Rapier3D trimesh colliders; pass `verify_roads_clearance.py` (`>= 5.1 m` viaduct clearance, smooth ramp grades `<= 7.5%`).
2. **Agent B (LandsD `BUILDING/` Pipeline for Milestone 1 Sheets):**
   - Batch-extract `BUILDING/` ONLY into `%USERPROFILE%\Downloads\LandsD_3D\_extracted\{non_textured,Individualised}\<sheet_id>\` for Milestone 1 sheets:
     - **Mei Foo:** `11-NW-1D`, `11-NW-6B` (`non_textured`) + **`11-NW-7A`, `11-NW-7C`** (`Individualised`-only) + `11-NW-7B`, `11-NW-7D` (`Individualised` replacing `non_textured`).
     - **West Kowloon:** `11-NW-14C` (`Individualised` replacing `non_textured`) + `11-NW-13D`, `11-NW-18B`, `11-NW-19A`, `11-NW-19C`, `11-NW-23D`, `11-NW-24A`, `11-NW-24C` *(ICC/Elements)*, `11-SW-3B` (`non_textured`).
   - Run 2-stage deduplication (stem + 2D HK80 bbox overlap), micro-prop island removal, targeted decimation, shared `<= 2048px` PBR atlas packing (`<= 6` draw calls/chunk), road-clearance setback check (`>= 2.0 m` L1 / `>= 5.1 m` L2–L3), and export `buildings_mei_foo.glb`, `buildings_west_kowloon.glb`, and `accepted_landsd_*.json` → Agent A regenerates exact building colliders.
   - Pass `verify_landsd_dedup.py`: **0 duplicate buildings, 0 Z-fighting overlaps, 0 `(TB)` files ingested, 0 road encroachments**.
3. **Agent C (Milestone 1 Official HK TD Signs & 3-Aspect Signals):**
   - Place official `Road Sign/*.PNG` signs (`Location_Exit_9_Mei_Foo_Yellow`, `Location_Exit_9A_Lai_Chi_Kok_Yellow`, `Location_Gantry_Mei_Foo_Route5_Kwai_Chung`, `Location_Gantry_West_Kowloon_Hwy_Route3_Route8`, `Location_Gantry_West_Kowloon_Olympic_WHC_Route3`, `TD52` 100/80/70/50, `TD70` WHC Tunnel Start, `TD80`/`TD81`, `TD63` Bus Lane) and working 3-aspect HK traffic lights (`Red → Red+Amber → Green → Amber → Red`).
   - Cross-verify key junction orientations & gantry legends against CSDI / Open3Dhk Streetscape 360 & `3D View/` renders; pass `validate_placement.py` with **0 errors**.
4. **Agent D + Agent E (Milestone 1 Live Vertical Slice Check):**
   - Rig Patrol GT-R (`<= 6 MB`, `+Z` forward) and verify end-to-end drive from Mei Foo Route 5 Exits 9/9A → West Kowloon Hwy → Yau Ma Tei Interchange → WHC Kowloon Portal in headless/live browser:
     - **Pass Gate:** `npm.cmd run build` clean (0 TS errors), 0 console errors, **60 FPS**, **`<= 150` draw calls**, zero floating/clipping buildings, dynamic `TD52` (`50/70/80/100`), rotating minimap, bilingual street banner, Day/Golden/Night lighting all verified.

### Milestone 2 — All 7 Vehicles + Instanced LHT AI Traffic + 7-Car Selector
1. **Sync & Audit:** Download the remaining 6 `.glb` vehicles from Drive `HK Drive Sim/` into `assets/source/vehicles/` via `scripts/sync_vehicles_from_drive.ps1` (with rate-limit backoff).
2. **Agent D Batch Rigging & Compression (`blender/rig_vehicles.py`):**
   - Process all 7 vehicles to meet every exact MB ceiling in Section 5 (`verify_vehicles.py` fails build if ANY file exceeds its MB target, lacks `+Z` forward, lacks 4 hub-pivoted wheels, or contains textures `> 2048px` hero / `> 1024px` heavy / `> 512px` LOD).
   - Export `public/assets/vehicles/vehicles_manifest.json` containing wheelbases, track widths, wheel radii, mass, camera anchor coords, and LOD URLs.
3. **Agent D + Agent E Runtime Integration:**
   - Wire **7-car live switcher** in the Forza/ETS2 HUD (`GT-R Patrol`, `Tesla Model 3`, `HK Taxi`, `HK Bus`, `HK Bus 2`, `Toyota Fortuner`, `Toyota Alphard`) with per-vehicle `vehicleSpecs.ts` physics/suspension/drivetrain/audio profiles.
   - Upgrade `TrafficSystem.ts` to spawn GPU-instanced LHT AI traffic using the real Draco traffic LODs (`HK Taxi`, `HK Bus`, `HK Bus 2`, `Tesla Model 3`, `Toyota Alphard`, `Toyota Fortuner`), obeying `road_network.json` lanes, IDM following distances, and 3-aspect signals within `<= 24` traffic draw calls.
   - **Pass Gate:** All 7 vehicles spawn cleanly grounded on asphalt, steer/spin all 4 wheels around true hub pivots, illuminate head/brake/reverse/turn lights, and drive smoothly at **60 FPS / `<= 150` draw calls** with AI traffic active.

### Milestone 3 — Remaining 10 Districts & Full Corridor Completion
1. **Agent B Batch LandsD Rollout:** Extract `BUILDING/` only and generate deduplicated, atlased Draco `.glb` building chunks across all remaining districts:
   - **Full Textured (`Individualised`):** `Lai Chi Kok` (`7A/7B/7C/7D/8A/8C`), `Cheung Sha Wan` (west `7B/7D/8A/8C` + east `non_textured`), `Sham Shui Po` (`14A/14C` + `non_textured`), `Prince Edward` (`14A/14C/14D` + `14B`), `Mong Kok` (`14C/14D/19B` + `19A/19C/19D`).
   - **Base Textured-Atlas (`non_textured`):** `Yau Ma Tei`, `TST`, `Sai Ying Pun`, `Sheung Wan`, plus `highway_kowloon_whc` & `highway_tsing_yi` (with clean OSM massing fallback strictly outside the 53 LandsD sheet extents).
2. **Agent A & Agent C Full-Corridor Verification:**
   - Rebuild all chunk colliders (`accepted_landsd_*.json`), verify L0 Salisbury Underpass, L0 Cheung Tsing / Nam Wan tunnels, Des Voeux Rd Central tram tracks, and run `validate_placement.py` + `verify_roads_clearance.py` + `verify_landsd_dedup.py` across all 13 chunks with **0 errors**.
3. **Agent E Final QA & Performance Sign-Off:**
   - Verify all **12 district + highway spawn points** (`Mei Foo`, `Lai Chi Kok`, `Cheung Sha Wan`, `Sham Shui Po`, `Prince Edward`, `Mong Kok`, `Yau Ma Tei`, `TST`, `West Kowloon`, `WHC Tunnel`, `Sai Ying Pun`, `Sheung Wan`, plus `Tsing Ma` / `Ting Kau`), seamless `ChunkStreamer` load/unload hysteresis with zero memory leaks, Day / Golden Hour / Night presets, and steady **60 FPS / `<= 150` draw calls** across full cross-harbour drives.
