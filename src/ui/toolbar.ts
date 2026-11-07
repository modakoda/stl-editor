import type { Action } from '../actions';
import type { App } from '../app';
import { setUnits } from '../commands/mesh';
import { LENGTH_UNITS, UNIT_ORDER, type LengthUnit } from '../core/units';
import { h, icon } from './dom';

const GROUPS: { name: string; items: string[] }[] = [
  { name: 'File', items: ['open', 'export', 'close'] },
  { name: 'Select', items: ['sel-body', 'sel-face', 'sel-edge', 'sel-vertex'] },
  { name: 'Create', items: ['box', 'cylinder', 'sphere', 'cone', 'tube', 'torus'] },
  { name: 'Modify', items: ['move', 'rotate', 'scale', 'mirror', 'align', 'layflat', 'split', 'combine', 'hole'] },
  { name: 'Design', items: ['parameters'] },
  { name: 'Gizmo', items: ['gizmo-move', 'gizmo-rotate', 'gizmo-scale'] },
  { name: 'Inspect', items: ['measure'] },
  { name: 'Mesh', items: ['repair', 'flip', 'shells', 'bake', 'duplicate', 'delete'] },
  { name: 'View', items: ['fit', 'ortho', 'wireframe', 'edges', 'dims'] },
];

export function buildToolbar(app: App, host: HTMLElement, actions: Map<string, Action>) {
  const buttons: { a: Action; el: HTMLButtonElement }[] = [];
  const button = (id: string, cls = 'tool') => {
    const a = actions.get(id)!;
    const tip = [a.tip ?? a.label, a.key && `(${a.key})`].filter(Boolean).join(' ');
    const el = h('button', { class: cls, type: 'button', title: tip, 'aria-label': a.label, onclick: () => a.run() },
      icon(a.icon, cls === 'tool' ? 22 : 18), cls === 'tool' ? h('span', {}, a.label) : null);
    buttons.push({ a, el });
    return el;
  };

  const ribbon = h('nav', { class: 'ribbon', 'aria-label': 'Tools' },
    ...GROUPS.map((g) => h('div', { class: 'tool-group' },
      h('div', { class: 'tools' }, ...g.items.map((id) => button(id))),
      h('div', { class: 'group-name' }, g.name))));

  const units = h('select', { class: 'units-select', title: 'Display units', 'aria-label': 'Display units',
    onchange: () => setUnits(app, units.value as LengthUnit) },
    ...UNIT_ORDER.map((u) => h('option', { value: u }, LENGTH_UNITS[u].symbol)));

  const undo = button('undo', 'icon-btn');
  const redo = button('redo', 'icon-btn');
  const toggleLeft = h('button', { class: 'icon-btn panel-toggle', title: 'Bodies', 'aria-label': 'Toggle bodies panel',
    onclick: () => app.root.classList.toggle('show-left') }, icon('menu', 18));
  const toggleRight = h('button', { class: 'icon-btn panel-toggle', title: 'Properties', 'aria-label': 'Toggle properties panel',
    onclick: () => app.root.classList.toggle('show-right') }, icon('panel', 18));

  host.append(
    h('div', { class: 'brand' }, toggleLeft, h('div', { class: 'logo', html: LOGO }), h('span', { class: 'brand-name' }, 'Precision STL')),
    ribbon,
    h('div', { class: 'top-actions' }, undo, redo, units, button('settings', 'icon-btn'), toggleRight),
  );

  const refresh = () => {
    for (const { a, el } of buttons) {
      if (a.active) el.classList.toggle('active', a.active());
    }
    undo.disabled = !app.doc.undoLabel;
    redo.disabled = !app.doc.redoLabel;
    undo.title = app.doc.undoLabel ? `Undo ${app.doc.undoLabel} (${app.modKey}Z)` : 'Nothing to undo';
    redo.title = app.doc.redoLabel ? `Redo ${app.doc.redoLabel}` : 'Nothing to redo';
    units.value = app.settings.units;
  };
  app.doc.addEventListener('history', refresh);
  app.doc.addEventListener('selection', refresh);
  app.on('settings', refresh);
  app.on('tool', refresh);
  refresh();
}

export const LOGO =
  '<svg viewBox="0 0 32 32" width="26" height="26" aria-hidden="true"><path d="M16 3 28 10v12L16 29 4 22V10z" fill="#1f6feb"/><path d="M16 3 28 10 16 17 4 10z" fill="#5b9bff"/><path d="M16 17v12L4 22V10z" fill="#1550b8"/><path d="M9 20.5h14M9 18.5v4M23 18.5v4" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/></svg>';
