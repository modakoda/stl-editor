import * as THREE from 'three';
import type { ManifoldToplevel } from 'manifold-3d';
import { loadManifold, type App } from '../app';
import { booleanOp, makePrimitive, splitByPlane, type BooleanOp, type PrimitiveSpec } from '../core/csg';
import type { Body } from '../core/doc';
import { transformPositions, volumeAndArea } from '../core/meshops';
import { bodiesOf, complete, defineOp, opRecord, run, spawn, titled, type NewBody, type StepEdit } from '../timeline';
import type { CommandHandle, FieldDef, Values } from '../ui/command';
import { busy, toast } from '../ui/dom';
import type { Hit, ViewTool } from '../viewer/viewport';

type PrimitiveKind = PrimitiveSpec['kind'];

const PRIMITIVE_NAMES: Record<PrimitiveKind, string> = {
  box: 'Box', cylinder: 'Cylinder', cone: 'Cone', sphere: 'Sphere', tube: 'Tube', torus: 'Torus',
};

/** Dimension fields with their defaults. */
function primitiveFields(kind: PrimitiveKind, segments: number): FieldDef[] {
  const min = 1e-6;
  const seg: FieldDef = { type: 'integer', key: 'segments', label: 'Segments', value: segments, min: 3, max: 2048, hint: 'Facets around the circumference' };
  switch (kind) {
    case 'box': return [
      { type: 'length', key: 'x', label: 'Width (X)', value: 20, min },
      { type: 'length', key: 'y', label: 'Depth (Y)', value: 20, min },
      { type: 'length', key: 'z', label: 'Height (Z)', value: 20, min },
    ];
    case 'cylinder': return [
      { type: 'length', key: 'diameter', label: 'Diameter', value: 20, min },
      { type: 'length', key: 'height', label: 'Height', value: 20, min },
      seg,
    ];
    case 'cone': return [
      { type: 'length', key: 'bottomDiameter', label: 'Bottom ⌀', value: 20, min },
      { type: 'length', key: 'topDiameter', label: 'Top ⌀', value: 0, min: 0 },
      { type: 'length', key: 'height', label: 'Height', value: 20, min },
      seg,
    ];
    case 'sphere': return [
      { type: 'length', key: 'diameter', label: 'Diameter', value: 20, min },
      seg,
    ];
    case 'tube': return [
      { type: 'length', key: 'outerDiameter', label: 'Outer ⌀', value: 20, min },
      { type: 'length', key: 'innerDiameter', label: 'Inner ⌀', value: 16, min },
      { type: 'length', key: 'height', label: 'Height', value: 20, min },
      seg,
    ];
    case 'torus': return [
      { type: 'length', key: 'majorDiameter', label: 'Ring ⌀', value: 30, min },
      { type: 'length', key: 'minorDiameter', label: 'Tube ⌀', value: 6, min },
      seg,
    ];
  }
}

interface PrimitiveParams {
  kind: PrimitiveKind;
  /** Dimensions (and segments) by field key. */
  dims: Record<string, number>;
  place: string;
  px: number;
  py: number;
  pz: number;
  created?: (NewBody | null)[];
}

function buildPrimitive(app: App, wasm: ManifoldToplevel, p: PrimitiveParams): Body {
  const positions = makePrimitive(wasm, { kind: p.kind, ...p.dims } as unknown as PrimitiveSpec);
  const body = spawn(p, 0, (keep) => app.doc.addBody(positions, PRIMITIVE_NAMES[p.kind], keep));
  const localMinZ = body.geometry.boundingBox!.min.z;
  body.position.set(p.px, p.py, p.pz + (p.place === 'floor' ? -localMinZ : 0));
  app.doc.changed();
  return body;
}

export async function primitiveCommand(app: App, kind: PrimitiveKind, edit?: StepEdit<PrimitiveParams>) {
  const wasm = await busy('Loading geometry kernel…', loadManifold);
  const name = PRIMITIVE_NAMES[kind];
  const dimFields = primitiveFields(kind, app.settings.segments).map((f) =>
    edit && 'value' in f && f.key in edit.params.dims ? { ...f, value: edit.params.dims[f.key] } as FieldDef : f);
  // one body (id and colour) across live-preview rebuilds
  const init: PrimitiveParams = edit?.params ?? { kind, dims: {}, place: 'floor', px: 0, py: 0, pz: 0, created: [] };
  const params = (v: Values): PrimitiveParams => ({
    ...init,
    dims: Object.fromEntries(dimFields.filter((f) => 'value' in f).map((f) => [f.key, v[f.key] as number])),
    place: v.place as string, px: v.px as number, py: v.py as number, pz: v.pz as number,
  });
  app.command({
    title: titled(edit, `Create ${name}`),
    icon: kind,
    fields: [
      ...dimFields,
      { type: 'section', key: 's', label: 'Placement' },
      { type: 'toggle', key: 'place', label: 'Anchor', value: init.place, options: [['floor', 'Bottom centre'], ['center', 'Centre']] },
      { type: 'length', key: 'px', label: 'X', value: init.px },
      { type: 'length', key: 'py', label: 'Y', value: init.py },
      { type: 'length', key: 'pz', label: 'Z', value: init.pz },
    ],
    preview: (v) => {
      app.doc.revert();
      try { buildPrimitive(app, wasm, params(v)); } catch { app.doc.revert(); }
    },
    ok: async (v) => {
      const p = params(v);
      const err = await complete(app, edit, 'primitive', p, `Create ${name}`);
      if (err) return err;
      if (!edit) app.doc.select([p.created![0]!.id]);
    },
    cancel: () => app.doc.revert(),
  });
}

defineOp<PrimitiveParams>('primitive', {
  icon: 'box',
  reads: () => [],
  apply: async (app, p) => void buildPrimitive(app, await loadManifold(), p),
  edit: (app, e) => primitiveCommand(app, e.params.kind, e),
});

function planeHelper(size: number, color = 0xff8a3d) {
  const g = new THREE.PlaneGeometry(size, size);
  const m = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.22, side: THREE.DoubleSide, depthWrite: false });
  const mesh = new THREE.Mesh(g, m);
  const edge = new THREE.LineSegments(new THREE.EdgesGeometry(g), new THREE.LineBasicMaterial({ color }));
  mesh.add(edge);
  mesh.raycast = () => {};
  return mesh;
}

// ---- split ----------------------------------------------------------------------------------------

interface SplitParams {
  ids: string[];
  plane: string;
  nx: number;
  ny: number;
  nz: number;
  offset: number;
  keep: string;
  created?: (NewBody | null)[];
}

const splitNormal = (p: Pick<SplitParams, 'plane' | 'nx' | 'ny' | 'nz'>) =>
  p.plane === 'xy' ? new THREE.Vector3(0, 0, 1)
  : p.plane === 'xz' ? new THREE.Vector3(0, 1, 0)
  : p.plane === 'yz' ? new THREE.Vector3(1, 0, 0)
  : new THREE.Vector3(p.nx, p.ny, p.nz);

/** Cut the bodies; returns how many the plane missed. */
async function applySplit(app: App, p: SplitParams): Promise<number> {
  const n = splitNormal(p);
  if (n.lengthSq() === 0) throw new Error('Plane normal cannot be zero');
  n.normalize();
  const wasm = await loadManifold();
  let untouched = 0;
  bodiesOf(app, p.ids).forEach((body, i) => {
    const [pos, neg] = splitByPlane(wasm, app.doc.worldPositions(body), [n.x, n.y, n.z], p.offset);
    if (!pos.length || !neg.length) { untouched++; return; }
    const keepPos = p.keep !== 'below';
    const keepNeg = p.keep !== 'above';
    if (keepPos) {
      app.doc.setWorldGeometry(body, pos);
      if (keepNeg) spawn(p, i, (keep) => app.doc.addBody(neg, `${body.name} (cut)`, keep));
    } else {
      app.doc.setWorldGeometry(body, neg);
    }
  });
  if (untouched === p.ids.length) throw new Error('The plane does not intersect the selection');
  return untouched;
}

export function splitCommand(app: App, edit?: StepEdit<SplitParams>) {
  const ids = edit?.params.ids ?? app.need()?.map((b) => b.id);
  if (!ids) return;
  const bodies = bodiesOf(app, ids);
  const box = app.doc.boxOf(bodies);
  const center = box.getCenter(new THREE.Vector3());
  const plane = planeHelper(box.getSize(new THREE.Vector3()).length() * 1.2);
  app.vp.overlay.add(plane);
  const init: SplitParams = edit?.params ?? { ids, plane: 'xy', nx: 0, ny: 0, nz: 1, offset: center.z, keep: 'both' };
  const params = (v: Values): SplitParams => ({
    ...init, plane: v.plane as string, nx: v.nx as number, ny: v.ny as number, nz: v.nz as number, offset: v.offset as number, keep: v.keep as string,
  });

  let handle: CommandHandle | undefined;
  let lastPlane = init.plane;
  const preview = (v: Values) => {
    const n = splitNormal(params(v));
    if (n.lengthSq() === 0) { plane.visible = false; app.vp.requestRender(); return; }
    n.normalize();
    if (v.plane !== lastPlane && v.plane !== 'custom' && handle) {
      lastPlane = v.plane as string;
      handle.set('offset', n.dot(center)); // jump the plane to the body centre on axis change
      return;
    }
    plane.visible = true;
    const offset = v.offset as number;
    plane.position.copy(center).addScaledVector(n, offset - n.dot(center));
    plane.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), n);
    app.vp.requestRender();
  };
  const cleanup = () => {
    app.vp.overlay.remove(plane);
    app.vp.requestRender();
  };

  handle = app.command({
    title: titled(edit, 'Split body (plane cut)'),
    icon: 'split',
    fields: [
      { type: 'toggle', key: 'plane', label: 'Plane', value: init.plane, options: [['xy', 'XY'], ['xz', 'XZ'], ['yz', 'YZ'], ['custom', 'Custom']] },
      { type: 'scalar', key: 'nx', label: 'Normal X', value: init.nx, show: (v) => v.plane === 'custom' },
      { type: 'scalar', key: 'ny', label: 'Normal Y', value: init.ny, show: (v) => v.plane === 'custom' },
      { type: 'scalar', key: 'nz', label: 'Normal Z', value: init.nz, show: (v) => v.plane === 'custom' },
      { type: 'length', key: 'offset', label: 'Position', value: init.offset, hint: 'Plane distance from the origin along its normal (world coordinate for XY/XZ/YZ)' },
      { type: 'toggle', key: 'keep', label: 'Keep', value: init.keep, options: [['both', 'Both'], ['above', 'Above (+)'], ['below', 'Below (−)']] },
      { type: 'info', key: 'i', text: 'Both halves are capped, so they stay watertight and printable.' },
    ],
    preview,
    ok: async (v) => {
      const p = params(v);
      if (edit) {
        const err = await edit.save(p);
        if (err) return err;
        cleanup();
        return;
      }
      app.doc.revert();
      const untouched = await busy('Splitting…', () => applySplit(app, p));
      cleanup();
      app.doc.select([...ids, ...(p.created ?? []).filter((c): c is NewBody => !!c).map((c) => c.id)]);
      app.doc.commit('Split', opRecord('split', p));
      if (untouched) toast(`${untouched} bod${untouched > 1 ? 'ies were' : 'y was'} not crossed by the plane`);
    },
    cancel: cleanup,
  });
  preview(handle.values);
}

defineOp<SplitParams>('split', { icon: 'split', reads: (p) => p.ids, apply: (app, p) => applySplit(app, p).then(() => {}), edit: (app, e) => splitCommand(app, e) });

// ---- combine --------------------------------------------------------------------------------------

interface CombineParams {
  /** Target and tool bodies. */
  ids: string[];
  target: string;
  op: BooleanOp;
  keep: boolean;
}

async function applyCombine(app: App, p: CombineParams) {
  const [target] = bodiesOf(app, [p.target]);
  const tools = bodiesOf(app, p.ids.filter((id) => id !== p.target));
  const wasm = await loadManifold();
  const result = booleanOp(wasm, app.doc.worldPositions(target), tools.map((t) => app.doc.worldPositions(t)), p.op);
  if (!result.length) throw new Error('The result is empty — the bodies may not overlap');
  app.doc.setWorldGeometry(target, result);
  if (!p.keep) app.doc.remove(tools.map((t) => t.id));
}

export function combineCommand(app: App, edit?: StepEdit<CombineParams>) {
  const ids = edit?.params.ids ?? app.need(2)?.map((b) => b.id);
  if (!ids) return;
  const bodies = bodiesOf(app, ids);
  const init: CombineParams = edit?.params ?? { ids, target: ids[0], op: 'join', keep: false };
  app.command({
    title: titled(edit, 'Combine'),
    icon: 'combine',
    fields: [
      { type: 'select', key: 'target', label: 'Target body', value: init.target, options: bodies.map((b) => [b.id, b.name]) },
      { type: 'toggle', key: 'op', label: 'Operation', value: init.op, options: [['join', 'Join'], ['cut', 'Cut'], ['intersect', 'Intersect']] },
      { type: 'checkbox', key: 'keep', label: 'Keep tools', value: init.keep, hint: 'Keep the tool bodies after the operation' },
      { type: 'info', key: 'i', text: (v) => `Tools: ${bodies.filter((b) => b.id !== v.target).map((b) => b.name).join(', ')}` },
    ],
    ok: async (v) => {
      const p: CombineParams = { ids, target: v.target as string, op: v.op as BooleanOp, keep: v.keep as boolean };
      const err = await busy('Computing boolean…', () => complete(app, edit, 'combine', p, `Combine (${p.op})`));
      if (err) return err;
      if (!edit) app.doc.select([p.target]);
    },
  });
}

defineOp<CombineParams>('combine', { icon: 'combine', reads: (p) => p.ids, apply: applyCombine, edit: (app, e) => combineCommand(app, e) });

// ---- lay flat -------------------------------------------------------------------------------------

/** Viewport tool that reports a clicked face, showing a normal arrow while hovering. */
function pickFace(app: App, hint: string, onPick: (hit: Hit) => void, filter?: (b: Body) => boolean) {
  const arrow = new THREE.ArrowHelper(new THREE.Vector3(0, 0, 1), new THREE.Vector3(), 10, 0xff8a3d);
  arrow.visible = false;
  app.vp.overlay.add(arrow);
  const cleanup = () => {
    app.vp.overlay.remove(arrow);
    app.vp.requestRender();
  };
  app.setTool(
    {
      cursor: 'crosshair',
      pickable: filter,
      hover: (_e, hit) => {
        arrow.visible = !!hit;
        if (!hit) return;
        const len = app.vp.worldPerPixel(hit.point) * 60;
        arrow.position.copy(hit.point);
        arrow.setDirection(hit.normal);
        arrow.setLength(len, len * 0.3, len * 0.18);
      },
      click: (_e, hit) => {
        if (!hit) return;
        app.setTool(null);
        onPick(hit);
      },
    },
    hint,
    cleanup,
  );
}

/** Rotate by `q` (world) and put the lowest point on the floor. */
defineOp<{ id: string; q: number[] }>('layflat', {
  icon: 'layflat',
  reads: (p) => [p.id],
  apply: (app, p) => {
    const [body] = bodiesOf(app, [p.id]);
    body.quaternion.premultiply(new THREE.Quaternion().fromArray(p.q)).normalize();
    body.position.z -= app.doc.worldBox(body).min.z;
    app.doc.changed();
  },
});

export function layFlatCommand(app: App) {
  pickFace(app, 'Click the face that should lie flat on the build plate (Esc to cancel)', (hit) => {
    const q = new THREE.Quaternion().setFromUnitVectors(hit.normal.clone().normalize(), new THREE.Vector3(0, 0, -1));
    app.doc.select([hit.body.id]);
    void run(app, 'layflat', { id: hit.body.id, q: q.toArray() }, 'Lay flat');
  });
}

// ---- hole -----------------------------------------------------------------------------------------

const DRILL_DIRS: [string, string][] = [
  ['face', 'Into face (normal)'], ['-z', '−Z (down)'], ['+z', '+Z (up)'], ['-x', '−X'], ['+x', '+X'], ['-y', '−Y'], ['+y', '+Y'],
];

interface HoleParams {
  id: string;
  diameter: number;
  through: boolean;
  depth: number;
  dir: string;
  /** Outward normal of the face the hole was placed on (world). */
  normal: number[];
  cx: number;
  cy: number;
  cz: number;
  segments: number;
}

/** Hole axis (pointing out of the body, opposite to drilling), centre and extent. */
function holeShape(app: App, body: Body, p: HoleParams) {
  const d = p.dir;
  const s = d[0] === '-' ? 1 : -1; // drilling towards -Z means the outward axis is +Z
  const axis = d === 'face'
    ? new THREE.Vector3().fromArray(p.normal).normalize()
    : new THREE.Vector3(d[1] === 'x' ? s : 0, d[1] === 'y' ? s : 0, d[1] === 'z' ? s : 0);
  const diag = app.doc.worldBox(body).getSize(new THREE.Vector3()).length();
  return {
    depth: p.through ? diag * 2 : p.depth,
    margin: Math.max(p.diameter * 0.5, 0.1),
    axis,
    center: new THREE.Vector3(p.cx, p.cy, p.cz),
  };
}

async function applyHole(app: App, p: HoleParams) {
  const [body] = bodiesOf(app, [p.id]);
  const { depth, margin, axis, center } = holeShape(app, body, p);
  const wasm = await loadManifold();
  const cyl = makePrimitive(wasm, { kind: 'cylinder', diameter: p.diameter, height: depth + margin, segments: p.segments });
  const m = new THREE.Matrix4()
    .makeTranslation(center.x, center.y, center.z)
    .multiply(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis)))
    .multiply(new THREE.Matrix4().makeTranslation(0, 0, (margin - depth) / 2));
  const before = app.doc.measure(body).volume;
  const result = booleanOp(wasm, app.doc.worldPositions(body), [transformPositions(cyl, m.elements)], 'cut');
  if (!result.length) throw new Error('The hole would remove the whole body');
  if (Math.abs(volumeAndArea(result).volume - before) <= Math.abs(before) * 1e-7) throw new Error('The hole misses the body — move it onto the body');
  app.doc.setWorldGeometry(body, result);
}

export function holeCommand(app: App) {
  const sel = app.doc.selected;
  const filter = sel.length ? (b: Body) => sel.some((s) => s.id === b.id) : undefined;
  pickFace(app, 'Click a face to place the hole centre (Esc to cancel)', (hit) => openHoleDialog(app, {
    id: hit.body.id, diameter: 5, through: false, depth: 10, dir: 'face', normal: hit.normal.clone().normalize().toArray(),
    cx: hit.point.x, cy: hit.point.y, cz: hit.point.z, segments: app.settings.segments,
  }), filter);
}

/** Hole dialog with a live preview; drag the gizmo or click the body to move the hole. */
function openHoleDialog(app: App, init: HoleParams, edit?: StepEdit<HoleParams>) {
  const vp = app.vp;
  const [body] = bodiesOf(app, [init.id]);
  let normal = init.normal;
  const params = (v: Values): HoleParams => ({
    id: init.id, normal, diameter: v.diameter as number, through: v.through as boolean, depth: v.depth as number, dir: v.dir as string,
    cx: v.cx as number, cy: v.cy as number, cz: v.cz as number, segments: v.segments as number,
  });

  const preview = new THREE.Mesh(
    new THREE.CylinderGeometry(1, 1, 1, 48, 1),
    new THREE.MeshBasicMaterial({ color: 0xff3d3d, transparent: true, opacity: 0.45, depthTest: false }),
  );
  preview.renderOrder = 10;
  preview.raycast = () => {};
  // the gizmo drags `handle` inside a frame at the hole centre, aligned with the hole axis
  const frame = new THREE.Group();
  const handle = new THREE.Object3D();
  frame.add(handle);
  vp.overlay.add(preview, frame);
  let dialog: CommandHandle | undefined;
  let dragging = false;

  const update = (v: Values) => {
    const { depth, margin, axis, center } = holeShape(app, body, params(v));
    const r = (v.diameter as number) / 2;
    preview.scale.set(r, depth + margin, r);
    preview.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
    preview.position.copy(center).addScaledVector(axis, (margin - depth) / 2);
    if (!dragging) {
      frame.position.copy(center);
      frame.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis);
      handle.position.set(0, 0, 0);
      frame.updateMatrixWorld(true);
    }
    vp.requestRender();
  };
  const moveTo = (p: THREE.Vector3) => {
    dialog?.set('cx', p.x);
    dialog?.set('cy', p.y);
    dialog?.set('cz', p.z);
  };
  const onMove = () => { if (vp.gizmo.object === handle) moveTo(handle.getWorldPosition(new THREE.Vector3())); };
  const onDragging = (e: { value: unknown }) => {
    if (vp.gizmo.object !== handle) return;
    dragging = !!e.value;
    if (!dragging && dialog) update(dialog.values); // re-centre the gizmo on the new position
  };
  vp.gizmo.addEventListener('objectChange', onMove);
  vp.gizmo.addEventListener('dragging-changed', onDragging);

  const tool: ViewTool = {
    cursor: 'crosshair',
    keepGizmo: true,
    pickable: (b) => b.id === body.id,
    click: (_e, hit) => {
      if (!hit) return;
      normal = hit.normal.clone().normalize().toArray();
      moveTo(hit.point);
    },
  };
  const cleanup = () => {
    vp.gizmo.removeEventListener('objectChange', onMove);
    vp.gizmo.removeEventListener('dragging-changed', onDragging);
    vp.overlay.remove(preview, frame);
    if (vp.gizmoTarget?.object === handle) vp.gizmoTarget = null;
    if (vp.tool === tool) app.setTool(null);
    vp.syncGizmo();
    vp.requestRender();
  };

  dialog = app.command({
    title: titled(edit, 'Hole'),
    icon: 'hole',
    fields: [
      { type: 'info', key: 'b', text: `Body: ${body.name}` },
      { type: 'length', key: 'diameter', label: 'Diameter', value: init.diameter, min: 1e-6 },
      { type: 'checkbox', key: 'through', label: 'Extent', value: init.through, hint: 'Through all' },
      { type: 'length', key: 'depth', label: 'Depth', value: init.depth, min: 1e-6, show: (v) => !v.through },
      { type: 'select', key: 'dir', label: 'Direction', value: init.dir, options: DRILL_DIRS },
      { type: 'section', key: 's', label: 'Centre point' },
      { type: 'length', key: 'cx', label: 'X', value: init.cx },
      { type: 'length', key: 'cy', label: 'Y', value: init.cy },
      { type: 'length', key: 'cz', label: 'Z', value: init.cz },
      { type: 'info', key: 'm', text: 'Drag the arrows, or click the body, to move the hole.' },
      { type: 'integer', key: 'segments', label: 'Segments', value: init.segments, min: 3, max: 2048 },
    ],
    preview: update,
    ok: async (v) => {
      const p = params(v);
      const err = await busy('Cutting hole…', () => complete(app, edit, 'hole', p, 'Hole'));
      if (err) return err;
      cleanup();
      if (!edit) {
        app.doc.select([body.id]);
        toast('Hole cut — to move or resize it later, pick it in the timeline below', 'success', 5000);
      }
    },
    cancel: cleanup,
  });
  vp.gizmoTarget = { object: handle, normalOnly: false };
  app.setTool(tool, 'Drag the gizmo or click the body to move the hole · Type exact values in the dialog · Esc to cancel');
  update(dialog.values);
}

defineOp<HoleParams>('hole', { icon: 'hole', reads: (p) => [p.id], apply: applyHole, edit: (app, e) => openHoleDialog(app, e.params, e) });
