/** Length units. Everything is stored internally in millimetres. */
export type LengthUnit = 'um' | 'mm' | 'cm' | 'm' | 'in' | 'ft';

export interface UnitInfo {
  id: LengthUnit;
  label: string;
  symbol: string;
  toMM: number;
  imperial: boolean;
}

export const LENGTH_UNITS: Record<LengthUnit, UnitInfo> = {
  um: { id: 'um', label: 'Micrometers', symbol: 'µm', toMM: 0.001, imperial: false },
  mm: { id: 'mm', label: 'Millimeters', symbol: 'mm', toMM: 1, imperial: false },
  cm: { id: 'cm', label: 'Centimeters', symbol: 'cm', toMM: 10, imperial: false },
  m: { id: 'm', label: 'Meters', symbol: 'm', toMM: 1000, imperial: false },
  in: { id: 'in', label: 'Inches', symbol: 'in', toMM: 25.4, imperial: true },
  ft: { id: 'ft', label: 'Feet', symbol: 'ft', toMM: 304.8, imperial: true },
};

export const UNIT_ORDER: LengthUnit[] = ['mm', 'cm', 'm', 'um', 'in', 'ft'];

export function isLengthUnit(s: string): s is LengthUnit {
  return Object.hasOwn(LENGTH_UNITS, s);
}

export const toMM = (value: number, unit: LengthUnit) => value * LENGTH_UNITS[unit].toMM;
export const fromMM = (mm: number, unit: LengthUnit) => mm / LENGTH_UNITS[unit].toMM;

/** Round to `decimals`, avoiding "-0" and float noise like 9.999999999. */
export function roundTo(value: number, decimals: number): number {
  const f = Math.pow(10, decimals);
  const r = Math.round(value * f) / f;
  return Object.is(r, -0) || Math.abs(r) < 0.5 / f ? 0 : r;
}

export function formatNumber(value: number, decimals: number, trim = false): string {
  if (!Number.isFinite(value)) return '—';
  const s = roundTo(value, decimals).toFixed(decimals);
  if (!trim || !s.includes('.')) return s;
  return s.replace(/\.?0+$/, '');
}

export function formatLength(mm: number, unit: LengthUnit, decimals: number, opts: { trim?: boolean; symbol?: boolean } = {}): string {
  const n = formatNumber(fromMM(mm, unit), decimals, opts.trim);
  return opts.symbol === false ? n : `${n} ${LENGTH_UNITS[unit].symbol}`;
}

export function formatArea(mm2: number, unit: LengthUnit, decimals: number): string {
  const f = LENGTH_UNITS[unit].toMM;
  return `${formatNumber(mm2 / (f * f), decimals)} ${LENGTH_UNITS[unit].symbol}²`;
}

export function formatVolume(mm3: number, unit: LengthUnit, decimals: number): string {
  const f = LENGTH_UNITS[unit].toMM;
  return `${formatNumber(mm3 / (f * f * f), decimals)} ${LENGTH_UNITS[unit].symbol}³`;
}

export function formatAngle(deg: number, decimals: number, trim = false): string {
  return `${formatNumber(deg, decimals, trim)} deg`;
}

export function formatScalar(v: number, decimals: number, trim = true): string {
  return formatNumber(v, decimals, trim);
}
