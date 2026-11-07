import { isLengthUnit, type LengthUnit } from './units';

export interface Settings {
  units: LengthUnit;
  decimals: number;
  angleDecimals: number;
  importUnits: LengthUnit;
  /** Grid spacing in display units. */
  gridSpacing: number;
  /** Gizmo move snap in display units (0 = off). */
  moveSnap: number;
  /** Gizmo rotate snap in degrees (0 = off). */
  rotateSnap: number;
  showEdges: boolean;
  showDimensions: boolean;
  wireframe: boolean;
  orthographic: boolean;
  /** Circle resolution for new primitives and holes. */
  segments: number;
}

const DEFAULTS: Settings = {
  units: 'mm',
  decimals: 3,
  angleDecimals: 2,
  importUnits: 'mm',
  gridSpacing: 10,
  moveSnap: 1,
  rotateSnap: 15,
  showEdges: true,
  showDimensions: true,
  wireframe: false,
  orthographic: false,
  segments: 96,
};

const KEY = 'stl-editor.settings.v1';

export function loadSettings(): Settings {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>;
    const s = { ...DEFAULTS, ...raw };
    if (!isLengthUnit(s.units)) s.units = DEFAULTS.units;
    if (!isLengthUnit(s.importUnits)) s.importUnits = DEFAULTS.importUnits;
    return s;
  } catch {
    return { ...DEFAULTS };
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(KEY, JSON.stringify(s));
  } catch {
    /* storage unavailable (private mode) — settings just won't persist */
  }
}

/** Sensible grid, snap and display precision when switching between metric and imperial. */
export function unitDefaults(unit: LengthUnit): Pick<Settings, 'gridSpacing' | 'moveSnap' | 'decimals'> {
  switch (unit) {
    case 'um': return { gridSpacing: 1000, moveSnap: 100, decimals: 1 };
    case 'mm': return { gridSpacing: 10, moveSnap: 1, decimals: 3 };
    case 'cm': return { gridSpacing: 1, moveSnap: 0.1, decimals: 4 };
    case 'm': return { gridSpacing: 0.01, moveSnap: 0.001, decimals: 5 };
    case 'in': return { gridSpacing: 0.5, moveSnap: 0.0625, decimals: 4 };
    case 'ft': return { gridSpacing: 0.05, moveSnap: 0.01, decimals: 5 };
  }
}
