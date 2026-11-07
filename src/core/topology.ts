/**
 * Faces, edges and vertices recovered from a triangle soup, for picking and editing sub-elements.
 * A face is a connected planar region; an edge is a chain of sharp segments (the same feature lines
 * the viewport draws); vertices are welded corners. Pure typed-array code, no three.js dependency.
 */
import { indexMesh } from './meshops';

/** Dihedral angle (degrees) above which a mesh edge is a visible line; matches the viewport's feature edges. */
export const FEATURE_ANGLE = 30;
const SHARP_COS = Math.cos((FEATURE_ANGLE * Math.PI) / 180);
/** Edge chains stop at corners that turn more than this (degrees). */
const CHAIN_TURN_COS = Math.cos((60 * Math.PI) / 180);
export const NONE = 0xffffffff;

export interface Topology {
  triangles: number;
  /** Soup corner (triangle * 3 + k) → welded vertex. */
  vid: Uint32Array;
  /** Welded vertex positions, xyz. */
  verts: Float32Array;
  /** Unit triangle normals (zero for degenerate triangles). */
  normals: Float32Array;
  /** Triangle side (triangle * 3 + k, from corner k to k + 1) → undirected edge, or NONE when collapsed. */
  sideEdge: Uint32Array;
  edgeA: Uint32Array;
  edgeB: Uint32Array;
  /** First two triangles on each edge (-1 when missing) and how many triangles use it. */
  edgeT0: Int32Array;
  edgeT1: Int32Array;
  edgeUses: Uint32Array;
  /** Boundary, non-manifold or folded by at least FEATURE_ANGLE. */
  sharp: Uint8Array;
  /** Planar face of each triangle. */
  faceOf: Uint32Array;
  faceCount: number;
  /** Unit normal of each face (from its largest triangle). */
  faceNormal: Float32Array;
  /** Triangles per face (CSR). */
  faceStart: Uint32Array;
  faceTris: Uint32Array;
  /** Corners per vertex (CSR). */
  cornerStart: Uint32Array;
  corners: Uint32Array;
  /** Sharp edges per vertex (CSR). */
  sharpStart: Uint32Array;
  sharpEdges: Uint32Array;
}

function csr(count: number, n: number, keyOf: (i: number, emit: (key: number) => void) => void) {
  const start = new Uint32Array(count + 1);
  for (let i = 0; i < n; i++) keyOf(i, (k) => start[k + 1]++);
  for (let i = 0; i < count; i++) start[i + 1] += start[i];
  const fill = start.slice(0, count);
  const items = new Uint32Array(start[count]);
  for (let i = 0; i < n; i++) keyOf(i, (k) => { items[fill[k]++] = i; });
  return { start, items };
}

export function buildTopology(p: Float32Array): Topology {
  const nt = p.length / 9;
  const { vertices: verts, indices: vid } = indexMesh(p);
  const nv = verts.length / 3;

  const normals = new Float32Array(nt * 3);
  const area = new Float64Array(nt);
  let extent = 0;
  for (let i = 0; i < p.length; i++) extent = Math.max(extent, Math.abs(p[i]));
  for (let t = 0; t < nt; t++) {
    const o = t * 9;
    const ux = p[o + 3] - p[o], uy = p[o + 4] - p[o + 1], uz = p[o + 5] - p[o + 2];
    const wx = p[o + 6] - p[o], wy = p[o + 7] - p[o + 1], wz = p[o + 8] - p[o + 2];
    const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
    const len = Math.hypot(cx, cy, cz);
    area[t] = len / 2;
    if (len > 0) {
      normals[t * 3] = cx / len;
      normals[t * 3 + 1] = cy / len;
      normals[t * 3 + 2] = cz / len;
    }
  }

  // unique undirected edges
  const sideEdge = new Uint32Array(nt * 3).fill(NONE);
  const cap = nt * 3;
  const edgeA = new Uint32Array(cap), edgeB = new Uint32Array(cap);
  const edgeT0 = new Int32Array(cap), edgeT1 = new Int32Array(cap), edgeUses = new Uint32Array(cap);
  const lookup = new Map<number, number>();
  let ne = 0;
  for (let t = 0; t < nt; t++) {
    for (let k = 0; k < 3; k++) {
      const a = vid[t * 3 + k], b = vid[t * 3 + ((k + 1) % 3)];
      if (a === b) continue;
      const key = a < b ? a * nv + b : b * nv + a;
      let e = lookup.get(key);
      if (e === undefined) {
        e = ne++;
        lookup.set(key, e);
        edgeA[e] = Math.min(a, b);
        edgeB[e] = Math.max(a, b);
        edgeT0[e] = t;
        edgeT1[e] = -1;
      } else if (edgeUses[e] === 1) {
        edgeT1[e] = t;
      }
      edgeUses[e]++;
      sideEdge[t * 3 + k] = e;
    }
  }

  const sharp = new Uint8Array(ne);
  for (let e = 0; e < ne; e++) {
    if (edgeUses[e] !== 2) { sharp[e] = 1; continue; }
    const a = edgeT0[e] * 3, b = edgeT1[e] * 3;
    const dot = normals[a] * normals[b] + normals[a + 1] * normals[b + 1] + normals[a + 2] * normals[b + 2];
    if (dot <= SHARP_COS) sharp[e] = 1;
  }

  // planar faces: grow from the largest triangles (most accurate normals) to neighbours lying on the same plane
  const tol = Math.max(extent * 1e-5, 1e-7);
  const order = new Uint32Array(nt);
  for (let t = 0; t < nt; t++) order[t] = t;
  order.sort((a, b) => area[b] - area[a]);
  const faceOf = new Uint32Array(nt).fill(NONE);
  const seedNormals: number[] = [];
  const stack = new Uint32Array(nt);
  let faceCount = 0;
  for (let i = 0; i < nt; i++) {
    const seed = order[i];
    if (faceOf[seed] !== NONE) continue;
    const f = faceCount++;
    faceOf[seed] = f;
    const nx = normals[seed * 3], ny = normals[seed * 3 + 1], nz = normals[seed * 3 + 2];
    seedNormals.push(nx, ny, nz);
    if (area[seed] === 0) continue;
    const d0 = nx * p[seed * 9] + ny * p[seed * 9 + 1] + nz * p[seed * 9 + 2];
    let top = 0;
    stack[top++] = seed;
    while (top) {
      const t = stack[--top];
      for (let k = 0; k < 3; k++) {
        const e = sideEdge[t * 3 + k];
        if (e === NONE || edgeUses[e] !== 2) continue;
        const u = edgeT0[e] === t ? edgeT1[e] : edgeT0[e];
        if (faceOf[u] !== NONE) continue;
        if (nx * normals[u * 3] + ny * normals[u * 3 + 1] + nz * normals[u * 3 + 2] < 0) continue;
        let onPlane = true;
        for (let c = 0; c < 3 && onPlane; c++) {
          const o = u * 9 + c * 3;
          onPlane = Math.abs(nx * p[o] + ny * p[o + 1] + nz * p[o + 2] - d0) <= tol;
        }
        if (!onPlane) continue;
        faceOf[u] = f;
        stack[top++] = u;
      }
    }
  }
  const faces = csr(faceCount, nt, (t, emit) => emit(faceOf[t]));
  const cornersOf = csr(nv, nt * 3, (c, emit) => emit(vid[c]));
  const sharpOf = csr(nv, ne, (e, emit) => { if (sharp[e]) { emit(edgeA[e]); emit(edgeB[e]); } });

  return {
    triangles: nt, vid, verts, normals, sideEdge,
    edgeA: edgeA.slice(0, ne), edgeB: edgeB.slice(0, ne),
    edgeT0: edgeT0.slice(0, ne), edgeT1: edgeT1.slice(0, ne), edgeUses: edgeUses.slice(0, ne), sharp,
    faceOf, faceCount, faceNormal: new Float32Array(seedNormals), faceStart: faces.start, faceTris: faces.items,
    cornerStart: cornersOf.start, corners: cornersOf.items, sharpStart: sharpOf.start, sharpEdges: sharpOf.items,
  };
}

export function faceTriangles(topo: Topology, face: number): Uint32Array {
  return topo.faceTris.subarray(topo.faceStart[face], topo.faceStart[face + 1]);
}

/** Triangles of the smooth surface around `tri`, bounded by sharp edges (e.g. a whole cylinder wall). */
export function smoothRegion(topo: Topology, tri: number): number[] {
  const seen = new Uint8Array(topo.triangles);
  const out = [tri];
  seen[tri] = 1;
  for (let i = 0; i < out.length; i++) {
    const t = out[i];
    for (let k = 0; k < 3; k++) {
      const e = topo.sideEdge[t * 3 + k];
      if (e === NONE || topo.sharp[e]) continue;
      const u = topo.edgeT0[e] === t ? topo.edgeT1[e] : topo.edgeT0[e];
      if (u >= 0 && !seen[u]) { seen[u] = 1; out.push(u); }
    }
  }
  return out;
}

/** Edges on the border of a face, each with a triangle side inside the face that refers to it. */
export function faceBoundary(topo: Topology, face: number): { edges: number[]; sides: number[] } {
  const edges: number[] = [];
  const sides: number[] = [];
  for (const t of faceTriangles(topo, face)) {
    for (let k = 0; k < 3; k++) {
      const e = topo.sideEdge[t * 3 + k];
      if (e === NONE) continue;
      const other = topo.edgeT0[e] === t ? topo.edgeT1[e] : topo.edgeT0[e];
      if (topo.edgeUses[e] === 2 && topo.faceOf[other] === face) continue;
      edges.push(e);
      sides.push(t * 3 + k);
    }
  }
  return { edges, sides };
}

const otherEnd = (topo: Topology, e: number, v: number) => (topo.edgeA[e] === v ? topo.edgeB[e] : topo.edgeA[e]);

/** Whether a line running a → b → c continues smoothly through b. */
function continues(topo: Topology, a: number, b: number, c: number) {
  const p = topo.verts;
  const ux = p[b * 3] - p[a * 3], uy = p[b * 3 + 1] - p[a * 3 + 1], uz = p[b * 3 + 2] - p[a * 3 + 2];
  const wx = p[c * 3] - p[b * 3], wy = p[c * 3 + 1] - p[b * 3 + 1], wz = p[c * 3 + 2] - p[b * 3 + 2];
  const len = Math.hypot(ux, uy, uz) * Math.hypot(wx, wy, wz);
  return len > 0 && (ux * wx + uy * wy + uz * wz) / len >= CHAIN_TURN_COS;
}

/** A vertex where lines end, meet or turn — not a point along one smooth line (e.g. a circle). */
export function isCorner(topo: Topology, v: number): boolean {
  const s = topo.sharpStart[v];
  const n = topo.sharpStart[v + 1] - s;
  if (n !== 2) return n > 0;
  const a = otherEnd(topo, topo.sharpEdges[s], v), c = otherEnd(topo, topo.sharpEdges[s + 1], v);
  return !continues(topo, a, v, c);
}

/** The line through `edge`: sharp segments chained through vertices where exactly two of them meet. */
export function edgeChain(topo: Topology, edge: number): { edges: number[]; closed: boolean } {
  if (!topo.sharp[edge]) return { edges: [edge], closed: false };
  const { edgeA, edgeB, sharpStart, sharpEdges } = topo;
  const other = (e: number, v: number) => otherEnd(topo, e, v);
  /** Follow the chain away from `edge` through vertex `v`; true when it comes back around. */
  const walk = (v: number, out: number[]) => {
    let e = edge, cur = v;
    for (let guard = 0; guard < edgeA.length; guard++) {
      const s = sharpStart[cur];
      if (sharpStart[cur + 1] - s !== 2) return false;
      const next = sharpEdges[s] === e ? sharpEdges[s + 1] : sharpEdges[s];
      if (next === edge) return true;
      const nextV = other(next, cur);
      if (!continues(topo, other(e, cur), cur, nextV)) return false;
      out.push(next);
      e = next;
      cur = nextV;
    }
    return false;
  };
  const forward: number[] = [];
  if (walk(edgeB[edge], forward)) return { edges: [edge, ...forward], closed: true };
  const backward: number[] = [];
  walk(edgeA[edge], backward);
  return { edges: [...backward.reverse(), edge, ...forward], closed: false };
}

export function trianglesVertices(topo: Topology, tris: ArrayLike<number>): number[] {
  const set = new Set<number>();
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    set.add(topo.vid[t * 3]).add(topo.vid[t * 3 + 1]).add(topo.vid[t * 3 + 2]);
  }
  return [...set];
}

export function edgesVertices(topo: Topology, edges: number[]): number[] {
  const set = new Set<number>();
  for (const e of edges) set.add(topo.edgeA[e]).add(topo.edgeB[e]);
  return [...set];
}

/** Distinct planar faces touching each vertex of `tris`. */
export function vertexFaces(topo: Topology, tris: ArrayLike<number>): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (let i = 0; i < tris.length; i++) {
    const t = tris[i];
    const f = topo.faceOf[t];
    for (let k = 0; k < 3; k++) {
      const v = topo.vid[t * 3 + k];
      const list = out.get(v);
      if (!list) out.set(v, [f]);
      else if (!list.includes(f)) list.push(f);
    }
  }
  return out;
}

/** Eigen-decomposition of a symmetric 3×3 matrix (row-major) by cyclic Jacobi rotations. */
function eigenSym3(m: number[]): { values: number[]; vectors: number[][] } {
  const a = m.slice();
  const v = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (let sweep = 0; sweep < 50; sweep++) {
    if (a[1] * a[1] + a[2] * a[2] + a[5] * a[5] < 1e-30) break;
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]]) {
      const apq = a[p * 3 + q];
      if (Math.abs(apq) < 1e-300) continue;
      const theta = (a[q * 3 + q] - a[p * 3 + p]) / (2 * apq);
      const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1), s = t * c;
      for (let k = 0; k < 3; k++) {
        const kp = a[k * 3 + p], kq = a[k * 3 + q];
        a[k * 3 + p] = c * kp - s * kq;
        a[k * 3 + q] = s * kp + c * kq;
      }
      for (let k = 0; k < 3; k++) {
        const pk = a[p * 3 + k], qk = a[q * 3 + k];
        a[p * 3 + k] = c * pk - s * qk;
        a[q * 3 + k] = s * pk + c * qk;
      }
      for (let k = 0; k < 3; k++) {
        const kp = v[k * 3 + p], kq = v[k * 3 + q];
        v[k * 3 + p] = c * kp - s * kq;
        v[k * 3 + q] = s * kp + c * kq;
      }
    }
  }
  return { values: [a[0], a[4], a[8]], vectors: [0, 1, 2].map((c) => [v[c], v[3 + c], v[6 + c]]) };
}

/**
 * Displacement of a vertex that moves every plane through it (unit normals, xyz…) outward by exactly 1.
 * Least squares d·nᵢ = 1, minimum-norm when under-determined: one face → its normal, a box edge → n₁ + n₂.
 */
export function solveOffset(normals: ArrayLike<number>): [number, number, number] {
  const m = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  const b = [0, 0, 0];
  for (let i = 0; i < normals.length; i += 3) {
    for (let r = 0; r < 3; r++) {
      b[r] += normals[i + r];
      for (let c = 0; c < 3; c++) m[r * 3 + c] += normals[i + r] * normals[i + c];
    }
  }
  const { values, vectors } = eigenSym3(m);
  const max = Math.max(...values);
  const out: [number, number, number] = [0, 0, 0];
  if (!(max > 0)) return out;
  for (let k = 0; k < 3; k++) {
    if (values[k] <= max * 1e-9) continue;
    const vk = vectors[k];
    const s = (vk[0] * b[0] + vk[1] * b[1] + vk[2] * b[2]) / values[k];
    out[0] += s * vk[0];
    out[1] += s * vk[1];
    out[2] += s * vk[2];
  }
  return out;
}

/** Write new positions (xyz per id) for welded vertices into every soup corner that uses them. */
export function writeVertices(out: Float32Array, topo: Topology, ids: ArrayLike<number>, xyz: ArrayLike<number>) {
  for (let i = 0; i < ids.length; i++) {
    const v = ids[i];
    for (let j = topo.cornerStart[v]; j < topo.cornerStart[v + 1]; j++) {
      const c = topo.corners[j] * 3;
      out[c] = xyz[i * 3];
      out[c + 1] = xyz[i * 3 + 1];
      out[c + 2] = xyz[i * 3 + 2];
    }
  }
}

// ---- finding elements again after the mesh is rebuilt -------------------------------------------

type Vec3 = ArrayLike<number>;

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** Squared distance from `p` to the closest point of triangle abc (Ericson, Real-Time Collision Detection 5.1.5). */
function triangleDistSq(p: Vec3, a: Vec3, b: Vec3, c: Vec3): number {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], ac = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const at = (u: number, v: number) => {
    const x = a[0] + ab[0] * u + ac[0] * v - p[0], y = a[1] + ab[1] * u + ac[1] * v - p[1], z = a[2] + ab[2] * u + ac[2] * v - p[2];
    return x * x + y * y + z * z;
  };
  const d1 = dot3(ab, ap), d2 = dot3(ac, ap);
  if (d1 <= 0 && d2 <= 0) return at(0, 0);
  const bp = [p[0] - b[0], p[1] - b[1], p[2] - b[2]];
  const d3 = dot3(ab, bp), d4 = dot3(ac, bp);
  if (d3 >= 0 && d4 <= d3) return at(1, 0);
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) return at(d1 / (d1 - d3), 0);
  const cp = [p[0] - c[0], p[1] - c[1], p[2] - c[2]];
  const d5 = dot3(ab, cp), d6 = dot3(ac, cp);
  if (d6 >= 0 && d5 <= d6) return at(0, 1);
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) return at(0, d2 / (d2 - d6));
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return at(1 - w, w);
  }
  const denom = 1 / (va + vb + vc);
  return at(vb * denom, vc * denom);
}

const vertexAt = (topo: Topology, v: number) => topo.verts.subarray(v * 3, v * 3 + 3);
const triDistSq = (topo: Topology, t: number, p: Vec3) =>
  triangleDistSq(p, vertexAt(topo, topo.vid[t * 3]), vertexAt(topo, topo.vid[t * 3 + 1]), vertexAt(topo, topo.vid[t * 3 + 2]));

/**
 * A triangle of the planar face in the plane through `point` with unit `normal`: the one nearest the point
 * when several faces share the plane (so it still works if the face's outline changed). -1 when none does.
 */
export function findFace(topo: Topology, point: Vec3, normal: Vec3, tol: number): number {
  let best = -1, bestD = Infinity;
  for (let f = 0; f < topo.faceCount; f++) {
    const n = topo.faceNormal.subarray(f * 3, f * 3 + 3);
    if (dot3(n, normal) < 0.9999) continue;
    const tris = faceTriangles(topo, f);
    const v0 = vertexAt(topo, topo.vid[tris[0] * 3]);
    if (Math.abs(n[0] * (point[0] - v0[0]) + n[1] * (point[1] - v0[1]) + n[2] * (point[2] - v0[2])) > tol) continue;
    for (const t of tris) {
      const d = triDistSq(topo, t, point);
      if (d < bestD) { bestD = d; best = t; }
    }
  }
  return best;
}

/** The triangle within `tol` of `point` facing roughly along `normal`, or -1. */
export function findTriangle(topo: Topology, point: Vec3, normal: Vec3, tol: number): number {
  let best = -1, bestD = tol * tol;
  for (let t = 0; t < topo.triangles; t++) {
    if (dot3(topo.normals.subarray(t * 3, t * 3 + 3), normal) < 0.5) continue;
    const d = triDistSq(topo, t, point);
    if (d <= bestD) { bestD = d; best = t; }
  }
  return best;
}

/** A triangle side on the sharp edge through `point` running along unit `dir`, or -1. */
export function findEdgeSide(topo: Topology, point: Vec3, dir: Vec3, tol: number): number {
  let best = -1, bestD = tol * tol;
  for (let e = 0; e < topo.edgeA.length; e++) {
    if (!topo.sharp[e]) continue;
    const a = vertexAt(topo, topo.edgeA[e]), b = vertexAt(topo, topo.edgeB[e]);
    const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const len2 = dot3(ab, ab);
    if (!len2 || Math.abs(dot3(ab, dir)) < 0.9999 * Math.sqrt(len2)) continue;
    const s = Math.max(0, Math.min(1, ((point[0] - a[0]) * ab[0] + (point[1] - a[1]) * ab[1] + (point[2] - a[2]) * ab[2]) / len2));
    const x = a[0] + ab[0] * s - point[0], y = a[1] + ab[1] * s - point[1], z = a[2] + ab[2] * s - point[2];
    const d = x * x + y * y + z * z;
    if (d > bestD) continue;
    const t = topo.edgeT0[e];
    for (let k = 0; k < 3; k++) {
      if (topo.sideEdge[t * 3 + k] === e) { bestD = d; best = t * 3 + k; }
    }
  }
  return best;
}

/** A soup corner of the vertex within `tol` of `point`, or -1. */
export function findVertexCorner(topo: Topology, point: Vec3, tol: number): number {
  let best = -1, bestD = tol * tol;
  const nv = topo.verts.length / 3;
  for (let v = 0; v < nv; v++) {
    const p = vertexAt(topo, v);
    const x = p[0] - point[0], y = p[1] - point[1], z = p[2] - point[2];
    const d = x * x + y * y + z * z;
    if (d <= bestD && topo.cornerStart[v + 1] > topo.cornerStart[v]) { bestD = d; best = topo.corners[topo.cornerStart[v]]; }
  }
  return best;
}
