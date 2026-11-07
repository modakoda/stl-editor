import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseSTL, writeAsciiSTL, writeBinarySTL } from '../src/core/stl';
import {
  analyzeTopology, computeBounds, flipWinding, repairMesh, splitShells, transformPositions, volumeAndArea,
} from '../src/core/meshops';

/** Axis-aligned closed cube with outward winding. */
export function cube(size = 10, ox = 0, oy = 0, oz = 0): Float32Array {
  const s = size;
  const v = [
    [0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0],
    [0, 0, s], [s, 0, s], [s, s, s], [0, s, s],
  ].map(([x, y, z]) => [x + ox, y + oy, z + oz]);
  const f = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
  ];
  return new Float32Array(f.flatMap((t) => t.flatMap((i) => v[i])));
}

describe('STL I/O', () => {
  it('round-trips binary STL exactly', () => {
    const p = cube(12.345);
    const [solid] = parseSTL(writeBinarySTL([p]));
    expect(solid.positions).toEqual(p);
  });

  it('round-trips ASCII STL exactly', () => {
    const p = new Float32Array(cube(1 / 3, 0.1, -7.77, 1e-3));
    const text = writeAsciiSTL([p], 1, 'my part');
    const [solid] = parseSTL(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(solid.name).toBe('my_part');
    expect(solid.positions).toEqual(p);
  });

  it('scales on export (mm -> inch)', () => {
    const [solid] = parseSTL(writeBinarySTL([cube(25.4)], 1 / 25.4));
    const b = computeBounds(solid.positions);
    expect(b.max[0]).toBeCloseTo(1, 6);
  });

  it('detects binary files whose header starts with "solid"', () => {
    const buf = writeBinarySTL([cube(1)]);
    new Uint8Array(buf).set(new TextEncoder().encode('solid exported-by-cad'));
    expect(parseSTL(buf)[0].positions.length).toBe(12 * 9);
  });

  it('reads the inches fixture (plate with hole + detached cube)', () => {
    const file = readFileSync(new URL('./fixtures/bracket-inches.stl', import.meta.url));
    const [solid] = parseSTL(file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer);
    const b = computeBounds(solid.positions);
    expect(b.min.map((v) => +v.toFixed(5))).toEqual([1, 1, 0]);
    expect(b.max.map((v) => +v.toFixed(5))).toEqual([4.25, 2, 0.5]);
    const t = analyzeTopology(solid.positions);
    expect(t).toMatchObject({ shells: 2, watertight: true });
    // 1 in³ plate − ~0.0245 in³ hole + 0.015625 in³ cube
    expect(volumeAndArea(solid.positions).volume).toBeCloseTo(0.991, 3);
  });

  it('parses multiple ASCII solids', () => {
    const text = writeAsciiSTL([cube(1)], 1, 'a') + writeAsciiSTL([cube(2)], 1, 'b');
    const solids = parseSTL(new TextEncoder().encode(text).buffer as ArrayBuffer);
    expect(solids.map((s) => s.name)).toEqual(['a', 'b']);
  });
});

describe('mesh analysis', () => {
  it('computes volume, area and watertightness', () => {
    const p = cube(10);
    const { volume, area } = volumeAndArea(p);
    expect(volume).toBeCloseTo(1000, 6);
    expect(area).toBeCloseTo(600, 6);
    const t = analyzeTopology(p);
    expect(t).toMatchObject({ triangles: 12, vertices: 8, boundaryEdges: 0, shells: 1, watertight: true });
  });

  it('flags open and inverted meshes', () => {
    const open = cube(10).slice(0, 11 * 9);
    expect(analyzeTopology(open).boundaryEdges).toBe(3);
    expect(volumeAndArea(flipWinding(cube(10))).volume).toBeCloseTo(-1000, 6);
  });

  it('splits shells', () => {
    const two = new Float32Array([...cube(10), ...cube(5, 20, 0, 0)]);
    const shells = splitShells(two);
    expect(shells.length).toBe(2);
    expect(volumeAndArea(shells[1]).volume).toBeCloseTo(125, 6);
  });

  it('keeps volume positive when mirroring', () => {
    const mirrorX = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
    expect(volumeAndArea(transformPositions(cube(10), mirrorX)).volume).toBeCloseTo(1000, 6);
  });

  it('repairs flipped faces and fills holes', () => {
    const p = cube(10);
    p.set(flipWinding(p.slice(0, 9)), 0); // one inverted triangle
    const broken = new Float32Array([...p.slice(0, 10 * 9), ...p.slice(0, 9)]); // remove 2 faces, add duplicate
    const { positions, report } = repairMesh(broken, { fillHoles: true });
    expect(report.removedDuplicates).toBe(1);
    expect(report.filledHoles).toBe(1);
    expect(report.flippedTriangles).toBe(1);
    const t = analyzeTopology(positions);
    expect(t.watertight).toBe(true);
    expect(volumeAndArea(positions).volume).toBeCloseTo(1000, 3);
  });
});
