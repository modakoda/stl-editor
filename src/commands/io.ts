import type { App } from '../app';
import { computeBounds, splitShells } from '../core/meshops';
import { parametersToCsv } from '../core/params';
import { parseSTL, writeAsciiSTL, writeBinarySTL, type StlSolid } from '../core/stl';
import { formatLength, formatNumber, fromMM, LENGTH_UNITS, toMM, UNIT_ORDER, type LengthUnit } from '../core/units';
import { pickFiles, saveFile, type Companion } from '../platform';
import { busy, toast } from '../ui/dom';

export interface IncomingFile {
  name: string;
  data: ArrayBuffer;
}

const unitOptions = (): [string, string][] => UNIT_ORDER.map((u) => [u, `${LENGTH_UNITS[u].label} (${LENGTH_UNITS[u].symbol})`]);

const baseName = (n: string) => n.replace(/\.stl$/i, '').trim() || 'Body';

export async function openFilesCommand(app: App) {
  const files = await pickFiles();
  if (files.length) await importFiles(app, await Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() }))));
}

/** Parse STL files and ask which unit their numbers are in (STL itself is unitless). */
export async function importFiles(app: App, files: IncomingFile[]) {
  const parsed: { file: string; solids: StlSolid[] }[] = [];
  await busy('Reading STL…', () => {
    for (const f of files) {
      try {
        parsed.push({ file: f.name, solids: parseSTL(f.data) });
      } catch (e) {
        toast(`${f.name}: ${(e as Error).message}`, 'error', 6000);
      }
    }
  });
  if (!parsed.length) return;

  const all = parsed.flatMap((p) => p.solids.map((s) => s.positions));
  const raw = all.map(computeBounds).reduce((acc, b) => ({
    min: acc.min.map((v, i) => Math.min(v, b.min[i])) as [number, number, number],
    max: acc.max.map((v, i) => Math.max(v, b.max[i])) as [number, number, number],
  }));
  const rawSize = raw.max.map((v, i) => v - raw.min[i]);
  const tris = all.reduce((n, p) => n + p.length / 9, 0);
  const title = parsed.length === 1 ? parsed[0].file : `${parsed.length} files`;

  const sizeIn = (u: LengthUnit) =>
    rawSize.map((s) => formatLength(toMM(s, u), app.settings.units, app.settings.decimals, { symbol: false })).join(' × ') +
    ` ${app.unitSymbol}`;

  /** Guess when numbers look like they were exported in another unit. */
  const suggestion = (u: LengthUnit) => {
    const maxMM = Math.max(...rawSize) * LENGTH_UNITS[u].toMM;
    if (maxMM < 1) return `⚠ Very small (${formatLength(maxMM, 'mm', 4)}). The file may be in metres or inches.`;
    if (maxMM > 5000) return `⚠ Very large (${formatLength(maxMM / 1000, 'm', 2)}). The file may be in micrometres or mm.`;
    if (maxMM < 10 && u !== 'in') return `Small part. If it was modelled in inches it would be ${sizeIn('in')}.`;
    return '';
  };

  app.command({
    title: `Import ${title}`,
    icon: 'open',
    fields: [
      { type: 'info', key: 'tris', text: `${tris.toLocaleString()} triangles · ${parsed.reduce((n, p) => n + p.solids.length, 0)} solid(s)` },
      { type: 'select', key: 'units', label: 'File units', value: app.settings.importUnits, options: unitOptions(), hint: 'STL has no units — choose what 1.0 in the file means' },
      { type: 'info', key: 'size', text: (v) => `Size: ${sizeIn(v.units as LengthUnit)}` },
      { type: 'info', key: 'warn', text: (v) => suggestion(v.units as LengthUnit) },
      { type: 'select', key: 'place', label: 'Placement', value: 'floor', options: [
        ['floor', 'Centre on origin, on floor'],
        ['center', 'Centre on origin'],
        ['file', 'Keep file coordinates'],
      ] },
      { type: 'checkbox', key: 'shells', label: 'Shells', value: false, hint: 'Split disconnected shells into separate bodies' },
    ],
    okLabel: 'Import',
    ok: async (v) => {
      const unit = v.units as LengthUnit;
      const k = LENGTH_UNITS[unit].toMM;
      app.settings.importUnits = unit;
      app.applySettings();
      const added = await busy('Importing…', () => {
        const ids: string[] = [];
        for (const p of parsed) {
          p.solids.forEach((s, i) => {
            const mm = k === 1 ? s.positions : s.positions.map((x) => x * k);
            const parts = v.shells ? splitShells(mm) : [mm];
            const name = p.solids.length > 1 ? s.name || `${baseName(p.file)} ${i + 1}` : baseName(p.file);
            parts.forEach((part, j) => ids.push(app.doc.addBody(part, parts.length > 1 ? `${name} ${j + 1}` : name).id));
          });
        }
        return ids;
      });
      const bodies = added.map((id) => app.doc.get(id)!);
      if (v.place !== 'file') {
        const box = app.doc.boxOf(bodies);
        const c = box.getCenter(box.min.clone());
        for (const b of bodies) {
          b.position.x -= c.x;
          b.position.y -= c.y;
          b.position.z -= v.place === 'floor' ? box.min.z : c.z;
        }
      }
      app.doc.changed();
      app.doc.select(added);
      app.doc.commit(`Import ${title}`);
      app.vp.rebuildGrid();
      app.vp.fit(app.doc.boxOf(app.doc.bodies.filter((b) => b.visible)));
    },
  });
}

export function exportCommand(app: App) {
  if (!app.doc.bodies.length) {
    toast('Nothing to export yet — import or create a body first');
    return;
  }
  const hasSel = app.doc.selection.length > 0;
  const first = app.doc.selected[0] ?? app.doc.bodies[0];
  const params = app.doc.parameters;
  app.command({
    title: 'Export STL',
    icon: 'export',
    fields: [
      { type: 'select', key: 'scope', label: 'Bodies', value: hasSel ? 'selected' : 'visible', options: [
        ...(hasSel ? [['selected', `Selected (${app.doc.selection.length})`] as [string, string]] : []),
        ['visible', 'All visible'],
        ['all', 'All bodies'],
      ] },
      { type: 'toggle', key: 'split', label: 'Files', value: 'one', options: [['one', 'One file'], ['each', 'File per body']] },
      { type: 'select', key: 'units', label: 'Units', value: app.settings.units, options: unitOptions(), hint: 'The numbers written to the file will be in this unit' },
      { type: 'toggle', key: 'format', label: 'Format', value: 'binary', options: [['binary', 'Binary'], ['ascii', 'ASCII']] },
      { type: 'text', key: 'name', label: 'File name', value: hasSel && app.doc.selection.length === 1 ? first.name : 'model', show: (v) => v.split === 'one' },
      ...(params.length ? [{ type: 'checkbox' as const, key: 'params', label: 'Parameters', value: true, hint: 'Save them next to the STL, as .params.csv' }] : []),
      { type: 'info', key: 'i', text: (v) => {
        const u = v.units as LengthUnit;
        const box = app.doc.boxOf(app.doc.selected.length ? app.doc.selected : app.doc.bodies);
        const size = box.getSize(box.min.clone()).toArray().map((s) => formatNumber(fromMM(s, u), 4, true)).join(' × ');
        return `Numbers in the file will be ${LENGTH_UNITS[u].label.toLowerCase()} (${size} ${LENGTH_UNITS[u].symbol}).`;
      } },
    ],
    okLabel: 'Export',
    ok: async (v) => {
      const bodies =
        v.scope === 'selected' ? app.doc.selected
        : v.scope === 'visible' ? app.doc.bodies.filter((b) => b.visible)
        : app.doc.bodies;
      if (!bodies.length) return 'No bodies to export';
      const scale = 1 / LENGTH_UNITS[v.units as LengthUnit].toMM;
      const encode = (parts: Float32Array[], name: string) =>
        v.format === 'ascii' ? writeAsciiSTL(parts, scale, name) : writeBinarySTL(parts, scale, `${name} (${v.units})`);
      const safe = (n: string) => n.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'model';
      const groups = v.split === 'each' ? bodies.map((b) => ({ name: b.name, bodies: [b] })) : [{ name: v.name as string, bodies }];
      // one parameters file, next to the first STL saved
      let companions: Companion[] = v.params ? [{ suffix: '.params.csv', data: parametersToCsv(params, 6) }] : [];
      let saved = 0;
      let withParams = false;
      for (const g of groups) {
        const data = await busy('Writing STL…', () => encode(g.bodies.map((b) => app.doc.worldPositions(b)), g.name));
        const res = await saveFile(`${safe(g.name)}.stl`, data, companions);
        if (res) {
          saved++;
          withParams ||= companions.length > 0;
          companions = [];
        } else if (groups.length === 1) return; // cancelled — leave dialog closed quietly
      }
      if (saved) toast(`Exported ${saved} file${saved > 1 ? 's' : ''} in ${LENGTH_UNITS[v.units as LengthUnit].label.toLowerCase()}${withParams ? ', with parameters' : ''}`, 'success');
    },
  });
}
