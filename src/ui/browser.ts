import type { App } from '../app';
import { renameBody, setVisible, settingsCommand } from '../commands/mesh';
import { LENGTH_UNITS } from '../core/units';
import { h, icon } from './dom';

/** Left-hand body list (Fusion's "Browser"). */
export class Browser {
  private list: HTMLElement;
  private unitsChip: HTMLButtonElement;
  private anchorIndex = -1;

  constructor(private app: App, host: HTMLElement) {
    this.list = h('ul', { class: 'body-list', role: 'listbox', 'aria-multiselectable': 'true', 'aria-label': 'Bodies' });
    this.unitsChip = h('button', { class: 'units-chip', title: 'Document settings', onclick: () => settingsCommand(app) });
    host.append(
      h('div', { class: 'panel-head' }, h('span', {}, 'Browser')),
      h('div', { class: 'doc-root' }, icon('settings', 14), h('span', {}, 'Document units'), this.unitsChip),
      h('div', { class: 'group-label' }, icon('body', 14), h('span', {}, 'Bodies')),
      this.list,
    );
    app.doc.addEventListener('change', () => this.render());
    app.doc.addEventListener('selection', () => this.render());
    app.on('settings', () => this.render());
    this.render();
  }

  private render() {
    const { doc } = this.app;
    this.unitsChip.textContent = LENGTH_UNITS[this.app.settings.units].symbol;
    const sel = new Set(doc.selection);
    if (!doc.bodies.length) {
      this.list.replaceChildren(h('li', { class: 'empty' }, 'No bodies yet'));
      return;
    }
    this.list.replaceChildren(
      ...doc.bodies.map((b, i) => {
        const eye = h('button', {
          class: `icon-btn eye ${b.visible ? '' : 'off'}`,
          title: b.visible ? 'Hide' : 'Show',
          'aria-label': b.visible ? `Hide ${b.name}` : `Show ${b.name}`,
          onclick: (e: MouseEvent) => {
            e.stopPropagation();
            setVisible(this.app, b, !b.visible);
          },
        }, icon(b.visible ? 'eye' : 'eyeoff', 16));
        const label = h('span', { class: 'body-name', title: 'Double-click to rename' }, b.name);
        const li = h('li', {
          class: `body-item ${sel.has(b.id) ? 'selected' : ''} ${b.visible ? '' : 'hidden-body'}`,
          role: 'option',
          'aria-selected': String(sel.has(b.id)),
          tabindex: 0,
          onclick: (e: MouseEvent) => this.click(e, i),
          ondblclick: () => this.rename(label, b.id),
          onkeydown: (e: KeyboardEvent) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); this.click(e as unknown as MouseEvent, i); }
            if (e.key === 'F2') this.rename(label, b.id);
          },
        }, h('span', { class: 'swatch', style: `background:${b.color}` }), label, eye);
        return li;
      }),
    );
  }

  private click(e: MouseEvent, index: number) {
    const { doc } = this.app;
    const id = doc.bodies[index].id;
    if (e.shiftKey && this.anchorIndex >= 0) {
      const [a, b] = [this.anchorIndex, index].sort((x, y) => x - y);
      doc.select(doc.bodies.slice(a, b + 1).map((x) => x.id), e.ctrlKey || e.metaKey ? 'add' : 'replace');
      return;
    }
    this.anchorIndex = index;
    doc.select([id], e.ctrlKey || e.metaKey ? 'toggle' : 'replace');
  }

  private rename(label: HTMLElement, id: string) {
    const body = this.app.doc.get(id);
    if (!body) return;
    const input = h('input', { class: 'rename', value: body.name, 'aria-label': 'Rename body' });
    label.replaceWith(input);
    input.focus();
    input.select();
    const done = (save: boolean) => {
      const n = input.value.trim();
      if (save && n && n !== body.name) {
        renameBody(this.app, body, n);
      } else this.render();
    };
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') done(true);
      if (e.key === 'Escape') done(false);
    });
    input.addEventListener('blur', () => done(true));
  }
}
