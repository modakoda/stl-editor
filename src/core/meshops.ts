/**
 * Pure mesh utilities on triangle soups (Float32Array, 9 floats per triangle).
 * No three.js dependency so they can be unit-tested and reused anywhere.
 */

export interface IndexedMesh {
  vertices: Float32Array;
  indices: Uint32Array;
}

export interface Bounds {
  min: [number, number, number];
  max: [number, number, number];
}

export interface TopologyReport {
  triangles: number;
  vertices: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  inconsistentEdges: number;
  degenerateTriangles: number;
  shells: number;
  watertight: boolean;
}

export interface RepairReport {
  mergedVertices: number;
  removedDegenerate: number;
  removedDuplicates: number;
  flippedTriangles: number;
  filledHoles: number;
}

export function triangleCount(p: Float32Array) {
  return p.length / 9;
}

export function computeBounds(p: Float32Array): Bounds {
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const v = p[i + k];
      if (v < min[k]) min[k] = v;
      if (v > max[k]) max[k] = v;
    }
  }
  return { min, max };
}

/** Column-major 4x4 matrix (three.js Matrix4.elements layout). */
export type Mat4 = ArrayLike<number>;

export function transformPositions(p: Float32Array, m: Mat4): Float32Array {
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i], y = p[i + 1], z = p[i + 2];
    out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  const det =
    m[0] * (m[5] * m[10] - m[9] * m[6]) - m[4] * (m[1] * m[10] - m[9] * m[2]) + m[8] * (m[1] * m[6] - m[5] * m[2]);
  return det < 0 ? flipWinding(out) : out; // mirroring turns triangles inside out
}

export function translatePositions(p: Float32Array, dx: number, dy: number, dz: number): Float32Array {
  const out = new Float32Array(p.length);
  for (let i = 0; i < p.length; i += 3) {
    out[i] = p[i] + dx;
    out[i + 1] = p[i + 1] + dy;
    out[i + 2] = p[i + 2] + dz;
  }
  return out;
}

export function flipWinding(p: Float32Array): Float32Array {
  const out = new Float32Array(p);
  for (let i = 0; i < out.length; i += 9) {
    for (let k = 0; k < 3; k++) {
      out[i + 3 + k] = p[i + 6 + k];
      out[i + 6 + k] = p[i + 3 + k];
    }
  }
  return out;
}

/** Signed volume (mm³) and surface area (mm²). */
export function volumeAndArea(p: Float32Array): { volume: number; area: number } {
  let vol = 0;
  let area = 0;
  for (let i = 0; i < p.length; i += 9) {
    const ax = p[i], ay = p[i + 1], az = p[i + 2];
    const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
    const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
    vol += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx);
  }
  return { volume: vol / 6, area: area / 2 };
}

function nextPow2(n: number) {
  let p = 1;
  while (p < n) p <<= 1;
  return p;
}

/** Weld coincident vertices (within `tol` mm) into an indexed mesh using an open-addressing hash. */
export function indexMesh(p: Float32Array, tol = 1e-5): IndexedMesh {
  const n = p.length / 3;
  const size = nextPow2(Math.max(16, n * 2));
  const mask = size - 1;
  const table = new Int32Array(size).fill(-1);
  const quant = new Float64Array(n * 3);
  const verts = new Float32Array(n * 3);
  const indices = new Uint32Array(n);
  let count = 0;
  const inv = 1 / tol;
  for (let i = 0; i < n; i++) {
    const qx = Math.round(p[i * 3] * inv), qy = Math.round(p[i * 3 + 1] * inv), qz = Math.round(p[i * 3 + 2] * inv);
    let h = (Math.imul(qx | 0, 73856093) ^ Math.imul(qy | 0, 19349663) ^ Math.imul(qz | 0, 83492791)) & mask;
    for (;;) {
      const slot = table[h];
      if (slot === -1) {
        table[h] = count;
        quant[count * 3] = qx; quant[count * 3 + 1] = qy; quant[count * 3 + 2] = qz;
        verts[count * 3] = p[i * 3]; verts[count * 3 + 1] = p[i * 3 + 1]; verts[count * 3 + 2] = p[i * 3 + 2];
        indices[i] = count++;
        break;
      }
      if (quant[slot * 3] === qx && quant[slot * 3 + 1] === qy && quant[slot * 3 + 2] === qz) {
        indices[i] = slot;
        break;
      }
      h = (h + 1) & mask;
    }
  }
  return { vertices: verts.slice(0, count * 3), indices };
}

export function deindex(m: IndexedMesh): Float32Array {
  const out = new Float32Array(m.indices.length * 3);
  for (let i = 0; i < m.indices.length; i++) {
    const v = m.indices[i] * 3;
    out[i * 3] = m.vertices[v];
    out[i * 3 + 1] = m.vertices[v + 1];
    out[i * 3 + 2] = m.vertices[v + 2];
  }
  return out;
}

class UnionFind {
  parent: Uint32Array;
  constructor(n: number) {
    this.parent = new Uint32Array(n);
    for (let i = 0; i < n; i++) this.parent[i] = i;
  }
  find(x: number): number {
    while (this.parent[x] !== x) {
      this.parent[x] = this.parent[this.parent[x]];
      x = this.parent[x];
    }
    return x;
  }
  union(a: number, b: number) {
    const ra = this.find(a), rb = this.find(b);
    if (ra !== rb) this.parent[ra] = rb;
  }
}

/** Undirected edge key; safe for meshes up to ~94M vertices. */
const edgeKey = (a: number, b: number, n: number) => (a < b ? a * n + b : b * n + a);

function isDegenerate(v: Float32Array, a: number, b: number, c: number): boolean {
  if (a === b || b === c || a === c) return true;
  const ux = v[b * 3] - v[a * 3], uy = v[b * 3 + 1] - v[a * 3 + 1], uz = v[b * 3 + 2] - v[a * 3 + 2];
  const wx = v[c * 3] - v[a * 3], wy = v[c * 3 + 1] - v[a * 3 + 1], wz = v[c * 3 + 2] - v[a * 3 + 2];
  const cx = uy * wz - uz * wy, cy = uz * wx - ux * wz, cz = ux * wy - uy * wx;
  return cx * cx + cy * cy + cz * cz < 1e-24;
}

export function analyzeTopology(p: Float32Array): TopologyReport {
  const m = indexMesh(p);
  const nv = m.vertices.length / 3;
  const nt = m.indices.length / 3;
  const count = new Map<number, number>();
  const dirSum = new Map<number, number>();
  const uf = new UnionFind(nv);
  let degenerate = 0;
  for (let t = 0; t < nt; t++) {
    const a = m.indices[t * 3], b = m.indices[t * 3 + 1], c = m.indices[t * 3 + 2];
    if (isDegenerate(m.vertices, a, b, c)) degenerate++;
    uf.union(a, b);
    uf.union(b, c);
    for (const [x, y] of [[a, b], [b, c], [c, a]]) {
      if (x === y) continue;
      const k = edgeKey(x, y, nv);
      count.set(k, (count.get(k) ?? 0) + 1);
      dirSum.set(k, (dirSum.get(k) ?? 0) + (x < y ? 1 : -1));
    }
  }
  let boundary = 0, nonManifold = 0, inconsistent = 0;
  for (const [k, c] of count) {
    if (c === 1) boundary++;
    else if (c > 2) nonManifold++;
    else if (dirSum.get(k) !== 0) inconsistent++;
  }
  const roots = new Set<number>();
  for (let t = 0; t < nt; t++) roots.add(uf.find(m.indices[t * 3]));
  return {
    triangles: nt,
    vertices: nv,
    boundaryEdges: boundary,
    nonManifoldEdges: nonManifold,
    inconsistentEdges: inconsistent,
    degenerateTriangles: degenerate,
    shells: roots.size,
    watertight: boundary === 0 && nonManifold === 0 && inconsistent === 0,
  };
}

/** Split into connected shells (bodies). */
export function splitShells(p: Float32Array): Float32Array[] {
  const m = indexMesh(p);
  const nt = m.indices.length / 3;
  const uf = new UnionFind(m.vertices.length / 3);
  for (let t = 0; t < nt; t++) {
    uf.union(m.indices[t * 3], m.indices[t * 3 + 1]);
    uf.union(m.indices[t * 3 + 1], m.indices[t * 3 + 2]);
  }
  const groups = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) {
    const r = uf.find(m.indices[t * 3]);
    let g = groups.get(r);
    if (!g) groups.set(r, (g = []));
    g.push(t);
  }
  const out: Float32Array[] = [];
  for (const tris of groups.values()) {
    const arr = new Float32Array(tris.length * 9);
    tris.forEach((t, i) => arr.set(p.subarray(t * 9, t * 9 + 9), i * 9));
    out.push(arr);
  }
  return out.sort((a, b) => b.length - a.length);
}

/**
 * Practical STL repair: weld vertices, drop degenerate and duplicate faces, make winding consistent,
 * orient shells outward and (optionally) cap open boundary loops.
 */
export function repairMesh(p: Float32Array, opts: { tolerance?: number; fillHoles?: boolean } = {}): {
  positions: Float32Array;
  report: RepairReport;
} {
  const tol = opts.tolerance ?? 1e-4;
  const m = indexMesh(p, tol);
  const v = m.vertices;
  const nv = v.length / 3;
  const report: RepairReport = {
    mergedVertices: p.length / 3 - nv,
    removedDegenerate: 0,
    removedDuplicates: 0,
    flippedTriangles: 0,
    filledHoles: 0,
  };

  // 1. degenerate + duplicate faces
  const tris: number[] = [];
  const seen = new Set<string>();
  for (let t = 0; t < m.indices.length; t += 3) {
    const a = m.indices[t], b = m.indices[t + 1], c = m.indices[t + 2];
    if (isDegenerate(v, a, b, c)) { report.removedDegenerate++; continue; }
    const key = [a, b, c].sort((x, y) => x - y).join(',');
    if (seen.has(key)) { report.removedDuplicates++; continue; }
    seen.add(key);
    tris.push(a, b, c);
  }

  // 2. consistent winding via BFS over manifold edges
  const nt = tris.length / 3;
  const original = tris.slice();
  const edgeTris = new Map<number, number[]>();
  for (let t = 0; t < nt; t++) {
    for (let e = 0; e < 3; e++) {
      const k = edgeKey(tris[t * 3 + e], tris[t * 3 + ((e + 1) % 3)], nv);
      let l = edgeTris.get(k);
      if (!l) edgeTris.set(k, (l = []));
      l.push(t);
    }
  }
  const hasDirected = (t: number, a: number, b: number) => {
    for (let e = 0; e < 3; e++) if (tris[t * 3 + e] === a && tris[t * 3 + ((e + 1) % 3)] === b) return true;
    return false;
  };
  const flip = (t: number) => {
    const tmp = tris[t * 3 + 1];
    tris[t * 3 + 1] = tris[t * 3 + 2];
    tris[t * 3 + 2] = tmp;
  };
  const visited = new Uint8Array(nt);
  const shellOf = new Int32Array(nt).fill(-1);
  let shellCount = 0;
  for (let start = 0; start < nt; start++) {
    if (visited[start]) continue;
    const queue = [start];
    visited[start] = 1;
    shellOf[start] = shellCount;
    while (queue.length) {
      const t = queue.pop()!;
      for (let e = 0; e < 3; e++) {
        const a = tris[t * 3 + e], b = tris[t * 3 + ((e + 1) % 3)];
        const list = edgeTris.get(edgeKey(a, b, nv))!;
        if (list.length !== 2) continue; // only propagate across clean manifold edges
        const n = list[0] === t ? list[1] : list[0];
        if (visited[n]) continue;
        if (hasDirected(n, a, b)) flip(n);
        visited[n] = 1;
        shellOf[n] = shellCount;
        queue.push(n);
      }
    }
    shellCount++;
  }

  // 3. orient each closed shell outward (positive signed volume)
  const shellVol = new Float64Array(shellCount);
  for (let t = 0; t < nt; t++) {
    const a = tris[t * 3] * 3, b = tris[t * 3 + 1] * 3, c = tris[t * 3 + 2] * 3;
    shellVol[shellOf[t]] +=
      v[a] * (v[b + 1] * v[c + 2] - v[b + 2] * v[c + 1]) -
      v[a + 1] * (v[b] * v[c + 2] - v[b + 2] * v[c]) +
      v[a + 2] * (v[b] * v[c + 1] - v[b + 1] * v[c]);
  }
  for (let t = 0; t < nt; t++) {
    if (shellVol[shellOf[t]] < 0) flip(t);
    if (tris[t * 3 + 1] !== original[t * 3 + 1]) report.flippedTriangles++;
  }

  // 4. cap boundary loops with a centroid fan
  const extraVerts: number[] = [];
  if (opts.fillHoles) {
    const next = new Map<number, number>(); // boundary half-edge b->a (reverse of the open edge)
    for (let t = 0; t < nt; t++) {
      for (let e = 0; e < 3; e++) {
        const a = tris[t * 3 + e], b = tris[t * 3 + ((e + 1) % 3)];
        if (edgeTris.get(edgeKey(a, b, nv))!.length === 1) next.set(b, a);
      }
    }
    const used = new Set<number>();
    for (const startV of next.keys()) {
      if (used.has(startV)) continue;
      const loop: number[] = [];
      let cur = startV;
      while (!used.has(cur) && next.has(cur)) {
        used.add(cur);
        loop.push(cur);
        cur = next.get(cur)!;
      }
      if (cur !== startV || loop.length < 3) continue;
      let cx = 0, cy = 0, cz = 0;
      for (const i of loop) { cx += v[i * 3]; cy += v[i * 3 + 1]; cz += v[i * 3 + 2]; }
      const ci = nv + extraVerts.length / 3;
      extraVerts.push(cx / loop.length, cy / loop.length, cz / loop.length);
      for (let i = 0; i < loop.length; i++) tris.push(loop[i], loop[(i + 1) % loop.length], ci);
      report.filledHoles++;
    }
  }

  const allVerts = extraVerts.length ? new Float32Array([...v, ...extraVerts]) : v;
  return { positions: deindex({ vertices: allVerts, indices: Uint32Array.from(tris) }), report };
}
