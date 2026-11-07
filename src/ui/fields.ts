import { evaluate, identifiers, type Scope } from '../core/expr';
import { formatAngle, formatLength, formatNumber, LENGTH_UNITS, type LengthUnit } from '../core/units';
import { h } from './dom';

export type NumericKind = 'length' | 'angle' | 'scalar' | 'integer';

export interface UnitContext {
  units(): LengthUnit;
  decimals(): number;
  angleDecimals(): number;
  /** User parameters that expressions can use by name. */
  scope?(): Scope;
}

/** Text typed into a field that uses parameters, and the unit its bare numbers were in. */
export interface Linked {
  text: string;
  unit: LengthUnit;
}

export interface ExprFieldOpts {
  kind: NumericKind;
  value: number;
  ctx: UnitContext;
  min?: number;
  max?: number;
  /** Called with a validated value on Enter / blur / arrow keys. */
  onCommit?(value: number): void;
  /** Called while typing with the live value, or null when the text is invalid. */
  onInput?(value: number | null): void;
  label?: string;
  /** Keep expressions that use parameters, so the value can follow them (see `linked`). */
  link?: boolean;
  /** Start out showing this expression (which uses parameters) for the value. */
  linked?: Linked;
}

/**
 * Numeric input that accepts unit expressions ("1in + 3mm", "45 deg", "sqrt(2)*10").
 * Values are millimetres for lengths and degrees for angles.
 */
export class ExprField {
  readonly el: HTMLDivElement;
  readonly input: HTMLInputElement;
  private hint: HTMLSpanElement;
  private current: number;
  private editing = false;
  /** The expression the value came from, while it uses parameters. */
  private source: Linked | null;

  constructor(private opts: ExprFieldOpts) {
    this.current = opts.value;
    this.source = (opts.link && opts.linked) || null;
    this.input = h('input', {
      type: 'text',
      class: 'expr',
      spellcheck: false,
      autocomplete: 'off',
      inputmode: 'text',
      'aria-label': opts.label ?? '',
    });
    this.hint = h('span', { class: 'expr-hint' });
    this.el = h('div', { class: 'expr-wrap' }, this.input, this.hint);
    this.input.addEventListener('focus', () => {
      this.editing = true;
      const v = (this.input.value = this.source?.text ?? this.text(this.current, true));
      this.input.select();
      // a click's mouseup can collapse the selection; re-select unless the user already started typing
      requestAnimationFrame(() => { if (this.input.value === v) this.input.select(); });
    });
    this.input.addEventListener('input', () => this.onTyping());
    this.input.addEventListener('blur', () => this.finish(true));
    this.input.addEventListener('keydown', (e) => this.onKey(e));
    if (this.source) {
      const r = this.parse(this.source.text);
      if (r.ok) this.current = r.value; // the parameters' current value
    }
    this.render();
  }

  get value() {
    return this.current;
  }

  /** Last text the user typed evaluates to a valid value? */
  get valid() {
    return !this.input.classList.contains('invalid');
  }

  /** The expression the value comes from, while it uses parameters. */
  get linked(): Linked | null {
    return this.source;
  }

  /** Show `value`; it no longer follows an expression. */
  set(value: number) {
    this.current = value;
    this.source = null;
    if (!this.editing) this.render();
  }

  refresh() {
    if (!this.editing) this.render();
  }

  private text(v: number, forEdit = false): string {
    const { ctx, kind } = this.opts;
    switch (kind) {
      case 'length': return formatLength(v, ctx.units(), forEdit ? 9 : ctx.decimals(), { trim: true });
      case 'angle': return formatAngle(v, forEdit ? 9 : ctx.angleDecimals(), true);
      case 'integer': return String(Math.round(v));
      default: return formatNumber(v, forEdit ? 9 : Math.max(ctx.decimals(), 3), true);
    }
  }

  private render() {
    this.input.classList.remove('invalid');
    this.hint.classList.remove('error');
    this.el.classList.toggle('linked', !!this.source);
    if (this.source) {
      // show the expression; it's checked again because parameters may have changed since
      const r = this.parse(this.source.text);
      this.input.value = this.source.text;
      this.input.classList.toggle('invalid', !r.ok);
      this.hint.textContent = r.ok ? `= ${this.text(r.value)}` : r.error;
      this.hint.classList.toggle('error', !r.ok);
      this.input.title = `Follows parameters: ${this.source.text} = ${this.text(r.ok ? r.value : this.current)}`;
      return;
    }
    this.input.value = this.text(this.current);
    this.hint.textContent = '';
    this.input.title = this.opts.kind === 'length' ? `Exact: ${this.text(this.current, true)}` : '';
  }

  /** Unit of bare numbers in `text`: the one it was typed in while it's the linked expression unchanged. */
  private unitFor(text: string): LengthUnit {
    return this.source && text.trim() === this.source.text ? this.source.unit : this.opts.ctx.units();
  }

  /** Whether `text` uses parameters (so the value should follow them). */
  private usesParameters(text: string): boolean {
    const scope = this.opts.ctx.scope?.();
    return !!scope?.size && identifiers(text).some((n) => scope.has(n));
  }

  private parse(text: string): { ok: true; value: number } | { ok: false; error: string } {
    const { kind, ctx, min, max } = this.opts;
    const r = evaluate(text, kind === 'integer' ? 'scalar' : kind, this.unitFor(text), ctx.scope?.());
    if (!r.ok) return r;
    let v = r.value;
    if (kind === 'integer') v = Math.round(v);
    if (min != null && v < min) return { ok: false, error: `Minimum is ${this.text(min)}` };
    if (max != null && v > max) return { ok: false, error: `Maximum is ${this.text(max)}` };
    return { ok: true, value: v };
  }

  private onTyping() {
    const r = this.parse(this.input.value);
    this.input.classList.toggle('invalid', !r.ok);
    if (r.ok) {
      const simple = /^\s*-?[\d.,]+\s*[a-zµ"']*\s*$/i.test(this.input.value);
      this.hint.textContent = simple ? '' : `= ${this.text(r.value)}`;
      this.hint.classList.remove('error');
      this.opts.onInput?.(r.value);
    } else {
      this.hint.textContent = r.error;
      this.hint.classList.add('error');
      this.opts.onInput?.(null);
    }
  }

  private finish(commit: boolean) {
    if (!this.editing) return;
    this.editing = false;
    if (commit) {
      const text = this.input.value.trim();
      const r = this.parse(text);
      if (r.ok) {
        const changed = r.value !== this.current;
        this.source = this.opts.link && this.usesParameters(text) ? { text, unit: this.unitFor(text) } : null;
        this.current = r.value;
        if (changed) this.opts.onCommit?.(r.value);
      }
    }
    this.render();
  }

  private step(e: KeyboardEvent): number {
    const mult = e.shiftKey ? 10 : e.altKey ? 0.1 : 1;
    switch (this.opts.kind) {
      case 'length': return LENGTH_UNITS[this.opts.ctx.units()].toMM * (this.opts.ctx.units() === 'in' ? 0.0625 : 1) * mult;
      case 'angle': return 1 * mult;
      case 'integer': return Math.max(1, Math.round(mult));
      default: return 0.1 * mult;
    }
  }

  private onKey(e: KeyboardEvent) {
    e.stopPropagation(); // keep app shortcuts (Delete, M, R...) out of text entry
    if (e.key === 'Enter') {
      e.preventDefault();
      this.input.blur(); // commits via the blur handler and hands keyboard shortcuts back to the viewport
      this.el.dispatchEvent(new CustomEvent('field-enter', { bubbles: true }));
    } else if (e.key === 'Escape') {
      this.finish(false);
      this.input.blur();
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const r = this.parse(this.input.value);
      const base = r.ok ? r.value : this.current;
      let v = base + (e.key === 'ArrowUp' ? 1 : -1) * this.step(e);
      if (this.opts.min != null) v = Math.max(this.opts.min, v);
      if (this.opts.max != null) v = Math.min(this.opts.max, v);
      v = Number(v.toPrecision(12));
      this.current = v;
      this.source = null;
      this.input.value = this.text(v, true);
      this.input.classList.remove('invalid');
      this.hint.textContent = '';
      this.opts.onInput?.(v);
      this.opts.onCommit?.(v);
    }
  }
}
