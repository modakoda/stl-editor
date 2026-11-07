import * as THREE from 'three';
import type { App } from './app';
import { exportCommand, openFilesCommand } from './commands/io';
import { measureTool } from './commands/measure';
import {
  deleteBodies, duplicateBodies, flipNormals, repairCommand, separateShells, settingsCommand,
} from './commands/mesh';
import { combineCommand, holeCommand, layFlatCommand, primitiveCommand, splitCommand } from './commands/modeling';
import {
  alignCommand, bakeTransform, mirrorCommand, moveCommand, rotateCommand, scaleCommand,
} from './commands/transform';
import type { SelectMode } from './commands/elements';
import { toast } from './ui/dom';
import { parametersCommand } from './ui/parameters';
import type { GizmoMode } from './viewer/viewport';

export interface Action {
  id: string;
  label: string;
  icon: string;
  run(): void;
  /** Display string for the shortcut, e.g. "M" or "Ctrl+D". */
  key?: string;
  active?(): boolean;
  tip?: string;
}

export function buildActions(app: App): Map<string, Action> {
  const mod = app.modKey;
  const s = app.settings;
  const toggle = (k: 'orthographic' | 'wireframe' | 'showEdges' | 'showDimensions') => () => {
    s[k] = !s[k];
    app.applySettings();
  };
  const gizmo = (mode: GizmoMode) => () => {
    app.cancelAll();
    app.vp.setGizmoMode(app.vp.gizmoMode === mode ? null : mode);
    if (app.vp.gizmoMode && app.doc.selection.length !== 1) app.setStatus('Select one body to use the gizmo');
    app.dispatch('tool');
  };
  const select = (mode: SelectMode) => () => app.elements.setMode(mode);
  const selecting = (mode: SelectMode) => () => app.elements.mode === mode;
  const view = (x: number, y: number, z: number) => () => {
    const sel = app.doc.selected;
    const visible = app.doc.bodies.filter((b) => b.visible);
    app.vp.setView(new THREE.Vector3(x, y, z), app.doc.boxOf(sel.length ? sel : visible));
  };

  const list: Action[] = [
    { id: 'open', label: 'Open', icon: 'open', key: `${mod}O`, run: () => void openFilesCommand(app), tip: 'Import STL files' },
    { id: 'export', label: 'Export', icon: 'export', key: `${mod}S`, run: () => exportCommand(app), tip: 'Export STL in any unit' },
    { id: 'close', label: 'Close', icon: 'close', tip: 'Close the project — removes it and its timeline from this browser', run: async () => {
      const empty = app.doc.steps.length === 1 && !app.doc.bodies.length && !app.doc.parameters.length;
      if (!empty && !confirm('Close this project?\n\nIts bodies and timeline are removed from this browser and can\'t be undone. Export first to keep a copy.')) return;
      app.cancelAll();
      app.elements.clear();
      await app.store.clear();
      app.doc.load();
      app.vp.fit();
    } },

    { id: 'sel-body', label: 'Select', icon: 'cursor', run: select('body'), active: selecting('body'), tip: 'Select bodies — click a selected body again to pick a face, edge or vertex (Q cycles filters)' },
    { id: 'sel-face', label: 'Face', icon: 'face', run: select('face'), active: selecting('face'), tip: 'Pick faces (walls) to push/pull or move — double-click for a whole curved surface' },
    { id: 'sel-edge', label: 'Edge', icon: 'edge', run: select('edge'), active: selecting('edge'), tip: 'Pick edges (lines) to move' },
    { id: 'sel-vertex', label: 'Vertex', icon: 'vertex', run: select('vertex'), active: selecting('vertex'), tip: 'Pick vertices (corners) to place exactly' },
    { id: 'sel-cycle', label: 'Selection filter', icon: 'cursor', key: 'Q', run: () => app.elements.cycleMode() },

    { id: 'box', label: 'Box', icon: 'box', run: () => void primitiveCommand(app, 'box') },
    { id: 'cylinder', label: 'Cylinder', icon: 'cylinder', run: () => void primitiveCommand(app, 'cylinder') },
    { id: 'sphere', label: 'Sphere', icon: 'sphere', run: () => void primitiveCommand(app, 'sphere') },
    { id: 'cone', label: 'Cone', icon: 'cone', run: () => void primitiveCommand(app, 'cone') },
    { id: 'tube', label: 'Tube', icon: 'tube', run: () => void primitiveCommand(app, 'tube') },
    { id: 'torus', label: 'Torus', icon: 'torus', run: () => void primitiveCommand(app, 'torus') },

    { id: 'move', label: 'Move', icon: 'move', key: 'M', run: () => (app.elements.active ? app.elements.moveDialog() : moveCommand(app)), tip: 'Move or copy by exact distances (with faces selected: push/pull)' },
    { id: 'rotate', label: 'Rotate', icon: 'rotate', run: () => rotateCommand(app), tip: 'Rotate by an exact angle about an axis' },
    { id: 'scale', label: 'Scale', icon: 'scale', key: 'S', run: () => scaleCommand(app), tip: 'Scale by factor or to an exact size' },
    { id: 'mirror', label: 'Mirror', icon: 'mirror', run: () => mirrorCommand(app) },
    { id: 'align', label: 'Align', icon: 'align', key: 'A', run: () => alignCommand(app), tip: 'Place min/centre/max at exact coordinates' },
    { id: 'layflat', label: 'Lay flat', icon: 'layflat', key: 'L', run: () => layFlatCommand(app), tip: 'Pick a face to put on the build plate' },
    { id: 'split', label: 'Split', icon: 'split', run: () => splitCommand(app), tip: 'Cut bodies with a plane at an exact position' },
    { id: 'combine', label: 'Combine', icon: 'combine', run: () => combineCommand(app), tip: 'Join, cut or intersect bodies' },
    { id: 'hole', label: 'Hole', icon: 'hole', key: 'H', run: () => holeCommand(app), tip: 'Drill an exact-diameter hole' },
    { id: 'parameters', label: 'Parameters', icon: 'fx', key: 'P', run: () => parametersCommand(app),
      tip: 'Named dimensions (width, wall…) to use in any value field — change one and every step that uses it updates' },

    { id: 'gizmo-move', label: 'Translate', icon: 'move', key: 'W', run: gizmo('translate'), active: () => app.vp.gizmoMode === 'translate', tip: 'Drag gizmo (snaps to the move increment)' },
    { id: 'gizmo-rotate', label: 'Spin', icon: 'rotate', key: 'E', run: gizmo('rotate'), active: () => app.vp.gizmoMode === 'rotate', tip: 'Rotate gizmo (snaps to the angle increment)' },
    { id: 'gizmo-scale', label: 'Stretch', icon: 'scale', key: 'R', run: gizmo('scale'), active: () => app.vp.gizmoMode === 'scale', tip: 'Scale gizmo' },

    { id: 'measure', label: 'Measure', icon: 'measure', key: 'I', run: () => (app.vp.tool ? app.setTool(null) : measureTool(app)), active: () => !!document.querySelector('.measure-panel') },

    { id: 'repair', label: 'Repair', icon: 'repair', run: () => repairCommand(app), tip: 'Weld, re-orient and close holes' },
    { id: 'flip', label: 'Flip normals', icon: 'flip', run: () => flipNormals(app) },
    { id: 'shells', label: 'Separate', icon: 'shells', run: () => void separateShells(app), tip: 'Split disconnected shells into bodies' },
    { id: 'bake', label: 'Apply xform', icon: 'bake', run: () => { const b = app.need(); if (b) bakeTransform(app, b); }, tip: 'Bake rotation and scale into the mesh' },
    { id: 'duplicate', label: 'Duplicate', icon: 'duplicate', key: `${mod}D`, run: () => duplicateBodies(app) },
    { id: 'delete', label: 'Delete', icon: 'delete', key: 'Del', run: () => {
      if (app.elements.active) toast('Faces, edges and vertices can be moved, not deleted — press Esc, then Delete to remove the body', 'info', 5000);
      else deleteBodies(app);
    } },

    { id: 'fit', label: 'Fit', icon: 'fit', key: 'F', run: () => {
      const sel = app.doc.selected;
      app.vp.fit(app.doc.boxOf(sel.length ? sel : app.doc.bodies.filter((b) => b.visible)));
    } },
    { id: 'ortho', label: 'Ortho', icon: 'ortho', key: 'O', run: toggle('orthographic'), active: () => s.orthographic, tip: 'Orthographic / perspective' },
    { id: 'wireframe', label: 'Wireframe', icon: 'wireframe', run: toggle('wireframe'), active: () => s.wireframe },
    { id: 'edges', label: 'Edges', icon: 'edges', run: toggle('showEdges'), active: () => s.showEdges },
    { id: 'dims', label: 'Dimensions', icon: 'dims', key: 'D', run: toggle('showDimensions'), active: () => s.showDimensions, tip: 'Show bounding-box dimensions of the selection' },
    { id: 'view-home', label: 'Home', icon: 'box', key: '0', run: view(1, -1.3, 0.9) },
    { id: 'view-front', label: 'Front', icon: 'box', key: '1', run: view(0, -1, 0) },
    { id: 'view-back', label: 'Back', icon: 'box', key: `${mod}1`, run: view(0, 1, 0) },
    { id: 'view-right', label: 'Right', icon: 'box', key: '3', run: view(1, 0, 0) },
    { id: 'view-left', label: 'Left', icon: 'box', key: `${mod}3`, run: view(-1, 0, 0) },
    { id: 'view-top', label: 'Top', icon: 'box', key: '7', run: view(0, 0, 1) },
    { id: 'view-bottom', label: 'Bottom', icon: 'box', key: `${mod}7`, run: view(0, 0, -1) },

    { id: 'undo', label: 'Undo', icon: 'undo', key: `${mod}Z`, run: () => { app.cancelAll(); app.doc.undo(); } },
    { id: 'redo', label: 'Redo', icon: 'redo', key: `${mod}⇧Z`, run: () => { app.cancelAll(); app.doc.redo(); } },
    { id: 'select-all', label: 'Select all', icon: 'body', key: `${mod}A`, run: () => app.doc.select(app.doc.bodies.filter((b) => b.visible).map((b) => b.id)) },
    { id: 'settings', label: 'Preferences', icon: 'settings', run: () => settingsCommand(app) },
  ];
  return new Map(list.map((a) => [a.id, a]));
}

/** Keyboard shortcuts → action ids. */
export function bindShortcuts(app: App, actions: Map<string, Action>) {
  window.addEventListener('keydown', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable]')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const run = (id: string) => { e.preventDefault(); actions.get(id)?.run(); };
    // while an earlier step is being edited only its dialog, Esc and undo/redo apply
    if (app.editingStep != null && e.key !== 'Escape' && !(mod && (k === 'z' || k === 'y'))) return;

    if (e.key === 'Escape') {
      if (app.vp.tool?.key?.(e)) return;
      if (document.querySelector('.cmd-panel') || app.vp.tool) { app.cancelAll(); return; }
      if (app.elements.clear()) return;
      if (app.vp.gizmoMode) { app.vp.setGizmoMode(null); app.dispatch('tool'); return; }
      app.doc.select([]);
      return;
    }
    if (mod) {
      if (k === 'z' && e.shiftKey) return run('redo');
      if (k === 'z') return run('undo');
      if (k === 'y') return run('redo');
      if (k === 'o') return run('open');
      if (k === 's') return run('export');
      if (k === 'd') return run('duplicate');
      if (k === 'a') return run('select-all');
      if (e.key === '1') return run('view-back');
      if (e.key === '3') return run('view-left');
      if (e.key === '7') return run('view-bottom');
      return;
    }
    if (e.altKey) return;
    const map: Record<string, string> = {
      m: 'move', s: 'scale', a: 'align', l: 'layflat', h: 'hole', p: 'parameters', i: 'measure', f: 'fit', o: 'ortho', d: 'dims',
      w: 'gizmo-move', e: 'gizmo-rotate', r: 'gizmo-scale', q: 'sel-cycle',
      '0': 'view-home', '1': 'view-front', '3': 'view-right', '7': 'view-top',
      delete: 'delete', backspace: 'delete',
    };
    if (map[k]) run(map[k]);
  });
}
