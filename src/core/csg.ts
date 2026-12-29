/**
 * Solid-modelling operations backed by Manifold (WASM): booleans, plane splits and exact primitives.
 * Every function takes the initialised Manifold module so this file works in the browser and in Node tests.
 */
import type { Manifold, ManifoldToplevel } from 'manifold-3d';
import { indexMesh } from './meshops';

export type BooleanOp = 'join' | 'cut' | 'intersect';

export class NotSolidError extends Error {
  constructor(what = 'Body') {
    super(`${what} is not a closed, watertight solid. Run Mesh ▸ Repair first, then try again.`);
  }
}

/** Run `fn` and free every Manifold object registered through `keep` afterwards. */
function scoped<T>(fn: (keep: <M extends { delete(): void }>(m: M) => M) => T): T {
  const owned: { delete(): void }[] = [];
  try {
    return fn((m) => { owned.push(m); return m; });
  } finally {
    for (const m of owned) m.delete();
  }
}

export function toManifold(wasm: ManifoldToplevel, positions: Float32Array, what?: string): Manifold {
  const { vertices, indices } = indexMesh(positions, 1e-6);
  try {
    // merge() returns the merged copy; the constructor keeps degenerate triangles unless they are removed here
    const raw = new wasm.Manifold(new wasm.Mesh({ numProp: 3, vertProperties: vertices, triVerts: indices }).merge());
    try {
      return raw.removeDegenerates();
    } finally {
      raw.delete();
    }
  } catch {
    throw new NotSolidError(what);
  }
}

export function fromManifold(m: Manifold): Float32Array {
  const mesh = m.getMesh();
  const np = mesh.numProp;
  const out = new Float32Array(mesh.triVerts.length * 3);
  for (let i = 0; i < mesh.triVerts.length; i++) {
    const v = mesh.triVerts[i] * np;
    out[i * 3] = mesh.vertProperties[v];
    out[i * 3 + 1] = mesh.vertProperties[v + 1];
    out[i * 3 + 2] = mesh.vertProperties[v + 2];
  }
  return out;
}

export function booleanOp(
  wasm: ManifoldToplevel,
  target: Float32Array,
  tools: Float32Array[],
  op: BooleanOp,
): Float32Array {
  return scoped((keep) => {
    let acc = keep(toManifold(wasm, target, 'Target body'));
    for (const t of tools) {
      const tool = keep(toManifold(wasm, t, 'Tool body'));
      acc = keep(op === 'join' ? acc.add(tool) : op === 'cut' ? acc.subtract(tool) : acc.intersect(tool));
    }
    if (acc.status() !== 'NoError') throw new Error(`Boolean failed: ${acc.status()}`);
    return fromManifold(acc);
  });
}

/**
 * Split by the plane n·x = offset. Returns [positive side, negative side]; empty arrays for missing halves.
 * Cut faces are capped so both halves stay watertight.
 */
export function splitByPlane(
  wasm: ManifoldToplevel,
  positions: Float32Array,
  normal: [number, number, number],
  offset: number,
): [Float32Array, Float32Array] {
  return scoped((keep) => {
    const m = keep(toManifold(wasm, positions));
    const [a, b] = m.splitByPlane(normal, offset);
    keep(a);
    keep(b);
    return [a.isEmpty() ? new Float32Array() : fromManifold(a), b.isEmpty() ? new Float32Array() : fromManifold(b)];
  });
}

export type PrimitiveSpec =
  | { kind: 'box'; x: number; y: number; z: number }
  | { kind: 'cylinder'; diameter: number; height: number; segments: number }
  | { kind: 'cone'; bottomDiameter: number; topDiameter: number; height: number; segments: number }
  | { kind: 'sphere'; diameter: number; segments: number }
  | { kind: 'tube'; outerDiameter: number; innerDiameter: number; height: number; segments: number }
  | { kind: 'torus'; majorDiameter: number; minorDiameter: number; segments: number };

/** Primitives are centred on their bounding-box centre at the origin. */
export function makePrimitive(wasm: ManifoldToplevel, spec: PrimitiveSpec): Float32Array {
  const { Manifold, CrossSection } = wasm;
  return scoped((keep) => {
    let m: Manifold;
    switch (spec.kind) {
      case 'box':
        m = keep(Manifold.cube([spec.x, spec.y, spec.z], true));
        break;
      case 'cylinder':
        m = keep(Manifold.cylinder(spec.height, spec.diameter / 2, spec.diameter / 2, spec.segments, true));
        break;
      case 'cone':
        m = keep(
          Manifold.cylinder(spec.height, spec.bottomDiameter / 2, Math.max(0, spec.topDiameter / 2), spec.segments, true),
        );
        break;
      case 'sphere':
        m = keep(Manifold.sphere(spec.diameter / 2, spec.segments));
        break;
      case 'tube': {
        if (spec.innerDiameter >= spec.outerDiameter) throw new Error('Inner diameter must be smaller than outer diameter');
        const outer = keep(Manifold.cylinder(spec.height, spec.outerDiameter / 2, spec.outerDiameter / 2, spec.segments, true));
        const inner = keep(
          Manifold.cylinder(spec.height * 2, spec.innerDiameter / 2, spec.innerDiameter / 2, spec.segments, true),
        );
        m = keep(outer.subtract(inner));
        break;
      }
      case 'torus': {
        if (spec.minorDiameter >= spec.majorDiameter) throw new Error('Tube diameter must be smaller than ring diameter');
        const circle = keep(keep(CrossSection.circle(spec.minorDiameter / 2, spec.segments)).translate(spec.majorDiameter / 2, 0));
        m = keep(Manifold.revolve(circle, spec.segments));
        break;
      }
    }
    if (m.isEmpty()) throw new Error('Primitive has no volume — check the dimensions');
    return fromManifold(m);
  });
}
