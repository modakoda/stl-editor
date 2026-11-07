import type { App } from './app';
import { sameBody, touchedBetween, type Body, type BodySnapshot, type OpRecord, type Snapshot } from './core/doc';
import { evaluateLinked, evaluateParameters, renameIn, usedIn, type Exprs, type Parameter } from './core/params';
import { activeCommand } from './ui/command';
import { busy, toast } from './ui/dom';
import type { ViewTool } from './viewer/viewport';

/**
 * The timeline: every step records how it was made (an op type and plain-JSON parameters), so an earlier
 * step can be edited or removed and the later ones recomputed on top of it.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Params = Record<string, any>;

export interface OpDef<P extends Params = Params> {
  icon: string;
  /** Recompute the step on the current document (no commit). Throw when it can't be applied. */
  apply(app: App, p: P): void | Promise<void>;
  /** Bodies the result depends on; a step whose inputs didn't change keeps its result without recomputing. */
  reads(p: P): string[];
  /** Reopen the step's dialog with its parameters; it ends with `edit.save`, or by being cancelled. */
  edit?(app: App, edit: StepEdit<P>): void | Promise<void>;
  /** Whether these particular parameters can be edited (default: whenever `edit` exists). */
  editable?(p: P): boolean;
  /**
   * How a dialog field's value sets the parameters, by field key, for fields that don't share a name
   * with a number in them (or one level down, like a primitive's `dims`). Lets the step follow user
   * parameters typed into those fields.
   */
  fields?: Record<string, (p: P, value: number) => void>;
}

/** An earlier step open for editing: the document shows the state before it. */
export interface StepEdit<P extends Params = Params> {
  index: number;
  /** A copy of the step's parameters to start the dialog from. */
  params: P;
  /** Recompute the timeline with new parameters; resolves to an error message when they don't work. */
  save(p: P, label?: string): Promise<string | void>;
}

/** A body a step creates, recorded so that recomputing it recreates the same body. */
export interface NewBody {
  id: string;
  color: string;
}

const OPS = new Map<string, OpDef>();

export function defineOp<P extends Params>(type: string, def: OpDef<P>) {
  OPS.set(type, def as unknown as OpDef);
}

const defOf = (step: Snapshot) => (step.op ? OPS.get(step.op.type) : undefined);

/** Where a dialog field's value goes in an op's parameters, or null when it doesn't map to one. */
function setterFor(type: string, p: Params, key: string): ((p: Params, value: number) => void) | null {
  const custom = OPS.get(type)?.fields?.[key];
  if (custom) return custom;
  if (typeof p[key] === 'number') return (q, v) => { q[key] = v; };
  for (const [k, sub] of Object.entries(p)) {
    if (sub && typeof sub === 'object' && !Array.isArray(sub) && typeof sub[key] === 'number') return (q, v) => { q[k][key] = v; };
  }
  return null;
}

/** How a step was made: its parameters, and the field expressions that use user parameters. */
function record(type: string, p: Params, exprs?: Exprs): OpRecord {
  const linked = Object.entries(exprs ?? {}).filter(([k]) => setterFor(type, p, k));
  return { type, params: structuredClone(p), ...(linked.length && { exprs: Object.fromEntries(linked) }) };
}

/** The op record for a step a dialog makes, with the dialog's expressions that use parameters. */
export function opRecord(type: string, p: Params): OpRecord {
  return record(type, p, activeCommand()?.exprs());
}

/** The step's parameters with its linked expressions evaluated again, or why one doesn't evaluate. */
export function evaluateOp(op: OpRecord, parameters: readonly Parameter[]): Params | string {
  if (!op.exprs) return op.params;
  const { scope } = evaluateParameters(parameters);
  const p = structuredClone(op.params);
  for (const [key, e] of Object.entries(op.exprs)) {
    const r = evaluateLinked(e, scope);
    if (!r.ok) return r.error;
    setterFor(op.type, p, key)?.(p, r.value);
  }
  return p;
}

/** Parameters (among `names`) that a step's linked expressions use. */
export function stepUses(step: Snapshot, names: ReadonlySet<string>): string[] {
  const exprs = Object.values(step.op?.exprs ?? {});
  return [...new Set(exprs.flatMap((e) => usedIn(e.expr, names)))];
}

export function stepIcon(step: Snapshot): string {
  return defOf(step)?.icon ?? (step.label.startsWith('Import') ? 'open' : 'body');
}

export function canEdit(step: Snapshot): boolean {
  const def = defOf(step);
  return !!def?.edit && (def.editable?.(step.op!.params) ?? true);
}

/** Bodies by id, or an error naming what's missing (e.g. removed by an earlier step). */
export function bodiesOf(app: App, ids: string[]): Body[] {
  return ids.map((id) => {
    const b = app.doc.get(id);
    if (!b) throw new Error('A body this step works on no longer exists');
    return b;
  });
}

/** Body `slot` that a step creates: the same id and colour as when the step was first made. */
export function spawn(p: { created?: (NewBody | null)[] }, slot: number, make: (keep: Partial<NewBody>) => Body): Body {
  p.created ??= [];
  const body = make(p.created[slot] ?? {});
  p.created[slot] = { id: body.id, color: body.color };
  return body;
}

/**
 * Finish a command dialog: apply `p` to the current document and record it as a new step — or, when an
 * earlier step is being edited, recompute the timeline with the new parameters.
 */
export async function complete<P extends Params>(app: App, edit: StepEdit<P> | undefined, type: string, p: P, label: string): Promise<string | void> {
  if (edit) return edit.save(p, label);
  await run(app, type, p, label, activeCommand()?.exprs());
}

/** Run an op right away (no dialog) and record it; `exprs` are field expressions that use parameters. */
export async function run<P extends Params>(app: App, type: string, p: P, label: string, exprs?: Exprs) {
  const def = OPS.get(type)!;
  app.doc.revert();
  await def.apply(app, p);
  app.doc.commit(label, record(type, p, exprs));
}

/** Dialog title while editing. */
export const titled = (edit: StepEdit | undefined, title: string) => (edit ? `Edit ${title}` : title);

// ---- recomputing --------------------------------------------------------------------------------

export type Change =
  | { kind: 'edit'; index: number; params: Params; label?: string; exprs?: Exprs }
  | { kind: 'remove'; index: number }
  /** New user parameters (`rename` renames one in the steps' expressions too). */
  | { kind: 'parameters'; parameters: readonly Parameter[]; label: string; rename?: [string, string] };

/** Whether these bodies are the same in both states. */
function unchanged(a: BodySnapshot[], b: BodySnapshot[], ids: string[]) {
  const ma = new Map(a.map((x) => [x.id, x]));
  const mb = new Map(b.map((x) => [x.id, x]));
  return ids.every((id) => {
    const x = ma.get(id), y = mb.get(id);
    return x && y ? sameBody(x, y) : x === y;
  });
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** A step's linked expressions with one parameter renamed. */
function renamed(step: Snapshot, [from, to]: [string, string]): Snapshot {
  const exprs = step.op?.exprs;
  if (!exprs) return step;
  const next = Object.fromEntries(Object.entries(exprs).map(([k, e]) => [k, { ...e, expr: renameIn(e.expr, from, to) }]));
  return { ...step, op: { ...step.op!, exprs: next } };
}

/** What a step is recomputed with instead of its own record: new parameters, or why it's skipped. */
type Override = { op: OpRecord; label?: string } | { error: string };

/**
 * The timeline rebuilt from the first changed step on. Steps whose inputs are unchanged keep their
 * result; the others are recomputed, and ones that no longer work are kept but skipped (marked with an
 * error). An error message instead when an edited step itself fails. The document's bodies are left at
 * the last step; `Doc.rewrite` puts the result in place.
 */
export async function recompute(app: App, change: Change): Promise<{ steps: Snapshot[]; cursor: number; label: string; from: number } | string> {
  const doc = app.doc;
  let old = [...doc.steps];
  const overrides = new Map<number, Override>();
  let from: number;
  if (change.kind === 'parameters') {
    if (change.rename) old = old.map((s) => renamed(s, change.rename!));
    old.forEach((s, i) => {
      if (!i || !s.op?.exprs) return;
      const p = evaluateOp(s.op, change.parameters);
      if (typeof p === 'string') overrides.set(i, { error: p });
      else if (s.error || JSON.stringify(p) !== JSON.stringify(s.op.params)) overrides.set(i, { op: { ...s.op, params: p } });
    });
    from = overrides.size ? Math.min(...overrides.keys()) : old.length;
  } else {
    from = change.index;
    if (change.kind === 'edit') overrides.set(from, { op: record(old[from].op!.type, change.params, change.exprs), label: change.label });
  }
  const strict = change.kind === 'edit' ? from : -1; // a failure there is reported to its dialog
  const out = old.slice(0, from);
  const failure = await doc.quietly(async () => {
    for (let i = from; i < old.length; i++) {
      if (change.kind === 'remove' && i === from) continue;
      const before = out[out.length - 1];
      let step = old[i];
      const o = overrides.get(i);
      if (o && 'op' in o) step = { ...step, label: o.label ?? step.label, op: o.op };
      const def = defOf(step);
      doc.restore(before);
      let error: string | undefined;
      const inputs = [...(def ? def.reads(step.op!.params) : []), ...step.touched];
      if (o && 'error' in o) {
        error = o.error; // its expressions don't evaluate: skipped
      } else if (!o && (!def || unchanged(before.bodies, old[i - 1].bodies, inputs))) {
        doc.adopt(step, step.touched); // same inputs, same result
        error = step.error;
      } else {
        try {
          await def!.apply(app, structuredClone(step.op!.params));
        } catch (e) {
          if (i === strict) return message(e);
          error = message(e);
          doc.restore(before);
        }
      }
      const after = doc.capture(step.label);
      after.op = step.op && structuredClone(step.op);
      after.touched = touchedBetween(before.bodies, after.bodies);
      if (error) after.error = error;
      out.push(after);
    }
    return null;
  });
  if (failure) return failure;
  return {
    steps: out,
    cursor: change.kind === 'remove' && from <= doc.stepIndex ? doc.stepIndex - 1 : doc.stepIndex,
    label: change.kind === 'parameters' ? change.label : `${change.kind === 'remove' ? 'Remove' : 'Edit'} ${old[from].label}`,
    from,
  };
}

/** Recompute and show the new timeline; resolves to an error message when the edited step fails. */
async function rewrite(app: App, change: Change): Promise<string | void> {
  const selection = [...app.doc.selection];
  const result = await busy('Recomputing timeline…', () => recompute(app, change));
  if (typeof result === 'string') return result;
  app.doc.rewrite(result.steps, result.cursor, result.label, change.kind === 'parameters' ? change.parameters : undefined);
  app.doc.select(selection.filter((id) => app.doc.get(id))); // replaying from the start dropped it
  const failed = result.steps.slice(result.from).filter((s) => s.error).length;
  if (!failed) return;
  const n = `${failed} ${change.kind === 'parameters' ? '' : 'later '}step${failed > 1 ? 's' : ''}`;
  toast(`${n} could not be recomputed and ${failed > 1 ? 'are' : 'is'} skipped — edit or remove ${failed > 1 ? 'them' : 'it'}`, 'error', 6000);
}

/** Change the user parameters; steps that use them are recomputed. Undo reverts it as one step. */
export async function setParameters(app: App, parameters: readonly Parameter[], label: string, rename?: [string, string]) {
  await rewrite(app, { kind: 'parameters', parameters, label, rename });
}

export async function removeStep(app: App, index: number) {
  if (index <= 0 || index >= app.doc.steps.length) return;
  app.cancelAll();
  app.elements.clear();
  await rewrite(app, { kind: 'remove', index });
}

/** Viewport tool while a step is edited: orbit and zoom, but no picking or other edits. */
const EDITING: ViewTool = { cursor: 'default' };

/** Open an earlier step's dialog; the document shows the state before it until the dialog closes. */
export async function editStep(app: App, index: number) {
  const doc = app.doc;
  const step = doc.steps[index];
  const def = step && defOf(step);
  if (!def?.edit || !canEdit(step) || index <= 0) return;
  app.cancelAll();
  app.elements.clear();
  const selection = [...doc.selection];
  doc.beginEdit(index);
  let ended = false;
  let saved = false;
  const end = () => {
    if (ended) return;
    ended = true;
    app.editingStep = null;
    if (!saved) doc.endEdit();
    if (app.vp.tool === EDITING) app.setTool(null);
    doc.select(selection.filter((id) => doc.get(id)));
    app.dispatch('timeline');
  };
  app.editingStep = index;
  app.dispatch('timeline');
  const before = activeCommand();
  try {
    await def.edit(app, {
      index,
      params: structuredClone(step.op!.params),
      save: async (p, label) => {
        const exprs = activeCommand()?.exprs();
        const err = await rewrite(app, { kind: 'edit', index, params: structuredClone(p), label, exprs });
        if (err) {
          doc.revert(); // back to the state before the step, for the dialog's preview
          return err;
        }
        saved = true;
      },
    });
  } catch (e) {
    toast(message(e), 'error');
  }
  const handle = activeCommand();
  if (!handle || handle === before) return end();
  handle.onClose(end);
  if (!app.vp.tool) app.setTool(EDITING, `Editing “${step.label}” — later steps are recomputed when you press OK`);
}
