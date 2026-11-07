type Child = Node | string | null | undefined | false;
type Attrs = Record<string, unknown> & { class?: string; style?: string };

/** Tiny hyperscript helper: h('button', { class: 'x', onclick }, 'Label'). */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs = {},
  ...children: (Child | Child[])[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (k === 'html') el.innerHTML = String(v);
    else if (k in el && typeof v !== 'string') (el as unknown as Record<string, unknown>)[k] = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

const ICONS: Record<string, string> = {
  open: '<path d="M3 7h6l2 2h10v10H3z"/><path d="M3 7V5h6l2 2"/>',
  export: '<path d="M12 3v12"/><path d="m7 8 5-5 5 5"/><path d="M4 15v5h16v-5"/>',
  new: '<path d="M6 3h9l4 4v14H6z"/><path d="M14 3v5h5"/>',
  box: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5"/><path d="M12 12v9"/>',
  cylinder: '<ellipse cx="12" cy="6" rx="7" ry="3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/>',
  sphere: '<circle cx="12" cy="12" r="8.5"/><ellipse cx="12" cy="12" rx="8.5" ry="3.2"/>',
  cone: '<path d="M12 3 5 18"/><path d="m12 3 7 15"/><ellipse cx="12" cy="18" rx="7" ry="2.6"/>',
  tube: '<ellipse cx="12" cy="6" rx="7" ry="3"/><ellipse cx="12" cy="6" rx="3" ry="1.3"/><path d="M5 6v12c0 1.7 3.1 3 7 3s7-1.3 7-3V6"/>',
  torus: '<ellipse cx="12" cy="12" rx="9" ry="5"/><ellipse cx="12" cy="11.5" rx="3.5" ry="1.6"/>',
  move: '<path d="M12 2v20M2 12h20"/><path d="m9 5 3-3 3 3M9 19l3 3 3-3M5 9l-3 3 3 3M19 9l3 3-3 3"/>',
  rotate: '<path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v5h-5"/>',
  scale: '<rect x="3" y="11" width="10" height="10"/><path d="M13 3h8v8"/><path d="m21 3-9 9"/>',
  mirror: '<path d="M12 3v18" stroke-dasharray="2 2"/><path d="M9 6 3 18h6z"/><path d="m15 6 6 12h-6z"/>',
  align: '<path d="M3 21h18"/><rect x="5" y="9" width="5" height="12"/><rect x="14" y="4" width="5" height="17"/>',
  split: '<path d="M2 12h20" stroke-dasharray="3 2"/><path d="M6 4h12v5H6zM6 15h12v5H6z"/>',
  combine: '<circle cx="9" cy="12" r="6"/><circle cx="15" cy="12" r="6"/>',
  hole: '<rect x="3" y="5" width="18" height="14" rx="1"/><ellipse cx="12" cy="12" rx="3.5" ry="3.5"/>',
  layflat: '<path d="M3 20h18"/><path d="m6 17 6-10 6 10z"/><path d="M12 3v2"/>',
  measure: '<path d="m3 17 14-14 4 4L7 21z"/><path d="m7 13 2 2M10 10l2 2M13 7l2 2"/>',
  repair: '<path d="M14.7 6.3a4 4 0 0 0 5 5L21 13l-8 8-3-3 6.5-6.5a4 4 0 0 1-5-5L13 5z"/><path d="m3 21 6-6"/>',
  flip: '<path d="M4 7h13l-3-3M20 17H7l3 3"/>',
  shells: '<rect x="3" y="3" width="8" height="8"/><rect x="13" y="13" width="8" height="8"/><path d="M11 7h4v4"/>',
  bake: '<path d="M12 2 3 7l9 5 9-5z"/><path d="m3 12 9 5 9-5"/><path d="m3 17 9 5 9-5"/>',
  duplicate: '<rect x="8" y="8" width="13" height="13" rx="1"/><path d="M16 8V3H3v13h5"/>',
  delete: '<path d="M4 7h16M9 7V4h6v3M6 7l1 14h10l1-14"/>',
  fit: '<path d="M3 9V3h6M21 9V3h-6M3 15v6h6M21 15v6h-6"/><rect x="8" y="8" width="8" height="8"/>',
  ortho: '<path d="M4 6h16v12H4z"/><path d="M4 6l4 3h8l4-3M8 9v9M16 9v9"/>',
  wireframe: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 16 9M20 7.5l-16 9M12 3v18"/>',
  edges: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9"/>',
  dims: '<path d="M3 8v8M21 8v8M3 12h18"/><path d="m6 9-3 3 3 3M18 9l3 3-3 3"/>',
  undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h11a5 5 0 0 1 0 10h-3"/>',
  redo: '<path d="m15 14 5-5-5-5"/><path d="M20 9H9a5 5 0 0 0 0 10h3"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeoff: '<path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3 3.8M6.5 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.6 9.6 0 0 0 4.4-1"/>',
  lock: '<rect x="5" y="11" width="14" height="10" rx="1"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
  unlock: '<rect x="5" y="11" width="14" height="10" rx="1"/><path d="M8 11V7a4 4 0 0 1 7.5-2"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="1"/><path d="M15 4v16"/>',
  body: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z"/>',
  floor: '<path d="M3 20h18"/><path d="M12 4v11"/><path d="m8 11 4 4 4-4"/>',
  center: '<circle cx="12" cy="12" r="2"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/>',
  check: '<path d="m5 12 5 5 9-10"/>',
  fx: '<path d="M11.5 4.6c-2.3-.8-3.9.2-4.3 2.5L5.6 16.9c-.4 2.3-1.8 3.2-3.6 2.6"/><path d="M4.4 10h6.4"/><path d="m13.5 10 6.5 9M20 10l-6.5 9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  history: '<path d="M3.5 12a8.5 8.5 0 1 0 2.5-6"/><path d="M3 4v4h4"/><path d="M12 7.5V12l3 2"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  warning: '<path d="M12 3 2 20h20z"/><path d="M12 10v4"/><path d="M12 17v.5"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13 7 4 4"/>',
  cursor: '<path d="M6 3.5 18 10l-5.2 1.6L10.4 17z"/><path d="m13 12 5 6"/>',
  face: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" opacity=".55"/><path d="M12 12v9" opacity=".55"/><path d="m4 7.5 8 4.5 8-4.5L12 3z" fill="currentColor" fill-opacity=".35"/>',
  edge: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" opacity=".45"/><path d="m4 7.5 8 4.5 8-4.5" opacity=".45"/><path d="M12 12v9" stroke-width="3"/>',
  vertex: '<path d="m12 3 8 4.5v9L12 21l-8-4.5v-9z" opacity=".45"/><path d="m4 7.5 8 4.5 8-4.5M12 12v9" opacity=".45"/><circle cx="12" cy="12" r="2.8" fill="currentColor"/>',
};

export function icon(name: string, size = 20): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.innerHTML = ICONS[name] ?? ICONS.body;
  return svg;
}

let toastTimer: number | undefined;
export function toast(message: string, kind: 'info' | 'error' | 'success' = 'info', ms = 3500) {
  let el = document.querySelector<HTMLDivElement>('.toast');
  if (!el) {
    el = h('div', { class: 'toast', role: 'status', 'aria-live': 'polite' });
    document.body.append(el);
  }
  el.textContent = message;
  el.dataset.kind = kind;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el!.classList.remove('show'), ms);
}

let busyDepth = 0;

/** Show a busy overlay while running a heavy synchronous task. */
export async function busy<T>(message: string, fn: () => T | Promise<T>): Promise<T> {
  if (busyDepth) return fn(); // already showing one
  busyDepth++;
  const el = h('div', { class: 'busy' }, h('div', { class: 'spinner' }), h('span', {}, message));
  document.body.append(el);
  // let the overlay paint; the timeout covers background tabs where rAF is paused
  await new Promise<void>((resolve) => {
    let done = false;
    const go = () => { if (!done) { done = true; setTimeout(resolve, 0); } };
    requestAnimationFrame(go);
    setTimeout(go, 80);
  });
  try {
    return await fn();
  } finally {
    busyDepth--;
    el.remove();
  }
}
