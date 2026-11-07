import { describe, expect, it } from 'vitest';
import { volumeAndArea } from '../src/core/meshops';
import {
  buildTopology, edgeChain, faceBoundary, isCorner, faceTriangles, smoothRegion, solveOffset, trianglesVertices, vertexFaces, writeVertices,
} from '../src/core/topology';

/** Axis-aligned closed box [0,sx]×[0,sy]×[0,sz] with outward winding. */
function box(sx = 10, sy = 10, sz = 10): Float32Array {
  const v = [
    [0, 0, 0], [sx, 0, 0], [sx, sy, 0], [0, sy, 0],
    [0, 0, sz], [sx, 0, sz], [sx, sy, sz], [0, sy, sz],
  ];
  const f = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
  ];
  return new Float32Array(f.flatMap((t) => t.flatMap((i) => v[i])));
}

/** Closed n-gon prism (radius r, height h) standing on Z = 0. */
function prism(n: number, r = 10, h = 10): Float32Array {
  const ring = (z: number) => Array.from({ length: n }, (_, i) => [r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), z]);
  const bot = ring(0), top = ring(h);
  const tris: number[][][] = [];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    tris.push([bot[i], bot[j], top[j]], [bot[i], top[j], top[i]]);
    tris.push([[0, 0, h], top[i], top[j]], [[0, 0, 0], bot[j], bot[i]]);
  }
  return new Float32Array(tris.flat(2));
}

/** Triangle index whose normal points along `axis` (0 = x, 1 = y, 2 = z) with sign `s`. */
function triFacing(topo: ReturnType<typeof buildTopology>, axis: number, s: number) {
  for (let t = 0; t < topo.triangles; t++) if (Math.abs(topo.normals[t * 3 + axis] - s) < 1e-6) return t;
  throw new Error('no such triangle');
}

/** Some triangle on the side wall of a prism. */
function wallTriangle(topo: ReturnType<typeof buildTopology>) {
  for (let t = 0; t < topo.triangles; t++) if (Math.abs(topo.normals[t * 3 + 2]) < 0.5) return t;
  throw new Error('no wall');
}

/** Apply an outward offset of `d` to the triangles `tris` (whole faces), like the editor's push/pull. */
function offsetFaces(p: Float32Array, tris: number[], d: number): Float32Array {
  const topo = buildTopology(p);
  const ids: number[] = [];
  const xyz: number[] = [];
  for (const [v, faces] of vertexFaces(topo, tris)) {
    const u = solveOffset(faces.flatMap((f) => [...topo.faceNormal.subarray(f * 3, f * 3 + 3)]));
    ids.push(v);
    xyz.push(...[0, 1, 2].map((k) => topo.verts[v * 3 + k] + d * u[k]));
  }
  const out = new Float32Array(p);
  writeVertices(out, topo, ids, xyz);
  return out;
}

describe('topology', () => {
  it('finds the six planar faces and twelve sharp lines of a box', () => {
    const topo = buildTopology(box());
    expect(topo.faceCount).toBe(6);
    expect(topo.verts.length / 3).toBe(8);
    expect(topo.edgeA.length).toBe(18); // 12 box edges + 6 face diagonals
    expect(topo.sharp.reduce((n, s) => n + s, 0)).toBe(12);
    const top = topo.faceOf[triFacing(topo, 2, 1)];
    expect(faceTriangles(topo, top).length).toBe(2);
    const border = faceBoundary(topo, top);
    expect(border.edges.length).toBe(4);
    expect(border.edges.every((e) => topo.sharp[e])).toBe(true);
    // each box edge ends at a three-way corner, so the chain is just that edge
    expect(edgeChain(topo, border.edges[0])).toEqual({ edges: [border.edges[0]], closed: false });
  });

  it('chains a faceted circle into one closed line and grows a curved wall', () => {
    const n = 48;
    const topo = buildTopology(prism(n));
    expect(topo.faceCount).toBe(n + 2); // two caps + one planar facet per side
    const top = topo.faceOf[triFacing(topo, 2, 1)];
    const rim = faceBoundary(topo, top).edges.filter((e) => topo.sharp[e]);
    expect(rim.length).toBe(n);
    const chain = edgeChain(topo, rim[0]);
    expect(chain.closed).toBe(true);
    expect(chain.edges.length).toBe(n);
    const wallTri = wallTriangle(topo);
    expect(faceTriangles(topo, topo.faceOf[wallTri]).length).toBe(2);
    expect(smoothRegion(topo, wallTri).length).toBe(2 * n);
    // points along the rim are not corners; box corners are
    expect(isCorner(topo, topo.edgeA[rim[0]])).toBe(false);
    expect(isCorner(buildTopology(box()), 0)).toBe(true);
  });

  it('keeps a coarse polygon outline as separate lines', () => {
    const topo = buildTopology(prism(6));
    const top = topo.faceOf[triFacing(topo, 2, 1)];
    const rim = faceBoundary(topo, top).edges.filter((e) => topo.sharp[e]);
    expect(edgeChain(topo, rim[0]).edges.length).toBe(1);
  });

  it('solves exact face offsets at shared corners', () => {
    expect(solveOffset([0, 0, 1])).toEqual([0, 0, 1].map((x) => expect.closeTo(x, 12)));
    expect(solveOffset([1, 0, 0, 0, 0, 1])).toEqual([1, 0, 1].map((x) => expect.closeTo(x, 12)));
    expect(solveOffset([1, 0, 0, 0, 1, 0, 0, 0, 1])).toEqual([1, 1, 1].map((x) => expect.closeTo(x, 12)));
    // arbitrary non-parallel planes: every plane must move by exactly one unit
    const ns = [[0.6, 0, 0.8], [0, 1, 0], [-0.28, 0.96, 0]];
    const flat = ns.flat();
    for (const count of [1, 2, 3]) {
      const d = solveOffset(flat.slice(0, count * 3));
      for (const n of ns.slice(0, count)) expect(d[0] * n[0] + d[1] * n[1] + d[2] * n[2]).toBeCloseTo(1, 10);
    }
  });

  it('push/pull of a box face changes the volume exactly', () => {
    const p = box(10, 20, 30);
    const topo = buildTopology(p);
    const face = (t: number) => [...faceTriangles(topo, topo.faceOf[t])];
    const top = face(triFacing(topo, 2, 1));
    expect(volumeAndArea(offsetFaces(p, top, 2.5)).volume).toBeCloseTo(10 * 20 * 32.5, 6);
    expect(volumeAndArea(offsetFaces(p, top, -12)).volume).toBeCloseTo(10 * 20 * 18, 6);
    // two adjacent faces at once: both planes move outward by the same amount
    const side = face(triFacing(topo, 0, 1));
    expect(volumeAndArea(offsetFaces(p, [...top, ...side], 1)).volume).toBeCloseTo(11 * 20 * 31, 6);
  });

  it('offsets a faceted cylinder wall so every facet moves by the distance', () => {
    const n = 32, r = 10;
    const p = prism(n, r, 5);
    const topo = buildTopology(p);
    const wall = smoothRegion(topo, wallTriangle(topo));
    const out = buildTopology(offsetFaces(p, wall, 1));
    // the apothem (centre to facet) grows by exactly 1
    const apothem = r * Math.cos(Math.PI / n);
    for (let t = 0; t < out.triangles; t++) {
      if (Math.abs(out.normals[t * 3 + 2]) > 0.5) continue;
      const v = trianglesVertices(out, [t])[0];
      const d = out.verts[v * 3] * out.normals[t * 3] + out.verts[v * 3 + 1] * out.normals[t * 3 + 1];
      expect(d).toBeCloseTo(apothem + 1, 4);
    }
  });
});
