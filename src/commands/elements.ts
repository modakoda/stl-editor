import * as THREE from 'three';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { App } from '../app';
import { makeGeometry, type Body, type Doc } from '../core/doc';
import {
  buildTopology, edgeChain, edgesVertices, faceBoundary, faceTriangles, findEdgeSide, findFace, findTriangle, findVertexCorner,
  isCorner, NONE, smoothRegion, solveOffset, trianglesVertices, vertexFaces, writeVertices, type Topology,
} from '../core/topology';
import { bodiesOf, complete, defineOp, opRecord, titled, type StepEdit } from '../timeline';
import type { FieldDef, Values } from '../ui/command';
import { h, toast } from '../ui/dom';
import { ExprField } from '../ui/fields';
import type { Hit } from '../viewer/viewport';

export type SelectMode = 'body' | 'face' | 'edge' | 'vertex';
type Filter = 'smart' | 'face' | 'edge' | 'vertex';

/** A picked element, stored by soup index so it survives edits that keep the triangle list (moves, undo). */
export type ElementRef =
  | { kind: 'face'; tri: number; smooth?: boolean }
  | { kind: 'edge'; side: number }
  | { kind: 'vertex'; corner: number };

interface Resolved {
  ref: ElementRef;
  /** Identifies the element (a face, a whole line, a vertex) regardless of which triangle was clicked. */
  key: string;
  tris: ArrayLike<number>;
  edges: number[];
  closed: boolean;
  verts: number[];
}

export interface FaceInfo {
  /** Unit normal (area-weighted average for a curved surface; zero when that cancels out, e.g. a whole cylinder). */
  normal: THREE.Vector3;
  area: number;
  triangles: number;
  planar: boolean;
  /** A point on the face. */
  point: THREE.Vector3;
}

export interface EdgeInfo {
  length: number;
  segments: number;
  closed: boolean;
  start?: THREE.Vector3;
  end?: THREE.Vector3;
}

export interface ElementInfo {
  title: string;
  /** Bounding-box centre of all selected vertices (world). */
  center: THREE.Vector3;
  faces: FaceInfo[];
  edges: EdgeInfo[];
  vertices: number;
  /** Two parallel planar faces: distance between their planes. */
  distance?: number;
  /** Two other planar faces: angle between their normals (degrees). */
  angle?: number;
}

type Placement = Pick<Body, 'position' | 'quaternion' | 'scale'>;

/**
 * One transform of the picked elements: gizmo drags and typed values refine it (amending a single undo
 * step) until the selection changes or something else edits the document.
 */
interface Session extends Placement {
  bodyId: string;
  /** Body shape before the move. */
  geometry: THREE.BufferGeometry;
  topo: Topology;
  items: Resolved[];
  ids: number[];
  /** Local positions of `ids` before the move. */
  base: Float64Array;
  m: THREE.Matrix4;
  inv: THREE.Matrix4;
  /** Inverse of the gizmo frame (pivot) — the handle's transform relative to it is the move. */
  start: THREE.Matrix4;
  normalOnly: boolean;
  /** Gizmo mode it was made with; switching W/E/R starts a new move (and undo step). */
  mode: string;
  noun: string;
  volume: number;
  committed: boolean;
  /** doc.revision this session is in sync with. */
  revision: number;
}

interface Drag {
  mesh: THREE.Mesh;
  preview: THREE.BufferGeometry;
  work: Float32Array;
}

type HudKind = 'normal' | 'translate' | 'rotate' | 'scale';
const AXES = ['x', 'y', 'z'] as const;

const SELECTED = 0x1f6feb;
const HOVER = 0xff8a3d;
/** Hover colour on bodies whose own colour is close to orange. */
const HOVER_ALT = 0xe040c8;
/** Pick tolerances in screen pixels: smart mode prefers faces, the dedicated filters are more forgiving. */
const PX = { smartVertex: 9, smartEdge: 7, vertex: 16, edge: 12 };
const DOUBLE_CLICK_MS = 450;

export const SELECT_HINTS: Record<SelectMode, string> = {
  body: 'Click to select · Click a selected body again to pick a face, edge or vertex · Shift/Ctrl+click to multi-select · Drag to orbit · Right/middle-drag to pan · Scroll to zoom',
  face: 'Faces: click a face (wall) · Shift+click to add · Double-click for a whole curved surface · Drag the arrow or type exact values in Properties',
  edge: 'Edges: click a line · Shift+click to add · Drag the gizmo or type exact values in Properties',
  vertex: 'Vertices: click near a corner · Shift+click to add · Drag the gizmo or type exact coordinates in Properties',
};

const topoCache = new WeakMap<THREE.BufferGeometry, Topology>();

export function topologyOf(g: THREE.BufferGeometry): Topology {
  let t = topoCache.get(g);
  if (!t) {
    t = buildTopology(g.getAttribute('position').array as Float32Array);
    topoCache.set(g, t);
  }
  return t;
}

const positionsOf = (body: Body) => body.geometry.getAttribute('position').array as Float32Array;
const triCount = (body: Body) => body.geometry.getAttribute('position').count / 3;

/** Original triangle of a raycast hit (three-mesh-bvh reorders an index buffer it adds). */
function triangleOf(hit: Hit): number {
  const index = hit.mesh.geometry.index;
  return index ? Math.floor(index.getX(hit.faceIndex * 3) / 3) : hit.faceIndex;
}

function resolve(topo: Topology, ref: ElementRef): Resolved | null {
  const none = { tris: [], edges: [], closed: false };
  if (ref.kind === 'face') {
    if (ref.tri >= topo.triangles) return null;
    const tris = ref.smooth ? smoothRegion(topo, ref.tri) : faceTriangles(topo, topo.faceOf[ref.tri]);
    let min = ref.tri;
    if (ref.smooth) for (const t of tris) min = Math.min(min, t);
    return { ...none, ref, key: ref.smooth ? `s${min}` : `f${topo.faceOf[ref.tri]}`, tris, verts: trianglesVertices(topo, tris) };
  }
  if (ref.kind === 'edge') {
    const e = ref.side < topo.triangles * 3 ? topo.sideEdge[ref.side] : NONE;
    if (e === NONE) return null;
    const chain = edgeChain(topo, e);
    let min = e;
    for (const x of chain.edges) min = Math.min(min, x);
    return { ...none, ref, key: `e${min}`, edges: chain.edges, closed: chain.closed, verts: edgesVertices(topo, chain.edges) };
  }
  if (ref.corner >= topo.triangles * 3) return null;
  const v = topo.vid[ref.corner];
  return { ...none, ref, key: `v${v}`, verts: [v] };
}

function describe(items: Resolved[]): string {
  const names: Record<ElementRef['kind'], [string, string]> = { face: ['face', 'faces'], edge: ['edge', 'edges'], vertex: ['vertex', 'vertices'] };
  const parts = (['face', 'edge', 'vertex'] as const)
    .map((k) => [k, items.filter((i) => i.ref.kind === k).length] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => (n === 1 ? names[k][0] : `${n} ${names[k][1]}`));
  const text = parts.join(', ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// ---- edits as timeline steps ---------------------------------------------------------------------

/** A picked element described by where it is, so it can be found again after earlier steps change the mesh. */
interface ElementAnchor {
  kind: ElementRef['kind'];
  smooth?: boolean;
  /** A point on it, in the body's local frame when it was picked. */
  point: number[];
  /** Face normal or edge direction (local). */
  dir?: number[];
}

interface ElementsParams {
  id: string;
  items: ElementAnchor[];
  /** The body's matrix when the elements were picked. */
  frame: number[];
  /** World-space transform of the picked vertices… */
  world?: number[];
  /** …or a push/pull distance along the face normals. */
  offset?: number;
}

const vec = (topo: Topology, v: number) => new THREE.Vector3().fromArray(topo.verts, v * 3);

function anchorOf(topo: Topology, ref: ElementRef): ElementAnchor {
  if (ref.kind === 'face') {
    const t = ref.tri;
    const point = vec(topo, topo.vid[t * 3]).add(vec(topo, topo.vid[t * 3 + 1])).add(vec(topo, topo.vid[t * 3 + 2])).divideScalar(3);
    const dir = ref.smooth ? Array.from(topo.normals.subarray(t * 3, t * 3 + 3)) : Array.from(topo.faceNormal.subarray(topo.faceOf[t] * 3, topo.faceOf[t] * 3 + 3));
    return { kind: 'face', smooth: ref.smooth, point: point.toArray(), dir };
  }
  if (ref.kind === 'edge') {
    const e = topo.sideEdge[ref.side];
    const a = vec(topo, topo.edgeA[e]), b = vec(topo, topo.edgeB[e]);
    return { kind: 'edge', point: a.clone().add(b).multiplyScalar(0.5).toArray(), dir: b.sub(a).normalize().toArray() };
  }
  return { kind: 'vertex', point: vec(topo, topo.vid[ref.corner]).toArray() };
}

/**
 * Find the anchored elements on the body's current mesh: where they were on the body (it may have been
 * moved since), or else where they were in the world (the mesh may have been rebuilt around them).
 */
function locate(doc: Doc, body: Body, topo: Topology, p: ElementsParams): Resolved[] | null {
  const tol = body.geometry.boundingBox!.getSize(new THREE.Vector3()).length() * 1e-4 + 1e-6;
  const frames = [new THREE.Matrix4(), doc.matrixOf(body).invert().multiply(new THREE.Matrix4().fromArray(p.frame))];
  for (const k of frames) {
    const nm = new THREE.Matrix3().getNormalMatrix(k);
    const refs = p.items.map((a): ElementRef | null => {
      const pt = new THREE.Vector3().fromArray(a.point).applyMatrix4(k).toArray();
      if (a.kind === 'vertex') {
        const corner = findVertexCorner(topo, pt, tol);
        return corner < 0 ? null : { kind: 'vertex', corner };
      }
      if (a.kind === 'edge') {
        const side = findEdgeSide(topo, pt, new THREE.Vector3().fromArray(a.dir!).transformDirection(k).toArray(), tol);
        return side < 0 ? null : { kind: 'edge', side };
      }
      const n = new THREE.Vector3().fromArray(a.dir!).applyMatrix3(nm).normalize().toArray();
      const tri = a.smooth ? findTriangle(topo, pt, n, tol) : findFace(topo, pt, n, tol);
      return tri < 0 ? null : { kind: 'face', tri, smooth: a.smooth };
    });
    if (refs.every((r) => r)) return refs.map((r) => resolve(topo, r!)).filter((r): r is Resolved => !!r);
  }
  return null;
}

const vertsOf = (items: Resolved[]) => [...new Set(items.flatMap((it) => it.verts))];

/** Move vertices to the world position returned by `fn` (null leaves one alone). Does not commit. */
function displace(doc: Doc, body: Body, topo: Topology, verts: number[], fn: (p: THREE.Vector3, v: number) => THREE.Vector3 | null) {
  const m = doc.matrixOf(body);
  const inv = m.clone().invert();
  const ids: number[] = [];
  const xyz: number[] = [];
  for (const v of verts) {
    const p = fn(vec(topo, v).applyMatrix4(m), v);
    if (!p) continue;
    p.applyMatrix4(inv);
    ids.push(v);
    xyz.push(p.x, p.y, p.z);
  }
  const out = new Float32Array(positionsOf(body));
  writeVertices(out, topo, ids, xyz);
  doc.setLocalGeometry(body, out);
}

/** Offset faces along their normals; corners shared by several faces keep every plane exact. */
function offsetFaces(doc: Doc, body: Body, topo: Topology, items: Resolved[], d: number) {
  const tris: number[] = [];
  for (const it of items) for (let i = 0; i < it.tris.length; i++) tris.push(it.tris[i]);
  const around = vertexFaces(topo, tris);
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(doc.matrixOf(body));
  const normals = new Map<number, number[]>();
  const normalOf = (f: number) => {
    let n = normals.get(f);
    if (!n) {
      n = new THREE.Vector3().fromArray(topo.faceNormal, f * 3).applyMatrix3(normalMatrix).normalize().toArray();
      normals.set(f, n);
    }
    return n;
  };
  displace(doc, body, topo, vertsOf(items), (p, v) => {
    const faces = around.get(v);
    if (!faces) return null;
    const u = solveOffset(faces.flatMap(normalOf));
    return p.add(new THREE.Vector3(u[0], u[1], u[2]).multiplyScalar(d));
  });
}

/** Do what `p` says to these elements. Does not commit. */
function editElements(doc: Doc, body: Body, topo: Topology, items: Resolved[], p: ElementsParams) {
  if (p.offset != null) return offsetFaces(doc, body, topo, items, p.offset);
  const w = new THREE.Matrix4().fromArray(p.world!);
  displace(doc, body, topo, vertsOf(items), (q) => q.applyMatrix4(w));
}

function applyElements(app: App, p: ElementsParams) {
  const [body] = bodiesOf(app, [p.id]);
  const topo = topologyOf(body.geometry);
  const items = locate(app.doc, body, topo, p);
  if (!items) throw new Error('The faces, edges or vertices this step moved no longer exist');
  editElements(app.doc, body, topo, items, p);
}

const isTranslation = (w?: number[]) =>
  !!w && [0, 1, 2, 4, 5, 6, 8, 9, 10].every((i) => Math.abs(w[i] - (i % 5 === 0 ? 1 : 0)) < 1e-12);

/** Change a recorded push/pull distance or move. */
function elementsDialog(app: App, edit: StepEdit<ElementsParams>) {
  const p = edit.params;
  const label = app.doc.steps[edit.index].label;
  const pushPull = p.offset != null;
  const fields: FieldDef[] = pushPull
    ? [{ type: 'length', key: 'distance', label: 'Distance', value: p.offset!, hint: 'Along each face normal; positive moves outward' }]
    : (['x', 'y', 'z'] as const).map((k, i) => ({ type: 'length' as const, key: `d${k}`, label: `${k.toUpperCase()} distance`, value: p.world![12 + i] }));
  const params = (v: Values): ElementsParams => pushPull
    ? { ...p, offset: v.distance as number }
    : { ...p, world: new THREE.Matrix4().makeTranslation(v.dx as number, v.dy as number, v.dz as number).toArray() };
  app.command({
    title: titled(edit, label),
    icon: 'move',
    fields: [...fields, { type: 'info', key: 'i', text: 'Neighbouring faces stretch to stay attached, so the body stays closed.' }],
    preview: (v) => {
      app.doc.revert();
      try { applyElements(app, params(v)); } catch { app.doc.revert(); }
    },
    ok: (v) => complete(app, edit, 'elements', params(v), label),
    cancel: () => app.doc.revert(),
  });
}

defineOp<ElementsParams>('elements', {
  icon: 'face',
  reads: (p) => [p.id],
  apply: applyElements,
  edit: elementsDialog,
  editable: (p) => p.offset != null || isTranslation(p.world),
  fields: {
    distance: (p, v) => { p.offset = v; },
    dx: (p, v) => { if (p.world) p.world[12] = v; },
    dy: (p, v) => { if (p.world) p.world[13] = v; },
    dz: (p, v) => { if (p.world) p.world[14] = v; },
  },
});

/** `preferred`, unless the body's own colour has nearly the same hue. */
function contrasting(bodyColor: string, preferred: number, fallback: number): number {
  const a = new THREE.Color(bodyColor).getHSL({ h: 0, s: 0, l: 0 });
  const b = new THREE.Color(preferred).getHSL({ h: 0, s: 0, l: 0 });
  if (a.s < 0.25) return preferred;
  const d = Math.abs(a.h - b.h);
  return Math.min(d, 1 - d) * 360 < 40 ? fallback : preferred;
}

let dotTexture: THREE.Texture | null = null;
function dotMap() {
  if (dotTexture) return dotTexture;
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d')!;
  g.beginPath();
  g.arc(32, 32, 25, 0, Math.PI * 2);
  g.fillStyle = '#fff';
  g.fill();
  g.lineWidth = 8;
  g.strokeStyle = '#151a20';
  g.stroke();
  dotTexture = new THREE.CanvasTexture(c);
  return dotTexture;
}

/** Faces, lines and points drawn in one colour on top of a body. */
class Highlight {
  readonly group = new THREE.Group();
  private faceMat: THREE.MeshBasicMaterial;
  private lineMat: LineMaterial;
  private dotMat: THREE.PointsMaterial;

  constructor(opacity: number) {
    const color = 0xffffff;
    this.faceMat = new THREE.MeshBasicMaterial({
      color, transparent: true, opacity, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
    });
    this.lineMat = new LineMaterial({ color, linewidth: 3.5, transparent: true, depthWrite: false });
    this.dotMat = new THREE.PointsMaterial({
      color, size: 11, sizeAttenuation: false, map: dotMap(), alphaTest: 0.5, transparent: true, depthTest: false,
    });
  }

  /** Redraw `items` of `body`, reading corner positions from `src` (the body's local soup, or a drag preview). */
  set(body: Placement | null, topo: Topology | null, items: Resolved[], src: Float32Array | null, color = SELECTED) {
    for (const c of [...this.group.children]) {
      this.group.remove(c);
      (c as THREE.Mesh).geometry.dispose();
    }
    if (!body || !topo || !src || !items.length) return;
    this.faceMat.color.set(color);
    this.lineMat.color.set(color);
    this.dotMat.color.set(color);
    this.group.position.copy(body.position);
    this.group.quaternion.copy(body.quaternion);
    this.group.scale.copy(body.scale);
    const at = (v: number, out: number[]) => {
      const c = topo.corners[topo.cornerStart[v]] * 3;
      out.push(src[c], src[c + 1], src[c + 2]);
    };

    const tris: number[] = [];
    for (const it of items) for (let i = 0; i < it.tris.length; i++) tris.push(it.tris[i]);
    if (tris.length) {
      const pos = new Float32Array(tris.length * 9);
      tris.forEach((t, i) => pos.set(src.subarray(t * 9, t * 9 + 9), i * 9));
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      const mesh = new THREE.Mesh(g, this.faceMat);
      mesh.renderOrder = 5;
      mesh.raycast = () => {};
      this.group.add(mesh);
    }

    const seg: number[] = [];
    for (const it of items) for (const e of it.edges) { at(topo.edgeA[e], seg); at(topo.edgeB[e], seg); }
    // outline faces so they read on any body colour
    const inFaces = new Set(tris);
    for (const t of tris) {
      for (let k = 0; k < 3; k++) {
        const e = topo.sideEdge[t * 3 + k];
        if (e === NONE) continue;
        const other = topo.edgeT0[e] === t ? topo.edgeT1[e] : topo.edgeT0[e];
        if (topo.edgeUses[e] === 2 && inFaces.has(other)) continue;
        at(topo.edgeA[e], seg);
        at(topo.edgeB[e], seg);
      }
    }
    if (seg.length) {
      const g = new LineSegmentsGeometry();
      g.setPositions(seg);
      const line = new LineSegments2(g, this.lineMat);
      line.renderOrder = 6;
      line.raycast = () => {};
      line.onBeforeRender = (renderer) => renderer.getSize(this.lineMat.resolution);
      this.group.add(line);
    }

    const pts: number[] = [];
    for (const it of items) if (it.ref.kind === 'vertex') at(it.verts[0], pts);
    if (pts.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const points = new THREE.Points(g, this.dotMat);
      points.renderOrder = 7;
      points.raycast = () => {};
      this.group.add(points);
    }
  }
}

/**
 * Picks and edits faces ("walls"), edges ("lines") and vertices of a body. Moving them displaces the
 * mesh vertices; neighbouring triangles stretch to stay attached, so the body stays closed.
 */
export class ElementEditor {
  mode: SelectMode = 'body';
  private bodyId: string | null = null;
  private refs: ElementRef[] = [];
  private refsTris = 0;
  private hoverKey = '';
  private selected = new Highlight(0.42);
  private hovered = new Highlight(0.3);
  /** Gizmo frame at the selection centre (aligned to the normal for a single face); the gizmo drags `handle`. */
  private pivot = new THREE.Group();
  private handle = new THREE.Object3D();
  /** Editable values of the current move, floating next to the gizmo. */
  private hud: CSS2DObject;
  private hudKind: HudKind | null = null;
  private hudFields: { field: ExprField; get(): number }[] = [];
  private rotAxis: 'x' | 'y' | 'z' = 'z';
  private session: Session | null = null;
  private drag: Drag | null = null;
  private inDialog = false;
  private bodyClickedAt = 0;
  private cache: { geometry: THREE.BufferGeometry; refs: ElementRef[]; items: Resolved[]; verts: number[] } | null = null;
  private infoCache: { key: string; items: Resolved[]; info: ElementInfo } | null = null;
  private borderCache: { topo: Topology; face: number; border: ReturnType<typeof faceBoundary> } | null = null;

  constructor(private app: App) {
    const vp = app.vp;
    this.hud = new CSS2DObject(h('div', { class: 'gizmo-hud-anchor' }));
    this.hud.visible = false;
    this.handle.add(this.hud);
    this.pivot.add(this.handle);
    vp.overlay.add(this.selected.group, this.hovered.group, this.pivot);
    vp.baseTool = {
      hover: (e, hit) => this.onHover(e, hit),
      click: (e, hit) => this.onClick(e, hit),
      dblclick: (_e, hit) => this.onDoubleClick(hit),
    };
    app.defaultHint = SELECT_HINTS[this.mode];
    app.doc.addEventListener('change', () => this.docChanged());
    app.doc.addEventListener('selection', () => this.selectionChanged());
    vp.gizmo.addEventListener('dragging-changed', (e) => {
      if (vp.gizmo.object !== this.handle) return;
      if (e.value) this.beginDrag();
      else this.endDrag();
    });
    vp.gizmo.addEventListener('objectChange', () => { if (this.drag) this.dragMoved(); });
    app.on('command', () => { if (!this.inDialog) this.clear(); }); // body-level commands work on whole bodies
    app.on('tool', () => {
      // gizmo mode (W/E/R) changed or a tool took over the viewport
      if (this.session && !this.drag && this.session.mode !== (vp.gizmoMode ?? 'translate')) {
        this.session = null;
        this.updateGizmo();
      } else this.updateHud();
    });
    app.on('settings', () => { this.hudKind = null; this.updateHud(); }); // units
  }

  // ---- state ----------------------------------------------------------------
  get active() {
    return this.refs.length > 0;
  }

  /** Changes whenever the element selection does (for UI that rebuilds on it). */
  get key() {
    return this.current()?.items.map((i) => i.key).join(',') ?? '';
  }

  setMode(mode: SelectMode) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.app.defaultHint = SELECT_HINTS[mode];
    if (!this.app.vp.tool) this.app.setStatus();
    this.setHover(null, null);
    this.app.dispatch('tool');
  }

  cycleMode() {
    const order: SelectMode[] = ['body', 'face', 'edge', 'vertex'];
    this.setMode(order[(order.indexOf(this.mode) + 1) % order.length]);
  }

  /** Deselect all elements; false when nothing was selected. */
  clear(): boolean {
    if (!this.refs.length) return false;
    this.setRefs([], null);
    return true;
  }

  private body(): Body | undefined {
    return this.bodyId ? this.app.doc.get(this.bodyId) : undefined;
  }

  private current() {
    const body = this.body();
    if (!body || !this.refs.length) return null;
    const g = body.geometry;
    const topo = topologyOf(g);
    if (!this.cache || this.cache.geometry !== g || this.cache.refs !== this.refs) {
      const items = this.refs.map((r) => resolve(topo, r)).filter((r): r is Resolved => !!r);
      const verts = new Set<number>();
      for (const it of items) for (const v of it.verts) verts.add(v);
      this.cache = { geometry: g, refs: this.refs, items, verts: [...verts] };
    }
    return { body, topo, items: this.cache.items, verts: this.cache.verts };
  }

  private setRefs(refs: ElementRef[], body: Body | null) {
    this.session = null;
    this.refs = refs;
    this.bodyId = refs.length && body ? body.id : null;
    this.refsTris = refs.length && body ? triCount(body) : 0;
    this.refresh();
    this.app.dispatch('elements');
  }

  private docChanged() {
    if (this.drag) return;
    this.setHover(null, null);
    const body = this.body();
    // a different triangle list (boolean, split, repair, …) makes stored picks meaningless
    if (this.refs.length && (!body || triCount(body) !== this.refsTris)) {
      this.setRefs([], null);
      return;
    }
    if (this.session && this.app.doc.revision !== this.session.revision) this.session = null; // undo, or another edit
    this.refresh();
  }

  private selectionChanged() {
    const sel = this.app.doc.selection;
    if (this.refs.length && (sel.length !== 1 || sel[0] !== this.bodyId)) this.setRefs([], null);
    this.setHover(null, null);
  }

  private refresh() {
    const vp = this.app.vp;
    const cur = this.current();
    this.selected.set(cur?.body ?? null, cur?.topo ?? null, cur?.items ?? [], cur ? positionsOf(cur.body) : null);
    if (vp.elementFocus !== !!cur) {
      vp.elementFocus = !!cur;
      vp.sync();
    }
    this.updateGizmo();
    vp.requestRender();
  }

  // ---- picking ----------------------------------------------------------------
  private get filter(): Filter {
    return this.mode === 'body' ? 'smart' : this.mode;
  }

  /** In the default mode, elements are picked only on the one selected body. */
  private drillsInto(body: Body) {
    if (this.mode !== 'body') return true;
    const sel = this.app.doc.selection;
    return sel.length === 1 && sel[0] === body.id;
  }

  private rayAt(e: { clientX: number; clientY: number }): THREE.Ray {
    const el = this.app.vp.renderer.domElement.getBoundingClientRect();
    const rc = new THREE.Raycaster();
    rc.setFromCamera(new THREE.Vector2(((e.clientX - el.left) / el.width) * 2 - 1, -((e.clientY - el.top) / el.height) * 2 + 1), this.app.vp.camera);
    return rc.ray;
  }

  private border(topo: Topology, face: number) {
    const c = this.borderCache;
    if (c && c.topo === topo && c.face === face) return c.border;
    const border = faceBoundary(topo, face);
    this.borderCache = { topo, face, border };
    return border;
  }

  /** The element under the cursor: a vertex or line close to the pointer wins over the face. */
  private pick(hit: Hit, e: { clientX: number; clientY: number }, filter: Filter): ElementRef | null {
    const topo = topologyOf(hit.body.geometry);
    const tri = triangleOf(hit);
    if (tri >= topo.triangles) return null;
    const m = this.app.doc.matrixOf(hit.body);
    const world = (v: number) => new THREE.Vector3(topo.verts[v * 3], topo.verts[v * 3 + 1], topo.verts[v * 3 + 2]).applyMatrix4(m);
    const ray = this.rayAt(e);
    const wpp = this.app.vp.worldPerPixel(hit.point);
    const border = this.border(topo, topo.faceOf[tri]);

    if (filter === 'smart' || filter === 'vertex') {
      const candidates = new Set<number>();
      if (filter === 'vertex') for (let k = 0; k < 3; k++) candidates.add(topo.vid[tri * 3 + k]);
      for (const ed of border.edges) {
        if (filter === 'smart' && !topo.sharp[ed]) continue;
        for (const v of [topo.edgeA[ed], topo.edgeB[ed]]) {
          if (filter === 'vertex' || isCorner(topo, v)) candidates.add(v); // smart mode: real corners, not points along a circle
        }
      }
      let best = -1;
      let bestD = (filter === 'vertex' ? PX.vertex : PX.smartVertex) * wpp;
      for (const v of candidates) {
        const d = ray.distanceToPoint(world(v));
        if (d < bestD) { bestD = d; best = v; }
      }
      if (best >= 0) return { kind: 'vertex', corner: topo.corners[topo.cornerStart[best]] };
    }
    if (filter === 'smart' || filter === 'edge') {
      let best = -1;
      let bestD = ((filter === 'edge' ? PX.edge : PX.smartEdge) * wpp) ** 2;
      border.edges.forEach((ed, i) => {
        if (!topo.sharp[ed]) return;
        const d = ray.distanceSqToSegment(world(topo.edgeA[ed]), world(topo.edgeB[ed]));
        if (d < bestD) { bestD = d; best = i; }
      });
      if (best >= 0) return { kind: 'edge', side: border.sides[best] };
    }
    return filter === 'smart' || filter === 'face' ? { kind: 'face', tri } : null;
  }

  private setHover(body: Body | null, ref: ElementRef | null) {
    const topo = body && ref ? topologyOf(body.geometry) : null;
    const item = topo && ref ? resolve(topo, ref) : null;
    const key = item ? `${body!.id}:${item.key}` : '';
    if (key === this.hoverKey) return;
    this.hoverKey = key;
    // the body being edited is drawn neutral grey; others keep their colour, which may clash with orange
    const color = !body || (this.refs.length && body.id === this.bodyId) ? HOVER : contrasting(body.color, HOVER, HOVER_ALT);
    this.hovered.set(item ? body : null, topo, item ? [item] : [], body && item ? positionsOf(body) : null, color);
    this.app.vp.requestRender();
  }

  private onHover(e: PointerEvent, hit: Hit | null): boolean {
    if (this.drag) return true;
    if (!hit || !this.drillsInto(hit.body)) {
      this.setHover(null, null);
      return false;
    }
    this.setHover(hit.body, this.pick(hit, e, this.filter));
    return true;
  }

  private onClick(e: PointerEvent, hit: Hit | null): boolean {
    const doc = this.app.doc;
    const multi = e.shiftKey || e.ctrlKey || e.metaKey;
    if (!hit) {
      if (multi && this.refs.length) return true;
      this.clear();
      return false;
    }
    if (!this.drillsInto(hit.body)) {
      this.bodyClickedAt = performance.now();
      return false; // plain body selection
    }
    // the second click of a double-click on a body that was just selected frames it instead
    if (this.mode === 'body' && performance.now() - this.bodyClickedAt < DOUBLE_CLICK_MS) return true;
    const ref = this.pick(hit, e, this.filter);
    if (!ref) return true;
    const body = hit.body;
    if (doc.selection.length !== 1 || doc.selection[0] !== body.id) doc.select([body.id]);
    const item = resolve(topologyOf(body.geometry), ref);
    if (!item) return true;
    let refs: ElementRef[] = [ref];
    const cur = this.bodyId === body.id ? this.current() : null;
    if (multi && cur) {
      const same = cur.items.find((i) => i.key === item.key);
      refs = same ? this.refs.filter((r) => r !== same.ref) : [...this.refs, ref];
    }
    this.setRefs(refs, body);
    return true;
  }

  private onDoubleClick(hit: Hit | null): boolean {
    if (this.mode !== 'face' || !hit || hit.body.id !== this.bodyId) return this.mode === 'body' ? false : !!hit;
    this.selectSurface();
    return true;
  }

  /** Grow the last picked face to the whole smooth surface around it (e.g. a cylinder wall). */
  selectSurface() {
    const last = this.refs[this.refs.length - 1];
    if (!last || last.kind !== 'face' || last.smooth) return;
    this.setRefs([...this.refs.slice(0, -1), { ...last, smooth: true }], this.body() ?? null);
  }

  /** Whether the last picked face is part of a larger smooth surface. */
  get canGrowSurface(): boolean {
    const cur = this.current();
    const last = cur?.items[cur.items.length - 1];
    if (!cur || !last || last.ref.kind !== 'face' || last.ref.smooth) return false;
    return smoothRegion(cur.topo, last.ref.tri).length > last.tris.length;
  }

  // ---- information --------------------------------------------------------------
  info(): ElementInfo | null {
    const cur = this.current();
    if (!cur) return null;
    const { body, topo, items, verts } = cur;
    const key = [body.geometry.uuid, ...body.position.toArray(), ...body.quaternion.toArray(), ...body.scale.toArray()].join(',');
    if (this.infoCache?.key === key && this.infoCache.items === items) return this.infoCache.info;

    const m = this.app.doc.matrixOf(body);
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(m);
    const world = (v: number) => new THREE.Vector3(topo.verts[v * 3], topo.verts[v * 3 + 1], topo.verts[v * 3 + 2]).applyMatrix4(m);
    const box = new THREE.Box3();
    for (const v of verts) box.expandByPoint(world(v));

    const faces: FaceInfo[] = items.filter((i) => i.ref.kind === 'face').map((it) => {
      const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
      const sum = new THREE.Vector3();
      let area = 0;
      for (let i = 0; i < it.tris.length; i++) {
        const t = it.tris[i];
        a.copy(world(topo.vid[t * 3]));
        b.copy(world(topo.vid[t * 3 + 1]));
        c.copy(world(topo.vid[t * 3 + 2]));
        const n = b.sub(a).cross(c.sub(a));
        area += n.length() / 2;
        sum.add(n);
      }
      const f = topo.faceOf[it.tris[0]];
      let planar = true;
      for (let i = 0; i < it.tris.length && planar; i++) planar = topo.faceOf[it.tris[i]] === f;
      const normal = planar
        ? new THREE.Vector3().fromArray(topo.faceNormal, f * 3).applyMatrix3(normalMatrix).normalize()
        : sum.length() > area * 0.2 ? sum.normalize() : new THREE.Vector3(); // sum is 2 × projected area
      return { normal, area, triangles: it.tris.length, planar, point: world(topo.vid[it.tris[0] * 3]) };
    });

    const edges: EdgeInfo[] = items.filter((i) => i.ref.kind === 'edge').map((it) => {
      let length = 0;
      const uses = new Map<number, number>();
      for (const e of it.edges) {
        length += world(topo.edgeA[e]).distanceTo(world(topo.edgeB[e]));
        for (const v of [topo.edgeA[e], topo.edgeB[e]]) uses.set(v, (uses.get(v) ?? 0) + 1);
      }
      const ends = [...uses].filter(([, n]) => n === 1).map(([v]) => world(v));
      const info: EdgeInfo = { length, segments: it.edges.length, closed: it.closed };
      if (!it.closed && ends.length === 2) [info.start, info.end] = ends;
      return info;
    });

    const info: ElementInfo = {
      title: describe(items),
      center: box.isEmpty() ? new THREE.Vector3() : box.getCenter(new THREE.Vector3()),
      faces,
      edges,
      vertices: items.filter((i) => i.ref.kind === 'vertex').length,
    };
    if (items.length === 2 && faces.length === 2 && faces[0].planar && faces[1].planar) {
      const cos = Math.abs(faces[0].normal.dot(faces[1].normal));
      if (cos > Math.cos(THREE.MathUtils.degToRad(0.05))) info.distance = Math.abs(faces[1].point.clone().sub(faces[0].point).dot(faces[0].normal));
      else info.angle = THREE.MathUtils.radToDeg(faces[0].normal.angleTo(faces[1].normal));
    }
    this.infoCache = { key, items, info };
    return info;
  }

  // ---- editing -------------------------------------------------------------------
  /** Parameters that record an edit of `items` (default: all picked elements) as a timeline step. */
  private paramsFor(change: Pick<ElementsParams, 'world' | 'offset'>, items?: Resolved[]): ElementsParams | null {
    const cur = this.current();
    if (!cur) return null;
    return {
      id: cur.body.id, items: (items ?? cur.items).map((it) => anchorOf(cur.topo, it.ref)), frame: this.app.doc.matrixOf(cur.body).toArray(), ...change,
    };
  }

  /** Edit the picked elements (or `items` of them) and record it. */
  private edit(label: string, change: Pick<ElementsParams, 'world' | 'offset'>, items?: Resolved[]) {
    const cur = this.current();
    const p = this.paramsFor(change, items);
    if (!cur || !p) return;
    const before = this.app.doc.measure(cur.body).volume;
    editElements(this.app.doc, cur.body, cur.topo, items ?? cur.items, p);
    this.commit(label, before, p);
  }

  /** Record an edit; from a dialog, its values follow the parameters typed into it. */
  private commit(label: string, volumeBefore: number, p: ElementsParams, dialog = false) {
    const body = this.body();
    this.app.doc.commit(label, dialog ? opRecord('elements', p) : { type: 'elements', params: p });
    if (body && volumeBefore > 0 && this.app.doc.measure(body).volume <= 0) {
      toast('Faces passed through each other and turned the body inside out — undo to revert', 'error', 6000);
    }
  }

  private get noun() {
    return this.current() ? describe(this.current()!.items).toLowerCase() : '';
  }

  translate(delta: THREE.Vector3) {
    if (delta.lengthSq() === 0) return;
    this.edit(`Move ${this.noun}`, { world: new THREE.Matrix4().makeTranslation(delta.x, delta.y, delta.z).toArray() });
  }

  /** Put the selection's centre at an exact world coordinate. */
  setCenter(axis: 'x' | 'y' | 'z', value: number) {
    const info = this.info();
    if (!info) return;
    this.translate(new THREE.Vector3().setComponent('xyz'.indexOf(axis), value - info.center[axis]));
  }

  /** Push (positive, outward) or pull the selected faces by an exact distance. */
  offset(d: number) {
    if (!d || !this.info()?.faces.length) return;
    this.edit('Push/Pull', { offset: d });
  }

  /** Set the distance between two parallel faces by moving the second one picked. */
  setDistance(distance: number) {
    const cur = this.current();
    const info = this.info();
    if (!cur || info?.distance == null) return;
    const n = info.faces[0].normal;
    const s = info.faces[1].point.clone().sub(info.faces[0].point).dot(n);
    const delta = n.clone().multiplyScalar((s < 0 ? -distance : distance) - s);
    this.edit('Face distance', { world: new THREE.Matrix4().makeTranslation(delta.x, delta.y, delta.z).toArray() }, [cur.items[1]]);
  }

  /** Exact move dialog: push/pull along face normals or a vector, with live preview. */
  moveDialog() {
    const cur = this.current();
    if (!cur) return;
    const hasFaces = cur.items.some((i) => i.ref.kind === 'face');
    const noun = this.noun;
    const fields: FieldDef[] = [];
    if (hasFaces) fields.push({ type: 'toggle', key: 'mode', label: 'Direction', value: 'normal', options: [['normal', 'Push/Pull'], ['vector', 'X / Y / Z']] });
    fields.push(
      { type: 'length', key: 'distance', label: 'Distance', value: 0, show: (v) => v.mode === 'normal', hint: 'Along each face normal; positive moves outward' },
      { type: 'length', key: 'dx', label: 'X distance', value: 0, show: (v) => v.mode !== 'normal' },
      { type: 'length', key: 'dy', label: 'Y distance', value: 0, show: (v) => v.mode !== 'normal' },
      { type: 'length', key: 'dz', label: 'Z distance', value: 0, show: (v) => v.mode !== 'normal' },
      { type: 'info', key: 'i', text: 'Neighbouring faces stretch to stay attached, so the body stays closed.' },
    );
    const before = this.app.doc.measure(cur.body).volume;
    const change = (v: Values): Pick<ElementsParams, 'world' | 'offset'> | null => {
      if (v.mode === 'normal') return v.distance ? { offset: v.distance as number } : null;
      const delta = new THREE.Vector3(v.dx as number, v.dy as number, v.dz as number);
      return delta.lengthSq() ? { world: new THREE.Matrix4().makeTranslation(delta.x, delta.y, delta.z).toArray() } : null;
    };
    /** Preview the dialog values; the step's parameters, or null when they don't change anything. */
    const apply = (v: Values) => {
      this.app.doc.revert();
      const c = change(v);
      const p = c && this.paramsFor(c);
      const now = this.current();
      if (p && now) editElements(this.app.doc, now.body, now.topo, now.items, p);
      return p;
    };
    const done = () => {
      this.inDialog = false;
      this.updateGizmo();
    };
    this.inDialog = true;
    this.updateGizmo();
    this.app.command({
      title: `Move ${noun}`,
      icon: 'move',
      fields,
      preview: apply,
      ok: (v) => {
        const p = apply(v);
        done();
        if (p) this.commit(v.mode === 'normal' ? 'Push/Pull' : `Move ${noun}`, before, p, true);
      },
      cancel: () => {
        this.app.doc.revert();
        done();
      },
    });
  }

  // ---- gizmo & move session --------------------------------------------------
  private updateGizmo() {
    const vp = this.app.vp;
    if (this.drag) return;
    const cur = this.current();
    const info = this.info();
    if (!cur || !info || this.inDialog || !cur.body.visible) {
      if (vp.gizmoTarget?.object === this.handle) {
        vp.gizmoTarget = null;
        vp.syncGizmo();
      }
      this.updateHud();
      return;
    }
    if (!this.session) {
      // a fresh move starts at the selection centre, aligned to the normal for a single flat face
      const face = cur.items.length === 1 && info.faces.length === 1 && info.faces[0].planar ? info.faces[0] : null;
      this.pivot.position.copy(info.center);
      this.pivot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), face ? face.normal : new THREE.Vector3(0, 0, 1));
      this.handle.position.set(0, 0, 0);
      this.handle.quaternion.identity();
      this.handle.scale.set(1, 1, 1);
      this.pivot.updateMatrixWorld(true);
      vp.gizmoTarget = { object: this.handle, normalOnly: !!face };
    }
    vp.syncGizmo();
    this.updateHud();
  }

  /** The open move, or a new one starting from the current shape. */
  private ensureSession(): Session | null {
    const doc = this.app.doc;
    if (this.session && doc.revision === this.session.revision) return this.session;
    this.session = null;
    this.updateGizmo(); // reset the gizmo frame to the current selection
    const cur = this.current();
    if (!cur || !this.app.vp.gizmoTarget) return null;
    const { body, topo, items, verts } = cur;
    const base = new Float64Array(verts.length * 3);
    verts.forEach((v, i) => base.set(topo.verts.subarray(v * 3, v * 3 + 3), i * 3));
    const m = doc.matrixOf(body);
    this.session = {
      bodyId: body.id, geometry: body.geometry, position: body.position.clone(), quaternion: body.quaternion.clone(), scale: body.scale.clone(),
      topo, items, ids: verts, base, m, inv: m.clone().invert(), start: this.pivot.matrixWorld.clone().invert(),
      normalOnly: this.app.vp.gizmoTarget.normalOnly, mode: this.app.vp.gizmoMode ?? 'translate', noun: describe(items).toLowerCase(), volume: doc.measure(body).volume,
      committed: false, revision: doc.revision,
    };
    return this.session;
  }

  /** Write the session's base shape, moved by the handle's transform, into `out` (local coordinates). */
  private writeMoved(s: Session, out: Float32Array) {
    this.handle.updateMatrixWorld(true);
    // world-space change of the gizmo, expressed in the body's local frame
    const l = s.inv.clone().multiply(this.handle.matrixWorld.clone().multiply(s.start)).multiply(s.m).elements;
    const xyz = new Float64Array(s.base.length);
    for (let i = 0; i < s.base.length; i += 3) {
      const x = s.base[i], y = s.base[i + 1], z = s.base[i + 2];
      xyz[i] = l[0] * x + l[4] * y + l[8] * z + l[12];
      xyz[i + 1] = l[1] * x + l[5] * y + l[9] * z + l[13];
      xyz[i + 2] = l[2] * x + l[6] * y + l[10] * z + l[14];
    }
    writeVertices(out, s.topo, s.ids, xyz);
  }

  private get handleMoved() {
    const { position: p, quaternion: q, scale: k } = this.handle;
    return p.lengthSq() > 0 || Math.abs(q.w) < 1 - 1e-12 || k.x !== 1 || k.y !== 1 || k.z !== 1;
  }

  private sessionLabel(s: Session) {
    const { position: p, quaternion: q, scale: k } = this.handle;
    const rotated = Math.abs(q.w) < 1 - 1e-12;
    const scaled = k.x !== 1 || k.y !== 1 || k.z !== 1;
    if (!rotated && !scaled) return s.normalOnly ? 'Push/Pull' : `Move ${s.noun}`;
    if (p.lengthSq() === 0 && rotated !== scaled) return `${rotated ? 'Rotate' : 'Scale'} ${s.noun}`;
    return `Transform ${s.noun}`;
  }

  /** Put the moved shape in the document: the first time as a new undo step, afterwards by amending it. */
  private applySession(s: Session) {
    const doc = this.app.doc;
    const body = doc.get(s.bodyId);
    if (!body || (!s.committed && !this.handleMoved)) return;
    const out = new Float32Array(s.geometry.getAttribute('position').array as Float32Array);
    this.writeMoved(s, out);
    body.position.copy(s.position);
    body.quaternion.copy(s.quaternion);
    body.scale.copy(s.scale);
    doc.setLocalGeometry(body, out);
    const label = this.sessionLabel(s);
    // a push/pull is recorded as a distance along the normal, which is also what editing it shows
    const change = label === 'Push/Pull' ? { offset: this.handle.position.z } : { world: this.handle.matrixWorld.clone().multiply(s.start).toArray() };
    const op = {
      type: 'elements',
      params: { id: s.bodyId, items: s.items.map((it) => anchorOf(s.topo, it.ref)), frame: s.m.toArray(), ...change } satisfies ElementsParams,
    };
    if (s.committed) doc.amend(label, op);
    else doc.commit(label, op);
    s.committed = true;
    s.revision = doc.revision;
    if (s.volume > 0 && doc.measure(body).volume <= 0) {
      toast('Faces passed through each other and turned the body inside out — undo to revert', 'error', 6000);
    }
    this.updateHud();
  }

  private beginDrag() {
    const s = this.ensureSession();
    const mesh = s && this.app.vp.meshOf(s.bodyId);
    if (!s || !mesh) return;
    // drag a private copy of the mesh in its pre-move placement; the document changes once, on release
    const work = new Float32Array(s.geometry.getAttribute('position').array as Float32Array);
    const preview = makeGeometry(work);
    mesh.geometry = preview;
    mesh.position.copy(s.position);
    mesh.quaternion.copy(s.quaternion);
    mesh.scale.copy(s.scale);
    mesh.frustumCulled = false;
    for (const c of mesh.children) c.visible = false; // feature edges would lag behind
    this.drag = { mesh, preview, work };
    this.setHover(null, null);
    this.dragMoved();
  }

  private dragMoved() {
    const d = this.drag!;
    const s = this.session;
    if (!s) return;
    this.writeMoved(s, d.work);
    d.preview.getAttribute('position').needsUpdate = true;
    d.preview.computeVertexNormals();
    this.selected.set(s, s.topo, s.items, d.work);
    if (this.app.vp.gizmo.mode === 'rotate') this.rotAxis = dominantAxis(this.handle.quaternion) ?? this.rotAxis;
    this.updateHud();
    this.app.setStatus(`${this.sessionLabel(s)} — type exact values in the box next to the gizmo`);
    this.app.vp.requestRender();
  }

  private endDrag() {
    const d = this.drag;
    if (!d) return;
    this.drag = null;
    d.mesh.frustumCulled = true;
    for (const c of d.mesh.children) c.visible = true;
    this.app.setStatus();
    const s = this.session;
    if (s && (s.committed || this.handleMoved)) this.applySession(s);
    else {
      this.app.vp.sync(); // puts the real geometry back
      this.refresh();
    }
  }

  // ---- on-canvas values ----------------------------------------------------------
  private get hudWanted(): HudKind | null {
    const vp = this.app.vp;
    if (vp.gizmo.object !== this.handle || !vp.gizmoTarget || vp.tool) return null;
    const mode = vp.gizmoMode ?? 'translate';
    return mode === 'translate' && vp.gizmoTarget.normalOnly ? 'normal' : mode;
  }

  /** Show the box of values for the current gizmo mode and refresh what it displays. */
  private updateHud() {
    const kind = this.hudWanted;
    this.hud.visible = !!kind;
    if (!kind) return;
    if (kind !== this.hudKind) this.buildHud(kind);
    for (const f of this.hudFields) f.field.set(f.get());
  }

  private buildHud(kind: HudKind) {
    this.hudKind = kind;
    this.hudFields = [];
    const handle = this.handle;
    /** Change one value of the open move (starting one if needed) and apply it exactly. */
    const edit = (change: () => void) => {
      const s = this.ensureSession();
      if (!s) return;
      change();
      this.applySession(s);
    };
    const row = (label: string, cls: string, kindOf: 'length' | 'angle' | 'scalar', get: () => number, set: (v: number) => void) => {
      const field = new ExprField({ kind: kindOf, value: get(), ctx: this.app.ctx, label, onCommit: (v) => edit(() => set(v)) });
      this.hudFields.push({ field, get });
      return h('div', { class: 'hud-row' }, h('label', { class: cls }, label), field.el);
    };
    const rows: HTMLElement[] = [];
    let title = '';
    if (kind === 'normal') {
      title = 'Push/Pull';
      rows.push(row('Distance', '', 'length', () => handle.position.z, (v) => { handle.position.z = v; }));
    } else if (kind === 'translate') {
      title = 'Move';
      for (const k of AXES) rows.push(row(`Δ${k.toUpperCase()}`, `axis ${k}`, 'length', () => handle.position[k], (v) => { handle.position[k] = v; }));
    } else if (kind === 'rotate') {
      title = 'Rotate';
      const axisOf = (k: 'x' | 'y' | 'z') => new THREE.Vector3().setComponent(AXES.indexOf(k), 1);
      const angle = () => signedAngle(handle.quaternion, this.rotAxis);
      rows.push(row('Angle', '', 'angle', angle, (v) => { handle.quaternion.setFromAxisAngle(axisOf(this.rotAxis), THREE.MathUtils.degToRad(v)); }));
      const seg = h('div', { class: 'seg small' }, ...AXES.map((k) => h('button', {
        type: 'button', class: k === this.rotAxis ? 'on' : '',
        onclick: () => {
          const a = angle();
          this.rotAxis = k;
          seg.querySelectorAll('button').forEach((b, i) => b.classList.toggle('on', AXES[i] === k));
          if (a) edit(() => handle.quaternion.setFromAxisAngle(axisOf(k), THREE.MathUtils.degToRad(a))); // keep the angle, change the axis
        },
      }, k.toUpperCase())));
      rows.push(h('div', { class: 'hud-row' }, h('label', {}, 'About'), seg));
    } else {
      title = 'Scale';
      for (const k of AXES) rows.push(row(k.toUpperCase(), `axis ${k}`, 'scalar', () => handle.scale[k], (v) => { if (v) handle.scale[k] = v; }));
    }
    const panel = h('div', { class: 'gizmo-hud', role: 'group', 'aria-label': `${title} values` },
      h('div', { class: 'hud-title' }, title), ...rows);
    // keep viewport gestures (orbit, picking, zoom) out of the box
    for (const type of ['pointerdown', 'pointerup', 'click', 'dblclick', 'wheel']) panel.addEventListener(type, (e) => e.stopPropagation());
    this.hud.element.replaceChildren(panel);
  }
}

/** Local axis a rotation mostly turns about, or null for none. */
function dominantAxis(q: THREE.Quaternion): 'x' | 'y' | 'z' | null {
  if (Math.abs(q.w) > 1 - 1e-12) return null;
  const c = [Math.abs(q.x), Math.abs(q.y), Math.abs(q.z)];
  return AXES[c.indexOf(Math.max(...c))];
}

/** Rotation angle (degrees) of `q` about one local axis. */
function signedAngle(q: THREE.Quaternion, axis: 'x' | 'y' | 'z'): number {
  const deg = THREE.MathUtils.radToDeg(2 * Math.atan2(q[axis], q.w));
  return deg > 180 ? deg - 360 : deg < -180 ? deg + 360 : deg;
}
