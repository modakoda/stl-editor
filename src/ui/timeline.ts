import type { App } from '../app';
import { canEdit, editStep, removeStep, stepIcon, stepUses } from '../timeline';
import { h, icon } from './dom';

/** Bottom bar listing every step: pick one to change its parameters or take it out. */
export class TimelineBar {
  private steps: HTMLElement;
  private actions: HTMLElement;
  private selected = -1;
  private count = 0;

  constructor(private app: App, host: HTMLElement) {
    this.steps = h('div', { class: 'tl-steps', role: 'listbox', 'aria-label': 'Timeline steps' });
    this.actions = h('div', { class: 'tl-actions' });
    host.append(h('div', { class: 'tl-head' }, icon('history', 16), h('span', {}, 'Timeline')), this.steps, this.actions);
    app.doc.addEventListener('history', () => this.render());
    app.on('timeline', () => this.render());
    this.steps.addEventListener('click', (e) => { if (e.target === this.steps) this.select(-1); });
    host.addEventListener('keydown', (e) => this.key(e));
    this.render();
  }

  private select(i: number) {
    this.selected = i;
    this.render();
    const chip = this.steps.querySelector<HTMLElement>(`[data-index="${i}"]`);
    chip?.focus({ preventScroll: true });
    chip?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  private key(e: KeyboardEvent) {
    if ((e.target as HTMLElement).closest('input, textarea, select') || this.app.editingStep != null) return;
    const i = this.selected;
    const n = this.app.doc.steps.length;
    const handled = () => { e.preventDefault(); e.stopPropagation(); }; // keep Delete etc. away from the body shortcuts
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      handled();
      this.select(Math.max(0, Math.min(n - 1, (i < 0 ? n : i) + (e.key === 'ArrowLeft' ? -1 : 1))));
    } else if (i > 0 && (e.key === 'Delete' || e.key === 'Backspace')) {
      handled();
      void this.remove(i);
    } else if (i > 0 && e.key === 'Enter') {
      handled();
      void editStep(this.app, i);
    } else if (e.key === 'Escape' && i >= 0) {
      handled();
      this.select(-1);
    }
  }

  private async remove(i: number) {
    this.selected = -1;
    await removeStep(this.app, i);
  }

  private render() {
    const { doc } = this.app;
    const steps = doc.steps;
    const editing = this.app.editingStep;
    this.app.root.classList.toggle('editing-step', editing != null);
    if (this.selected >= steps.length) this.selected = -1;
    const grew = steps.length > this.count;
    this.count = steps.length;

    const chips: HTMLElement[] = [];
    const names = new Set(doc.parameters.map((p) => p.name));
    steps.forEach((s, i) => {
      const future = i > doc.stepIndex;
      const label = i === 0 ? (s.label === 'Start' ? 'Start' : `Start · ${s.label}`) : s.label;
      const uses = stepUses(s, names);
      const tip = [
        label,
        uses.length && `Follows ${uses.length > 1 ? 'parameters' : 'parameter'} ${uses.join(', ')}`,
        s.error && `Skipped: ${s.error}`,
        future && 'Undone — redo to bring it back',
        i > 0 && (canEdit(s) ? 'Double-click to edit' : 'Can be removed, not edited'),
      ].filter(Boolean).join('\n');
      const cls = ['tl-step', i === 0 && 'base', future && 'future', s.error && 'error', i === this.selected && 'selected', i === editing && 'editing'];
      chips.push(h('button', {
        type: 'button', class: cls.filter(Boolean).join(' '), title: tip, role: 'option', 'aria-selected': String(i === this.selected),
        'data-index': i,
        onclick: () => this.select(i),
        ondblclick: () => { if (i > 0 && canEdit(s)) void editStep(this.app, i); },
      }, icon(i === 0 ? 'flag' : s.error ? 'warning' : stepIcon(s), 14), h('span', {}, label), uses.length ? h('i', { class: 'tl-fx' }, 'ƒx') : null));
      if (i === doc.stepIndex && i < steps.length - 1) chips.push(h('div', { class: 'tl-cursor', title: 'You are here — later steps are undone' }));
    });
    this.steps.replaceChildren(...chips);
    if (grew) this.steps.scrollLeft = this.steps.scrollWidth;

    const sel = this.selected > 0 ? steps[this.selected] : null;
    if (editing != null) {
      this.actions.replaceChildren(h('span', { class: 'tl-hint' }, `Editing “${steps[editing].label}” — OK recomputes the later steps`));
    } else if (sel) {
      const i = this.selected;
      const editable = canEdit(sel);
      this.actions.replaceChildren(
        h('span', { class: 'tl-name', title: sel.label }, sel.label),
        h('button', {
          class: 'small', type: 'button', disabled: !editable,
          title: editable ? 'Change this step’s values; later steps are recomputed (Enter)' : 'This step has no values to edit — it can only be removed',
          onclick: () => void editStep(this.app, i),
        }, icon('edit', 14), 'Edit'),
        h('button', {
          class: 'small danger', type: 'button', title: 'Take this step out; later steps are recomputed without it (Delete)',
          onclick: () => void this.remove(i),
        }, icon('delete', 14), 'Remove'),
      );
    } else {
      this.actions.replaceChildren(h('span', { class: 'tl-hint' }, steps.length > 1 ? 'Pick a step to edit or remove it' : 'Your steps appear here'));
    }
  }
}
