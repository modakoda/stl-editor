// Generates tests/fixtures/bracket-inches.stl: a 2 x 1 x 0.5 in plate with a 0.25 in through-hole,
// plus a detached 0.25 in cube (second shell). Coordinates are written in inches.
import Module from 'manifold-3d';
import { writeFileSync } from 'node:fs';

const wasm = await Module();
wasm.setup();
const { Manifold } = wasm;
const plate = Manifold.cube([2, 1, 0.5]).translate([1, 1, 0]);
const hole = Manifold.cylinder(2, 0.125, 0.125, 64).translate([2, 1.5, -0.5]);
const cube = Manifold.cube([0.25, 0.25, 0.25]).translate([4, 1, 0]);
const part = plate.subtract(hole).add(cube);
const mesh = part.getMesh();
const tris = mesh.triVerts.length / 3;
const buf = Buffer.alloc(84 + tris * 50);
buf.write('bracket in inches', 0);
buf.writeUInt32LE(tris, 80);
for (let t = 0; t < tris; t++) {
  const o = 84 + t * 50 + 12;
  for (let k = 0; k < 3; k++) {
    const v = mesh.triVerts[t * 3 + k] * mesh.numProp;
    for (let c = 0; c < 3; c++) buf.writeFloatLE(mesh.vertProperties[v + c], o + (k * 3 + c) * 4);
  }
}
writeFileSync(new URL('./bracket-inches.stl', import.meta.url), buf);
console.log(`wrote ${tris} triangles, volume ${part.volume().toFixed(4)} in³`);
