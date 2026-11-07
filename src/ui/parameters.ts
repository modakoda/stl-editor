import type { App } from '../app';
import {
  evaluateParameters, formatParam, mergeParameters, nameError, parametersFromCsv, parametersToCsv, renameIn, usedIn,
  type Parameter, type ParamUnit,
} from '../core/params';
import { unitDefaults } from '../core/settings';
import { formatNumber, LENGTH_UNITS, UNIT_ORDER } from '../core/units';
import { pickFiles, saveFile } from '../platform';
import { setParameters, stepUses } from '../timeline';
import { h, icon, toast } from './dom';

const UNITS: [ParamUnit, string][] = [...UNIT_ORDER.map((u): [ParamUnit, string] => [u, LENGTH_UNITS[u].symbol]), ['deg', 'deg'], ['', 'none']];

/** A change to the parameters as they are when it runs, or null when there's nothing to do. */
type Edit = (list: readonly Parameter[]) => { next: Parameter[]; label: string; rename?: [string, string] } | null;

/** Which row a parameter is, across renames and other changes (and undo, which brings back the same objects). */
const ids = new WeakMap<Parameter, number>();
let nextId = 1;
function idOf(p: Parameter): number {
  let id = ids.get(p);
  if (!id) ids.set(p, (id = nextId++));
  return id;
}
/** `p` changed: the same row. */
function changed(p: Parameter, to: Partial<Parameter>): Parameter {
  const q = { ...p, ...to };
  ids.set(q, idOf(p));
  return q;
}

/**
 * Parameters dialog: named dimensions that any value field can use. Each change applies right away
 * (steps that use the parameter are recomputed) and is one undo step.
 */
export function parametersCommand(app: App) {
  const doc = app.doc;
  const table = h('div', { class: 'param-table', role: 'table', 'aria-label': 'Parameters' });
  let queue = Promise.resolve();
  /** Input to focus (and select) after the next render. */
  let focusNext: string | null = null;

  /** Run edits one after another, each on the parameters the previous one left. */
  const apply = (edit: Edit) => {
    queue = queue.then(async () => {
      const r = edit(doc.parameters);
      if (r) await setParameters(app, r.next, r.label, r.rename);
    });
  };

  /** Steps and parameters that use each parameter. */
  const usage = () => {
    const names = new Set(doc.parameters.map((p) => p.name));
    const users = new Map<string, string[]>([...names].map((n) => [n, []]));
    doc.steps.forEach((s, i) => { if (i) for (const n of stepUses(s, names)) users.get(n)!.push(s.label); });
    for (const p of doc.parameters) for (const n of usedIn(p.expr, names)) if (n !== p.name) users.get(n)!.push(p.name);
    return users;
  };

  const add = () => apply((list) => {
    let n = list.length + 1;
    while (list.some((p) => p.name.toLowerCase() === `param${n}`)) n++;
    const unit = app.settings.units;
    const p: Parameter = { name: `param${n}`, unit, expr: formatNumber(unitDefaults(unit).gridSpacing, 6, true) };
    focusNext = `name:${idOf(p)}`;
    return { next: [...list, p], label: `Add parameter ${p.name}` };
  });

  /** Add the parameters of a CSV file; ones with the same name take its unit and expression. */
  const importCsv = async () => {
    const [file] = await pickFiles('.csv,text/csv,text/plain');
    if (!file) return;
    let read: ReturnType<typeof parametersFromCsv>;
    try {
      read = parametersFromCsv(await file.text());
    } catch (e) {
      toast(`${file.name}: ${(e as Error).message}`, 'error', 6000);
      return;
    }
    const { list: incoming, skipped } = read;
    apply((list) => {
      const next = mergeParameters(list, incoming);
      const same = next.length === list.length && next.every((p, i) => p === list[i]);
      const result = !incoming.length ? 'No parameters found'
        : same ? 'Parameters already match'
        : `Imported ${incoming.length} parameter${incoming.length === 1 ? '' : 's'}`;
      if (skipped.length) toast(`${file.name}: ${result} — skipped ${skipped.join('; ')}`, 'error', 8000);
      else toast(`${file.name}: ${result}`, same || !incoming.length ? 'info' : 'success');
      return same ? null : { next, label: `Import parameters from ${file.name}` };
    });
  };

  const exportCsv = async () => {
    if (await saveFile('parameters.csv', parametersToCsv(doc.parameters, 6))) toast('Exported parameters', 'success');
  };

  /** Change the parameter of row `id`; nothing when it's gone or `fn` leaves it as it is. */
  const update = (id: number, fn: (p: Parameter) => Partial<Parameter>, label: (p: Parameter) => string) => apply((list) => {
    const p = list.find((q) => idOf(q) === id);
    const to = p && fn(p);
    if (!p || !to || Object.entries(to).every(([k, v]) => p[k as keyof Parameter] === v)) return null;
    return { next: list.map((q) => (q === p ? changed(p, to) : q)), label: label(p) };
  });

  const render = () => {
    const active = document.activeElement;
    const kept = active instanceof HTMLInputElement && table.contains(active)
      ? { key: active.dataset.key!, value: active.value, typed: active.value !== active.dataset.base, start: active.selectionStart, end: active.selectionEnd }
      : active instanceof HTMLSelectElement && table.contains(active) ? { key: active.dataset.key! } : null;
    const list = doc.parameters;
    const { scope, errors } = app.parameterValues;
    const users = usage();
    const decimals = app.settings.decimals;

    const rows = list.map((p) => {
      const id = idOf(p);
      const error = h('div', { class: 'param-error', role: 'alert' });
      const value = h('div', { class: 'param-value' });
      const showValue = (values = { scope, errors }) => {
        const q = values.scope.get(p.name);
        const err = values.errors.get(p.name);
        value.textContent = q ? formatParam(q, p.unit, decimals) : '—';
        value.classList.toggle('bad', !q);
        error.textContent = err ?? '';
      };
      const field = (key: string, text: string, label: string) => {
        const input = h('input', {
          type: 'text', class: 'param-input', value: text, spellcheck: false, autocomplete: 'off', 'aria-label': label,
          'data-key': `${key}:${id}`, 'data-base': text,
        });
        input.addEventListener('keydown', (e) => {
          e.stopPropagation(); // keep app shortcuts out of typing
          if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
          if (e.key === 'Escape') { input.value = text; input.classList.remove('invalid'); showValue(); input.blur(); }
        });
        return input;
      };

      const name = field('name', p.name, `Name of ${p.name}`);
      name.addEventListener('change', () => {
        const to = name.value.trim();
        const err = to === p.name ? null : nameError(to, list, p);
        name.classList.toggle('invalid', !!err);
        if (err) { error.textContent = err; return; }
        apply((now) => {
          const self = now.find((q) => idOf(q) === id);
          if (!self || self.name === to || nameError(to, now, self)) return null;
          const from = self.name;
          const next = now.map((q) => changed(q, q === self ? { name: to } : { expr: renameIn(q.expr, from, to) }));
          return { next, label: `Rename ${from} to ${to}`, rename: [from, to] };
        });
      });

      const expr = field('expr', p.expr, `Expression of ${p.name}`);
      const tryExpr = (text: string) => {
        const values = evaluateParameters(list.map((q) => (q === p ? { ...q, expr: text } : q)));
        showValue(values);
        expr.classList.toggle('invalid', values.errors.has(p.name));
        return !values.errors.has(p.name);
      };
      expr.addEventListener('input', () => tryExpr(expr.value));
      expr.addEventListener('change', () => {
        const text = expr.value.trim();
        if (tryExpr(text)) update(id, () => ({ expr: text }), (q) => `Change ${q.name}`);
      });

      const unit = h('select', { class: 'param-unit', 'aria-label': `Unit of ${p.name}`, 'data-key': `unit:${id}` },
        ...UNITS.map(([u, l]) => h('option', { value: u, selected: u === p.unit }, l)));
      unit.addEventListener('keydown', (e) => e.stopPropagation());
      unit.addEventListener('change', () => {
        const to = unit.value as ParamUnit;
        const values = evaluateParameters(list.map((q) => (q === p ? { ...q, unit: to } : q)));
        const err = values.errors.get(p.name);
        if (err) {
          unit.value = p.unit;
          error.textContent = `${err} — change the expression to suit ${to ? `“${to}”` : 'a plain number'} first`;
          return;
        }
        update(id, () => ({ unit: to }), (q) => `Change ${q.name} unit`);
      });

      const used = users.get(p.name) ?? [];
      const del = h('button', {
        type: 'button', class: 'icon-btn', disabled: used.length > 0, 'aria-label': `Delete ${p.name}`,
        title: used.length ? `Used by ${used.join(', ')} — can't be deleted` : 'Delete parameter',
        onclick: () => apply((now) => {
          const self = now.find((q) => idOf(q) === id);
          return self ? { next: now.filter((q) => q !== self), label: `Delete parameter ${self.name}` } : null;
        }),
      }, icon('delete', 15));

      showValue();
      value.title = used.length ? `Used by ${used.join(', ')}` : 'Not used yet — type its name into a value field';
      return h('div', { class: 'param-row', role: 'row' }, name, unit, expr, value, del, error);
    });

    exportBtn.disabled = !list.length;
    table.replaceChildren(
      h('div', { class: 'param-row head', role: 'row' }, ...['Name', 'Unit', 'Expression', 'Value', ''].map((t) => h('div', { role: 'columnheader' }, t))),
      ...(rows.length ? rows : [h('div', { class: 'param-empty' }, 'No parameters yet.')]),
    );

    const focus = focusNext ?? kept?.key;
    const el = focus ? table.querySelector<HTMLElement>(`[data-key="${focus}"]`) : null;
    el?.focus();
    if (el instanceof HTMLInputElement) {
      if (focusNext) el.select();
      else if (kept && 'value' in kept) {
        if (kept.typed) el.value = kept.value; // still typing: keep it
        el.setSelectionRange(kept.start ?? null, kept.end ?? null);
      }
    }
    focusNext = null;
  };

  const exportBtn = h('button', { type: 'button', class: 'small', onclick: exportCsv, title: 'Save the parameters as a .csv file' }, icon('export', 14), 'Export…');

  const handle = app.command({
    title: 'Parameters',
    icon: 'fx',
    wide: true,
    fields: [{
      type: 'info', key: 'i',
      text: 'Name your dimensions, then type the names into any value field — e.g. width, width / 2 or wall * 2 + 1 mm. ' +
        'Steps that use a parameter are recomputed when you change it.',
    }],
    footer: h('div', {}, table,
      h('div', { class: 'param-actions' },
        h('button', { type: 'button', class: 'small', onclick: add }, icon('plus', 14), 'Add parameter'),
        h('button', { type: 'button', class: 'small', onclick: importCsv, title: 'Add parameters from a .csv file (Name, Unit, Expression)' }, icon('open', 14), 'Import…'),
        exportBtn)),
    okLabel: 'Done',
    cancelLabel: false,
    ok: () => {},
  });
  doc.addEventListener('history', render);
  app.on('settings', render);
  handle.onClose(() => {
    doc.removeEventListener('history', render);
    app.root.removeEventListener('settings', render);
  });
  render();
}
