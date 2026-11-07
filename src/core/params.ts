import { evaluate, identifiers, isReserved, type EvalResult, type ExprKind, type Quantity, type Scope } from './expr';
import { formatAngle, formatLength, formatNumber, fromMM, isLengthUnit, type LengthUnit } from './units';

/**
 * User parameters: named values ("width = 40 mm", "hole = width / 4") that any value field can use.
 * A step whose fields used them keeps those expressions and is recomputed when the parameters change.
 */

/** A length unit, 'deg' for an angle, or '' for a plain number. */
export type ParamUnit = LengthUnit | 'deg' | '';

export interface Parameter {
  name: string;
  /** What the value is; bare numbers in `expr` are in this unit. */
  unit: ParamUnit;
  expr: string;
}

/** A field expression that uses parameters, kept with the step it set. */
export interface LinkedExpr {
  expr: string;
  kind: ExprKind | 'integer';
  /** Unit of bare numbers in `expr` (the document unit when it was typed). */
  unit: LengthUnit;
  min?: number;
  max?: number;
}

/** Linked expressions of a step, by dialog field key. */
export type Exprs = Record<string, LinkedExpr>;

export interface ParamValues {
  /** Parameters that evaluate, for expressions to use. */
  scope: Map<string, Quantity>;
  /** Why the others don't. */
  errors: Map<string, string>;
}

export const kindOf = (unit: ParamUnit): ExprKind => (unit === '' ? 'scalar' : unit === 'deg' ? 'angle' : 'length');

/** A field value (mm, degrees or a plain number) as a quantity. */
function quantity(value: number, kind: ExprKind): Quantity {
  if (kind === 'length') return { v: value, L: 1, A: 0 };
  if (kind === 'angle') return { v: (value * Math.PI) / 180, L: 0, A: 1 };
  return { v: value, L: 0, A: 0 };
}

/** Evaluate every parameter, each after the ones it uses. */
export function evaluateParameters(list: readonly Parameter[]): ParamValues {
  const byName = new Map(list.map((p) => [p.name, p]));
  const scope = new Map<string, Quantity>();
  const errors = new Map<string, string>();
  const visit = (name: string, path: string[]): boolean => {
    if (scope.has(name)) return true;
    if (errors.has(name)) return false;
    const at = path.indexOf(name);
    if (at >= 0) {
      const loop = [...path.slice(at), name].join(' → ');
      for (const n of path.slice(at)) errors.set(n, `Circular reference: ${loop}`);
      return false;
    }
    const p = byName.get(name)!;
    for (const dep of identifiers(p.expr)) {
      if (byName.has(dep) && !visit(dep, [...path, name])) {
        if (!errors.has(name)) errors.set(name, `Uses ${dep}, which has an error`);
        return false;
      }
    }
    const kind = kindOf(p.unit);
    const r = evaluate(p.expr, kind, isLengthUnit(p.unit) ? p.unit : 'mm', scope);
    if (r.ok) scope.set(name, quantity(r.value, kind));
    else errors.set(name, r.error);
    return r.ok;
  };
  for (const p of list) visit(p.name, []);
  return { scope, errors };
}

/** A parameter's value in its own unit, e.g. "40 mm" or "45 deg". */
export function formatParam(q: Quantity, unit: ParamUnit, decimals: number): string {
  if (unit === '') return formatNumber(q.v, decimals, true);
  if (unit === 'deg') return formatAngle((q.v * 180) / Math.PI, decimals, true);
  return formatLength(q.v, unit, decimals, { trim: true });
}

/** Why `name` can't be a parameter (other than `self`), or null. */
export function nameError(name: string, list: readonly Parameter[], self?: Parameter): string | null {
  if (!name) return 'Enter a name';
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return 'Use letters, digits and _, not starting with a digit';
  if (isReserved(name)) return `“${name}” is a unit, constant or function`;
  const taken = list.find((p) => p !== self && p.name.toLowerCase() === name.toLowerCase());
  return taken ? `There is already a parameter “${taken.name}”` : null;
}

/** Parameters `expr` uses, among `names`. */
export function usedIn(expr: string, names: ReadonlySet<string>): string[] {
  return identifiers(expr).filter((n) => names.has(n));
}

/** `expr` with the parameter `from` called `to`. */
export function renameIn(expr: string, from: string, to: string): string {
  return expr.replace(new RegExp(`(?<![A-Za-z0-9_µ])${from}(?![A-Za-z0-9_µ])`, 'g'), to);
}

/** The value a linked field expression has with these parameters. */
export function evaluateLinked(e: LinkedExpr, scope: Scope): EvalResult {
  const r = evaluate(e.expr, e.kind === 'integer' ? 'scalar' : e.kind, e.unit, scope);
  if (!r.ok) return { ok: false, error: `“${e.expr}”: ${r.error}` };
  const v = e.kind === 'integer' ? Math.round(r.value) : r.value;
  if (e.min != null && v < e.min) return { ok: false, error: `“${e.expr}” is below the minimum` };
  if (e.max != null && v > e.max) return { ok: false, error: `“${e.expr}” is above the maximum` };
  return { ok: true, value: v };
}

/** A parameter's value as a plain number in its own unit (mm, degrees, …). */
export function valueIn(q: Quantity, unit: ParamUnit): number {
  if (unit === 'deg') return (q.v * 180) / Math.PI;
  return isLengthUnit(unit) ? fromMM(q.v, unit) : q.v;
}

const csvCell = (s: string) => (/[",;\t\r\n]|^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);

/** The parameters as a CSV table (name, unit, expression, value) that spreadsheets open and Import reads back. Starts with a
 * byte order mark so Excel reads it as UTF-8 (µm). */
export function parametersToCsv(list: readonly Parameter[], decimals: number): string {
  const { scope } = evaluateParameters(list);
  const rows = list.map((p) => {
    const q = scope.get(p.name);
    return [p.name, p.unit, p.expr, q ? formatNumber(valueIn(q, p.unit), decimals, true) : ''];
  });
  return '\uFEFF' + [['Name', 'Unit', 'Expression', 'Value'], ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

/** Rows of a CSV text: separated by commas, semicolons or tabs (whichever the first line uses), "quoted" cells allowed. */
function parseCsv(text: string): string[][] {
  text = text.replace(/^﻿/, '');
  const first = text.split(/\r?\n/, 1)[0];
  const sep = [',', ';', '\t'].map((c) => [c, first.split(c).length] as const).sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell.trim()) { cell = ''; quoted = true; }
    else if (c === sep) { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      rows.push([...row, cell]);
      row = [];
      cell = '';
    } else cell += c;
  }
  if (cell || row.length) rows.push([...row, cell]);
  return rows.filter((r) => r.some((c) => c.trim()));
}

/** A unit cell: an id like "mm" or "deg", a symbol like "µm" or "°", or nothing / "none" for a plain number. */
function unitOf(cell: string): ParamUnit | null {
  const u = cell.trim().toLowerCase();
  if (!u || u === 'none' || u === '-') return '';
  if (u === 'µm' || u === 'μm') return 'um';
  if (u === 'deg' || u === '°' || u === 'degrees') return 'deg';
  return isLengthUnit(u) ? u : null;
}

/** Parameters from a CSV table written by `parametersToCsv` (or by hand): Name and Expression columns, Unit optional (mm). */
export function parametersFromCsv(text: string): { list: Parameter[]; skipped: string[] } {
  const [head = [], ...rows] = parseCsv(text);
  const col = (name: string) => head.findIndex((c) => c.trim().toLowerCase() === name);
  const [iName, iUnit, iExpr] = [col('name'), col('unit'), col('expression')];
  if (iName < 0 || iExpr < 0) throw new Error('Expected a table with Name and Expression columns');
  const list: Parameter[] = [];
  const skipped: string[] = [];
  for (const r of rows) {
    const name = (r[iName] ?? '').trim();
    const expr = (r[iExpr] ?? '').trim();
    const cell = iUnit < 0 ? 'mm' : (r[iUnit] ?? '');
    const unit = unitOf(cell);
    const why = unit == null ? `unknown unit “${cell.trim()}”` : !expr ? 'no expression' : nameError(name, list);
    if (why || unit == null) skipped.push(`${name || '(no name)'}: ${why}`);
    else list.push({ name, unit, expr });
  }
  return { list, skipped };
}

/** `list` with `incoming` added: a parameter of the same name (any case) takes the new unit and expression, keeping its name. */
export function mergeParameters(list: readonly Parameter[], incoming: readonly Parameter[]): Parameter[] {
  const next = [...list];
  for (const p of incoming) {
    const at = next.findIndex((q) => q.name.toLowerCase() === p.name.toLowerCase());
    if (at < 0) next.push(p);
    else if (next[at].unit !== p.unit || next[at].expr !== p.expr) next[at] = { ...next[at], unit: p.unit, expr: p.expr };
  }
  return next;
}
