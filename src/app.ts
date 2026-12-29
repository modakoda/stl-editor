import type { ManifoldToplevel } from 'manifold-3d';
import { ElementEditor } from './commands/elements';
import { Doc, type Body } from './core/doc';
import { evaluateParameters, type Parameter, type ParamValues } from './core/params';
import { loadSettings, saveSettings, type Settings } from './core/settings';
import { ProjectStore } from './core/storage';
import { formatAngle, formatArea, formatLength, formatVolume, LENGTH_UNITS, toMM } from './core/units';
import { isMac } from './platform';
import { cancelActiveCommand, openCommand, type CommandSpec } from './ui/command';
import { h, toast } from './ui/dom';
import type { UnitContext } from './ui/fields';
import { ViewCube } from './viewer/viewcube';
import { Viewport, type ViewTool } from './viewer/viewport';

let wasmPromise: Promise<ManifoldToplevel> | null = null;

/** Lazily load the Manifold WASM module (only needed for solid operations). */
export function loadManifold(): Promise<ManifoldToplevel> {
  wasmPromise ??= (async () => {
    const [{ default: Module }, { default: wasmUrl }] = await Promise.all([
      import('manifold-3d'),
      import('manifold-3d/manifold.wasm?url'),
    ]);
    const wasm = await Module({ locateFile: () => wasmUrl });
    wasm.setup();
    return wasm;
  })();
  return wasmPromise;
}

export class App {
  readonly settings: Settings = loadSettings();
  readonly doc = new Doc();
  /** Keeps the project in browser storage until it's closed. */
  readonly store = new ProjectStore(this.doc, (message) => toast(message, 'error', 8000));
  readonly root: HTMLElement;
  readonly viewportHost: HTMLElement;
  readonly cmdHost: HTMLElement;
  readonly overlayHost: HTMLElement;
  readonly vp: Viewport;
  /** Face / edge / vertex selection and editing. */
  readonly elements: ElementEditor;
  /** Index of the timeline step whose dialog is open for editing. */
  editingStep: number | null = null;
  private evaluated: { list: readonly Parameter[]; values: ParamValues } | null = null;
  private statusText: HTMLElement;
  private statusRight: HTMLElement;
  defaultHint = 'Click to select · Shift/Ctrl+click to multi-select · Drag to orbit · Right/middle-drag to pan · Scroll to zoom';

  readonly ctx: UnitContext = {
    units: () => this.settings.units,
    decimals: () => this.settings.decimals,
    angleDecimals: () => this.settings.angleDecimals,
    scope: () => this.parameterValues.scope,
  };

  /** The user parameters' current values (and why any don't evaluate). */
  get parameterValues(): ParamValues {
    const list = this.doc.parameters;
    if (this.evaluated?.list !== list) this.evaluated = { list, values: evaluateParameters(list) };
    return this.evaluated.values;
  }

  constructor(mount: HTMLElement) {
    this.viewportHost = h('div', { class: 'viewport' });
    this.cmdHost = h('div', { class: 'cmd-host' });
    this.overlayHost = h('div', { class: 'overlay-host' });
    this.statusText = h('span', { class: 'status-text' });
    this.statusRight = h('span', { class: 'status-right' });
    this.root = h(
      'div',
      { class: 'app' },
      h('header', { class: 'topbar' }),
      h('aside', { class: 'left panel' }),
      h('main', { class: 'center' }, this.viewportHost, this.cmdHost, this.overlayHost),
      h('aside', { class: 'right panel' }),
      h('div', { class: 'timeline', role: 'region', 'aria-label': 'Timeline' }),
      h('footer', { class: 'statusbar' }, this.statusText, this.statusRight,
        h('a', { class: 'credit', href: 'https://modakoda.com/', target: '_blank', rel: 'noopener' }, 'by Modakoda')),
    );
    mount.append(this.root);
    this.vp = new Viewport(this.viewportHost, this.doc);
    new ViewCube(this.viewportHost, this.vp);
    this.elements = new ElementEditor(this);
    this.applySettings();
    this.setStatus();
    this.doc.addEventListener('change', () => this.updateStatusRight());
    this.doc.addEventListener('selection', () => this.updateStatusRight());
    this.updateStatusRight();
  }

  // ---- formatting ------------------------------------------------------------
  len = (mm: number) => formatLength(mm, this.settings.units, this.settings.decimals);
  area = (mm2: number) => formatArea(mm2, this.settings.units, this.settings.decimals);
  vol = (mm3: number) => formatVolume(mm3, this.settings.units, this.settings.decimals);
  ang = (deg: number) => formatAngle(deg, this.settings.angleDecimals);
  get unitSymbol() {
    return LENGTH_UNITS[this.settings.units].symbol;
  }

  // ---- settings ----------------------------------------------------------------
  applySettings() {
    const s = this.settings;
    saveSettings(s);
    this.vp.formatLength = this.len;
    this.vp.gridSpacingMM = toMM(s.gridSpacing, s.units);
    this.vp.showEdges = s.showEdges;
    this.vp.wireframe = s.wireframe;
    this.vp.showDimensions = s.showDimensions;
    this.vp.setOrthographic(s.orthographic);
    this.vp.gizmo.setTranslationSnap(s.moveSnap > 0 ? toMM(s.moveSnap, s.units) : null);
    this.vp.gizmo.setRotationSnap(s.rotateSnap > 0 ? (s.rotateSnap * Math.PI) / 180 : null);
    this.vp.gizmo.setScaleSnap(null);
    this.vp.rebuildGrid();
    this.vp.sync();
    this.dispatch('settings');
  }

  dispatch(name: string) {
    this.root.dispatchEvent(new Event(name));
  }
  on(name: string, fn: () => void) {
    this.root.addEventListener(name, fn);
  }

  // ---- status ------------------------------------------------------------------
  setStatus(text?: string) {
    this.statusText.textContent = text ?? this.defaultHint;
  }

  private updateStatusRight() {
    const tris = this.doc.bodies.reduce((n, b) => n + b.geometry.getAttribute('position').count / 3, 0);
    const sel = this.doc.selection.length;
    this.statusRight.textContent =
      `${this.doc.bodies.length} bod${this.doc.bodies.length === 1 ? 'y' : 'ies'} · ${tris.toLocaleString()} triangles` +
      (sel ? ` · ${sel} selected` : '') + ` · Units: ${LENGTH_UNITS[this.settings.units].label}`;
  }

  // ---- commands & tools ------------------------------------------------------
  command(spec: CommandSpec) {
    this.setTool(null);
    if (this.vp.gizmoMode) {
      this.vp.setGizmoMode(null); // live previews and the gizmo would fight over the same bodies
      this.dispatch('tool');
    }
    // a step open for editing shows the expressions its values came from
    const exprs = spec.exprs ?? (this.editingStep != null ? this.doc.steps[this.editingStep]?.op?.exprs : undefined);
    const handle = openCommand(this.cmdHost, this.ctx, { ...spec, exprs });
    this.dispatch('command');
    return handle;
  }

  private toolCleanup: (() => void) | null = null;
  /** Activate a viewport tool; `cleanup` runs when it's replaced or cancelled. */
  setTool(tool: ViewTool | null, hint?: string, cleanup?: () => void) {
    this.toolCleanup?.();
    this.toolCleanup = cleanup ?? null;
    this.vp.tool = tool;
    this.vp.renderer.domElement.style.cursor = tool?.cursor ?? 'default';
    this.setStatus(tool ? hint : undefined);
    this.vp.sync();
    this.dispatch('tool');
  }

  cancelAll() {
    cancelActiveCommand();
    this.setTool(null);
  }

  /** Selected bodies, or a toast explaining what's needed. */
  need(min = 1, what = 'body'): Body[] | null {
    const sel = this.doc.selected;
    if (sel.length < min) {
      toast(min === 1 ? `Select a ${what} first` : `Select at least ${min} bodies`, 'info');
      return null;
    }
    return sel;
  }

  get modKey() {
    return isMac() ? '⌘' : 'Ctrl+';
  }
}
