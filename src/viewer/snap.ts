import * as THREE from 'three';
import type { Hit, Viewport } from './viewport';

export type SnapKind = 'vertex' | 'midpoint' | 'edge' | 'face';

export interface Snap {
  point: THREE.Vector3;
  kind: SnapKind;
  normal: THREE.Vector3;
  hit: Hit;
}

const VERTEX_PX = 12;
const EDGE_PX = 8;

/** Snap a surface hit to the nearest vertex, edge midpoint or edge of the picked triangle. */
export function snapHit(vp: Viewport, hit: Hit, clientX: number, clientY: number, enabled = true): Snap {
  const base: Snap = { point: hit.point.clone(), kind: 'face', normal: hit.normal.clone(), hit };
  if (!enabled) return base;
  const tri = vp.triangleWorld(hit.mesh, hit.faceIndex);
  const cursor = new THREE.Vector2(clientX, clientY);

  let best: { d: number; p: THREE.Vector3 } | null = null;
  for (const v of tri) {
    const d = vp.toScreen(v).distanceTo(cursor);
    if (d < VERTEX_PX && (!best || d < best.d)) best = { d, p: v };
  }
  if (best) return { ...base, point: best.p.clone(), kind: 'vertex' };

  for (let i = 0; i < 3; i++) {
    const mid = tri[i].clone().add(tri[(i + 1) % 3]).multiplyScalar(0.5);
    const d = vp.toScreen(mid).distanceTo(cursor);
    if (d < VERTEX_PX && (!best || d < best.d)) best = { d, p: mid };
  }
  if (best) return { ...base, point: best.p, kind: 'midpoint' };

  // closest point on an edge to the cursor ray
  const ray = new THREE.Raycaster();
  const r = vp.renderer.domElement.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1), vp.camera);
  const tol = vp.worldPerPixel(hit.point) * EDGE_PX;
  let bestEdge: { d: number; p: THREE.Vector3 } | null = null;
  for (let i = 0; i < 3; i++) {
    const onSeg = new THREE.Vector3();
    const d = Math.sqrt(ray.ray.distanceSqToSegment(tri[i], tri[(i + 1) % 3], undefined, onSeg));
    if (d < tol && (!bestEdge || d < bestEdge.d)) bestEdge = { d, p: onSeg };
  }
  if (bestEdge) return { ...base, point: bestEdge.p, kind: 'edge' };
  return base;
}
