import type * as THREE from 'three';
import { makeGeometry, type BodySnapshot, type Doc, type Snapshot } from './doc';
import type { Parameter } from './params';

/**
 * Keeps the open project — bodies and the whole timeline — in IndexedDB, so a reload or crash picks up
 * where you left off until the project is closed. Meshes are stored once each and shared between steps.
 */

const DB_NAME = 'stl-editor';
const PROJECT_KEY = 'current';

interface StoredBody extends Omit<BodySnapshot, 'geometry'> {
  /** Key of the mesh in the `meshes` store. */
  g: string;
}

interface StoredStep extends Omit<Snapshot, 'bodies'> {
  bodies: StoredBody[];
}

interface StoredProject {
  version: 1;
  steps: StoredStep[];
  cursor: number;
  parameters?: Parameter[];
  savedAt: number;
}

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore('projects');
      req.result.createObjectStore('meshes');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  dbPromise.catch(() => { dbPromise = null; });
  return dbPromise;
}

const result = <T>(req: IDBRequest<T>) => new Promise<T>((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const finished = (tx: IDBTransaction) => new Promise<void>((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onerror = () => reject(tx.error);
  tx.onabort = () => reject(tx.error ?? new Error('Saving was aborted'));
});

const meshKeys = new WeakMap<THREE.BufferGeometry, string>();
let keyCounter = 0;
/** Mesh keys known to be in the database. */
let storedMeshes = new Set<string>();

function keyOf(g: THREE.BufferGeometry): string {
  let k = meshKeys.get(g);
  if (!k) {
    k = `${Date.now().toString(36)}-${(keyCounter++).toString(36)}`;
    meshKeys.set(g, k);
  }
  return k;
}

async function save(doc: Doc) {
  const db = await openDb();
  const meshes = new Map<string, THREE.BufferGeometry>();
  const steps: StoredStep[] = doc.steps.map((s) => ({
    ...s,
    bodies: s.bodies.map(({ geometry, ...b }) => {
      const g = keyOf(geometry);
      meshes.set(g, geometry);
      return { ...b, g };
    }),
  }));
  const project: StoredProject = { version: 1, steps, cursor: doc.stepIndex, parameters: [...doc.parameters], savedAt: Date.now() };
  const tx = db.transaction(['projects', 'meshes'], 'readwrite');
  const store = tx.objectStore('meshes');
  for (const [k, g] of meshes) {
    if (storedMeshes.has(k)) continue;
    const a = g.getAttribute('position').array as Float32Array;
    store.put(a.byteLength === a.buffer.byteLength ? a : a.slice(), k); // a view would store its whole buffer
  }
  for (const k of storedMeshes) if (!meshes.has(k)) store.delete(k);
  tx.objectStore('projects').put(project, PROJECT_KEY);
  await finished(tx);
  storedMeshes = new Set(meshes.keys());
}

async function load(): Promise<{ steps: Snapshot[]; cursor: number; parameters: Parameter[] } | null> {
  const db = await openDb();
  const tx = db.transaction(['projects', 'meshes'], 'readonly');
  const meshStore = tx.objectStore('meshes');
  const [project, keys] = await Promise.all([
    result(tx.objectStore('projects').get(PROJECT_KEY) as IDBRequest<StoredProject | undefined>),
    result(meshStore.getAllKeys()),
  ]);
  storedMeshes = new Set(keys as string[]);
  if (project?.version !== 1) return null;
  const wanted = [...new Set(project.steps.flatMap((s) => s.bodies.map((b) => b.g)))];
  const arrays = await Promise.all(wanted.map((k) => result(meshStore.get(k) as IDBRequest<Float32Array | undefined>)));
  const geometries = new Map<string, THREE.BufferGeometry>();
  wanted.forEach((k, i) => {
    const a = arrays[i];
    if (!a) return;
    const g = makeGeometry(a);
    meshKeys.set(g, k);
    geometries.set(k, g);
  });
  if (geometries.size !== wanted.length) throw new Error('The saved project is incomplete');
  const steps = project.steps.map(({ bodies, ...s }) => ({
    ...s,
    bodies: bodies.map(({ g, ...b }) => ({ ...b, geometry: geometries.get(g)! })),
  }));
  return { steps, cursor: project.cursor, parameters: project.parameters ?? [] };
}

async function clear() {
  const db = await openDb();
  const tx = db.transaction(['projects', 'meshes'], 'readwrite');
  tx.objectStore('projects').clear();
  tx.objectStore('meshes').clear();
  await finished(tx);
  storedMeshes = new Set();
}

/** Saves the document after every step, undo and redo; restores it on start. */
export class ProjectStore {
  private dirty = false;
  private saving: Promise<void> | null = null;
  private enabled = false;
  /** The last save failed (e.g. storage is full or blocked). */
  failed = false;

  constructor(private doc: Doc, private onError: (message: string) => void) {
    doc.addEventListener('history', () => this.schedule());
  }

  /** Load the saved project, if there is one. Saving starts afterwards either way. */
  async restore(): Promise<boolean> {
    try {
      const saved = await load();
      if (saved) this.doc.load(saved.steps, saved.cursor, saved.parameters);
      return !!saved;
    } catch (e) {
      console.warn('Could not restore the saved project', e);
      return false;
    } finally {
      this.enabled = true;
      this.dirty = false;
    }
  }

  /** Forget the saved project. */
  async clear() {
    this.dirty = false;
    await this.saving;
    try {
      await clear();
    } catch (e) {
      console.warn('Could not clear the saved project', e);
    }
  }

  /** Changes that aren't in storage yet. */
  get pending() {
    return this.dirty || !!this.saving;
  }

  private schedule() {
    this.dirty = true;
    if (this.enabled && !this.saving) this.saving = this.drain();
  }

  /** Save until nothing changed during the last save. */
  private async drain() {
    while (this.dirty) {
      this.dirty = false;
      try {
        const empty = this.doc.steps.length === 1 && !this.doc.steps[0].bodies.length && !this.doc.parameters.length;
        await (empty ? clear() : save(this.doc));
        this.failed = false;
      } catch (e) {
        if (!this.failed) this.onError(`Couldn't save the project in this browser: ${(e as Error).message ?? e}`);
        this.failed = true;
      }
    }
    this.saving = null;
  }
}
