import { describe, expect, it } from 'vitest';
import { Doc } from '../src/core/doc';

const tri = (z: number) => new Float32Array([0, 0, z, 1, 0, z, 0, 1, z]);

describe('history', () => {
  it('amend replaces the latest step instead of adding one', () => {
    const doc = new Doc();
    const body = doc.addBody(tri(0), 'T');
    doc.commit('Create');
    const r0 = doc.revision;

    body.position.z = 5;
    doc.commit('Move');
    body.position.z = 7.5;
    doc.amend('Move');
    expect(doc.revision).toBeGreaterThan(r0 + 1);
    expect(doc.undoLabel).toBe('Move');

    doc.undo(); // one undo skips both the move and its refinement
    expect(doc.undoLabel).toBe('Create');
    expect(doc.bodies[0].position.z).toBe(0);
    doc.redo();
    expect(doc.bodies[0].position.z).toBe(7.5);
  });

  it('amend drops redo steps and bumps the revision on undo/redo', () => {
    const doc = new Doc();
    const body = doc.addBody(tri(0), 'T');
    doc.commit('A');
    body.position.x = 1;
    doc.commit('B');
    doc.undo();
    const r = doc.revision;
    doc.bodies[0].position.x = 2;
    doc.amend('A2');
    expect(doc.revision).toBe(r + 1);
    expect(doc.redoLabel).toBeNull();
    expect(doc.undoLabel).toBe('A2');
  });
});
