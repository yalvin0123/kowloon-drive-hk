import RAPIER from '@dimforge/rapier3d-compat';
import * as THREE from 'three';

export type SurfaceKind = 'asphalt' | 'kerb' | 'barrier' | 'building';

export class RapierWorld {
  public world!: RAPIER.World;
  private chunkHandles = new Map<string, RAPIER.Collider[]>();
  private surfaceByHandle = new Map<number, SurfaceKind>();
  private safetyFloorHandle = -1;

  public async init(): Promise<void> {
    await RAPIER.init();
    this.world = new RAPIER.World({ x: 0.0, y: -9.81, z: 0.0 });
    // Deep safety floor below WHC subsea tunnel (-32m) so nothing can fall forever
    const floorBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(0, -52.0, 0),
    );
    const floorCol = this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(22000, 1.0, 22000).setFriction(0.9),
      floorBody,
    );
    this.safetyFloorHandle = floorCol.handle;
    this.surfaceByHandle.set(floorCol.handle, 'asphalt');
  }

  public getSurface(colliderHandle: number): SurfaceKind {
    return this.surfaceByHandle.get(colliderHandle) ?? 'asphalt';
  }

  public createKinematicBox(hx: number, hy: number, hz: number): RAPIER.RigidBody {
    const rb = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, -100, 0),
    );
    const col = this.world.createCollider(
      RAPIER.ColliderDesc.cuboid(hx, hy, hz).setFriction(0.25).setRestitution(0.15),
      rb,
    );
    this.surfaceByHandle.set(col.handle, 'barrier');
    return rb;
  }

  public setKinematicPose(rb: RAPIER.RigidBody, x: number, y: number, z: number, yaw: number): void {
    const s = Math.sin(yaw * 0.5);
    const c = Math.cos(yaw * 0.5);
    rb.setNextKinematicTranslation({ x, y, z });
    rb.setNextKinematicRotation({ x: 0, y: s, z: 0, w: c });
  }

  public mountChunkColliders(chunkId: string, sceneRoot: THREE.Object3D): number {
    this.unmountChunkColliders(chunkId);
    const handles: RAPIER.Collider[] = [];
    const counts: Record<SurfaceKind, number> = { asphalt: 0, kerb: 0, barrier: 0, building: 0 };
    sceneRoot.updateMatrixWorld(true);

    const tmpV = new THREE.Vector3();
    sceneRoot.traverse((obj) => {
      if (!(obj as THREE.Mesh).isMesh) return;
      const mesh = obj as THREE.Mesh;
      const nm = mesh.name.toUpperCase();
      let kind: SurfaceKind = 'asphalt';
      let friction = 1.05;
      if (nm.includes('COL_KERB')) {
        kind = 'kerb';
        friction = 0.72;
      } else if (nm.includes('COL_BARRIER')) {
        // B090: Smooth barrier scraping without snagging
        kind = 'barrier';
        friction = 0.14;
      } else if (nm.includes('COL_BUILDING')) {
        kind = 'building';
        friction = 0.16;
      }

      const geo = mesh.geometry;
      const posAttr = geo.attributes.position;
      if (!posAttr || posAttr.count < 3) return;

      const verts = new Float32Array(posAttr.count * 3);
      for (let i = 0; i < posAttr.count; i++) {
        tmpV.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
        verts[i * 3] = tmpV.x;
        verts[i * 3 + 1] = tmpV.y;
        verts[i * 3 + 2] = tmpV.z;
      }

      let indices: Uint32Array;
      if (geo.index) {
        indices = new Uint32Array(geo.index.array);
      } else {
        indices = new Uint32Array(posAttr.count);
        for (let i = 0; i < posAttr.count; i++) indices[i] = i;
      }
      if (indices.length < 3) return;

      try {
        const desc = RAPIER.ColliderDesc.trimesh(verts, indices)
          .setFriction(friction)
          .setRestitution(kind === 'barrier' || kind === 'building' ? 0.06 : 0.02);
        const col = this.world.createCollider(desc);
        handles.push(col);
        this.surfaceByHandle.set(col.handle, kind);
        counts[kind]++;
      } catch {
        // Skip degenerate trimeshes safely
      }
    });

    this.chunkHandles.set(chunkId, handles);
    console.info(`[Rapier] Mounted ${chunkId}:`, counts);
    return handles.length;
  }

  public unmountChunkColliders(chunkId: string): void {
    const handles = this.chunkHandles.get(chunkId);
    if (!handles) return;
    for (const c of handles) {
      this.surfaceByHandle.delete(c.handle);
      this.world.removeCollider(c, false);
    }
    this.chunkHandles.delete(chunkId);
  }

  public step(dt: number): void {
    this.world.timestep = dt;
    this.world.step();
  }

  public isSafetyFloor(handle: number): boolean {
    return handle === this.safetyFloorHandle;
  }
}
