import { describe, expect, it } from 'vitest';
import { evaluate, isReserved } from '../src/core/expr';
import {
  evaluateLinked, evaluateParameters, mergeParameters, nameError, parametersFromCsv, parametersToCsv, renameIn, type Parameter,
} from '../src/core/params';

const params = (...list: [string, Parameter['unit'], string][]): Parameter[] => list.map(([name, unit, expr]) => ({ name, unit, expr }));

describe('parameters', () => {
  it('evaluates in any order, each in its own unit', () => {
    const { scope, errors } = evaluateParameters(params(['hole', 'mm', 'width / 4'], ['width', 'in', '2'], ['n', '', '3'], ['tilt', 'deg', '30']));
    expect(errors.size).toBe(0);
    expect(scope.get('width')!.v).toBeCloseTo(50.8, 12);
    expect(scope.get('hole')!.v).toBeCloseTo(12.7, 12);
    expect(scope.get('n')).toEqual({ v: 3, L: 0, A: 0 });
    expect(scope.get('tilt')!.v).toBeCloseTo(Math.PI / 6, 12);
  });

  it('reports circular references and errors in what a parameter uses', () => {
    const { scope, errors } = evaluateParameters(params(['a', 'mm', 'b + 1'], ['b', 'mm', 'a * 2'], ['c', 'mm', 'a'], ['d', 'mm', '5 deg']));
    expect(errors.get('a')).toMatch(/Circular reference/);
    expect(errors.get('b')).toMatch(/Circular reference/);
    expect(errors.get('c')).toMatch(/Uses a/);
    expect(errors.get('d')).toMatch(/Expected a length/);
    expect(scope.size).toBe(0);
  });

  it('can be used by name in field expressions', () => {
    const { scope } = evaluateParameters(params(['width', 'mm', '40'], ['n', '', '4'], ['tilt', 'deg', '15']));
    const len = (s: string, unit: 'mm' | 'in' = 'mm') => { const r = evaluate(s, 'length', unit, scope); return r.ok ? r.value : r.error; };
    expect(len('width / 2')).toBe(20);
    expect(len('width + 1 in')).toBeCloseTo(65.4, 12);
    expect(len('width + 1', 'in')).toBeCloseTo(65.4, 12); // bare numbers still take the field's unit
    expect(len('n * 5')).toBe(20);
    expect(len('Width')).toMatch(/did you mean "width"/);
    expect(evaluate('tilt * 2', 'angle', 'mm', scope)).toEqual({ ok: true, value: 30 });
  });

  it('checks names', () => {
    const list = params(['width', 'mm', '1']);
    expect(nameError('depth', list)).toBeNull();
    expect(nameError('Width', list)).toMatch(/already/);
    expect(nameError('width', list, list[0])).toBeNull();
    expect(nameError('2x', list)).toMatch(/letters/);
    expect(nameError('mm', list)).toMatch(/unit/);
    expect(nameError('PI', list)).toMatch(/constant/);
    expect(isReserved('sqrt')).toBe(true);
  });

  it('renames whole names only', () => {
    expect(renameIn('w + w2 * w - max(w, 1in)', 'w', 'width')).toBe('width + w2 * width - max(width, 1in)');
  });

  it('evaluates linked field expressions with their own unit and limits', () => {
    const { scope } = evaluateParameters(params(['width', 'mm', '40'], ['n', '', '2.6']));
    expect(evaluateLinked({ expr: 'width + 1', kind: 'length', unit: 'cm' }, scope)).toEqual({ ok: true, value: 50 });
    expect(evaluateLinked({ expr: 'n', kind: 'integer', unit: 'mm' }, scope)).toEqual({ ok: true, value: 3 });
    expect(evaluateLinked({ expr: '-width', kind: 'length', unit: 'mm', min: 0 }, scope)).toMatchObject({ ok: false });
    expect(evaluateLinked({ expr: 'gone', kind: 'length', unit: 'mm' }, scope)).toMatchObject({ ok: false, error: expect.stringMatching(/gone/) });
  });
});

describe('parameters CSV', () => {
  it('round-trips names, units and expressions, with values for reading', () => {
    const list = params(['width', 'in', '2'], ['hole', 'mm', 'max(width / 4, 3)'], ['tilt', 'deg', '30'], ['n', '', '3'], ['skin', 'um', '"5"']);
    const csv = parametersToCsv(list, 6);
    expect(csv.startsWith('\uFEFFName,Unit,Expression,Value\r\nwidth,in,2,2\r\nhole,mm,"max(width / 4, 3)",12.7\r\n')).toBe(true);
    expect(csv).toContain('tilt,deg,30,30\r\nn,,3,3\r\nskin,um,"""5""",\r\n');
    expect(parametersFromCsv(csv)).toEqual({ list, skipped: [] });
  });

  it('reads semicolon tables, symbols and missing units, and skips bad rows', () => {
    const { list, skipped } = parametersFromCsv('name;expression;unit\nA;10;cm\nb;5;µm\nc;45;°\nd;2;\n2x;1;mm\ne;;mm\nf;1;furlong\na;3;mm\n\n');
    expect(list).toEqual(params(['A', 'cm', '10'], ['b', 'um', '5'], ['c', 'deg', '45'], ['d', '', '2']));
    expect(skipped).toEqual([
      '2x: Use letters, digits and _, not starting with a digit', 'e: no expression', 'f: unknown unit “furlong”',
      'a: There is already a parameter “A”',
    ]);
    expect(parametersFromCsv('Name,Expression\nw,4').list).toEqual(params(['w', 'mm', '4']));
    expect(() => parametersFromCsv('a,b\n1,2')).toThrow(/Name and Expression/);
  });

  it('merges: same name (any case) takes the new unit and expression, others are added', () => {
    const list = params(['width', 'mm', '40'], ['depth', 'mm', 'width / 2']);
    const next = mergeParameters(list, params(['WIDTH', 'in', '2'], ['depth', 'mm', 'width / 2'], ['wall', 'mm', '2']));
    expect(next).toEqual(params(['width', 'in', '2'], ['depth', 'mm', 'width / 2'], ['wall', 'mm', '2']));
    expect(next[1]).toBe(list[1]); // unchanged ones stay the same object
  });
});
