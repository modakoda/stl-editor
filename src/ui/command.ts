import type { Exprs } from '../core/params';
import { h, icon, toast } from './dom';
import { ExprField, type NumericKind, type UnitContext } from './fields';

export type Values = Record<string, number | string | boolean>;

interface Base {
  key: string;
  label: string;
  hint?: string;
  show?(v: Values): boolean;
}
export type FieldDef =
  | (Base & { type: NumericKind; value: number; min?: number; max?: number })
  | (Base & { type: 'select'; value: string; options: [string, string][] })
  | (Base & { type: 'toggle'; value: string; options: [string, string][] })
  | (Base & { type: 'checkbox'; value: boolean })
  | (Base & { type: 'text'; value: string })
  | { type: 'info'; key: string; text: string | ((v: Values) => string); show?(v: Values): boolean }
  | { type: 'section'; key: string; label: string; show?(v: Values): boolean };

export interface CommandSpec {
  title: string;
  icon?: string;
  fields: FieldDef[];
  okLabel?: string;
  /** Called after every valid change (live preview). */
  preview?(v: Values): void;
  /** Return an error message to keep the dialog open. */
  ok(v: Values): void | string | Promise<void | string>;
  cancel?(): void;
  /** Extra content under the fields (e.g. results). */
  footer?: HTMLElement;
  /** Fields that start out with an expression using parameters (a step being edited), by key. */
  exprs?: Exprs;
  /** Cancel button text, or false for none (changes already applied; Esc still closes). */
  cancelLabel?: string | false;
  /** A wider panel, for tables. */
  wide?: boolean;
}

export interface CommandHandle {
  values: Values;
  close(): void;
  /** Run `fn` once the dialog closes, whether confirmed or cancelled. */
  onClose(fn: () => void): void;
  set(key: string, value: number | string | boolean): void;
  refresh(): void;
  /** Shown fields whose expressions use parameters, to record with the step so it follows them. */
  exprs(): Exprs;
  el: HTMLElement;
}

let active: (CommandHandle & { cancel(): void }) | null = null;

export function activeCommand() {
  return active;
}

export function cancelActiveCommand() {
  active?.cancel();
}

export function openCommand(host: HTMLElement, ctx: UnitContext, spec: CommandSpec): CommandHandle {
  active?.cancel();
  const values: Values = {};
  const rows: { def: FieldDef; row: HTMLElement; update?: () => void }[] = [];
  const numeric = new Map<string, { field: ExprField; def: FieldDef & { type: NumericKind } }>();
  const setters = new Map<string, (v: number | string | boolean) => void>();

  const changed = () => {
    for (const r of rows) {
      const visible = !r.def.show || r.def.show(values);
      r.row.hidden = !visible;
      r.update?.();
    }
    spec.preview?.(values);
  };

  for (const def of spec.fields) {
    if (def.type === 'section') {
      rows.push({ def, row: h('div', { class: 'cmd-section' }, def.label) });
      continue;
    }
    if (def.type === 'info') {
      const span = h('div', { class: 'cmd-info' });
      const update = () => { span.textContent = typeof def.text === 'function' ? def.text(values) : def.text; };
      rows.push({ def, row: span, update });
      continue;
    }
    values[def.key] = def.value;
    let control: HTMLElement;
    switch (def.type) {
      case 'length': case 'angle': case 'scalar': case 'integer': {
        const linked = spec.exprs?.[def.key];
        const f = new ExprField({
          kind: def.type, value: def.value, ctx, min: def.min, max: def.max, label: def.label,
          link: true, linked: linked && { text: linked.expr, unit: linked.unit },
          onInput: (v) => { if (v != null) { values[def.key] = v; changed(); } },
          onCommit: (v) => { values[def.key] = v; changed(); },
        });
        values[def.key] = f.value; // a linked expression gives the parameters' current value
        numeric.set(def.key, { field: f, def });
        setters.set(def.key, (v) => { f.set(v as number); values[def.key] = v; });
        control = f.el;
        break;
      }
      case 'select': {
        const sel = h('select', { 'aria-label': def.label, onchange: () => { values[def.key] = sel.value; changed(); } },
          ...def.options.map(([v, l]) => h('option', { value: v, selected: v === def.value }, l)));
        setters.set(def.key, (v) => { sel.value = String(v); values[def.key] = v; });
        control = sel;
        break;
      }
      case 'toggle': {
        const btns = def.options.map(([v, l]) =>
          h('button', { type: 'button', class: v === def.value ? 'on' : '', onclick: () => set(v) }, l));
        const set = (v: string) => {
          values[def.key] = v;
          btns.forEach((b, i) => b.classList.toggle('on', def.options[i][0] === v));
          changed();
        };
        setters.set(def.key, (v) => set(String(v)));
        control = h('div', { class: 'seg', role: 'group', 'aria-label': def.label }, ...btns);
        break;
      }
      case 'checkbox': {
        const cb = h('input', { type: 'checkbox', checked: def.value, onchange: () => { values[def.key] = cb.checked; changed(); } });
        setters.set(def.key, (v) => { cb.checked = !!v; values[def.key] = !!v; });
        control = h('label', { class: 'check' }, cb, h('span', {}, def.hint ?? ''));
        break;
      }
      case 'text': {
        const inp = h('input', { type: 'text', value: def.value, oninput: () => { values[def.key] = inp.value; changed(); } });
        inp.addEventListener('keydown', (e) => e.stopPropagation());
        setters.set(def.key, (v) => { inp.value = String(v); values[def.key] = v; });
        control = inp;
        break;
      }
    }
    const row = h('div', { class: 'cmd-row' }, h('label', { class: 'cmd-label' }, def.label), control);
    if (def.hint && def.type !== 'checkbox') row.title = def.hint;
    rows.push({ def, row });
  }

  const shown = (key: string) => !rows.find((r) => r.def.key === key)!.row.hidden;
  const error = h('div', { class: 'cmd-error', role: 'alert' });
  const okBtn = h('button', { class: 'primary', type: 'button' }, spec.okLabel ?? 'OK');
  const cancelBtn = spec.cancelLabel === false ? null : h('button', { type: 'button' }, spec.cancelLabel ?? 'Cancel');
  const panel = h(
    'div',
    { class: spec.wide ? 'cmd-panel wide' : 'cmd-panel', role: 'dialog', 'aria-label': spec.title },
    h('div', { class: 'cmd-title' }, spec.icon ? icon(spec.icon, 18) : null, h('span', {}, spec.title),
      h('button', { class: 'icon-btn', title: 'Cancel (Esc)', onclick: () => handle.cancel() }, icon('close', 16))),
    h('div', { class: 'cmd-body' }, ...rows.map((r) => r.row), spec.footer ?? null, error),
    h('div', { class: 'cmd-actions' }, cancelBtn, okBtn),
  );

  let closed = false;
  const closers: (() => void)[] = [];
  const close = () => {
    if (closed) return;
    closed = true;
    panel.remove();
    if (active === handle) active = null;
    for (const fn of closers) fn();
  };

  const submit = async () => {
    // commit whatever is being typed
    if (document.activeElement instanceof HTMLInputElement && panel.contains(document.activeElement)) {
      document.activeElement.blur();
    }
    for (const [k, { field: f }] of numeric) {
      if (!shown(k)) continue;
      if (!f.valid) {
        error.textContent = 'Fix the highlighted value first.';
        return;
      }
    }
    okBtn.disabled = true;
    try {
      const res = await spec.ok(values);
      if (typeof res === 'string') {
        error.textContent = res;
        return;
      }
      close();
    } catch (e) {
      error.textContent = (e as Error).message;
      toast((e as Error).message, 'error');
    } finally {
      okBtn.disabled = false;
    }
  };

  const handle: CommandHandle & { cancel(): void } = {
    values,
    el: panel,
    close,
    onClose: (fn) => { closers.push(fn); },
    set: (k, v) => { setters.get(k)?.(v); changed(); },
    refresh: () => { for (const { field } of numeric.values()) field.refresh(); changed(); },
    exprs: () => {
      const out: Exprs = {};
      for (const [k, { field, def }] of numeric) {
        const l = field.linked;
        if (l && shown(k)) out[k] = { expr: l.text, kind: def.type, unit: l.unit, min: def.min, max: def.max };
      }
      return out;
    },
    cancel: () => {
      if (closed) return;
      spec.cancel?.();
      close();
    },
  };

  okBtn.addEventListener('click', submit);
  cancelBtn?.addEventListener('click', () => handle.cancel());
  panel.addEventListener('field-enter', () => void submit());
  panel.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { e.stopPropagation(); handle.cancel(); }
  });

  host.append(panel);
  active = handle;
  changed();
  const first = panel.querySelector<HTMLInputElement>('input.expr');
  if (first && matchMedia('(pointer: fine)').matches) first.focus();
  return handle;
}
