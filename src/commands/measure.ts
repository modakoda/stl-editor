import * as THREE from 'three';
import { CSS2DObject } from 'three/examples/jsm/renderers/CSS2DRenderer.js';
import type { App } from '../app';
import { h, icon, toast } from '../ui/dom';
import { snapHit, type Snap } from '../viewer/snap';

const SNAP_LABEL: Record<Snap['kind'], string> = { vertex: 'Vertex', midpoint: 'Midpoint', edge: 'Edge', face: 'Face' };

/**
 * Point-to-point measurement with vertex / midpoint / edge snapping (hold Alt to disable).
 * Reports distance, axis deltas, face angle and, for parallel faces, the wall thickness.
 */
export function measureTool(app: App) {
  const vp = app.vp;
  const group = new THREE.Group();
  vp.overlay.add(group);

  const marker = (cls: string) => {
    const el = h('div', { class: `snap-marker ${cls}` });
    const o = new CSS2DObject(el);
    o.visible = false;
    group.add(o);
    return o;
  };
  const hover = marker('hover');
  const ma = marker('a');
  const mb = marker('b');
  const lineGeom = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]);
  const line = new THREE.Line(lineGeom, new THREE.LineBasicMaterial({ color: 0xff8a3d, depthTest: false }));
  line.renderOrder = 20;
  line.visible = false;
  group.add(line);
  const label = new CSS2DObject(h('div', { class: 'measure-label' }));
  label.visible = false;
  group.add(label);

  const results = h('div', { class: 'measure-panel', role: 'region', 'aria-label': 'Measurement' });
  app.overlayHost.append(results);

  let a: Snap | null = null;
  let b: Snap | null = null;

  const coord = (p: THREE.Vector3) => `${app.len(p.x)}, ${app.len(p.y)}, ${app.len(p.z)}`;
  const row = (k: string, v: string, cls = '') => h('div', { class: `m-row ${cls}` }, h('span', {}, k), h('b', {}, v));

  const render = () => {
    results.replaceChildren();
    const head = h('div', { class: 'm-head' }, icon('measure', 16), h('span', {}, 'Measure'),
      h('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: () => app.setTool(null) }, icon('close', 14)));
    results.append(head);
    if (!a) {
      results.append(h('div', { class: 'm-hint' }, 'Click a first point. Snaps to vertices, midpoints and edges — hold Alt for free placement.'));
      return;
    }
    results.append(row('Point 1', coord(a.point)), h('div', { class: 'm-sub' }, SNAP_LABEL[a.kind] + ' · ' + a.hit.body.name));
    if (!b) {
      results.append(h('div', { class: 'm-hint' }, 'Click a second point.'));
      return;
    }
    const d = b.point.clone().sub(a.point);
    const lines: [string, string][] = [
      ['Distance', app.len(d.length())],
      ['ΔX', app.len(Math.abs(d.x))],
      ['ΔY', app.len(Math.abs(d.y))],
      ['ΔZ', app.len(Math.abs(d.z))],
    ];
    results.append(row('Point 2', coord(b.point)), h('div', { class: 'm-sub' }, SNAP_LABEL[b.kind] + ' · ' + b.hit.body.name));
    results.append(row('Distance', lines[0][1], 'big'), row('ΔX', lines[1][1]), row('ΔY', lines[2][1]), row('ΔZ', lines[3][1]));
    const angle = THREE.MathUtils.radToDeg(a.normal.angleTo(b.normal));
    results.append(row('Face angle', app.ang(angle)));
    lines.push(['Face angle', app.ang(angle)]);
    if (angle > 179.5 || angle < 0.5) {
      const gap = Math.abs(d.dot(a.normal));
      results.append(row(angle > 179.5 ? 'Thickness' : 'Offset', app.len(gap), 'big'));
      lines.push([angle > 179.5 ? 'Thickness' : 'Offset', app.len(gap)]);
    }
    const copy = h('button', { class: 'small', onclick: async () => {
      const text = lines.map(([k, v]) => `${k}: ${v}`).join('\n');
      try { await navigator.clipboard.writeText(text); toast('Measurement copied', 'success'); }
      catch { toast('Clipboard not available', 'error'); }
    } }, 'Copy');
    results.append(h('div', { class: 'm-actions' }, copy));
  };

  const place = (o: CSS2DObject, s: Snap | null) => {
    o.visible = !!s;
    if (s) {
      o.position.copy(s.point);
      o.element.dataset.kind = s.kind;
      o.element.title = SNAP_LABEL[s.kind];
    }
  };

  const updateGraphics = () => {
    place(ma, a);
    place(mb, b);
    line.visible = !!(a && b);
    label.visible = line.visible;
    if (a && b) {
      lineGeom.setFromPoints([a.point, b.point]);
      label.position.copy(a.point).add(b.point).multiplyScalar(0.5);
      label.element.textContent = app.len(a.point.distanceTo(b.point));
    }
    vp.requestRender();
  };

  const cleanup = () => {
    vp.overlay.remove(group);
    group.traverse((o) => { if (o instanceof CSS2DObject) o.element.remove(); });
    results.remove();
    vp.requestRender();
  };

  app.setTool(
    {
      cursor: 'crosshair',
      hover: (e, hit) => {
        const s = hit ? snapHit(vp, hit, e.clientX, e.clientY, !e.altKey) : null;
        place(hover, s);
        hover.element.textContent = s && s.kind !== 'face' ? SNAP_LABEL[s.kind] : '';
      },
      click: (e, hit) => {
        if (!hit) return;
        const s = snapHit(vp, hit, e.clientX, e.clientY, !e.altKey);
        if (!a || b) { a = s; b = null; }
        else b = s;
        updateGraphics();
        render();
      },
    },
    'Measure: click two points. Alt disables snapping · Esc to finish',
    cleanup,
  );
  render();
  // keep labels formatted in the current units
  app.on('settings', () => { if (results.isConnected) { render(); updateGraphics(); } });
}
