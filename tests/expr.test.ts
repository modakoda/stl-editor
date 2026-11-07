import { describe, expect, it } from 'vitest';
import { evaluate } from '../src/core/expr';

const len = (s: string, unit: Parameters<typeof evaluate>[2] = 'mm') => {
  const r = evaluate(s, 'length', unit);
  if (!r.ok) throw new Error(r.error);
  return r.value;
};

describe('expression evaluator', () => {
  it('uses the default unit for bare numbers', () => {
    expect(len('25.4')).toBe(25.4);
    expect(len('1', 'in')).toBeCloseTo(25.4, 12);
    expect(len('2', 'cm')).toBe(20);
  });

  it('converts explicit units', () => {
    expect(len('1 in')).toBeCloseTo(25.4, 12);
    expect(len('1in + 3mm')).toBeCloseTo(28.4, 12);
    expect(len('1 ft - 1 in')).toBeCloseTo(279.4, 12);
    expect(len('2"')).toBeCloseTo(50.8, 12);
    expect(len('500 µm')).toBeCloseTo(0.5, 12);
    expect(len('0.1 m')).toBeCloseTo(100, 12);
  });

  it('mixes bare numbers with dimensioned terms using the default unit', () => {
    expect(len('10 mm + 2', 'cm')).toBeCloseTo(30, 12);
  });

  it('supports arithmetic, functions and constants', () => {
    expect(len('(10 + 5) / 2')).toBe(7.5);
    expect(len('2^3 mm')).toBe(8);
    expect(len('sqrt(2) * 10 mm')).toBeCloseTo(14.142135623730951, 12);
    expect(len('sqrt(200 mm * 2 mm)')).toBeCloseTo(20, 12);
    expect(len('max(1 in, 20 mm)')).toBeCloseTo(25.4, 12);
    expect(len('-3')).toBe(-3);
  });

  it('binds a trailing unit to the whole quotient when that is the only sensible reading', () => {
    expect(len('(10+5)/2 cm')).toBeCloseTo(75, 12);
    expect(len('1/2 in')).toBeCloseTo(12.7, 12);
    expect(len('2 in * 3')).toBeCloseTo(152.4, 12);
    const r = evaluate('pi/4 rad', 'angle');
    expect(r.ok && r.value).toBeCloseTo(45, 12);
  });

  it('accepts a decimal comma', () => {
    expect(len('25,4')).toBe(25.4);
  });

  it('evaluates angles in degrees', () => {
    const a = (s: string) => {
      const r = evaluate(s, 'angle');
      if (!r.ok) throw new Error(r.error);
      return r.value;
    };
    expect(a('45')).toBe(45);
    expect(a('(pi/2) rad')).toBeCloseTo(90, 12);
    expect(a('90 deg + 0.5 rad')).toBeCloseTo(90 + 28.64788975654116, 10);
    expect(a('atan(1)')).toBeCloseTo(45, 12);
  });

  it('evaluates scalars and percentages', () => {
    const r = evaluate('150%', 'scalar');
    expect(r.ok && r.value).toBe(1.5);
  });

  it('rejects dimension errors and garbage', () => {
    expect(evaluate('10 mm * 2 mm', 'length').ok).toBe(false);
    expect(evaluate('10 mm + 5 deg', 'length').ok).toBe(false);
    expect(evaluate('5 mm', 'angle').ok).toBe(false);
    expect(evaluate('5 mm', 'scalar').ok).toBe(false);
    expect(evaluate('', 'length').ok).toBe(false);
    expect(evaluate('1 +', 'length').ok).toBe(false);
    expect(evaluate('foo', 'length').ok).toBe(false);
    expect(evaluate('1/0', 'length').ok).toBe(false);
  });
});
