import * as THREE from 'three';
import type { App } from '../app';
import type { Body } from '../core/doc';
import { transformPositions } from '../core/meshops';
import { bodiesOf, complete, defineOp, run, spawn, titled, type NewBody, type StepEdit } from '../timeline';
import type { CommandHandle, Values } from '../ui/command';

type Pivot = 'body' | 'selection' | 'origin' | 'custom';

const PIVOTS: [string, string][] = [
  ['body', 'Each body centre'],
  ['selection', 'Selection centre'],
  ['origin', 'World origin'],
  ['custom', 'Custom point'],
];

interface PivotParams {
  pivot: string;
  px: number;
  py: number;
  pz: number;
}

function pivotFor(app: App, body: Body, p: PivotParams, all: Body[]): THREE.Vector3 {
  switch (p.pivot as Pivot) {
    case 'body': return app.doc.worldBox(body).getCenter(new THREE.Vector3());
    case 'selection': return app.doc.boxOf(all).getCenter(new THREE.Vector3());
    case 'origin': return new THREE.Vector3();
    case 'custom': return new THREE.Vector3(p.px, p.py, p.pz);
  }
}

const customPivotFields = (init: PivotParams) => [
  { type: 'length' as const, key: 'px', label: 'Pivot X', value: init.px, show: (v: Values) => v.pivot === 'custom' },
  { type: 'length' as const, key: 'py', label: 'Pivot Y', value: init.py, show: (v: Values) => v.pivot === 'custom' },
  { type: 'length' as const, key: 'pz', label: 'Pivot Z', value: init.pz, show: (v: Values) => v.pivot === 'custom' },
];

const pivotParams = (v: Values): PivotParams => ({ pivot: v.pivot as string, px: v.px as number, py: v.py as number, pz: v.pz as number });

/** Bodies an edit starts from: the step's own, or the selection for a new one. */
function idsFor(app: App, edit: StepEdit<{ ids: string[] }> | undefined): string[] | null {
  return edit ? edit.params.ids : app.need()?.map((b) => b.id) ?? null;
}

/** Live preview: errors (e.g. a zero axis) just leave the document as it was. */
function preview(app: App, fn: () => void) {
  app.doc.revert();
  try {
    fn();
  } catch {
    app.doc.revert();
  }
}

interface Copying {
  copy: boolean;
  created?: (NewBody | null)[];
}

/** The bodies themselves, or copies of them (the same copies each time the step is recomputed). */
function withTargets(app: App, bodies: Body[], p: Copying): Body[] {
  if (!p.copy) return bodies;
  return bodies.map((b, i) => spawn(p, i, (keep) => app.doc.duplicate(b, keep)));
}

const createdIds = (p: Copying) => (p.created ?? []).filter((c): c is NewBody => !!c).map((c) => c.id);

// ---- move -----------------------------------------------------------------------------------------

interface MoveParams extends Copying {
  ids: string[];
  dx: number;
  dy: number;
  dz: number;
}

function applyMove(app: App, p: MoveParams) {
  const targets = withTargets(app, bodiesOf(app, p.ids), p);
  for (const b of targets) b.position.add(new THREE.Vector3(p.dx, p.dy, p.dz));
  app.doc.changed();
}

export function moveCommand(app: App, edit?: StepEdit<MoveParams>) {
  const ids = idsFor(app, edit);
  if (!ids) return;
  const init: MoveParams = edit?.params ?? { ids, dx: 0, dy: 0, dz: 0, copy: false };
  const params = (v: Values): MoveParams => ({ ...init, dx: v.dx as number, dy: v.dy as number, dz: v.dz as number, copy: v.copy as boolean });
  app.command({
    title: titled(edit, 'Move / Copy'),
    icon: 'move',
    fields: [
      { type: 'info', key: 'i', text: 'Exact translation. Type values or expressions like "1 in + 2 mm".' },
      { type: 'length', key: 'dx', label: 'X distance', value: init.dx },
      { type: 'length', key: 'dy', label: 'Y distance', value: init.dy },
      { type: 'length', key: 'dz', label: 'Z distance', value: init.dz },
      { type: 'checkbox', key: 'copy', label: 'Create copy', value: init.copy, hint: 'Keep the original in place' },
    ],
    preview: (v) => preview(app, () => applyMove(app, params(v))),
    ok: async (v) => {
      const p = params(v);
      const err = await complete(app, edit, 'move', p, p.copy ? 'Copy' : 'Move');
      if (err) return err;
      if (p.copy && !edit) app.doc.select(createdIds(p));
    },
    cancel: () => app.doc.revert(),
  });
}

defineOp<MoveParams>('move', { icon: 'move', reads: (p) => p.ids, apply: applyMove, edit: (app, e) => moveCommand(app, e) });

// ---- rotate ---------------------------------------------------------------------------------------

interface RotateParams extends Copying, PivotParams {
  ids: string[];
  axis: string;
  ax: number;
  ay: number;
  az: number;
  angle: number;
}

function applyRotate(app: App, p: RotateParams) {
  const all = bodiesOf(app, p.ids);
  const axis =
    p.axis === 'x' ? new THREE.Vector3(1, 0, 0)
    : p.axis === 'y' ? new THREE.Vector3(0, 1, 0)
    : p.axis === 'z' ? new THREE.Vector3(0, 0, 1)
    : new THREE.Vector3(p.ax, p.ay, p.az);
  if (axis.lengthSq() === 0) throw new Error('Axis direction cannot be zero');
  axis.normalize();
  const targets = withTargets(app, all, p);
  const q = new THREE.Quaternion().setFromAxisAngle(axis, (p.angle * Math.PI) / 180);
  for (const b of targets) {
    const pivot = pivotFor(app, b, p, all);
    b.position.sub(pivot).applyQuaternion(q).add(pivot);
    b.quaternion.premultiply(q).normalize();
  }
  app.doc.changed();
}

export function rotateCommand(app: App, edit?: StepEdit<RotateParams>) {
  const ids = idsFor(app, edit);
  if (!ids) return;
  const center = app.doc.boxOf(bodiesOf(app, ids)).getCenter(new THREE.Vector3());
  const init: RotateParams = edit?.params ?? {
    ids, axis: 'z', ax: 0, ay: 0, az: 1, angle: 90, pivot: ids.length > 1 ? 'selection' : 'body', px: center.x, py: center.y, pz: center.z, copy: false,
  };
  const params = (v: Values): RotateParams => ({
    ...init, ...pivotParams(v), axis: v.axis as string, ax: v.ax as number, ay: v.ay as number, az: v.az as number, angle: v.angle as number, copy: v.copy as boolean,
  });
  app.command({
    title: titled(edit, 'Rotate'),
    icon: 'rotate',
    fields: [
      { type: 'toggle', key: 'axis', label: 'Axis', value: init.axis, options: [['x', 'X'], ['y', 'Y'], ['z', 'Z'], ['custom', 'Custom']] },
      { type: 'scalar', key: 'ax', label: 'Axis X', value: init.ax, show: (v) => v.axis === 'custom' },
      { type: 'scalar', key: 'ay', label: 'Axis Y', value: init.ay, show: (v) => v.axis === 'custom' },
      { type: 'scalar', key: 'az', label: 'Axis Z', value: init.az, show: (v) => v.axis === 'custom' },
      { type: 'angle', key: 'angle', label: 'Angle', value: init.angle },
      { type: 'select', key: 'pivot', label: 'Pivot', value: init.pivot, options: PIVOTS },
      ...customPivotFields(init),
      { type: 'checkbox', key: 'copy', label: 'Create copy', value: init.copy, hint: 'Keep the original in place' },
    ],
    preview: (v) => preview(app, () => applyRotate(app, params(v))),
    ok: async (v) => {
      const p = params(v);
      const err = await complete(app, edit, 'rotate', p, p.copy ? 'Rotate copy' : 'Rotate');
      if (err) return err;
      if (p.copy && !edit) app.doc.select(createdIds(p));
    },
    cancel: () => app.doc.revert(),
  });
}

defineOp<RotateParams>('rotate', { icon: 'rotate', reads: (p) => p.ids, apply: applyRotate, edit: (app, e) => rotateCommand(app, e) });

// ---- scale ----------------------------------------------------------------------------------------

interface ScaleParams extends PivotParams {
  ids: string[];
  mode: string;
  factor: number;
  fx: number;
  fy: number;
  fz: number;
  fitAxis: string;
  target: number;
  sx: number;
  sy: number;
  sz: number;
}

/** Scale factors for the selection's current size, or why there are none. */
function scaleFactors(p: ScaleParams, size: THREE.Vector3): THREE.Vector3 | string {
  if (p.mode === 'uniform') return new THREE.Vector3().setScalar(p.factor);
  if (p.mode === 'nonuniform') return new THREE.Vector3(p.fx, p.fy, p.fz);
  // to size: uniform factor from one target dimension, or exact per-axis sizes
  const axis = p.fitAxis as 'x' | 'y' | 'z' | 'all';
  if (axis === 'all') {
    return new THREE.Vector3(size.x ? p.sx / size.x : 1, size.y ? p.sy / size.y : 1, size.z ? p.sz / size.z : 1);
  }
  const cur = size[axis];
  if (!cur) return 'Selection has no extent along that axis';
  return new THREE.Vector3().setScalar(p.target / cur);
}

function applyScale(app: App, p: ScaleParams) {
  const all = bodiesOf(app, p.ids);
  const f = scaleFactors(p, app.doc.boxOf(all).getSize(new THREE.Vector3()));
  if (typeof f === 'string') throw new Error(f);
  if (f.x <= 0 || f.y <= 0 || f.z <= 0) throw new Error('Scale factors must be positive (use Mirror to flip)');
  const floor = (() => { const bb = app.doc.boxOf(all); const c = bb.getCenter(new THREE.Vector3()); c.z = bb.min.z; return c; })();
  for (const b of all) {
    const pivot = p.pivot === 'floor' ? floor : pivotFor(app, b, p, all);
    const uniform = f.x === f.y && f.y === f.z;
    const unrotated = Math.abs(Math.abs(b.quaternion.w) - 1) < 1e-12;
    if (uniform || unrotated) {
      b.scale.multiply(f);
      b.position.sub(pivot).multiply(f).add(pivot);
    } else {
      // non-uniform world scale of a rotated body: bake to keep the result exact
      const m = new THREE.Matrix4()
        .makeTranslation(pivot.x, pivot.y, pivot.z)
        .multiply(new THREE.Matrix4().makeScale(f.x, f.y, f.z))
        .multiply(new THREE.Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
      app.doc.setWorldGeometry(b, transformPositions(app.doc.worldPositions(b), m.elements));
    }
  }
  app.doc.changed();
}

export function scaleCommand(app: App, edit?: StepEdit<ScaleParams>) {
  const ids = idsFor(app, edit);
  if (!ids) return;
  const box = app.doc.boxOf(bodiesOf(app, ids));
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const init: ScaleParams = edit?.params ?? {
    ids, mode: 'uniform', factor: 1, fx: 1, fy: 1, fz: 1, fitAxis: 'z', target: size.z, sx: size.x, sy: size.y, sz: size.z,
    pivot: 'floor', px: center.x, py: center.y, pz: center.z,
  };
  const params = (v: Values): ScaleParams => ({
    ...init, ...pivotParams(v), mode: v.mode as string, factor: v.factor as number, fx: v.fx as number, fy: v.fy as number, fz: v.fz as number,
    fitAxis: v.fitAxis as string, target: v.target as number, sx: v.sx as number, sy: v.sy as number, sz: v.sz as number,
  });

  const L = (n: number) => app.len(n);
  let lastAxis = init.fitAxis;
  let handle: CommandHandle | undefined = undefined;
  handle = app.command({
    title: titled(edit, 'Scale'),
    icon: 'scale',
    fields: [
      { type: 'info', key: 'cur', text: `Current size: ${L(size.x)} × ${L(size.y)} × ${L(size.z)}` },
      { type: 'toggle', key: 'mode', label: 'Type', value: init.mode, options: [['uniform', 'Uniform'], ['nonuniform', 'Per axis'], ['size', 'To size']] },
      { type: 'scalar', key: 'factor', label: 'Scale factor', value: init.factor, min: 1e-9, hint: 'e.g. 2, 0.5, 150%, 25.4', show: (v) => v.mode === 'uniform' },
      { type: 'scalar', key: 'fx', label: 'X factor', value: init.fx, show: (v) => v.mode === 'nonuniform' },
      { type: 'scalar', key: 'fy', label: 'Y factor', value: init.fy, show: (v) => v.mode === 'nonuniform' },
      { type: 'scalar', key: 'fz', label: 'Z factor', value: init.fz, show: (v) => v.mode === 'nonuniform' },
      { type: 'select', key: 'fitAxis', label: 'Fit', value: init.fitAxis, show: (v) => v.mode === 'size',
        options: [['x', 'X size (keep proportions)'], ['y', 'Y size (keep proportions)'], ['z', 'Z size (keep proportions)'], ['all', 'Exact X, Y and Z']] },
      { type: 'length', key: 'target', label: 'Target size', value: init.target, min: 1e-9, show: (v) => v.mode === 'size' && v.fitAxis !== 'all' },
      { type: 'length', key: 'sx', label: 'X size', value: init.sx, min: 1e-9, show: (v) => v.mode === 'size' && v.fitAxis === 'all' },
      { type: 'length', key: 'sy', label: 'Y size', value: init.sy, min: 1e-9, show: (v) => v.mode === 'size' && v.fitAxis === 'all' },
      { type: 'length', key: 'sz', label: 'Z size', value: init.sz, min: 1e-9, show: (v) => v.mode === 'size' && v.fitAxis === 'all' },
      { type: 'select', key: 'pivot', label: 'Pivot', value: init.pivot, options: [['floor', 'Bottom centre (stay on floor)'], ...PIVOTS] },
      ...customPivotFields(init),
      { type: 'info', key: 'res', text: (v) => {
        const f = scaleFactors(params(v), size);
        if (typeof f === 'string') return f;
        return `Result: ${L(size.x * f.x)} × ${L(size.y * f.y)} × ${L(size.z * f.z)}`;
      } },
    ],
    preview: (v) => {
      // keep the "to size" target in sync with the chosen axis
      const axis = v.fitAxis as string;
      if (axis !== lastAxis && axis !== 'all' && handle) {
        lastAxis = axis;
        handle.set('target', size[axis as 'x' | 'y' | 'z']);
        return;
      }
      preview(app, () => applyScale(app, params(v)));
    },
    ok: (v) => complete(app, edit, 'scale', params(v), 'Scale'),
    cancel: () => app.doc.revert(),
  });
}

defineOp<ScaleParams>('scale', { icon: 'scale', reads: (p) => p.ids, apply: applyScale, edit: (app, e) => scaleCommand(app, e) });

// ---- mirror ---------------------------------------------------------------------------------------

interface MirrorParams extends Copying, PivotParams {
  ids: string[];
  plane: string;
}

function applyMirror(app: App, p: MirrorParams) {
  const all = bodiesOf(app, p.ids);
  const targets = withTargets(app, all, p);
  const n = p.plane === 'yz' ? new THREE.Vector3(1, 0, 0) : p.plane === 'xz' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, 1);
  for (const b of targets) {
    const c = pivotFor(app, b, p, all);
    // reflection across the plane through c with normal n: I - 2nnᵀ
    const r = new THREE.Matrix4().set(
      1 - 2 * n.x * n.x, -2 * n.x * n.y, -2 * n.x * n.z, 0,
      -2 * n.y * n.x, 1 - 2 * n.y * n.y, -2 * n.y * n.z, 0,
      -2 * n.z * n.x, -2 * n.z * n.y, 1 - 2 * n.z * n.z, 0,
      0, 0, 0, 1,
    );
    const m = new THREE.Matrix4().makeTranslation(c.x, c.y, c.z).multiply(r).multiply(new THREE.Matrix4().makeTranslation(-c.x, -c.y, -c.z));
    app.doc.setWorldGeometry(b, transformPositions(app.doc.worldPositions(b), m.elements));
    if (p.copy) b.name = app.doc.uniqueName(`${b.name.replace(/\s*\(\d+\)$/, '')} mirror`);
  }
  app.doc.changed();
}

export function mirrorCommand(app: App, edit?: StepEdit<MirrorParams>) {
  const ids = idsFor(app, edit);
  if (!ids) return;
  const center = app.doc.boxOf(bodiesOf(app, ids)).getCenter(new THREE.Vector3());
  const init: MirrorParams = edit?.params ?? {
    ids, plane: 'yz', pivot: ids.length > 1 ? 'selection' : 'body', px: center.x, py: center.y, pz: center.z, copy: true,
  };
  const params = (v: Values): MirrorParams => ({ ...init, ...pivotParams(v), plane: v.plane as string, copy: v.copy as boolean });
  app.command({
    title: titled(edit, 'Mirror'),
    icon: 'mirror',
    fields: [
      { type: 'toggle', key: 'plane', label: 'Plane', value: init.plane, options: [['yz', 'YZ (flip X)'], ['xz', 'XZ (flip Y)'], ['xy', 'XY (flip Z)']] },
      { type: 'select', key: 'pivot', label: 'Through', value: init.pivot, options: PIVOTS },
      ...customPivotFields(init),
      { type: 'checkbox', key: 'copy', label: 'Create copy', value: init.copy, hint: 'Keep the original' },
    ],
    preview: (v) => preview(app, () => applyMirror(app, params(v))),
    ok: async (v) => {
      const p = params(v);
      const err = await complete(app, edit, 'mirror', p, 'Mirror');
      if (err) return err;
      if (p.copy && !edit) app.doc.select(createdIds(p));
    },
    cancel: () => app.doc.revert(),
  });
}

defineOp<MirrorParams>('mirror', { icon: 'mirror', reads: (p) => p.ids, apply: applyMirror, edit: (app, e) => mirrorCommand(app, e) });

// ---- align ----------------------------------------------------------------------------------------

type Anchor = 'keep' | 'min' | 'center' | 'max';
const ANCHORS: [string, string][] = [['keep', 'Keep'], ['min', 'Min'], ['center', 'Centre'], ['max', 'Max']];

interface AlignParams {
  ids: string[];
  ax: Anchor; ay: Anchor; az: Anchor;
  vx: number; vy: number; vz: number;
  group: boolean;
}

function applyAlign(app: App, p: AlignParams) {
  const all = bodiesOf(app, p.ids);
  const groups = p.group ? [all] : all.map((b) => [b]);
  for (const g of groups) {
    const box = app.doc.boxOf(g);
    const c = box.getCenter(new THREE.Vector3());
    const d = new THREE.Vector3();
    (['x', 'y', 'z'] as const).forEach((k) => {
      const a = p[`a${k}`];
      if (a === 'keep') return;
      const cur = a === 'min' ? box.min[k] : a === 'max' ? box.max[k] : c[k];
      d[k] = p[`v${k}`] - cur;
    });
    for (const b of g) b.position.add(d);
  }
  app.doc.changed();
}

/** Place bounding-box min/centre/max of each axis at an exact coordinate. */
export function alignCommand(app: App, edit?: StepEdit<AlignParams>) {
  const ids = idsFor(app, edit);
  if (!ids) return;
  const init: AlignParams = edit?.params ?? { ids, ax: 'center', ay: 'center', az: 'min', vx: 0, vy: 0, vz: 0, group: ids.length > 1 };
  const params = (v: Values): AlignParams => ({
    ...init, ax: v.ax as Anchor, ay: v.ay as Anchor, az: v.az as Anchor, vx: v.vx as number, vy: v.vy as number, vz: v.vz as number, group: v.group as boolean,
  });
  const fieldsFor = (k: 'x' | 'y' | 'z') => [
    { type: 'toggle' as const, key: `a${k}`, label: `${k.toUpperCase()} anchor`, value: init[`a${k}`], options: ANCHORS },
    { type: 'length' as const, key: `v${k}`, label: `${k.toUpperCase()} at`, value: init[`v${k}`], show: (v: Values) => v[`a${k}`] !== 'keep' },
  ];
  app.command({
    title: titled(edit, 'Align / Place'),
    icon: 'align',
    fields: [
      { type: 'info', key: 'i', text: 'Put the bounding box min, centre or max at an exact coordinate.' },
      ...fieldsFor('x'),
      ...fieldsFor('y'),
      ...fieldsFor('z'),
      { type: 'checkbox', key: 'group', label: 'As group', value: init.group, hint: 'Move the selection together' },
    ],
    preview: (v) => preview(app, () => applyAlign(app, params(v))),
    ok: (v) => complete(app, edit, 'align', params(v), 'Align'),
    cancel: () => app.doc.revert(),
  });
}

defineOp<AlignParams>('align', { icon: 'align', reads: (p) => p.ids, apply: applyAlign, edit: (app, e) => alignCommand(app, e) });

// ---- instant placement helpers (inspector and shortcuts) ------------------------------------------

defineOp<{ ids: string[] }>('drop', {
  icon: 'floor',
  reads: (p) => p.ids,
  apply: (app, p) => {
    for (const b of bodiesOf(app, p.ids)) b.position.z -= app.doc.worldBox(b).min.z;
    app.doc.changed();
  },
});

defineOp<{ ids: string[] }>('centre', {
  icon: 'center',
  reads: (p) => p.ids,
  apply: (app, p) => {
    const bodies = bodiesOf(app, p.ids);
    const c = app.doc.boxOf(bodies).getCenter(new THREE.Vector3());
    for (const b of bodies) {
      b.position.x -= c.x;
      b.position.y -= c.y;
    }
    app.doc.changed();
  },
});

defineOp<{ ids: string[] }>('bake', {
  icon: 'bake',
  reads: (p) => p.ids,
  apply: (app, p) => {
    for (const b of bodiesOf(app, p.ids)) app.doc.setWorldGeometry(b, app.doc.worldPositions(b));
  },
});

export function dropToFloor(app: App, bodies: Body[]) {
  void run(app, 'drop', { ids: bodies.map((b) => b.id) }, 'Drop to floor');
}

export function centerOnOrigin(app: App, bodies: Body[]) {
  void run(app, 'centre', { ids: bodies.map((b) => b.id) }, 'Centre on origin');
}

/** Bake placement into the mesh so the body has identity rotation and unit scale. */
export function bakeTransform(app: App, bodies: Body[]) {
  void run(app, 'bake', { ids: bodies.map((b) => b.id) }, 'Apply transform');
}

// ---- direct placement changes (gizmo, Properties) -------------------------------------------------

/** Position, quaternion and scale as 10 numbers. */
type Placement = number[];

interface PlacementParams {
  ids: string[];
  from: Placement[];
  to: Placement[];
}

const placementOf = (b: Body): Placement => [...b.position.toArray(), ...b.quaternion.toArray(), ...b.scale.toArray()];
const same = (a: number[], b: number[]) => a.every((v, i) => v === b[i]);

/** Record how bodies were moved directly (gizmo drag, typed in Properties) since the last step. */
export function commitPlacement(app: App, ids: string[], label: string) {
  const doc = app.doc;
  const before = (id: string) => { const s = doc.committed(id)!; return [...s.p, ...s.q, ...s.s]; };
  const moved = ids.filter((id) => doc.get(id) && doc.committed(id) && !same(before(id), placementOf(doc.get(id)!)));
  if (!moved.length) return; // e.g. a gizmo grabbed and let go without moving
  doc.commit(label, { type: 'placement', params: { ids: moved, from: moved.map(before), to: moved.map((id) => placementOf(doc.get(id)!)) } });
}

/** Apply the same change of placement — exactly `to` while a body is still where the step found it. */
function applyPlacement(app: App, p: PlacementParams) {
  bodiesOf(app, p.ids).forEach((b, i) => {
    const f = p.from[i], t = p.to[i];
    const cur = placementOf(b);
    if (same(cur.slice(0, 3), f.slice(0, 3))) b.position.fromArray(t, 0);
    else b.position.add(new THREE.Vector3(t[0] - f[0], t[1] - f[1], t[2] - f[2]));
    if (same(cur.slice(3, 7), f.slice(3, 7))) b.quaternion.fromArray(t, 3);
    else b.quaternion.premultiply(new THREE.Quaternion().fromArray(t, 3).multiply(new THREE.Quaternion().fromArray(f, 3).invert())).normalize();
    if (same(cur.slice(7), f.slice(7))) b.scale.fromArray(t, 7);
    else b.scale.multiply(new THREE.Vector3(t[7] / f[7], t[8] / f[8], t[9] / f[9]));
  });
  app.doc.changed();
}

/** Change how far a direct move went. */
function placementDialog(app: App, edit: StepEdit<PlacementParams>) {
  const p = edit.params;
  const f = p.from[0], t = p.to[0];
  const turned = !same(f.slice(3), t.slice(3));
  const params = (v: Values): PlacementParams => ({
    ...p, to: [[f[0] + (v.dx as number), f[1] + (v.dy as number), f[2] + (v.dz as number), ...t.slice(3)]],
  });
  const label = app.doc.steps[edit.index].label;
  app.command({
    title: titled(edit, label),
    icon: 'move',
    fields: [
      { type: 'info', key: 'i', text: turned ? 'This step also rotates or scales the body — only its move is editable here.' : 'Distance the body was moved.' },
      { type: 'length', key: 'dx', label: 'X distance', value: t[0] - f[0] },
      { type: 'length', key: 'dy', label: 'Y distance', value: t[1] - f[1] },
      { type: 'length', key: 'dz', label: 'Z distance', value: t[2] - f[2] },
    ],
    preview: (v) => preview(app, () => applyPlacement(app, params(v))),
    ok: (v) => complete(app, edit, 'placement', params(v), label),
    cancel: () => app.doc.revert(),
  });
}

defineOp<PlacementParams>('placement', {
  icon: 'move',
  reads: (p) => p.ids,
  apply: applyPlacement,
  edit: placementDialog,
  editable: (p) => p.ids.length === 1,
  fields: {
    dx: (p, v) => { p.to[0][0] = p.from[0][0] + v; },
    dy: (p, v) => { p.to[0][1] = p.from[0][1] + v; },
    dz: (p, v) => { p.to[0][2] = p.from[0][2] + v; },
  },
});
