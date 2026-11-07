import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { CSS2DObject, CSS2DRenderer } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh';
import type { Body, Doc } from '../core/doc';

THREE.BufferGeometry.prototype.computeBoundsTree = computeBoundsTree;
THREE.BufferGeometry.prototype.disposeBoundsTree = disposeBoundsTree;
THREE.Mesh.prototype.raycast = acceleratedRaycast;
THREE.Object3D.DEFAULT_UP.set(0, 0, 1); // Z-up, like 3D printers and most STL exporters

const EDGE_LIMIT = 400_000; // triangles; above this feature edges are skipped for speed
const edgeCache = new WeakMap<THREE.BufferGeometry, THREE.EdgesGeometry>();

export interface Hit {
  body: Body;
  mesh: THREE.Mesh;
  point: THREE.Vector3;
  /** World-space face normal. */
  normal: THREE.Vector3;
  faceIndex: number;
}

/** Pointer handler for interactive tools (measure, pick face, ...). */
export interface ViewTool {
  cursor?: string;
  hover?(e: PointerEvent, hit: Hit | null): void;
  click?(e: PointerEvent, hit: Hit | null): void;
  /** Return true when the key was consumed. */
  key?(e: KeyboardEvent): boolean;
  /** Bodies the tool can pick; default all visible. */
  pickable?(body: Body): boolean;
  /** Keep showing the gizmo on its target while the tool is active. */
  keepGizmo?: boolean;
}

/** Default pointer behaviour when no tool is active; return true to skip the built-in body hover/selection. */
export interface BaseTool {
  hover(e: PointerEvent, hit: Hit | null): boolean;
  click(e: PointerEvent, hit: Hit | null): boolean;
  dblclick?(e: MouseEvent, hit: Hit | null): boolean;
}

/** Something other than a body for the gizmo to drag (e.g. selected faces), in its parent's frame. */
export interface GizmoTarget {
  object: THREE.Object3D;
  /** Translate along the local Z axis only (a face normal). */
  normalOnly: boolean;
}

export type GizmoMode = 'translate' | 'rotate' | 'scale' | null;

export class Viewport extends EventTarget {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly persp: THREE.PerspectiveCamera;
  readonly ortho: THREE.OrthographicCamera;
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  readonly controls: OrbitControls;
  readonly gizmo: TransformControls;
  readonly labels: CSS2DRenderer;
  /** Overlay group for tool graphics (measure lines, previews). Not pickable. */
  readonly overlay = new THREE.Group();

  private bodiesGroup = new THREE.Group();
  private gridGroup = new THREE.Group();
  private meshes = new Map<string, THREE.Mesh>();
  private selectionBox = new THREE.Group();
  private headlight = new THREE.DirectionalLight(0xffffff, 1.6);
  private needsRender = true;
  private raycaster = new THREE.Raycaster();
  private downAt: { x: number; y: number; button: number } | null = null;
  private gizmoHot = false;
  private hovered: string | null = null;
  private animation: ((t: number) => boolean) | null = null;

  tool: ViewTool | null = null;
  baseTool: BaseTool | null = null;
  gizmoMode: GizmoMode = null;
  gizmoTarget: GizmoTarget | null = null;
  /** Faces/edges/vertices are selected: the body tint and bounding box step back. */
  elementFocus = false;
  showEdges = true;
  wireframe = false;
  showDimensions = true;
  /** Formats a length in mm for on-screen labels. */
  formatLength: (mm: number) => string = (mm) => `${mm.toFixed(2)} mm`;
  gridSpacingMM = 10;

  constructor(readonly container: HTMLElement, readonly doc: Doc) {
    super();
    this.raycaster.firstHitOnly = true;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setClearColor(0x000000, 0);
    container.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = 'labels-layer';
    container.appendChild(this.labels.domElement);

    this.persp = new THREE.PerspectiveCamera(40, 1, 0.1, 100000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    this.persp.position.set(160, -220, 150);
    this.camera = this.persp;
    this.scene.add(this.persp, this.ortho);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x8890a0, 1.4));
    this.headlight.position.set(-0.5, 1, 1);
    this.scene.add(this.headlight, this.headlight.target);

    this.scene.add(this.gridGroup, this.bodiesGroup, this.selectionBox, this.overlay);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = false;
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = true;
    this.controls.mouseButtons = { LEFT: THREE.MOUSE.ROTATE, MIDDLE: THREE.MOUSE.PAN, RIGHT: THREE.MOUSE.PAN };
    this.controls.addEventListener('change', () => this.cameraChanged());

    this.gizmo = new TransformControls(this.camera, this.renderer.domElement);
    this.gizmo.setSize(0.9);
    this.scene.add(this.gizmo.getHelper());
    this.gizmo.addEventListener('dragging-changed', (e) => {
      this.controls.enabled = !e.value;
      if (!e.value) this.dispatchEvent(new CustomEvent('gizmo-end', { detail: this.gizmo.mode }));
    });
    this.gizmo.addEventListener('objectChange', () => this.gizmoMoved());
    this.gizmo.addEventListener('change', () => this.requestRender());

    this.rebuildGrid(200);
    this.bindPointer();
    new ResizeObserver(() => this.resize()).observe(container);
    this.resize();
    doc.addEventListener('change', () => this.sync());
    doc.addEventListener('selection', () => this.sync());
    this.loop();
  }

  // ---- rendering -----------------------------------------------------------
  requestRender() {
    this.needsRender = true;
  }

  private loop = () => {
    requestAnimationFrame(this.loop);
    if (this.animation && !this.animation(performance.now())) this.animation = null;
    if (!this.needsRender && !this.animation) return;
    this.needsRender = false;
    this.headlight.position.copy(this.camera.position);
    this.headlight.target.position.copy(this.controls.target);
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
    this.dispatchEvent(new Event('render'));
  };

  private resize() {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setSize(w, h);
    this.labels.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.updateOrthoFrustum();
    this.requestRender();
  }

  private orthoHeight = 300;
  private updateOrthoFrustum() {
    const aspect = this.persp.aspect;
    const h = this.orthoHeight / 2;
    this.ortho.left = -h * aspect;
    this.ortho.right = h * aspect;
    this.ortho.top = h;
    this.ortho.bottom = -h;
    this.ortho.updateProjectionMatrix();
  }

  private cameraChanged() {
    this.updateClipping();
    this.updateDimensionLabels();
    this.requestRender();
    this.dispatchEvent(new Event('camera'));
  }

  private updateClipping() {
    const dist = this.camera.position.distanceTo(this.controls.target);
    const sceneR = Math.max(this.sceneRadius(), 1);
    this.persp.near = Math.max(0.001, Math.min(dist, sceneR) / 1000);
    this.persp.far = (dist + sceneR) * 20;
    this.persp.updateProjectionMatrix();
    this.ortho.near = -(dist + sceneR) * 20;
    this.ortho.far = (dist + sceneR) * 20;
    this.ortho.updateProjectionMatrix();
  }

  private sceneRadius() {
    const box = new THREE.Box3().setFromObject(this.bodiesGroup);
    return box.isEmpty() ? 100 : box.getBoundingSphere(new THREE.Sphere()).radius + box.getCenter(new THREE.Vector3()).length();
  }

  // ---- camera --------------------------------------------------------------
  get isOrtho() {
    return this.camera === this.ortho;
  }

  setOrthographic(on: boolean) {
    if (on === this.isOrtho) return;
    const fovRad = THREE.MathUtils.degToRad(this.persp.fov);
    const target = this.controls.target;
    if (on) {
      const dist = this.persp.position.distanceTo(target);
      this.orthoHeight = 2 * dist * Math.tan(fovRad / 2);
      this.ortho.zoom = 1;
      this.ortho.position.copy(this.persp.position);
      this.ortho.quaternion.copy(this.persp.quaternion);
      this.updateOrthoFrustum();
      this.camera = this.ortho;
    } else {
      const visible = this.orthoHeight / this.ortho.zoom;
      const dist = visible / (2 * Math.tan(fovRad / 2));
      const dir = this.ortho.position.clone().sub(target).normalize();
      this.persp.position.copy(target).addScaledVector(dir, dist);
      this.camera = this.persp;
    }
    this.controls.object = this.camera;
    this.gizmo.camera = this.camera;
    this.controls.update();
    this.cameraChanged();
  }

  /** Animate to look along -dir (dir points from target towards camera). */
  setView(dir: THREE.Vector3, box?: THREE.Box3) {
    const target = box && !box.isEmpty() ? box.getCenter(new THREE.Vector3()) : this.controls.target.clone();
    const d = dir.clone().normalize();
    if (Math.abs(d.z) > 0.9999) d.set(0, -1e-4, Math.sign(d.z)).normalize(); // avoid the pole; keep FRONT towards screen bottom/top
    const dist = box && !box.isEmpty() ? this.fitDistance(box) : this.camera.position.distanceTo(this.controls.target);
    this.animateTo(target, d, dist, box);
  }

  fit(box?: THREE.Box3) {
    const b = box && !box.isEmpty() ? box : new THREE.Box3().setFromObject(this.bodiesGroup);
    if (b.isEmpty()) b.set(new THREE.Vector3(-50, -50, 0), new THREE.Vector3(50, 50, 50));
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.animateTo(b.getCenter(new THREE.Vector3()), dir, this.fitDistance(b), b);
  }

  private fitDistance(box: THREE.Box3) {
    const r = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 1);
    const fov = THREE.MathUtils.degToRad(this.persp.fov);
    const fitH = r / Math.sin(fov / 2);
    const fitW = r / Math.sin(Math.atan(Math.tan(fov / 2) * this.persp.aspect));
    return Math.max(fitH, fitW) * 1.15;
  }

  private animateTo(target: THREE.Vector3, dir: THREE.Vector3, dist: number, box?: THREE.Box3) {
    const startTarget = this.controls.target.clone();
    const startOffset = this.camera.position.clone().sub(startTarget);
    const startDist = startOffset.length();
    const startDir = startOffset.normalize();
    const endDir = dir.clone().normalize();
    const startZoom = this.ortho.zoom;
    let endZoom = startZoom;
    if (box && this.isOrtho) {
      const r = Math.max(box.getBoundingSphere(new THREE.Sphere()).radius, 1);
      endZoom = this.orthoHeight / (r * 2.3 * Math.max(1, 1 / this.persp.aspect));
    }
    const q = new THREE.Quaternion().setFromUnitVectors(startDir, endDir);
    const t0 = performance.now();
    const duration = 350;
    this.animation = (now) => {
      const t = Math.min(1, (now - t0) / duration);
      const k = t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
      const d = startDir.clone().applyQuaternion(new THREE.Quaternion().slerp(q, k));
      if (t === 1) d.copy(endDir);
      const curTarget = startTarget.clone().lerp(target, k);
      const curDist = startDist + (dist - startDist) * k;
      this.controls.target.copy(curTarget);
      this.camera.position.copy(curTarget).addScaledVector(d, this.isOrtho ? Math.max(curDist, 1) : curDist);
      if (this.isOrtho) {
        this.ortho.zoom = startZoom + (endZoom - startZoom) * k;
        this.ortho.updateProjectionMatrix();
      }
      this.camera.lookAt(curTarget);
      this.controls.update();
      return t < 1;
    };
  }

  // ---- grid ----------------------------------------------------------------
  rebuildGrid(extentHint?: number) {
    this.gridGroup.clear();
    const minor = this.gridSpacingMM;
    const major = minor * 10;
    const r = Math.max(extentHint ?? this.sceneRadius() * 1.5, major * 2);
    const half = Math.ceil(r / major) * major;
    const minorPts: number[] = [];
    const majorPts: number[] = [];
    const lines = Math.round((half * 2) / minor);
    const drawMinor = lines <= 800;
    for (let i = 0; i <= lines; i++) {
      const v = -half + i * minor;
      const isMajor = Math.abs(Math.round(v / major) * major - v) < minor * 1e-6;
      if (!isMajor && !drawMinor) continue;
      const pts = isMajor ? majorPts : minorPts;
      if (Math.abs(v) < minor * 1e-6) continue; // origin lines are drawn as axes
      pts.push(-half, v, 0, half, v, 0, v, -half, 0, v, half, 0);
    }
    const mk = (pts: number[], color: number, opacity: number) => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      const m = new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthWrite: false });
      const l = new THREE.LineSegments(g, m);
      l.renderOrder = -1;
      return l;
    };
    this.gridGroup.add(mk(minorPts, 0x7a8696, 0.22), mk(majorPts, 0x5d6878, 0.45));
    const axis = (to: [number, number, number], from: [number, number, number], color: number) => {
      const l = mk([...from, ...to], color, 0.9);
      l.renderOrder = 0;
      return l;
    };
    this.gridGroup.add(
      axis([half, 0, 0], [-half, 0, 0], 0xd9534f),
      axis([0, half, 0], [0, -half, 0], 0x5cb85c),
      axis([0, 0, major], [0, 0, 0], 0x4a7fd6),
    );
    this.requestRender();
  }

  // ---- scene sync ----------------------------------------------------------
  meshOf(id: string) {
    return this.meshes.get(id);
  }

  sync() {
    const live = new Set(this.doc.bodies.map((b) => b.id));
    for (const [id, mesh] of this.meshes) {
      if (!live.has(id)) {
        this.bodiesGroup.remove(mesh);
        (mesh.material as THREE.Material).dispose();
        mesh.geometry.dispose(); // GPU buffers only; data stays for undo
        this.meshes.delete(id);
      }
    }
    const selected = new Set(this.doc.selection);
    for (const body of this.doc.bodies) {
      let mesh = this.meshes.get(body.id);
      if (!mesh) {
        const mat = new THREE.MeshStandardMaterial({
          metalness: 0.05,
          roughness: 0.55,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        });
        mesh = new THREE.Mesh(body.geometry, mat);
        mesh.userData.bodyId = body.id;
        this.meshes.set(body.id, mesh);
        this.bodiesGroup.add(mesh);
      }
      if (mesh.geometry !== body.geometry) {
        mesh.geometry.dispose();
        mesh.geometry = body.geometry;
      }
      if (!body.geometry.boundsTree) body.geometry.computeBoundsTree();
      mesh.position.copy(body.position);
      mesh.quaternion.copy(body.quaternion);
      mesh.scale.copy(body.scale);
      mesh.visible = body.visible;
      const mat = mesh.material as THREE.MeshStandardMaterial;
      const isSel = selected.has(body.id);
      mat.color.set(isSel && this.elementFocus ? 0xb7bfc9 : body.color); // neutral while its faces/edges are edited
      mat.wireframe = this.wireframe;
      const isHover = this.hovered === body.id;
      mat.emissive.set(isSel ? 0x1f6feb : isHover ? 0x3a4a5a : 0x000000);
      mat.emissiveIntensity = isSel ? (this.elementFocus ? 0 : 0.3) : isHover ? 0.3 : 0;
      this.syncEdges(mesh, isSel);
    }
    this.syncGizmo();
    this.updateSelectionBox();
    this.requestRender();
  }

  private syncEdges(mesh: THREE.Mesh, selected: boolean) {
    const want = this.showEdges && !this.wireframe && mesh.geometry.getAttribute('position').count / 3 <= EDGE_LIMIT;
    let edges = mesh.children.find((c) => c.userData.edges) as THREE.LineSegments | undefined;
    if (!want) {
      if (edges) mesh.remove(edges);
      return;
    }
    let eg = edgeCache.get(mesh.geometry);
    if (!eg) {
      eg = new THREE.EdgesGeometry(mesh.geometry, 30);
      edgeCache.set(mesh.geometry, eg);
    }
    if (!edges) {
      edges = new THREE.LineSegments(eg, new THREE.LineBasicMaterial({ transparent: true }));
      edges.userData.edges = true;
      edges.raycast = () => {};
      mesh.add(edges);
    }
    edges.geometry = eg;
    const m = edges.material as THREE.LineBasicMaterial;
    m.color.set(selected ? 0x0b4fc4 : 0x1d232b);
    m.opacity = selected ? 0.8 : 0.45;
  }

  setGizmoMode(mode: GizmoMode) {
    this.gizmoMode = mode;
    this.syncGizmo();
  }

  syncGizmo() {
    const target = this.gizmoTarget;
    if (target && (!this.tool || this.tool.keepGizmo)) {
      const mode = this.gizmoMode ?? 'translate';
      this.gizmo.setMode(mode);
      this.gizmo.setSpace('local'); // the target's frame: snapping applies to the offset, not the absolute position
      this.gizmo.showX = this.gizmo.showY = !(target.normalOnly && mode === 'translate');
      if (this.gizmo.object !== target.object) this.gizmo.attach(target.object);
      this.requestRender();
      return;
    }
    this.gizmo.setSpace('world');
    this.gizmo.showX = this.gizmo.showY = true;
    const sel = this.doc.selected;
    const mesh = sel.length === 1 && sel[0].visible ? this.meshes.get(sel[0].id) : undefined;
    if (this.gizmoMode && mesh && !this.tool) {
      this.gizmo.setMode(this.gizmoMode);
      if (this.gizmo.object !== mesh) this.gizmo.attach(mesh);
    } else if (this.gizmo.object) {
      this.gizmo.detach();
    }
    this.requestRender();
  }

  private gizmoMoved() {
    const mesh = this.gizmo.object as THREE.Mesh | undefined;
    const body = mesh && this.doc.get(mesh.userData.bodyId);
    if (!mesh || !body) return;
    body.position.copy(mesh.position);
    body.quaternion.copy(mesh.quaternion);
    body.scale.copy(mesh.scale);
    this.doc.changed();
  }

  // ---- selection box + dimensions -------------------------------------------
  private updateSelectionBox() {
    for (const c of [...this.selectionBox.children]) {
      c.traverse((o) => { if (o instanceof CSS2DObject) o.element.remove(); });
      this.selectionBox.remove(c);
    }
    const sel = this.doc.selected.filter((b) => b.visible);
    if (!sel.length || !this.showDimensions || this.elementFocus) return;
    const box = this.doc.boxOf(sel);
    if (box.isEmpty()) return;
    const helper = new THREE.Box3Helper(box, 0x1f6feb);
    (helper.material as THREE.LineBasicMaterial).transparent = true;
    (helper.material as THREE.LineBasicMaterial).opacity = 0.55;
    helper.raycast = () => {};
    this.selectionBox.add(helper);
    const { min, max } = box;
    const mk = (cls: string) => {
      const el = document.createElement('div');
      el.className = `dim-label ${cls}`;
      const obj = new CSS2DObject(el);
      this.selectionBox.add(obj);
      return obj;
    };
    const x = mk('x'), y = mk('y'), z = mk('z');
    x.userData.axis = 'x';
    y.userData.axis = 'y';
    z.userData.axis = 'z';
    x.element.textContent = this.formatLength(max.x - min.x);
    y.element.textContent = this.formatLength(max.y - min.y);
    z.element.textContent = this.formatLength(max.z - min.z);
    this.selectionBox.userData.box = box;
    this.updateDimensionLabels();
  }

  /** Place dimension labels on the box edges closest to the viewer. */
  private updateDimensionLabels() {
    const box = this.selectionBox.userData.box as THREE.Box3 | undefined;
    if (!box || !this.selectionBox.children.length) return;
    const cam = this.camera.position;
    const c = box.getCenter(new THREE.Vector3());
    const px = cam.x > c.x ? box.max.x : box.min.x;
    const qx = cam.x > c.x ? box.min.x : box.max.x;
    const py = cam.y > c.y ? box.max.y : box.min.y;
    for (const o of this.selectionBox.children) {
      if (!(o instanceof CSS2DObject)) continue;
      if (o.userData.axis === 'x') o.position.set(c.x, py, box.min.z);
      if (o.userData.axis === 'y') o.position.set(px, c.y, box.min.z);
      // height goes on the far vertical edge so it doesn't collide with the Y label at the near corner
      if (o.userData.axis === 'z') o.position.set(qx, py, c.z);
    }
  }

  // ---- picking ---------------------------------------------------------------
  private ndc(clientX: number, clientY: number) {
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  }

  pick(clientX: number, clientY: number, filter?: (b: Body) => boolean): Hit | null {
    this.raycaster.setFromCamera(this.ndc(clientX, clientY), this.camera);
    const candidates = [...this.meshes.values()].filter((m) => {
      const body = this.doc.get(m.userData.bodyId);
      return body && body.visible && (!filter || filter(body));
    });
    let best: Hit | null = null;
    for (const mesh of candidates) {
      const hits = this.raycaster.intersectObject(mesh, false);
      const h = hits[0];
      if (!h || h.faceIndex == null || (best && h.distance >= best.point.distanceTo(this.raycaster.ray.origin))) continue;
      const normal = this.faceNormalWorld(mesh, h.faceIndex);
      best = { body: this.doc.get(mesh.userData.bodyId)!, mesh, point: h.point.clone(), normal, faceIndex: h.faceIndex };
    }
    return best;
  }

  /** World-space vertices of a triangle. */
  triangleWorld(mesh: THREE.Mesh, faceIndex: number): [THREE.Vector3, THREE.Vector3, THREE.Vector3] {
    const pos = mesh.geometry.getAttribute('position');
    const index = mesh.geometry.index; // three-mesh-bvh adds (and reorders) an index buffer
    const vi = (k: number) => (index ? index.getX(faceIndex * 3 + k) : faceIndex * 3 + k);
    const v = [0, 1, 2].map((k) => new THREE.Vector3().fromBufferAttribute(pos, vi(k)).applyMatrix4(mesh.matrixWorld));
    return v as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  }

  faceNormalWorld(mesh: THREE.Mesh, faceIndex: number) {
    const [a, b, c] = this.triangleWorld(mesh, faceIndex);
    return new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a)).normalize();
  }

  toScreen(p: THREE.Vector3): THREE.Vector2 {
    const v = p.clone().project(this.camera);
    const r = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(r.left + ((v.x + 1) / 2) * r.width, r.top + ((1 - v.y) / 2) * r.height);
  }

  /** World units per screen pixel at a point (for constant-size markers). */
  worldPerPixel(p: THREE.Vector3) {
    const h = this.renderer.domElement.clientHeight || 1;
    if (this.isOrtho) return (this.ortho.top - this.ortho.bottom) / this.ortho.zoom / h;
    const dist = p.distanceTo(this.camera.position);
    return (2 * dist * Math.tan(THREE.MathUtils.degToRad(this.persp.fov) / 2)) / h;
  }

  // ---- pointer ---------------------------------------------------------------
  private bindPointer() {
    const el = this.renderer.domElement;
    el.addEventListener('pointerdown', (e) => {
      this.downAt = { x: e.clientX, y: e.clientY, button: e.button };
      this.gizmoHot = this.gizmo.axis !== null && !!this.gizmo.object;
    });
    el.addEventListener('pointermove', (e) => {
      if (e.buttons) return;
      this.handleHover(e);
    });
    el.addEventListener('pointerleave', () => {
      if (this.hovered) { this.hovered = null; this.sync(); }
      const e = new PointerEvent('pointermove');
      if (this.tool) this.tool.hover?.(e, null);
      else this.baseTool?.hover(e, null);
      this.requestRender();
    });
    el.addEventListener('pointerup', (e) => {
      const d = this.downAt;
      this.downAt = null;
      if (!d || d.button !== 0 || this.gizmoHot) return;
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) return; // it was an orbit drag
      this.handleClick(e);
    });
    el.addEventListener('contextmenu', (e) => e.preventDefault());
    el.addEventListener('dblclick', (e) => {
      const hit = this.pick(e.clientX, e.clientY);
      if (!hit || this.tool || this.baseTool?.dblclick?.(e, hit)) return;
      this.fit(this.doc.worldBox(hit.body));
    });
  }

  private hoverQueued = false;
  private handleHover(e: PointerEvent) {
    if (this.hoverQueued) return;
    this.hoverQueued = true;
    requestAnimationFrame(() => {
      this.hoverQueued = false;
      const tool = this.tool;
      const hit = this.pick(e.clientX, e.clientY, tool?.pickable);
      this.renderer.domElement.style.cursor = tool?.cursor ?? (hit ? 'pointer' : 'default');
      if (tool) {
        tool.hover?.(e, hit);
        this.requestRender();
        return;
      }
      const handled = this.baseTool?.hover(e, hit) ?? false;
      this.requestRender();
      const id = handled ? null : hit?.body.id ?? null;
      if (id !== this.hovered) {
        this.hovered = id;
        this.sync();
      }
    });
  }

  private handleClick(e: PointerEvent) {
    const hit = this.pick(e.clientX, e.clientY, this.tool?.pickable);
    if (this.tool) {
      this.tool.click?.(e, hit);
      this.requestRender();
      return;
    }
    if (this.baseTool?.click(e, hit)) {
      this.requestRender();
      return;
    }
    const multi = e.shiftKey || e.ctrlKey || e.metaKey;
    if (hit) this.doc.select([hit.body.id], multi ? 'toggle' : 'replace');
    else if (!multi) this.doc.select([]);
  }

  /** Snapshot of the canvas as a PNG data URL. */
  screenshot(): string {
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }
}
