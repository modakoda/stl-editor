import { beforeAll, describe, expect, it } from 'vitest';
import Module, { type ManifoldToplevel } from 'manifold-3d';
import { booleanOp, makePrimitive, NotSolidError, splitByPlane } from '../src/core/csg';
import { computeBounds, volumeAndArea } from '../src/core/meshops';
import { cube } from './mesh.test';

let wasm: ManifoldToplevel;
beforeAll(async () => {
  wasm = await Module();
  wasm.setup();
});

describe('csg', () => {
  it('creates exact primitives', () => {
    const box = makePrimitive(wasm, { kind: 'box', x: 20, y: 10, z: 5 });
    expect(volumeAndArea(box).volume).toBeCloseTo(1000, 3);
    const b = computeBounds(box);
    expect(b.min).toEqual([-10, -5, -2.5]);
    const cyl = makePrimitive(wasm, { kind: 'cylinder', diameter: 10, height: 10, segments: 256 });
    expect(volumeAndArea(cyl).volume).toBeCloseTo(Math.PI * 25 * 10, 0);
  });

  it('subtracts a hole', () => {
    const block = cube(10);
    const pin = makePrimitive(wasm, { kind: 'box', x: 2, y: 2, z: 30 });
    const moved = pin.map((v, i) => (i % 3 === 2 ? v : v + 5));
    const r = booleanOp(wasm, block, [moved], 'cut');
    expect(volumeAndArea(r).volume).toBeCloseTo(1000 - 40, 3);
  });

  it('splits by plane with capped halves', () => {
    const [top, bottom] = splitByPlane(wasm, cube(10), [0, 0, 1], 3);
    expect(volumeAndArea(top).volume).toBeCloseTo(700, 3);
    expect(volumeAndArea(bottom).volume).toBeCloseTo(300, 3);
  });

  it('closes hairline gaps between triangles', () => {
    // each triangle is off by up to one float32 step at this size, as in STLs written with rounded coordinates
    const gappy = cube(1000).map((v, i) => (v && Math.floor(i / 9) % 2 ? v + 6e-5 : v));
    const [top, bottom] = splitByPlane(wasm, gappy, [0, 0, 1], 300);
    expect(volumeAndArea(top).volume / 7e8).toBeCloseTo(1, 5);
    expect(volumeAndArea(bottom).volume / 3e8).toBeCloseTo(1, 5);
  });

  it('rejects open meshes', () => {
    expect(() => splitByPlane(wasm, cube(10).slice(0, 99), [0, 0, 1], 3)).toThrow(NotSolidError);
  });
});
