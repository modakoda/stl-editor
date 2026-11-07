import './styles.css';
import { bindShortcuts, buildActions } from './actions';
import { App } from './app';
import { importFiles, type IncomingFile } from './commands/io';
import { commitPlacement } from './commands/transform';
import { h, icon, toast } from './ui/dom';
import { Browser } from './ui/browser';
import { Inspector } from './ui/inspector';
import { TimelineBar } from './ui/timeline';
import { buildToolbar } from './ui/toolbar';

const app = new App(document.getElementById('app')!);
const actions = buildActions(app);
buildToolbar(app, app.root.querySelector('.topbar')!, actions);
new Browser(app, app.root.querySelector('.left')!);
new Inspector(app, app.root.querySelector('.right')!);
new TimelineBar(app, app.root.querySelector('.timeline')!);
bindShortcuts(app, actions);

// Small screens: side panels are drawers that close from their header or by touching the viewport
for (const head of app.root.querySelectorAll<HTMLElement>('.panel > .panel-head')) {
  head.append(h('button', { class: 'icon-btn drawer-close', 'aria-label': 'Close panel',
    onclick: () => app.root.classList.remove('show-left', 'show-right') }, icon('close', 16)));
}
app.viewportHost.addEventListener('pointerdown', () => app.root.classList.remove('show-left', 'show-right'));

// Gizmo drags become undoable steps when released
app.vp.addEventListener('gizmo-end', (e) => {
  const id = app.vp.gizmo.object?.userData.bodyId;
  if (!id) return; // element and hole drags handle themselves
  const mode = (e as CustomEvent<string>).detail;
  commitPlacement(app, [id], mode === 'translate' ? 'Move' : mode === 'rotate' ? 'Rotate' : 'Scale');
});

// Pick up the project from the last visit; files opened meanwhile wait for it
const restored = app.store.restore().then((ok) => {
  if (!ok) return;
  app.vp.rebuildGrid();
  app.vp.fit(app.doc.boxOf(app.doc.bodies.filter((b) => b.visible)));
  toast('Restored your project from the last visit — File ▸ Close starts a new one', 'info', 4500);
});
const openFiles = async (files: IncomingFile[]) => {
  await restored;
  await importFiles(app, files);
};

// Drag & drop STL files anywhere
const stlFiles = (list: FileList | null | undefined) => [...(list ?? [])].filter((f) => /\.stl$/i.test(f.name) || f.type.includes('stl'));
window.addEventListener('dragover', (e) => {
  e.preventDefault();
  app.root.classList.add('dropping');
});
window.addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) app.root.classList.remove('dropping');
});
window.addEventListener('drop', async (e) => {
  e.preventDefault();
  app.root.classList.remove('dropping');
  const files = stlFiles(e.dataTransfer?.files);
  if (!files.length) return toast('Drop .stl files to import them', 'info');
  await openFiles(await Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() }))));
});

// Desktop (Electron): files opened from Finder/Explorer and native menu commands
window.desktop?.onOpenFile((f) => void openFiles([f]));
window.desktop?.onMenu((id) => actions.get(id)?.run());

// Installed PWA: files opened through the OS "Open with"
window.launchQueue?.setConsumer(async (params) => {
  const files = await Promise.all(params.files.map((h) => h.getFile()));
  if (files.length) await openFiles(await Promise.all(files.map(async (f) => ({ name: f.name, data: await f.arrayBuffer() }))));
});

// Offline support for the web build (not in Electron or dev)
if (import.meta.env.PROD && 'serviceWorker' in navigator && location.protocol.startsWith('http') && !window.desktop) {
  window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
}

window.addEventListener('beforeunload', (e) => {
  if (app.store.failed && app.doc.undoLabel) e.preventDefault(); // edits that couldn't be kept in storage
});

app.vp.fit();
// Expose for debugging and automated smoke tests
Object.assign(window, { stlEditor: app, stlActions: actions });
void restored.then(() => Object.assign(window, { __stlEditorReady: true }));
