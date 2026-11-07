/**
 * Fusion 360 style unit-aware expression evaluator.
 *
 *   "25.4"            -> 25.4 in the current default unit
 *   "1 in + 3 mm"     -> 28.4 mm
 *   "(10 + 5) / 2 cm" -> mixed units are resolved with dimensional analysis
 *   "45 deg", "pi/4 * 1 rad", "sqrt(2) * 10 mm", "150%"
 *
 * Bare numbers in a length field take the default (display) unit; in an angle
 * field they are degrees.
 */
import { LENGTH_UNITS, type LengthUnit } from './units';

export type ExprKind = 'length' | 'angle' | 'scalar';

export type EvalResult = { ok: true; value: number } | { ok: false; error: string };

/** v is stored in base units: millimetres for length, radians for angle. */
export interface Quantity {
  v: number;
  L: number; // length exponent
  A: number; // angle exponent
}

const LENGTH_ALIASES: Record<string, number> = {
  um: 0.001, 'µm': 0.001, micron: 0.001, microns: 0.001,
  mm: 1, millimeter: 1, millimeters: 1, millimetre: 1, millimetres: 1,
  cm: 10, centimeter: 10, centimeters: 10,
  m: 1000, meter: 1000, meters: 1000, metre: 1000, metres: 1000,
  in: 25.4, inch: 25.4, inches: 25.4, '"': 25.4,
  ft: 304.8, foot: 304.8, feet: 304.8, "'": 304.8,
};

const ANGLE_ALIASES: Record<string, number> = {
  deg: Math.PI / 180, degree: Math.PI / 180, degrees: Math.PI / 180, '°': Math.PI / 180,
  rad: 1, radian: 1, radians: 1,
};

const CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E, tau: Math.PI * 2 };

const FUNCTIONS = ['sqrt', 'abs', 'sin', 'cos', 'tan', 'asin', 'acos', 'atan', 'atan2', 'round', 'floor', 'ceil', 'min', 'max'];

/** Named values an expression can use (user parameters). */
export type Scope = ReadonlyMap<string, Quantity>;

/** Unit, constant and function names, which a parameter can't be called. */
export function isReserved(name: string): boolean {
  const lower = name.toLowerCase();
  return name in LENGTH_ALIASES || name in ANGLE_ALIASES || lower in CONSTANTS || FUNCTIONS.includes(lower);
}

type Token =
  | { t: 'num'; v: number }
  | { t: 'id'; v: string }
  | { t: 'op'; v: string };

function tokenize(src: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (/\s/.test(c)) { i++; continue; }
    if (/[0-9.]/.test(c)) {
      const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/i.exec(src.slice(i));
      if (!m) throw new Error(`Bad number near "${src.slice(i, i + 6)}"`);
      // "2e" followed by non-digit would be a number then constant e; regex requires digits after e.
      out.push({ t: 'num', v: parseFloat(m[0]) });
      i += m[0].length;
      continue;
    }
    if (/[A-Za-zµ_°"']/.test(c)) {
      if (c === '°' || c === '"' || c === "'") { out.push({ t: 'id', v: c }); i++; continue; }
      const m = /^[A-Za-zµ_][A-Za-z0-9µ_]*/.exec(src.slice(i))!;
      out.push({ t: 'id', v: m[0] });
      i += m[0].length;
      continue;
    }
    if ('+-*/^(),%×÷'.includes(c)) {
      out.push({ t: 'op', v: c === '×' ? '*' : c === '÷' ? '/' : c });
      i++;
      continue;
    }
    throw new Error(`Unexpected "${c}"`);
  }
  return out;
}

const dimless = (q: Quantity) => q.L === 0 && q.A === 0;
const sameDim = (a: Quantity, b: Quantity) => a.L === b.L && a.A === b.A;

class Parser {
  private pos = 0;
  /**
   * Loose mode binds a trailing unit to the whole product/quotient, so "(10+5)/2 cm" is 7.5 cm
   * rather than 15 / (2 cm). It's used as a fallback when strict binding gives the wrong dimension.
   */
  constructor(private tokens: Token[], private defaultQ: Quantity, private loose = false, private scope?: Scope) {}

  parse(): Quantity {
    const q = this.expr();
    if (this.pos < this.tokens.length) throw new Error(`Unexpected "${this.tokens[this.pos].v}"`);
    return q;
  }

  private peek() { return this.tokens[this.pos]; }
  private isOp(v: string) { const t = this.peek(); return t?.t === 'op' && t.v === v; }
  private expectOp(v: string) {
    if (!this.isOp(v)) throw new Error(`Expected "${v}"`);
    this.pos++;
  }

  /** Mixing a bare number with a dimensioned term: treat the number as the default unit. */
  private coerce(a: Quantity, b: Quantity): [Quantity, Quantity] {
    if (sameDim(a, b)) return [a, b];
    const d = this.defaultQ;
    if (dimless(a) && sameDim(b, d)) return [{ v: a.v * d.v, L: d.L, A: d.A }, b];
    if (dimless(b) && sameDim(a, d)) return [a, { v: b.v * d.v, L: d.L, A: d.A }];
    throw new Error('Incompatible units');
  }

  private expr(): Quantity {
    let left = this.term();
    while (this.isOp('+') || this.isOp('-')) {
      const op = (this.tokens[this.pos++] as { v: string }).v;
      const right = this.term();
      const [a, b] = this.coerce(left, right);
      left = { v: op === '+' ? a.v + b.v : a.v - b.v, L: a.L, A: a.A };
    }
    return left;
  }

  private term(): Quantity {
    let left = this.unary();
    while (this.isOp('*') || this.isOp('/')) {
      const op = (this.tokens[this.pos++] as { v: string }).v;
      const right = this.unary();
      if (op === '*') left = { v: left.v * right.v, L: left.L + right.L, A: left.A + right.A };
      else {
        if (right.v === 0) throw new Error('Division by zero');
        left = { v: left.v / right.v, L: left.L - right.L, A: left.A - right.A };
      }
    }
    return this.loose ? this.applyUnits(left) : left;
  }

  private isUnit(t: Token | undefined) {
    return t?.t === 'id' && (t.v in LENGTH_ALIASES || t.v in ANGLE_ALIASES);
  }

  private applyUnits(q: Quantity): Quantity {
    for (;;) {
      const t = this.peek();
      if (t?.t === 'op' && t.v === '%') { this.pos++; q = { ...q, v: q.v / 100 }; continue; }
      if (t?.t === 'id' && this.isUnit(t)) {
        if (!dimless(q)) throw new Error(`Unit "${t.v}" applied twice`);
        this.pos++;
        q = t.v in LENGTH_ALIASES
          ? { v: q.v * LENGTH_ALIASES[t.v], L: 1, A: 0 }
          : { v: q.v * ANGLE_ALIASES[t.v], L: 0, A: 1 };
        continue;
      }
      return q;
    }
  }

  private unary(): Quantity {
    if (this.isOp('-')) { this.pos++; const q = this.unary(); return { ...q, v: -q.v }; }
    if (this.isOp('+')) { this.pos++; return this.unary(); }
    return this.postfix();
  }

  /** Signed exponent without unit suffixes, so "2^3 mm" means (2^3) mm. */
  private exponent(): Quantity {
    if (this.isOp('-')) { this.pos++; const q = this.exponent(); return { ...q, v: -q.v }; }
    if (this.isOp('+')) { this.pos++; return this.exponent(); }
    return this.power();
  }

  private power(): Quantity {
    const base = this.primary();
    if (this.isOp('^')) {
      this.pos++;
      const exp = this.exponent();
      if (!dimless(exp)) throw new Error('Exponent must be unitless');
      return { v: Math.pow(base.v, exp.v), L: base.L * exp.v, A: base.A * exp.v };
    }
    return base;
  }

  private postfix(): Quantity {
    const q = this.power();
    return this.loose ? q : this.applyUnits(q);
  }

  private primary(): Quantity {
    const t = this.peek();
    if (!t) throw new Error('Unexpected end of expression');
    if (t.t === 'num') { this.pos++; return { v: t.v, L: 0, A: 0 }; }
    if (t.t === 'op' && t.v === '(') {
      this.pos++;
      const q = this.expr();
      this.expectOp(')');
      return q;
    }
    if (t.t === 'id') {
      this.pos++;
      const name = t.v.toLowerCase();
      if (this.isOp('(')) {
        this.pos++;
        const args: Quantity[] = [];
        if (!this.isOp(')')) {
          args.push(this.expr());
          while (this.isOp(',')) { this.pos++; args.push(this.expr()); }
        }
        this.expectOp(')');
        return this.call(name, args);
      }
      const param = this.scope?.get(t.v);
      if (param) return { ...param };
      if (name in CONSTANTS) return { v: CONSTANTS[name], L: 0, A: 0 };
      // A bare unit like "mm" alone means 1 mm.
      if (t.v in LENGTH_ALIASES) return { v: LENGTH_ALIASES[t.v], L: 1, A: 0 };
      if (t.v in ANGLE_ALIASES) return { v: ANGLE_ALIASES[t.v], L: 0, A: 1 };
      const near = this.scope && [...this.scope.keys()].find((k) => k.toLowerCase() === name);
      throw new Error(near ? `Unknown name "${t.v}" — did you mean "${near}"?` : `Unknown name "${t.v}"`);
    }
    throw new Error(`Unexpected "${t.v}"`);
  }

  private call(name: string, args: Quantity[]): Quantity {
    const one = () => {
      if (args.length !== 1) throw new Error(`${name}() takes one argument`);
      return args[0];
    };
    const toRad = (q: Quantity) => {
      if (q.A === 1 && q.L === 0) return q.v;
      if (dimless(q)) return (q.v * Math.PI) / 180; // unitless trig args are degrees, like Fusion
      throw new Error(`${name}() needs an angle`);
    };
    const ratio = (q: Quantity) => {
      if (!dimless(q)) throw new Error(`${name}() needs a unitless value`);
      return q.v;
    };
    switch (name) {
      case 'sqrt': { const q = one(); return { v: Math.sqrt(q.v), L: q.L / 2, A: q.A / 2 }; }
      case 'abs': { const q = one(); return { ...q, v: Math.abs(q.v) }; }
      case 'sin': return { v: Math.sin(toRad(one())), L: 0, A: 0 };
      case 'cos': return { v: Math.cos(toRad(one())), L: 0, A: 0 };
      case 'tan': return { v: Math.tan(toRad(one())), L: 0, A: 0 };
      case 'asin': return { v: Math.asin(ratio(one())), L: 0, A: 1 };
      case 'acos': return { v: Math.acos(ratio(one())), L: 0, A: 1 };
      case 'atan': return { v: Math.atan(ratio(one())), L: 0, A: 1 };
      case 'atan2': {
        if (args.length !== 2) throw new Error('atan2() takes two arguments');
        const [a, b] = this.coerce(args[0], args[1]);
        return { v: Math.atan2(a.v, b.v), L: 0, A: 1 };
      }
      case 'round': case 'floor': case 'ceil': return { v: Math[name](ratio(one())), L: 0, A: 0 };
      case 'min': case 'max': {
        if (args.length === 0) throw new Error(`${name}() needs arguments`);
        return args.reduce((acc, q) => {
          const [a, b] = this.coerce(acc, q);
          return { v: Math[name](a.v, b.v), L: a.L, A: a.A };
        });
      }
      default: throw new Error(`Unknown function "${name}"`);
    }
  }
}

/** Accept "25,4" as a decimal comma when the expression has no function calls. */
function normalizeDecimalComma(src: string): string {
  if (src.includes('(')) return src;
  return src.replace(/(\d),(\d)/g, '$1.$2');
}

/** Names used in `src` (parameters among them), or none when it doesn't parse. */
export function identifiers(src: string): string[] {
  try {
    return [...new Set(tokenize(src).filter((t) => t.t === 'id').map((t) => t.v as string))];
  } catch {
    return [];
  }
}

/**
 * Evaluate `src`. Returns millimetres for 'length', degrees for 'angle', a plain number for 'scalar'.
 * `scope` holds the parameters it may use by name.
 */
export function evaluate(src: string, kind: ExprKind, defaultUnit: LengthUnit = 'mm', scope?: Scope): EvalResult {
  const text = normalizeDecimalComma(src.trim());
  if (!text) return { ok: false, error: 'Enter a value' };
  const defaultQ: Quantity =
    kind === 'length' ? { v: LENGTH_UNITS[defaultUnit].toMM, L: 1, A: 0 }
    : kind === 'angle' ? { v: Math.PI / 180, L: 0, A: 1 }
    : { v: 1, L: 0, A: 0 };
  const strict = run(text, kind, defaultQ, false, scope);
  if (strict.ok) return strict;
  const loose = run(text, kind, defaultQ, true, scope);
  return loose.ok ? loose : strict;
}

function run(text: string, kind: ExprKind, defaultQ: Quantity, loose: boolean, scope?: Scope): EvalResult {
  try {
    const q = new Parser(tokenize(text), defaultQ, loose, scope).parse();
    let value: number;
    if (kind === 'length') {
      if (dimless(q)) value = q.v * defaultQ.v;
      else if (q.L === 1 && q.A === 0) value = q.v;
      else throw new Error('Expected a length');
    } else if (kind === 'angle') {
      if (dimless(q)) value = q.v;
      else if (q.A === 1 && q.L === 0) value = Number(((q.v * 180) / Math.PI).toPrecision(15)); // 45 deg is 45, not 45.00000000000001
      else throw new Error('Expected an angle');
    } else {
      if (!dimless(q)) throw new Error('Expected a unitless number');
      value = q.v;
    }
    if (!Number.isFinite(value)) throw new Error('Result is not a finite number');
    return { ok: true, value };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}
