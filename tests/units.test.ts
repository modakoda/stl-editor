import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadSettings, saveSettings, unitDefaults } from '../src/core/settings';
import {
  formatArea, formatLength, formatNumber, formatVolume, fromMM, isLengthUnit, roundTo, toMM, UNIT_ORDER,
} from '../src/core/units';

describe('units', () => {
  it('converts to and from millimetres', () => {
    expect(toMM(1, 'in')).toBe(25.4);
    expect(toMM(2, 'ft')).toBeCloseTo(609.6, 9);
    expect(fromMM(1500, 'm')).toBe(1.5);
    expect(fromMM(toMM(0.0625, 'in'), 'in')).toBeCloseTo(0.0625, 12);
  });

  it('recognises unit ids', () => {
    expect(UNIT_ORDER.every(isLengthUnit)).toBe(true);
    expect(isLengthUnit('yd')).toBe(false);
    expect(isLengthUnit('toString')).toBe(false);
  });

  it('rounds without -0 or float noise', () => {
    expect(roundTo(9.9999999999, 3)).toBe(10);
    expect(Object.is(roundTo(-0.0001, 3), 0)).toBe(true);
    expect(roundTo(1.005, 2)).toBe(1);
  });

  it('formats numbers, lengths, areas and volumes', () => {
    expect(formatNumber(NaN, 3)).toBe('—');
    expect(formatNumber(1.5, 3)).toBe('1.500');
    expect(formatNumber(1.5, 3, true)).toBe('1.5');
    expect(formatNumber(2, 3, true)).toBe('2');
    expect(formatLength(25.4, 'in', 3)).toBe('1.000 in');
    expect(formatLength(12.5, 'cm', 2, { trim: true, symbol: false })).toBe('1.25');
    expect(formatArea(100, 'cm', 1)).toBe('1.0 cm²');
    expect(formatVolume(1e9, 'm', 0)).toBe('1 m³');
  });
});

describe('settings', () => {
  afterEach(() => vi.unstubAllGlobals());

  const fakeStorage = (initial: Record<string, string> = {}) => {
    const data = { ...initial };
    return {
      data,
      getItem: (k: string) => data[k] ?? null,
      setItem: (k: string, v: string) => void (data[k] = v),
    };
  };

  it('falls back to defaults without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(loadSettings()).toMatchObject({ units: 'mm', decimals: 3 });
    expect(() => saveSettings(loadSettings())).not.toThrow();
  });

  it('round-trips through storage and rejects unknown units', () => {
    const store = fakeStorage();
    vi.stubGlobal('localStorage', store);
    saveSettings({ ...loadSettings(), units: 'in', decimals: 4 });
    expect(loadSettings()).toMatchObject({ units: 'in', decimals: 4 });

    store.data['stl-editor.settings.v1'] = JSON.stringify({ units: 'yd', importUnits: 'parsec', segments: 32 });
    expect(loadSettings()).toMatchObject({ units: 'mm', importUnits: 'mm', segments: 32 });
  });

  it('has defaults for every unit', () => {
    for (const u of UNIT_ORDER) expect(unitDefaults(u).gridSpacing).toBeGreaterThan(0);
    expect(unitDefaults('in')).toEqual({ gridSpacing: 0.5, moveSnap: 0.0625, decimals: 4 });
  });
});
