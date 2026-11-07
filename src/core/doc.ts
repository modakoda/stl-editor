import * as THREE from 'three';
import {
  analyzeTopology, computeBounds, transformPositions, translatePositions, volumeAndArea, type TopologyReport,
} from './meshops';
import type { Exprs, Parameter } from './params';

/**
 * A body is an immutable triangle soup (local mm coordinates, centred on its bounding-box centre)
 * plus an editable placement. Geometry is never mutated in place, so history snapshots can share it.
 */
export interface Body {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  geometry: THREE.BufferGeometry;
  position: THREE.Vector3;
  quaternion: THREE.Quaternion;
  scale: THREE.Vector3;
}

export interface BodySnapshot {
  id: string;
  name: string;
  color: string;
  visible: boolean;
  geometry: THREE.BufferGeometry;
  p: number[];
  q: number[];
  s: number[];
}

/** How a step was made, so it can be recomputed when an earlier step changes. `params` is plain JSON. */
export interface OpRecord {
  type: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  params: Record<string, any>;
  /** Dialog fields whose values come from user parameters, re-evaluated when those change. */
  exprs?: Exprs;
}

export interface Snapshot {
  label: string;
  bodies: BodySnapshot[];
  /** Absent for steps that can't be recomputed (e.g. an import); a replay keeps their result. */
  op?: OpRecord;
  /** Bodies this step added, changed or removed. */
  touched: string[];
  /** Why the step couldn't be recomputed after an earlier change (it is skipped). */
  error?: string;
}

/** Same body state (shape, placement and appearance). */
export function sameBody(a: BodySnapshot, b: BodySnapshot): boolean {
  return a.geometry === b.geometry && a.name === b.name && a.color === b.color && a.visible === b.visible &&
    a.p.every((v, i) => v === b.p[i]) && a.q.every((v, i) => v === b.q[i]) && a.s.every((v, i) => v === b.s[i]);
}

/** Ids of bodies that differ between two snapshots (added, changed or removed). */
export function touchedBetween(before: BodySnapshot[], after: BodySnapshot[]): string[] {
  const old = new Map(before.map((b) => [b.id, b]));
  const out: string[] = [];
  for (const b of after) {
    const o = old.get(b.id);
    if (!o || !sameBody(o, b)) out.push(b.id);
    old.delete(b.id);
  }
  return [...out, ...old.keys()];
}

const PALETTE = ['#9aa7b4', '#5b8def', '#e0864a', '#58b368', '#c768c9', '#d4b33f', '#4bb5c1', '#d9625f'];
const HISTORY_LIMIT = 150;
/** Timeline rewrites (edits, removals, parameter changes) that undo can step back through in a row. */
const REWRITE_LIMIT = 30;

/** The timeline as it was before a rewrite, for undo. */
interface Rewrite {
  history: Snapshot[];
  cursor: number;
  parameters: readonly Parameter[];
  label: string;
  /** Revision just before the rewrite, and while undo would still revert it. */
  base: number;
  revision: number;
}
let nextId = 1;

/** Keep new body ids clear of ones already in use (e.g. a project loaded from storage). */
export function reserveIds(ids: Iterable<string>) {
  for (const id of ids) {
    const n = Number(id.slice(1));
    if (Number.isFinite(n)) nextId = Math.max(nextId, n + 1);
  }
}

const bodyOf = (s: BodySnapshot): Body => ({
  id: s.id,
  name: s.name,
  color: s.color,
  visible: s.visible,
  geometry: s.geometry,
  position: new THREE.Vector3().fromArray(s.p),
  quaternion: new THREE.Quaternion().fromArray(s.q),
  scale: new THREE.Vector3().fromArray(s.s),
});

export function makeGeometry(localPositions: Float32Array): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(localPositions, 3));
  g.computeVertexNormals();
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return g;
}

/** Recentre world-space positions on their bounding-box centre. */
export function centred(worldPositions: Float32Array): { local: Float32Array; center: THREE.Vector3 } {
  const b = computeBounds(worldPositions);
  const center = new THREE.Vector3(
    (b.min[0] + b.max[0]) / 2,
    (b.min[1] + b.max[1]) / 2,
    (b.min[2] + b.max[2]) / 2,
  );
  return { local: translatePositions(worldPositions, -center.x, -center.y, -center.z), center };
}

const topoCache = new WeakMap<THREE.BufferGeometry, TopologyReport>();
const measureCache = new WeakMap<THREE.BufferGeometry, { volume: number; area: number }>();

export class Doc extends EventTarget {
  bodies: Body[] = [];
  selection: string[] = [];
  /** User parameters (replaced, never changed in place); they belong to the project, not to a step. */
  parameters: readonly Parameter[] = [];
  private history: Snapshot[] = [{ label: 'Start', bodies: [], touched: [] }];
  private cursor = 0;
  /** Bumped by every commit, amend, undo and redo — lets an edit tell whether the latest step is still its own. */
  revision = 0;
  private colorIndex = 0;
  /** While an earlier step is being edited: the state before it, which `revert` returns to. */
  private editBase: Snapshot | null = null;
  /** The timeline before each of the latest rewrites, newest last. */
  private rewrites: Rewrite[] = [];
  private muted = 0;
  private pending = { change: false, selection: false };

  // ---- events -------------------------------------------------------------
  /** Bodies changed (structure, placement or appearance). */
  changed() {
    if (this.muted) this.pending.change = true;
    else this.dispatchEvent(new Event('change'));
  }
  private selectionChanged() {
    if (this.muted) this.pending.selection = true;
    else this.dispatchEvent(new Event('selection'));
  }

  /** Run `fn` without change/selection events, then send one of each that happened. */
  async quietly<T>(fn: () => T | Promise<T>): Promise<T> {
    this.muted++;
    try {
      return await fn();
    } finally {
      if (--this.muted === 0) {
        const { change, selection } = this.pending;
        this.pending = { change: false, selection: false };
        if (change) this.changed();
        if (selection) this.selectionChanged();
      }
    }
  }

  // ---- bodies -------------------------------------------------------------
  get(id: string) {
    return this.bodies.find((b) => b.id === id);
  }

  get selected(): Body[] {
    return this.selection.map((id) => this.get(id)).filter((b): b is Body => !!b);
  }

  /** Add a body from world-space positions (mm). Does not commit. */
  addBody(worldPositions: Float32Array, name: string, opts: Partial<Pick<Body, 'id' | 'color' | 'visible'>> = {}): Body {
    const { local, center } = centred(worldPositions);
    const body: Body = {
      id: opts.id ?? `b${nextId++}`,
      name: this.uniqueName(name || 'Body'),
      color: opts.color ?? PALETTE[this.colorIndex++ % PALETTE.length],
      visible: opts.visible ?? true,
      geometry: makeGeometry(local),
      position: center,
      quaternion: new THREE.Quaternion(),
      scale: new THREE.Vector3(1, 1, 1),
    };
    this.bodies.push(body);
    this.changed();
    return body;
  }

  /** Replace a body's shape with new world-space positions and reset its placement. Does not commit. */
  setWorldGeometry(body: Body, worldPositions: Float32Array) {
    const { local, center } = centred(worldPositions);
    body.geometry = makeGeometry(local);
    body.position.copy(center);
    body.quaternion.identity();
    body.scale.set(1, 1, 1);
    this.changed();
  }

  /** Replace a body's local shape, keeping its placement (recentred so world positions don't move). Does not commit. */
  setLocalGeometry(body: Body, localPositions: Float32Array) {
    const { local, center } = centred(localPositions);
    body.geometry = makeGeometry(local);
    body.position.add(center.multiply(body.scale).applyQuaternion(body.quaternion));
    this.changed();
  }

  duplicate(body: Body, opts: Partial<Pick<Body, 'id' | 'color'>> = {}): Body {
    const copy: Body = {
      ...body,
      ...opts,
      id: opts.id ?? `b${nextId++}`,
      name: this.uniqueName(body.name),
      position: body.position.clone(),
      quaternion: body.quaternion.clone(),
      scale: body.scale.clone(),
    };
    this.bodies.push(copy);
    this.changed();
    return copy;
  }

  remove(ids: string[]) {
    this.bodies = this.bodies.filter((b) => !ids.includes(b.id));
    this.selection = this.selection.filter((id) => !ids.includes(id));
    this.changed();
    this.selectionChanged();
  }

  uniqueName(base: string): string {
    const root = base.replace(/\s*\(\d+\)$/, '');
    const names = new Set(this.bodies.map((b) => b.name));
    if (!names.has(root)) return root;
    for (let i = 2; ; i++) if (!names.has(`${root} (${i})`)) return `${root} (${i})`;
  }

  matrixOf(body: Body): THREE.Matrix4 {
    return new THREE.Matrix4().compose(body.position, body.quaternion, body.scale);
  }

  /** Triangle soup in world coordinates with placement baked in. */
  worldPositions(body: Body): Float32Array {
    const local = body.geometry.getAttribute('position').array as Float32Array;
    return transformPositions(local, this.matrixOf(body).elements);
  }

  /** Exact world-space bounds of the placed body (vertices transformed without allocating). */
  worldBox(body: Body): THREE.Box3 {
    const box = new THREE.Box3();
    if (Math.abs(Math.abs(body.quaternion.w) - 1) < 1e-12) {
      // no rotation: scale + translate the cached local bounds
      const bb = body.geometry.boundingBox!;
      const a = bb.min.clone().multiply(body.scale).add(body.position);
      const b = bb.max.clone().multiply(body.scale).add(body.position);
      return box.setFromPoints([a, b]);
    }
    const m = this.matrixOf(body).elements;
    const p = body.geometry.getAttribute('position').array as Float32Array;
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i], y = p[i + 1], z = p[i + 2];
      const wx = m[0] * x + m[4] * y + m[8] * z + m[12];
      const wy = m[1] * x + m[5] * y + m[9] * z + m[13];
      const wz = m[2] * x + m[6] * y + m[10] * z + m[14];
      if (wx < x0) x0 = wx; if (wx > x1) x1 = wx;
      if (wy < y0) y0 = wy; if (wy > y1) y1 = wy;
      if (wz < z0) z0 = wz; if (wz > z1) z1 = wz;
    }
    return box.set(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1));
  }

  /** Union of world boxes; falls back to an empty box. */
  boxOf(bodies: Body[]): THREE.Box3 {
    const box = new THREE.Box3();
    for (const b of bodies) box.union(this.worldBox(b));
    return box;
  }

  /** Size of the body along its own axes (geometry extent × scale). */
  localSize(body: Body): THREE.Vector3 {
    const size = body.geometry.boundingBox!.getSize(new THREE.Vector3());
    return size.set(size.x * Math.abs(body.scale.x), size.y * Math.abs(body.scale.y), size.z * Math.abs(body.scale.z));
  }

  /** Volume (mm³) and area (mm²) of the placed body. */
  measure(body: Body): { volume: number; area: number } {
    let base = measureCache.get(body.geometry);
    if (!base) {
      base = volumeAndArea(body.geometry.getAttribute('position').array as Float32Array);
      measureCache.set(body.geometry, base);
    }
    const s = body.scale;
    const uniform = Math.abs(Math.abs(s.x) - Math.abs(s.y)) < 1e-12 && Math.abs(Math.abs(s.x) - Math.abs(s.z)) < 1e-12;
    const det = Math.abs(s.x * s.y * s.z);
    if (uniform) return { volume: base.volume * det, area: base.area * s.x * s.x };
    return { volume: base.volume * det, area: volumeAndArea(this.worldPositions(body)).area };
  }

  topology(body: Body): TopologyReport {
    let t = topoCache.get(body.geometry);
    if (!t) {
      t = analyzeTopology(body.geometry.getAttribute('position').array as Float32Array);
      topoCache.set(body.geometry, t);
    }
    return t;
  }

  // ---- selection ----------------------------------------------------------
  select(ids: string[], mode: 'replace' | 'toggle' | 'add' = 'replace') {
    if (mode === 'replace') this.selection = [...ids];
    else if (mode === 'add') this.selection = [...new Set([...this.selection, ...ids])];
    else {
      const set = new Set(this.selection);
      for (const id of ids) {
        if (set.has(id)) set.delete(id);
        else set.add(id);
      }
      this.selection = [...set];
    }
    this.selectionChanged();
  }

  // ---- history ------------------------------------------------------------
  restore(snap: Pick<Snapshot, 'bodies'>) {
    this.bodies = snap.bodies.map(bodyOf);
    const before = this.selection.length;
    this.selection = this.selection.filter((id) => this.get(id));
    this.changed();
    if (this.selection.length !== before) this.selectionChanged();
  }

  /** Take these bodies as they are in `snap` (removing the ones it doesn't have). Does not commit. */
  adopt(snap: Pick<Snapshot, 'bodies'>, ids: string[]) {
    const from = new Map(snap.bodies.map((b) => [b.id, b]));
    for (const id of ids) {
      const i = this.bodies.findIndex((b) => b.id === id);
      const s = from.get(id);
      if (!s) { if (i >= 0) this.bodies.splice(i, 1); continue; }
      if (i >= 0) this.bodies[i] = bodyOf(s);
      else this.bodies.push(bodyOf(s));
    }
    this.selection = this.selection.filter((id) => this.get(id));
    this.changed();
  }

  /** A body as of the latest step (before any uncommitted change). */
  committed(id: string): BodySnapshot | undefined {
    return this.history[this.cursor].bodies.find((b) => b.id === id);
  }

  /** Record the current state as an undoable step; `op` lets the timeline recompute it later. */
  commit(label: string, op?: OpRecord) {
    if (this.editBase) return; // an earlier step is open for editing; its dialog decides what happens
    const snap = this.capture(label);
    snap.op = op;
    snap.touched = touchedBetween(this.history[this.cursor].bodies, snap.bodies);
    this.history.splice(this.cursor + 1);
    this.history.push(snap);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    this.cursor = this.history.length - 1;
    this.revision++;
    this.rewrites = [];
    this.dispatchEvent(new Event('history'));
  }

  /** Replace the latest undo step with the current state (refining an edit that was just committed). */
  amend(label: string, op?: OpRecord) {
    if (this.cursor === 0) return this.commit(label, op);
    if (this.editBase) return;
    const snap = this.capture(label);
    snap.op = op;
    snap.touched = touchedBetween(this.history[this.cursor - 1].bodies, snap.bodies);
    this.history.splice(this.cursor + 1);
    this.history[this.cursor] = snap;
    this.revision++;
    this.rewrites = [];
    this.dispatchEvent(new Event('history'));
  }

  /** The current state as a step (not recorded). */
  capture(label = ''): Snapshot {
    return {
      label,
      touched: [],
      bodies: this.bodies.map((b) => ({
        id: b.id,
        name: b.name,
        color: b.color,
        visible: b.visible,
        geometry: b.geometry,
        p: b.position.toArray(),
        q: b.quaternion.toArray(),
        s: b.scale.toArray(),
      })),
    };
  }

  // ---- timeline -------------------------------------------------------------
  /** Every step, oldest first; the first is the starting state. */
  get steps(): readonly Snapshot[] {
    return this.history;
  }
  /** Index of the step the document is at (later ones are undone). */
  get stepIndex() {
    return this.cursor;
  }
  get editing() {
    return !!this.editBase;
  }

  /** Show the state before step `index` so it can be edited; `revert` returns here until `endEdit`. */
  beginEdit(index: number) {
    this.editBase = this.history[index - 1];
    this.restore(this.editBase);
  }

  endEdit() {
    if (!this.editBase) return;
    this.editBase = null;
    this.restore(this.history[this.cursor]);
  }

  /**
   * Replace the timeline after editing or removing a step or changing parameters; `label` names the
   * change for undo.
   */
  rewrite(history: Snapshot[], cursor: number, label: string, parameters = this.parameters) {
    const previous = { history: this.history, cursor: this.cursor, parameters: this.parameters, label, base: this.revision };
    if (!this.pendingRewrite) this.rewrites = []; // older ones can't be reached by undo any more
    this.editBase = null;
    this.history = history;
    this.cursor = Math.max(0, Math.min(cursor, history.length - 1));
    this.parameters = parameters;
    this.revision++;
    this.rewrites.push({ ...previous, revision: this.revision });
    if (this.rewrites.length > REWRITE_LIMIT) this.rewrites.shift();
    this.restore(this.history[this.cursor]);
    this.dispatchEvent(new Event('history'));
  }

  /** Start over with a saved timeline and parameters, or an empty project. */
  load(history: Snapshot[] = [], cursor = 0, parameters: readonly Parameter[] = []) {
    this.editBase = null;
    this.rewrites = [];
    this.parameters = parameters;
    this.history = history.length ? history : [{ label: 'Start', bodies: [], touched: [] }];
    this.cursor = Math.max(0, Math.min(cursor, this.history.length - 1));
    reserveIds(this.history.flatMap((s) => s.bodies.map((b) => b.id)));
    this.colorIndex = this.history[this.cursor].bodies.length;
    this.revision++;
    this.selection = [];
    this.restore(this.history[this.cursor]);
    this.selectionChanged();
    this.dispatchEvent(new Event('history'));
  }

  /** The latest rewrite, while undo would still revert it. */
  private get pendingRewrite() {
    const r = this.rewrites[this.rewrites.length - 1];
    return r && r.revision === this.revision ? r : null;
  }

  get undoLabel() {
    return this.pendingRewrite?.label ?? (this.cursor > 0 ? this.history[this.cursor].label : null);
  }
  get redoLabel() {
    return this.cursor < this.history.length - 1 ? this.history[this.cursor + 1].label : null;
  }

  undo() {
    const r = this.pendingRewrite;
    if (r) {
      this.rewrites.pop();
      this.history = r.history;
      this.cursor = r.cursor;
      this.parameters = r.parameters;
      this.revision++;
      // back to just after the rewrite before it (if that came right before), so undo can revert that one next
      const prev = this.rewrites[this.rewrites.length - 1];
      if (prev?.revision === r.base) prev.revision = this.revision;
      else this.rewrites = [];
    } else {
      if (this.cursor === 0) return;
      this.cursor--;
      this.revision++;
      this.rewrites = [];
    }
    this.restore(this.history[this.cursor]);
    this.dispatchEvent(new Event('history'));
  }

  redo() {
    if (this.cursor >= this.history.length - 1) return;
    this.cursor++;
    this.revision++;
    this.rewrites = [];
    this.restore(this.history[this.cursor]);
    this.dispatchEvent(new Event('history'));
  }

  /** Discard uncommitted edits (e.g. a cancelled command preview). */
  revert() {
    this.restore(this.editBase ?? this.history[this.cursor]);
  }
}
