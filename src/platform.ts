/** Platform abstraction: Electron desktop bridge, File System Access API, or plain browser downloads. */

export interface DesktopBridge {
  platform: string;
  onOpenFile(cb: (file: { name: string; data: ArrayBuffer }) => void): void;
  onMenu(cb: (command: string) => void): void;
  saveFile(suggestedName: string, data: ArrayBuffer | string, companions?: Companion[]): Promise<string | null>;
}

/** A text file saved next to another one and named after it: "bracket.stl" + ".params.csv" → "bracket.params.csv". */
export interface Companion {
  suffix: string;
  data: string;
}

interface LaunchParams {
  files: { getFile(): Promise<File> }[];
}

declare global {
  interface Window {
    desktop?: DesktopBridge;
    launchQueue?: { setConsumer(cb: (p: LaunchParams) => void): void };
    showSaveFilePicker?: (opts: unknown) => Promise<{
      name: string;
      createWritable(): Promise<{ write(d: BlobPart): Promise<void>; close(): Promise<void> }>;
    }>;
  }
}

export const isDesktop = () => !!window.desktop;

const FILE_TYPES: Record<string, { description: string; mime: string }> = {
  stl: { description: 'STL model', mime: 'model/stl' },
  csv: { description: 'CSV table', mime: 'text/csv' },
};
const typeOf = (name: string) => FILE_TYPES[name.match(/\.([^.]+)$/)?.[1].toLowerCase() ?? ''] ?? FILE_TYPES.stl;

/** Save a file, then its companions next to it. Returns the saved name, or null if the user cancelled. */
export async function saveFile(name: string, data: ArrayBuffer | string, companions: Companion[] = []): Promise<string | null> {
  if (window.desktop) return window.desktop.saveFile(name, data, companions);
  const saved = await saveOne(name, data);
  // the browser can't write next to a file it saved: each companion gets its own Save dialog (or download)
  if (saved) for (const c of companions) await saveOne(saved.replace(/\.[^.]+$/, '') + c.suffix, c.data);
  return saved;
}

async function saveOne(name: string, data: ArrayBuffer | string): Promise<string | null> {
  const type = typeOf(name);
  if (window.showSaveFilePicker && window.isSecureContext && window.top === window) {
    try {
      const handle = await window.showSaveFilePicker({
        suggestedName: name,
        types: [{ description: type.description, accept: { [type.mime]: [name.slice(name.lastIndexOf('.'))] } }],
      });
      const w = await handle.createWritable();
      await w.write(data);
      await w.close();
      return handle.name;
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return null;
      // fall through to a regular download (e.g. permission policy in iframes, or no user gesture left)
    }
  }
  const blob = new Blob([data], { type: typeof data === 'string' ? type.mime : 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return name;
}

export function pickFiles(accept = '.stl,model/stl,application/sla'): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = true;
    input.onchange = () => resolve([...(input.files ?? [])]);
    input.click();
  });
}

export const isMac = () => /Mac|iPhone|iPad/.test(navigator.platform) || window.desktop?.platform === 'darwin';
