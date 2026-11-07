import * as THREE from 'three';
import type { App } from '../app';
import { commitColour, renameBody } from '../commands/mesh';
import { bakeTransform, centerOnOrigin, commitPlacement, dropToFloor } from '../commands/transform';
import type { ElementInfo } from '../commands/elements';
import type { Body } from '../core/doc';
import { h, icon } from './dom';
import { ExprField } from './fields';

type Anchor = 'min' | 'center' | 'max';
const AXES = ['x', 'y', 'z'] as const;

/** Remember the Euler angles a user typed so decomposition doesn't flip them (e.g. 180,60,180 vs 0,120,0). */
const typedEuler = new Map<string, { q: THREE.Quaternion; e: [number, number, number] }>();

function eulerDeg(body: Body): [number, number, number] {
  const t = typedEuler.get(body.id);
  if (t && Math.abs(t.q.dot(body.quaternion)) > 1 - 1e-12) return t.e;
  const e = new THREE.Euler().setFromQuaternion(body.quaternion, 'XYZ');
  return [e.x, e.y, e.z].map((r) => THREE.MathUtils.radToDeg(r)) as [number, number, number];
}

/** "+Z" for axis-aligned normals, otherwise the components. */
function formatNormal(n: THREE.Vector3): string {
  if (n.lengthSq() === 0) return 'Varies';
  const names = ['X', 'Y', 'Z'];
  for (let i = 0; i < 3; i++) {
    const c = n.getComponent(i);
    if (Math.abs(Math.abs(c) - 1) < 1e-9) return `${c > 0 ? '+' : '−'}${names[i]}`;
  }
  return `(${[n.x, n.y, n.z].map((c) => +c.toFixed(4)).join(', ')})`;
}

/** Right-hand properties panel: exact placement, size and mesh statistics. */
export class Inspector {
  private el: HTMLElement;
  private anchor: Anchor = 'center';
  private lockScale = true;
  private fields: { update(): void }[] = [];
  private stats: HTMLElement | null = null;
  private renderedFor = '';
  private statsTimer = 0;

  constructor(private app: App, host: HTMLElement) {
    this.el = h('div', { class: 'inspector' });
    host.append(h('div', { class: 'panel-head' }, h('span', {}, 'Properties')), this.el);
    app.doc.addEventListener('selection', () => this.render());
    app.on('elements', () => this.render());
    app.doc.addEventListener('change', () => this.update());
    app.on('settings', () => this.render(true));
    this.render();
  }

  /** Rebuild only when the selection set changes; otherwise refresh values in place. */
  private render(force = false): void {
    const key = this.renderKey;
    if (!force && key === this.renderedFor && this.el.childElementCount) return this.refreshValues();
    this.renderedFor = key;
    this.fields = [];
    this.el.replaceChildren();
    const sel = this.app.doc.selected;
    if (sel.length === 0) this.renderDocument();
    else if (sel.length === 1) {
      if (this.app.elements.active) this.renderElements();
      this.renderBody(sel[0]);
    } else this.renderMulti(sel);
    this.refreshValues();
  }

  /** Bodies and picked elements; the panel is rebuilt only when this changes. */
  private get renderKey() {
    return `${this.app.doc.selection.join(',')}|${this.app.elements.key}`;
  }

  private update(): void {
    const key = this.renderKey;
    // the document summary is cheap to rebuild; bodies keep their inputs (and focus) and just refresh
    if (key !== this.renderedFor || !this.app.doc.selection.length) return this.render(true);
    this.refreshValues();
  }

  private refreshValues() {
    for (const f of this.fields) f.update();
    clearTimeout(this.statsTimer);
    this.statsTimer = window.setTimeout(() => this.updateStats(), 60); // debounce heavy stats during drags
  }

  private section(title: string, ...children: (Node | null)[]) {
    return h('section', { class: 'insp-section' }, h('h3', {}, title), ...children);
  }

  private numberRow(
    label: string,
    kind: 'length' | 'angle' | 'scalar',
    get: () => number,
    set: (v: number) => void,
    axis?: 'x' | 'y' | 'z',
    min?: number,
  ) {
    const f = new ExprField({
      kind, value: get(), ctx: this.app.ctx, label, min,
      onCommit: (v) => set(v),
    });
    this.fields.push({ update: () => f.set(get()) });
    return h('div', { class: 'insp-row' }, h('label', { class: axis ? `axis ${axis}` : '' }, label), f.el);
  }

  private renderDocument() {
    const app = this.app;
    const box = app.doc.boxOf(app.doc.bodies.filter((b) => b.visible));
    const size = box.isEmpty() ? null : box.getSize(new THREE.Vector3());
    this.el.append(
      this.section('Document',
        h('div', { class: 'kv' }, h('span', {}, 'Units'), h('b', {}, app.unitSymbol)),
        h('div', { class: 'kv' }, h('span', {}, 'Bodies'), h('b', {}, String(app.doc.bodies.length))),
        size ? h('div', { class: 'kv' }, h('span', {}, 'Overall size'), h('b', {}, `${app.len(size.x)} × ${app.len(size.y)} × ${app.len(size.z)}`)) : null,
      ),
      h('div', { class: 'empty-hint' },
        app.doc.bodies.length
          ? 'Select a body to edit its exact position, rotation, scale and size.'
          : 'Open an STL (drag & drop works too) or create a primitive to get started.'),
    );
  }

  private renderBody(body: Body) {
    const app = this.app;
    const doc = app.doc;
    const id = body.id;
    const cur = () => doc.get(id)!;
    const commit = (label: string) => { doc.changed(); commitPlacement(app, [id], label); };

    // name + colour
    const name = h('input', { class: 'name-input', value: body.name, 'aria-label': 'Body name' });
    name.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') name.blur(); });
    name.addEventListener('change', () => {
      const n = name.value.trim();
      if (n && n !== cur().name) renameBody(app, cur(), n);
    });
    const color = h('input', { type: 'color', value: body.color, class: 'color-input', title: 'Body colour' });
    color.addEventListener('input', () => { cur().color = color.value; doc.changed(); });
    color.addEventListener('change', () => commitColour(app, cur()));
    this.fields.push({ update: () => { if (document.activeElement !== name) name.value = cur().name; } });
    this.el.append(h('div', { class: 'insp-title' }, color, name));

    // position (bounding-box anchor)
    const anchorSeg = h('div', { class: 'seg small' }, ...(['min', 'center', 'max'] as Anchor[]).map((a) =>
      h('button', { class: a === this.anchor ? 'on' : '', type: 'button', onclick: () => { this.anchor = a; this.render(true); } },
        a === 'center' ? 'Centre' : a === 'min' ? 'Min' : 'Max')));
    const anchorValue = (k: 'x' | 'y' | 'z') => {
      const box = doc.worldBox(cur());
      return this.anchor === 'min' ? box.min[k] : this.anchor === 'max' ? box.max[k] : (box.min[k] + box.max[k]) / 2;
    };
    this.el.append(this.section('Position',
      h('div', { class: 'insp-row' }, h('label', {}, 'Reference'), anchorSeg),
      ...AXES.map((k) => this.numberRow(k.toUpperCase(), 'length', () => anchorValue(k), (v) => {
        cur().position[k] += v - anchorValue(k);
        commit('Move');
      }, k)),
      h('div', { class: 'btn-row' },
        h('button', { class: 'small', onclick: () => dropToFloor(app, [cur()]), title: 'Set lowest point to Z = 0' }, icon('floor', 14), 'Drop to floor'),
        h('button', { class: 'small', onclick: () => centerOnOrigin(app, [cur()]), title: 'Centre X/Y on the origin' }, icon('center', 14), 'Centre XY')),
    ));

    // rotation
    this.el.append(this.section('Rotation',
      ...AXES.map((k, i) => this.numberRow(k.toUpperCase(), 'angle', () => eulerDeg(cur())[i], (v) => {
        const b = cur();
        const e = eulerDeg(b);
        e[i] = v;
        const box = doc.worldBox(b);
        const keep = box.getCenter(new THREE.Vector3());
        b.quaternion.setFromEuler(new THREE.Euler(...e.map((d) => THREE.MathUtils.degToRad(d)) as [number, number, number], 'XYZ'));
        typedEuler.set(b.id, { q: b.quaternion.clone(), e: [...e] });
        // rotate about the bounding-box centre so the part stays put
        const after = doc.worldBox(b).getCenter(new THREE.Vector3());
        b.position.add(keep.sub(after));
        commit('Rotate');
      }, k)),
      h('div', { class: 'btn-row' },
        h('button', { class: 'small', onclick: () => { cur().quaternion.identity(); typedEuler.delete(id); commit('Reset rotation'); } }, 'Reset'),
        h('button', { class: 'small', onclick: () => bakeTransform(app, [cur()]), title: 'Bake rotation and scale into the mesh' }, icon('bake', 14), 'Apply transform')),
    ));

    // size and scale
    const lock = h('button', {
      class: `icon-btn lock ${this.lockScale ? 'on' : ''}`, type: 'button', title: 'Lock proportions',
      'aria-pressed': String(this.lockScale),
      onclick: () => { this.lockScale = !this.lockScale; this.render(true); },
    }, icon(this.lockScale ? 'lock' : 'unlock', 16));
    const setScaleAxis = (k: 'x' | 'y' | 'z', factor: number) => {
      const b = cur();
      if (this.lockScale) b.scale.multiplyScalar(factor);
      else b.scale[k] *= factor;
    };
    this.el.append(this.section('Size',
      h('div', { class: 'insp-row hint-row' }, h('span', {}, 'Along the body\'s own axes'), lock),
      ...AXES.map((k) => this.numberRow(k.toUpperCase(), 'length', () => doc.localSize(cur())[k], (v) => {
        const curSize = doc.localSize(cur())[k];
        if (!curSize) return;
        setScaleAxis(k, v / curSize);
        commit('Resize');
      }, k, 1e-9)),
    ));
    this.el.append(this.section('Scale',
      ...AXES.map((k) => this.numberRow(k.toUpperCase(), 'scalar', () => cur().scale[k], (v) => {
        if (v === 0) return;
        setScaleAxis(k, v / cur().scale[k]);
        commit('Scale');
      }, k)),
      h('div', { class: 'btn-row' }, h('button', { class: 'small', onclick: () => { cur().scale.set(1, 1, 1); commit('Reset scale'); } }, 'Reset to 1')),
    ));

    this.stats = h('div', { class: 'stats' });
    this.el.append(this.section('Mesh', this.stats));
  }

  /** Picked faces / edges / vertices: exact position, push/pull and face distance. */
  private renderElements() {
    const app = this.app;
    const el = app.elements;
    const info = el.info();
    if (!info) return;
    /** Read-only row that follows edits (the section is only rebuilt when the picked elements change). */
    const kv = (k: string, get: (i: ElementInfo) => string, cls = '') => {
      const b = h('b', {}, get(info));
      this.fields.push({ update: () => { const i = el.info(); if (i) b.textContent = get(i); } });
      return h('div', { class: `kv ${cls}` }, h('span', {}, k), b);
    };
    const point = (p?: THREE.Vector3) => (p ? `${app.len(p.x)}, ${app.len(p.y)}, ${app.len(p.z)}` : '—');
    const rows: (Node | null)[] = [];

    if (info.faces.length === 1 && info.edges.length + info.vertices === 0) {
      const f = info.faces[0];
      rows.push(kv(f.planar ? 'Normal' : 'Mean normal', (i) => formatNormal(i.faces[0].normal)), kv('Area', (i) => app.area(i.faces[0].area)));
      if (!f.planar) rows.push(kv('Surface', () => `Curved · ${f.triangles.toLocaleString()} triangles`, 'muted'));
    }
    if (info.edges.length === 1 && info.faces.length + info.vertices === 0) {
      const e = info.edges[0];
      rows.push(kv('Length', (i) => app.len(i.edges[0].length)));
      if (e.start && e.end) rows.push(kv('Start', (i) => point(i.edges[0].start), 'muted'), kv('End', (i) => point(i.edges[0].end), 'muted'));
      else if (e.closed) rows.push(kv('Shape', () => `Closed loop · ${e.segments} segments`, 'muted'));
    }
    const centreLabel = info.vertices === 1 && info.faces.length + info.edges.length === 0 ? 'Position' : 'Centre';
    rows.push(h('div', { class: 'insp-row hint-row' }, h('span', {}, centreLabel)));
    rows.push(...AXES.map((k) => this.numberRow(k.toUpperCase(), 'length', () => el.info()?.center[k] ?? 0, (v) => el.setCenter(k, v), k)));
    if (info.faces.length) {
      rows.push(this.numberRow('Push/Pull', 'length', () => 0, (v) => el.offset(v)));
    }
    if (info.distance != null) {
      rows.push(this.numberRow('Distance', 'length', () => el.info()?.distance ?? 0, (v) => el.setDistance(v), undefined, 0));
    } else if (info.angle != null) {
      rows.push(kv('Angle between', (i) => app.ang(i.angle ?? 0)));
    }
    rows.push(h('div', { class: 'btn-row' },
      h('button', { class: 'small', onclick: () => el.moveDialog(), title: 'Exact move or push/pull with preview (M)' }, icon('move', 14), 'Move…'),
      el.canGrowSurface ? h('button', { class: 'small', onclick: () => el.selectSurface(), title: 'Select the whole smooth surface (double-click in Face mode)' }, icon('face', 14), 'Whole surface') : null,
      h('button', { class: 'small', onclick: () => el.clear(), title: 'Back to the body (Esc)' }, 'Done')));
    rows.push(h('p', { class: 'insp-note' },
      info.faces.length
        ? 'Drag the arrow, or type a value. Push/Pull moves faces along their normals; neighbouring faces stretch to stay attached.'
        : 'Drag the gizmo, or type exact coordinates. Neighbouring faces stretch to stay attached.'));
    this.el.append(h('section', { class: 'insp-section insp-elements' }, h('h3', {}, info.title), ...rows));
  }

  private renderMulti(bodies: Body[]) {
    const app = this.app;
    this.el.append(this.section(`${bodies.length} bodies selected`,
      h('div', { class: 'btn-row' },
        h('button', { class: 'small', onclick: () => dropToFloor(app, app.doc.selected) }, icon('floor', 14), 'Drop to floor'),
        h('button', { class: 'small', onclick: () => centerOnOrigin(app, app.doc.selected) }, icon('center', 14), 'Centre XY')),
    ));
    this.stats = h('div', { class: 'stats' });
    this.el.append(this.section('Selection', this.stats));
  }

  private updateStats() {
    const stats = this.stats;
    if (!stats || !stats.isConnected) return;
    const app = this.app;
    const sel = app.doc.selected;
    if (!sel.length) return;
    const box = app.doc.boxOf(sel);
    const size = box.getSize(new THREE.Vector3());
    let volume = 0, area = 0, tris = 0;
    for (const b of sel) {
      const m = app.doc.measure(b);
      volume += m.volume;
      area += m.area;
      tris += b.geometry.getAttribute('position').count / 3;
    }
    const kv = (k: string, v: string, cls = '') => h('div', { class: `kv ${cls}` }, h('span', {}, k), h('b', {}, v));
    const rows: HTMLElement[] = [
      kv('Bounding box', `${app.len(size.x)} × ${app.len(size.y)} × ${app.len(size.z)}`),
      kv('Min', `${app.len(box.min.x)}, ${app.len(box.min.y)}, ${app.len(box.min.z)}`, 'muted'),
      kv('Max', `${app.len(box.max.x)}, ${app.len(box.max.y)}, ${app.len(box.max.z)}`, 'muted'),
      kv('Volume', app.vol(volume)),
      kv('Surface area', app.area(area)),
      kv('Triangles', tris.toLocaleString()),
    ];
    if (sel.length === 1) {
      const t = app.doc.topology(sel[0]);
      rows.push(kv('Vertices', t.vertices.toLocaleString()), kv('Shells', String(t.shells)));
      const issues = [
        t.boundaryEdges && `${t.boundaryEdges} open edges`,
        t.nonManifoldEdges && `${t.nonManifoldEdges} non-manifold`,
        t.inconsistentEdges && `${t.inconsistentEdges} flipped`,
      ].filter(Boolean).join(', ');
      rows.push(kv('Watertight', t.watertight ? 'Yes ✓' : `No — ${issues}`, t.watertight ? 'ok' : 'bad'));
    }
    stats.replaceChildren(...rows);
  }
}
