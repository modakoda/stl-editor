import { describe, expect, it } from 'vitest';
import type { App } from '../src/app';
import '../src/commands/mesh';
import '../src/commands/transform';
import { Doc, sameBody, touchedBetween } from '../src/core/doc';
import type { Parameter } from '../src/core/params';
import { buildTopology, findEdgeSide, findFace, findTriangle, findVertexCorner } from '../src/core/topology';
import { canEdit, recompute, run, type Change } from '../src/timeline';

const tri = (x: number) => new Float32Array([x, 0, 0, x + 1, 0, 0, x, 1, 0]);

/** A document with the parts of the app that ops use. */
function setup() {
  const doc = new Doc();
  return { doc, app: { doc } as unknown as App };
}

async function change(app: App, c: Change) {
  const r = await recompute(app, c);
  if (typeof r === 'string') throw new Error(r);
  app.doc.rewrite(r.steps, r.cursor, r.label);
}

const move = (ids: string[], dx: number, dy = 0) => ({ ids, dx, dy, dz: 0, copy: false });

describe('timeline', () => {
  it('records what each step touched', () => {
    const { doc } = setup();
    const a = doc.addBody(tri(0), 'A');
    doc.commit('Create A');
    const b = doc.addBody(tri(5), 'B');
    a.position.x += 1;
    doc.commit('B');
    expect(doc.steps[2].touched.sort()).toEqual([a.id, b.id].sort());
    expect(touchedBetween(doc.steps[2].bodies, doc.steps[2].bodies)).toEqual([]);
    expect(sameBody(doc.steps[1].bodies[0], doc.steps[2].bodies[0])).toBe(false);
  });

  it('recomputes later steps after editing an earlier one', async () => {
    const { doc, app } = setup();
    const b = doc.addBody(tri(0), 'T');
    doc.commit('Create');
    await run(app, 'move', move([b.id], 10), 'Move');
    await run(app, 'move', move([b.id], 0, 5), 'Move again');
    expect(canEdit(doc.steps[2])).toBe(true);

    await change(app, { kind: 'edit', index: 2, params: move([b.id], 20) });
    expect(doc.bodies[0].position.x).toBeCloseTo(20.5);
    expect(doc.bodies[0].position.y).toBeCloseTo(5.5);
    expect(doc.steps.map((s) => s.label)).toEqual(['Start', 'Create', 'Move', 'Move again']);

    doc.undo(); // the edit as a whole
    expect(doc.bodies[0].position.x).toBeCloseTo(10.5);
    expect(doc.steps[2].op!.params.dx).toBe(10);
  });

  it('removes a step and replays the rest without it', async () => {
    const { doc, app } = setup();
    const b = doc.addBody(tri(0), 'T');
    doc.commit('Create');
    await run(app, 'move', move([b.id], 10), 'Move');
    await run(app, 'move', move([b.id], 0, 5), 'Move again');
    await change(app, { kind: 'remove', index: 2 });
    expect(doc.steps.map((s) => s.label)).toEqual(['Start', 'Create', 'Move again']);
    expect(doc.bodies[0].position.toArray().map((v) => +v.toFixed(6))).toEqual([0.5, 5.5, 0]);
    expect(doc.undoLabel).toBe('Remove Move');
  });

  it('keeps steps whose bodies did not change, and flags steps that lost theirs', async () => {
    const { doc, app } = setup();
    const a = doc.addBody(tri(0), 'A');
    const b = doc.addBody(tri(5), 'B');
    doc.commit('Create');
    await run(app, 'duplicate', { ids: [a.id] }, 'Duplicate');
    const copy = doc.steps[2].op!.params.created[0].id as string;
    await run(app, 'move', move([copy], 3), 'Move copy');
    await run(app, 'flip', { ids: [b.id] }, 'Flip B');
    const flipped = doc.get(b.id)!.geometry;

    await change(app, { kind: 'remove', index: 2 });
    expect(doc.get(copy)).toBeUndefined();
    expect(doc.steps[2].error).toMatch(/no longer exists/);
    expect(doc.steps[3].error).toBeUndefined();
    expect(doc.get(b.id)!.geometry).toBe(flipped); // not recomputed: its input didn't change

    doc.undo();
    expect(doc.get(copy)!.position.x).toBeCloseTo(3.5);
  });

  it('re-creates bodies with the same ids, so later steps still find them', async () => {
    const { doc, app } = setup();
    const a = doc.addBody(tri(0), 'A');
    doc.commit('Create');
    await run(app, 'move', { ...move([a.id], 1), copy: true }, 'Copy');
    const copy = doc.steps[2].op!.params.created[0];
    await run(app, 'move', move([copy.id], 0, 7), 'Move copy');
    await change(app, { kind: 'edit', index: 2, params: { ...doc.steps[2].op!.params, dx: 4 } });
    const c = doc.get(copy.id)!;
    expect(c.color).toBe(copy.color);
    expect([c.position.x, c.position.y]).toEqual([4.5, 7.5]);
  });

  it('replays a direct placement change exactly, or as the same offset after earlier moves', async () => {
    const { doc, app } = setup();
    const b = doc.addBody(tri(0), 'T');
    doc.commit('Create');
    await run(app, 'move', move([b.id], 1), 'Move');
    const { commitPlacement } = await import('../src/commands/transform');
    const body = doc.get(b.id)!;
    body.position.z = 2;
    body.quaternion.set(0, 0, Math.SQRT1_2, Math.SQRT1_2);
    commitPlacement(app, [b.id], 'Rotate');
    const exact = doc.get(b.id)!.quaternion.toArray();

    await change(app, { kind: 'edit', index: 2, params: move([b.id], 6) });
    const moved = doc.get(b.id)!;
    expect(moved.position.toArray()).toEqual([6.5, 0.5, 2]);
    expect(moved.quaternion.toArray()).toEqual(exact);
  });
});

describe('parameters in the timeline', () => {
  const width = (expr: string): Parameter => ({ name: 'width', unit: 'mm', expr });
  const linked = (expr: string) => ({ dx: { expr, kind: 'length' as const, unit: 'mm' as const } });

  async function setParams(app: App, parameters: Parameter[], label = 'Change', rename?: [string, string]) {
    const r = await recompute(app, { kind: 'parameters', parameters, label, rename });
    if (typeof r === 'string') throw new Error(r);
    app.doc.rewrite(r.steps, r.cursor, r.label, parameters);
  }

  it('recomputes the steps that use a parameter when it changes', async () => {
    const { doc, app } = setup();
    const a = doc.addBody(tri(0), 'A');
    const b = doc.addBody(tri(5), 'B');
    doc.commit('Create');
    await setParams(app, [width('10')], 'Add width');
    await run(app, 'move', move([a.id], 10), 'Move A', linked('width'));
    await run(app, 'move', move([b.id], 3), 'Move B');
    await run(app, 'move', move([a.id], 0, 20), 'Move A up', { dy: { expr: 'width * 2', kind: 'length', unit: 'mm' } });
    const bGeometry = doc.get(b.id)!.geometry;
    expect(doc.steps[2].op!.exprs).toEqual(linked('width'));
    expect(doc.steps[3].op!.exprs).toBeUndefined();

    await setParams(app, [width('25')], 'Change width');
    expect(doc.get(a.id)!.position.toArray().map((v) => +v.toFixed(6))).toEqual([25.5, 50.5, 0]);
    expect(doc.steps[2].op!.params.dx).toBe(25);
    expect(doc.steps[4].op!.params.dy).toBe(50);
    expect(doc.get(b.id)!.geometry).toBe(bGeometry);
    expect(doc.get(b.id)!.position.x).toBeCloseTo(8.5);
  });

  it('undoes parameter changes one at a time', async () => {
    const { doc, app } = setup();
    const a = doc.addBody(tri(0), 'A');
    doc.commit('Create');
    await setParams(app, [width('10')], 'Add width');
    await run(app, 'move', move([a.id], 10), 'Move', linked('width'));
    await setParams(app, [width('20')], 'Width 20');
    await setParams(app, [width('30')], 'Width 30');
    expect(doc.get(a.id)!.position.x).toBeCloseTo(30.5);

    expect(doc.undoLabel).toBe('Width 30');
    doc.undo();
    expect(doc.parameters[0].expr).toBe('20');
    expect(doc.get(a.id)!.position.x).toBeCloseTo(20.5);
    expect(doc.undoLabel).toBe('Width 20');
    doc.undo();
    expect(doc.parameters[0].expr).toBe('10');
    expect(doc.get(a.id)!.position.x).toBeCloseTo(10.5);
    expect(doc.undoLabel).toBe('Move'); // the step before the changes, not 'Add width' (a step came in between)
  });

  it('renames a parameter in the steps that use it', async () => {
    const { doc, app } = setup();
    const a = doc.addBody(tri(0), 'A');
    doc.commit('Create');
    await setParams(app, [width('10')]);
    await run(app, 'move', move([a.id], 15), 'Move', linked('width / 2 + width'));
    const moved = doc.steps[2];
    await setParams(app, [{ name: 'w', unit: 'mm', expr: '10' }], 'Rename', ['width', 'w']);
    expect(doc.steps[2].op!.exprs!.dx.expr).toBe('w / 2 + w');
    expect(doc.steps[2].bodies).toBe(moved.bodies); // same values: nothing recomputed
    await setParams(app, [{ name: 'w', unit: 'mm', expr: '4' }]);
    expect(doc.get(a.id)!.position.x).toBeCloseTo(6.5);
  });

  it('skips steps whose expressions stop working, and brings them back', async () => {
    const { doc, app } = setup();
    const a = doc.addBody(tri(0), 'A');
    doc.commit('Create');
    await setParams(app, [width('10')]);
    await run(app, 'move', move([a.id], 10), 'Move', linked('width'));
    await setParams(app, [{ name: 'width', unit: 'deg', expr: '10' }]);
    expect(doc.steps[2].error).toMatch(/Expected a length/);
    expect(doc.get(a.id)!.position.x).toBeCloseTo(0.5);
    await setParams(app, [width('12')]);
    expect(doc.steps[2].error).toBeUndefined();
    expect(doc.get(a.id)!.position.x).toBeCloseTo(12.5);
  });

  it('keeps linked expressions when a step is edited from its dialog', async () => {
    const { doc, app } = setup();
    const a = doc.addBody(tri(0), 'A');
    doc.commit('Create');
    await setParams(app, [width('10')]);
    await run(app, 'move', move([a.id], 10), 'Move', linked('width'));
    await change(app, { kind: 'edit', index: 2, params: move([a.id], 10, 3), exprs: { ...linked('width'), copy: { expr: 'width', kind: 'length', unit: 'mm' } } });
    expect(doc.steps[2].op!.exprs).toEqual(linked('width')); // `copy` isn't a number of the step: dropped
    await change(app, { kind: 'edit', index: 2, params: move([a.id], 7) });
    expect(doc.steps[2].op!.exprs).toBeUndefined();
  });
});

/** Axis-aligned closed box [0,s]³ with outward winding. */
function cube(s = 10): Float32Array {
  const v = [[0, 0, 0], [s, 0, 0], [s, s, 0], [0, s, 0], [0, 0, s], [s, 0, s], [s, s, s], [0, s, s]];
  const f = [
    [0, 2, 1], [0, 3, 2], [4, 5, 6], [4, 6, 7], [0, 1, 5], [0, 5, 4],
    [1, 2, 6], [1, 6, 5], [2, 3, 7], [2, 7, 6], [3, 0, 4], [3, 4, 7],
  ];
  return new Float32Array(f.flatMap((t) => t.flatMap((i) => v[i])));
}

describe('finding elements again', () => {
  const topo = buildTopology(cube());

  it('finds a face by its plane, even from a point outside its outline', () => {
    const t = findFace(topo, [5, 5, 10], [0, 0, 1], 1e-3);
    expect(topo.normals[t * 3 + 2]).toBeCloseTo(1);
    expect(findFace(topo, [50, 50, 10], [0, 0, 1], 1e-3)).toBeGreaterThanOrEqual(0);
    expect(findFace(topo, [5, 5, 11], [0, 0, 1], 1e-3)).toBe(-1); // not on any top plane
  });

  it('finds triangles, edges and vertices by position', () => {
    expect(findTriangle(topo, [5, 0, 5], [0, -1, 0], 1e-3)).toBeGreaterThanOrEqual(0);
    expect(findTriangle(topo, [5, 1, 5], [0, -1, 0], 1e-3)).toBe(-1);
    const side = findEdgeSide(topo, [5, 0, 10], [1, 0, 0], 1e-3);
    expect(side).toBeGreaterThanOrEqual(0);
    expect(findEdgeSide(topo, [5, 0, 10], [0, 1, 0], 1e-3)).toBe(-1); // wrong direction
    const corner = findVertexCorner(topo, [10, 10, 10], 1e-3);
    expect(Array.from(topo.verts.subarray(topo.vid[corner] * 3, topo.vid[corner] * 3 + 3))).toEqual([10, 10, 10]);
  });
});
