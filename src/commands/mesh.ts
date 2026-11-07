import type { App } from '../app';
import type { Body } from '../core/doc';
import { flipWinding, repairMesh, splitShells } from '../core/meshops';
import { unitDefaults } from '../core/settings';
import { LENGTH_UNITS, UNIT_ORDER, type LengthUnit } from '../core/units';
import { bodiesOf, defineOp, opRecord, run, spawn, titled, type NewBody, type StepEdit } from '../timeline';
import { busy, toast } from '../ui/dom';

interface RepairParams {
  ids: string[];
  tol: number;
  fill: boolean;
}

function applyRepair(app: App, p: RepairParams) {
  return bodiesOf(app, p.ids).map((b) => {
    const { positions, report } = repairMesh(app.doc.worldPositions(b), { tolerance: p.tol, fillHoles: p.fill });
    app.doc.setWorldGeometry(b, positions);
    return report;
  });
}

export function repairCommand(app: App, edit?: StepEdit<RepairParams>) {
  const ids = edit?.params.ids ?? app.need()?.map((b) => b.id);
  if (!ids) return;
  const bodies = bodiesOf(app, ids);
  const init = edit?.params ?? { ids, tol: 0.0001, fill: true };
  const describe = (b: Body) => {
    const t = app.doc.topology(b);
    const issues = [
      t.boundaryEdges && `${t.boundaryEdges} open edges`,
      t.nonManifoldEdges && `${t.nonManifoldEdges} non-manifold edges`,
      t.inconsistentEdges && `${t.inconsistentEdges} flipped edges`,
      t.degenerateTriangles && `${t.degenerateTriangles} degenerate faces`,
    ].filter(Boolean);
    return `${b.name}: ${issues.length ? issues.join(', ') : 'watertight ✓'}`;
  };
  app.command({
    title: titled(edit, 'Repair mesh'),
    icon: 'repair',
    fields: [
      ...bodies.slice(0, 6).map((b, i) => ({ type: 'info' as const, key: `d${i}`, text: describe(b) })),
      { type: 'length', key: 'tol', label: 'Weld tolerance', value: init.tol, min: 1e-9, hint: 'Vertices closer than this are merged' },
      { type: 'checkbox', key: 'fill', label: 'Holes', value: init.fill, hint: 'Fill open boundary loops' },
    ],
    okLabel: edit ? 'Update' : 'Repair',
    ok: async (v) => {
      const p: RepairParams = { ids, tol: v.tol as number, fill: v.fill as boolean };
      if (edit) return edit.save(p);
      const reports = await busy('Repairing…', () => applyRepair(app, p));
      app.doc.commit('Repair', opRecord('repair', p));
      const sum = reports.reduce((a, r) => ({
        welded: a.welded + r.mergedVertices,
        removed: a.removed + r.removedDegenerate + r.removedDuplicates,
        flipped: a.flipped + r.flippedTriangles,
        holes: a.holes + r.filledHoles,
      }), { welded: 0, removed: 0, flipped: 0, holes: 0 });
      const still = bodies.filter((b) => !app.doc.topology(b).watertight).length;
      toast(
        `Removed ${sum.removed} bad faces, re-oriented ${sum.flipped}, filled ${sum.holes} holes. ` +
          (still ? `${still} bod${still > 1 ? 'ies are' : 'y is'} still not watertight.` : 'All watertight ✓'),
        still ? 'info' : 'success',
        6000,
      );
    },
  });
}

defineOp<RepairParams>('repair', { icon: 'repair', reads: (p) => p.ids, apply: (app, p) => void applyRepair(app, p), edit: (app, e) => repairCommand(app, e) });

defineOp<{ ids: string[] }>('flip', {
  icon: 'flip',
  reads: (p) => p.ids,
  apply: (app, p) => {
    for (const b of bodiesOf(app, p.ids)) app.doc.setWorldGeometry(b, flipWinding(app.doc.worldPositions(b)));
  },
});

export function flipNormals(app: App) {
  const bodies = app.need();
  if (bodies) void run(app, 'flip', { ids: bodies.map((b) => b.id) }, 'Flip normals');
}

interface CreatingParams {
  ids: string[];
  created?: (NewBody | null)[];
}

/** Each body's shells become bodies; slots in `created` are numbered across all of them. */
function applyShells(app: App, p: CreatingParams): string[] {
  const ids: string[] = [];
  let slot = 0;
  for (const b of bodiesOf(app, p.ids)) {
    const shells = splitShells(app.doc.worldPositions(b));
    ids.push(b.id);
    if (shells.length < 2) continue;
    app.doc.setWorldGeometry(b, shells[0]);
    shells.slice(1).forEach((s, i) => ids.push(spawn(p, slot++, (keep) => app.doc.addBody(s, `${b.name} ${i + 2}`, keep)).id));
  }
  return ids;
}

defineOp<CreatingParams>('shells', { icon: 'shells', reads: (p) => p.ids, apply: (app, p) => void applyShells(app, p) });

export async function separateShells(app: App) {
  const bodies = app.need();
  if (!bodies) return;
  const p: CreatingParams = { ids: bodies.map((b) => b.id) };
  const created = await busy('Separating shells…', () => applyShells(app, p));
  if (created.length === bodies.length) {
    toast('Each selected body is already a single shell');
    return;
  }
  app.doc.select(created);
  app.doc.commit('Separate shells', { type: 'shells', params: { ...p } });
  toast(`Split into ${created.length} bodies`, 'success');
}

defineOp<CreatingParams>('duplicate', {
  icon: 'duplicate',
  reads: (p) => p.ids,
  apply: (app, p) => { bodiesOf(app, p.ids).forEach((b, i) => spawn(p, i, (keep) => app.doc.duplicate(b, keep))); },
});

export async function duplicateBodies(app: App) {
  const bodies = app.need();
  if (!bodies) return;
  const p: CreatingParams = { ids: bodies.map((b) => b.id) };
  await run(app, 'duplicate', p, 'Duplicate');
  app.doc.select((p.created ?? []).map((c) => c!.id));
  toast('Duplicated in place — use Move to offset the copy');
}

defineOp<{ ids: string[] }>('delete', {
  icon: 'delete',
  reads: (p) => p.ids,
  apply: (app, p) => app.doc.remove(bodiesOf(app, p.ids).map((b) => b.id)),
});

export function deleteBodies(app: App) {
  const bodies = app.need();
  if (!bodies) return;
  void run(app, 'delete', { ids: bodies.map((b) => b.id) }, bodies.length > 1 ? `Delete ${bodies.length} bodies` : `Delete ${bodies[0].name}`);
}

// ---- appearance -----------------------------------------------------------------------------------

defineOp<{ id: string; name: string }>('rename', {
  icon: 'body', reads: (p) => [p.id], apply: (app, p) => { bodiesOf(app, [p.id])[0].name = p.name; app.doc.changed(); },
});
defineOp<{ id: string; color: string }>('colour', {
  icon: 'body', reads: (p) => [p.id], apply: (app, p) => { bodiesOf(app, [p.id])[0].color = p.color; app.doc.changed(); },
});
defineOp<{ id: string; visible: boolean }>('visibility', {
  icon: 'eye', reads: (p) => [p.id], apply: (app, p) => { bodiesOf(app, [p.id])[0].visible = p.visible; app.doc.changed(); },
});

export function renameBody(app: App, body: Body, name: string) {
  void run(app, 'rename', { id: body.id, name }, 'Rename');
}

/** Record a colour already shown on the body (the picker previews it live). */
export function commitColour(app: App, body: Body) {
  app.doc.commit('Colour', { type: 'colour', params: { id: body.id, color: body.color } });
}

export function setVisible(app: App, body: Body, visible: boolean) {
  void run(app, 'visibility', { id: body.id, visible }, visible ? 'Show' : 'Hide');
}

export function settingsCommand(app: App) {
  const s = app.settings;
  app.command({
    title: 'Preferences',
    icon: 'settings',
    fields: [
      { type: 'select', key: 'units', label: 'Display units', value: s.units, options: UNIT_ORDER.map((u) => [u, LENGTH_UNITS[u].label]) },
      { type: 'integer', key: 'decimals', label: 'Length decimals', value: s.decimals, min: 0, max: 8 },
      { type: 'integer', key: 'angleDecimals', label: 'Angle decimals', value: s.angleDecimals, min: 0, max: 6 },
      { type: 'select', key: 'importUnits', label: 'Default STL units', value: s.importUnits, options: UNIT_ORDER.map((u) => [u, LENGTH_UNITS[u].label]) },
      { type: 'section', key: 'g', label: 'Grid & snapping (in display units)' },
      { type: 'scalar', key: 'gridSpacing', label: 'Grid spacing', value: s.gridSpacing, min: 1e-9 },
      { type: 'scalar', key: 'moveSnap', label: 'Move snap', value: s.moveSnap, min: 0, hint: '0 turns snapping off' },
      { type: 'scalar', key: 'rotateSnap', label: 'Rotate snap (deg)', value: s.rotateSnap, min: 0, hint: '0 turns snapping off' },
      { type: 'integer', key: 'segments', label: 'Circle segments', value: s.segments, min: 3, max: 2048 },
    ],
    okLabel: 'Save',
    ok: (v) => {
      const before = { ...s };
      Object.assign(s, v);
      if (v.units !== before.units) {
        // rescale grid/snap/precision for the new unit unless the user edited them here
        const d = unitDefaults(v.units as LengthUnit);
        for (const k of Object.keys(d) as (keyof typeof d)[]) if (v[k] === before[k]) s[k] = d[k];
      }
      app.applySettings();
    },
  });
}

/** Switch display units, rescaling grid/snap so they stay sensible. */
export function setUnits(app: App, unit: LengthUnit) {
  if (unit === app.settings.units) return;
  app.settings.units = unit;
  Object.assign(app.settings, unitDefaults(unit));
  app.applySettings();
}
