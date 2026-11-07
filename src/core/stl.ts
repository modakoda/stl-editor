/** STL reading and writing. Positions are flat triangle soups: [x0,y0,z0, x1,y1,z1, x2,y2,z2, ...]. */

export interface StlSolid {
  name: string;
  positions: Float32Array;
}

function isBinary(buf: ArrayBuffer): boolean {
  if (buf.byteLength < 84) return false;
  const view = new DataView(buf);
  const count = view.getUint32(80, true);
  if (84 + count * 50 === buf.byteLength) return true;
  // Some exporters write "solid" in the binary header, so only trust the text sniff if it looks like ASCII facets.
  const head = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(buf.byteLength, 1024))).trimStart();
  if (head.startsWith('solid') && /facet|endsolid/.test(head)) return false;
  return buf.byteLength >= 84 + count * 50;
}

function parseBinary(buf: ArrayBuffer): StlSolid[] {
  const view = new DataView(buf);
  const count = view.getUint32(80, true);
  const positions = new Float32Array(count * 9);
  let o = 84;
  for (let i = 0; i < count; i++) {
    o += 12; // skip facet normal, it is recomputed from winding
    for (let k = 0; k < 9; k++) {
      positions[i * 9 + k] = view.getFloat32(o, true);
      o += 4;
    }
    o += 2;
  }
  const header = new TextDecoder().decode(new Uint8Array(buf, 0, 80)).replace(/\0.*$/s, '').trim();
  return [{ name: header.replace(/^solid\s*/i, '') || '', positions }];
}

function parseAscii(text: string): StlSolid[] {
  const solids: StlSolid[] = [];
  const solidRe = /solid\s*([^\r\n]*)([\s\S]*?)endsolid/g;
  const num = '([-+]?(?:\\d+\\.?\\d*|\\.\\d+)(?:[eE][-+]?\\d+)?)';
  const vertexRe = new RegExp(`vertex\\s+${num}\\s+${num}\\s+${num}`, 'g');
  let m: RegExpExecArray | null;
  const parseBody = (name: string, body: string) => {
    const coords: number[] = [];
    let v: RegExpExecArray | null;
    vertexRe.lastIndex = 0;
    while ((v = vertexRe.exec(body))) coords.push(+v[1], +v[2], +v[3]);
    const usable = coords.length - (coords.length % 9);
    solids.push({ name: name.trim(), positions: new Float32Array(coords.slice(0, usable)) });
  };
  while ((m = solidRe.exec(text))) parseBody(m[1], m[2]);
  if (solids.length === 0) parseBody('', text); // missing endsolid
  return solids.filter((s) => s.positions.length > 0);
}

export function parseSTL(buf: ArrayBuffer): StlSolid[] {
  const solids = isBinary(buf) ? parseBinary(buf) : parseAscii(new TextDecoder().decode(buf));
  if (solids.length === 0 || solids.every((s) => s.positions.length === 0)) {
    throw new Error('No triangles found — is this a valid STL file?');
  }
  for (const s of solids) {
    for (let i = 0; i < s.positions.length; i++) {
      if (!Number.isFinite(s.positions[i])) throw new Error('STL contains invalid (NaN/Infinity) coordinates');
    }
  }
  return solids;
}

function facetNormal(p: Float32Array, i: number): [number, number, number] {
  const ax = p[i + 3] - p[i], ay = p[i + 4] - p[i + 1], az = p[i + 5] - p[i + 2];
  const bx = p[i + 6] - p[i], by = p[i + 7] - p[i + 1], bz = p[i + 8] - p[i + 2];
  let nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
  const len = Math.hypot(nx, ny, nz);
  if (len > 0) { nx /= len; ny /= len; nz /= len; }
  return [nx, ny, nz];
}

/** Write one or more triangle soups into a single binary STL. `scale` converts mm to the export unit. */
export function writeBinarySTL(parts: Float32Array[], scale = 1, header = 'Precision STL Editor'): ArrayBuffer {
  const count = parts.reduce((n, p) => n + p.length / 9, 0);
  const buf = new ArrayBuffer(84 + count * 50);
  const view = new DataView(buf);
  const hdr = new TextEncoder().encode(header.slice(0, 79).replace(/^solid/i, 'STL'));
  new Uint8Array(buf, 0, 80).set(hdr);
  view.setUint32(80, count, true);
  let o = 84;
  for (const p of parts) {
    for (let i = 0; i < p.length; i += 9) {
      const n = facetNormal(p, i);
      for (const c of n) { view.setFloat32(o, c, true); o += 4; }
      for (let k = 0; k < 9; k++) { view.setFloat32(o, p[i + k] * scale, true); o += 4; }
      view.setUint16(o, 0, true);
      o += 2;
    }
  }
  return buf;
}

export function writeAsciiSTL(parts: Float32Array[], scale = 1, name = 'model'): string {
  const fmt = (v: number) => {
    const s = v.toExponential(8); // 9 significant digits round-trips float32 exactly
    return v === 0 ? (0).toExponential(8) : s;
  };
  const safe = name.replace(/\s+/g, '_') || 'model';
  const lines: string[] = [`solid ${safe}`];
  for (const p of parts) {
    for (let i = 0; i < p.length; i += 9) {
      const n = facetNormal(p, i);
      lines.push(`  facet normal ${n.map(fmt).join(' ')}`, '    outer loop');
      for (let k = 0; k < 9; k += 3) {
        lines.push(`      vertex ${fmt(p[i + k] * scale)} ${fmt(p[i + k + 1] * scale)} ${fmt(p[i + k + 2] * scale)}`);
      }
      lines.push('    endloop', '  endfacet');
    }
  }
  lines.push(`endsolid ${safe}`, '');
  return lines.join('\n');
}
