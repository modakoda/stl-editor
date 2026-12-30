# Precision STL Editor

A cross-platform STL editor for exact, dimension-driven edits — Fusion 360-style units and value entry, for plain STL meshes.

Runs as a web app / installable PWA (Windows, macOS, Linux, ChromeOS, iPad, Android) and as a native desktop app via Electron (macOS `.dmg`, Windows installer, Linux AppImage/`.deb`).

**[Open the editor](https://modakoda.github.io/stl-editor/app/)** · **[Website](https://modakoda.github.io/stl-editor/)**

Made by [Modakoda](https://modakoda.com/), a software development company.

## Features

**Units, like Fusion 360**
- Document units: mm, cm, m, µm, inches, feet. Switch at any time; everything is stored internally in millimetres, so switching never changes geometry.
- STL files have no units, so on import you choose what `1.0` in the file means. The dialog previews the resulting size and warns when a part looks like it was exported in the wrong unit. It also sets where the part goes (on the floor, centred, or at the file's own coordinates) and can split separate shells into bodies.
- Export in any unit (binary or ASCII), one file or one per body.
- Every numeric field accepts expressions with units: `25.4`, `1 in + 3 mm`, `(10+5)/2 cm`, `2^3 mm`, `sqrt(2)*10`, `45 deg`, `pi/4 rad`, `150%`, `max(1in, 20mm)`, and parameter names (see *Parameters* below). Bare numbers use the document unit. Decimal commas (`25,4`) work too. ↑/↓ step values (Shift ×10, Alt ×0.1).

**Precise editing**
- Properties panel: exact position of the bounding-box min/centre/max, absolute rotation (deg), scale factors, and size along each axis with a proportion lock.
- Move/Copy, Rotate (X/Y/Z or custom axis, any pivot), Scale (factor, per-axis, or *to an exact size*), Mirror, Align/Place (put min/centre/max at an exact coordinate), Lay flat on a picked face, Drop to floor, Centre.
- Gizmo with snapping to the move increment (e.g. 1 mm or 1/16 in) and angle increment.
- Split with a plane at an exact position (XY/XZ/YZ or custom normal); both halves are capped and stay watertight.
- Combine bodies: join, cut, intersect (robust booleans via [Manifold](https://github.com/elalish/manifold)).
- Hole: click a face, then set an exact diameter, depth or through-all, direction and centre coordinates. Drag the gizmo or click elsewhere on the body to move the hole before cutting it; to move or resize it afterwards, edit it in the timeline.
- Primitives with exact dimensions: box, cylinder, cone, sphere, tube, torus.

**Edit faces, edges and vertices**
- Click a selected body again to pick the face (wall), edge (line) or corner under the cursor — or use the *Face*, *Edge* and *Vertex* selection filters (Q cycles them) to pick those directly on any body. Shift/Ctrl+click adds more.
- Faces are planar regions; double-click in Face mode (or *Whole surface*) takes a whole curved surface such as a cylinder wall. Edges are the visible feature lines, so a circular rim is one edge.
- Drag the arrow to push/pull a face, or the gizmo (W/E/R) to move, rotate or scale the picked elements — with the same snapping as bodies. A box next to the gizmo shows the move (distance, ΔX/ΔY/ΔZ, angle or scale factors) live; type into it at any time to set the exact value. Drags and typed values refine one undo step until you pick something else or switch W/E/R.
- Exact values in Properties: centre/position X/Y/Z, Push/Pull distance (every face moves exactly that far along its normal, including all facets of a curved wall), and the distance between two parallel faces. M opens a Move/Push-Pull dialog with live preview.
- Neighbouring triangles stretch to follow, so the body stays closed. Everything is undoable.

**Parameters (named dimensions)**
- *Parameters* (P) holds named values such as `width = 40 mm`, `wall = 2 mm` or `hole = width / 4`, each with its own unit (any length unit, `deg`, or none). They can use each other; circular references are reported.
- Type a name, or an expression with names, into any value field: `width`, `width / 2`, `wall * 2 + 1 mm`. Fields that use parameters are highlighted and show their value.
- Change a parameter and every step whose values came from it is recomputed, with the steps after it — the timeline marks those steps with *ƒx*. Renaming a parameter updates every expression that uses it; a parameter that is in use can't be deleted.
- Each change is one undo step, and several in a row undo one at a time. Parameters are saved with the project.
- *Export STL* also saves them next to the file as `<name>.params.csv` (name, unit, expression, value), unless you untick *Parameters*. On desktop it goes into the same folder; a browser asks for it separately or downloads it. *Import…* / *Export…* in the Parameters dialog read and write the same table — importing adds new names and updates existing ones (any case), so a `.params.csv` saved with one STL can drive another project. Comma, semicolon and tab separated tables all work.
- Properties-panel fields and the value box next to the gizmo accept parameter names too, but use the value once rather than following later changes.

**Timeline**
- Every step is listed in the bar at the bottom. Pick one to **Edit** its values (double-click or Enter) or **Remove** it (Delete); the steps after it are recomputed on top of the change, so you can move a hole after pushing the faces around it. Steps that no longer apply (e.g. their body was removed) are kept, flagged red and skipped until you fix or remove them.
- Undo reverts a timeline edit or removal as one step; several in a row undo one at a time.
- Imports, renames and other value-less steps can be removed but not edited.

**Your work is kept**
- The open project — bodies and the whole timeline — is saved in the browser (IndexedDB) after every step, so a reload, crash or restart picks up where you left off. *File ▸ Close* removes it and starts a new one; export first to keep a copy.

**Inspect & repair**
- Measure with snapping to vertices, edge midpoints and edges: distance, ΔX/ΔY/ΔZ, face angle, and wall thickness between parallel faces.
- Live bounding-box dimensions in the viewport; volume, surface area, triangle/vertex count, shells and watertightness per body.
- Repair: weld vertices, drop degenerate/duplicate faces, fix winding, orient outward, fill holes. Flip normals, separate shells, apply transform.

**Viewport**
- Z-up, navigation cube, standard views, orthographic/perspective, wireframe, feature edges, adaptive grid in document units.
- Full undo/redo history (see Timeline).

## Keyboard shortcuts

| Key | Action | Key | Action |
| --- | --- | --- | --- |
| Ctrl/⌘ O | Open STL | Ctrl/⌘ S | Export STL |
| Ctrl/⌘ Z / ⇧Z, Ctrl Y | Undo / Redo | Ctrl/⌘ D | Duplicate |
| Ctrl/⌘ A | Select all | Del / Backspace | Delete |
| M | Move/Copy | S | Scale |
| A | Align/Place | L | Lay flat |
| H | Hole | I | Measure |
| W / E / R | Translate / rotate / scale gizmo | F | Fit view |
| O | Ortho/perspective | D | Dimensions on/off |
| 0 | Home view | 1 / 3 / 7 | Front / Right / Top (Ctrl/⌘ for the opposite) |
| Q | Cycle selection filter (body / face / edge / vertex) | Esc | Cancel / deselect (elements first, then bodies) |
| P | Parameters | Enter | Confirm dialog |

Mouse: left-drag orbits, right/middle-drag pans, wheel zooms to the cursor, double-click a body to frame it, click a selected body again to pick a face, edge or vertex. Touch: one finger orbits, two fingers pan/zoom.

## Develop

Requires Node.js 22.12+ (CI uses 22).

```bash
npm install
```

```bash
npm run dev
```

```bash
npm test
```

UI tests (Playwright, Chromium) build the app and drive it through `vite preview`. Run `npx playwright install chromium` once first:

```bash
npm run test:e2e
```

CI (`.github/workflows/ci.yml`) runs the build, unit tests and UI tests (including an offline run) on every push and pull request. Dependabot's grouped minor and patch npm updates merge themselves once CI passes; major versions, GitHub Actions and Docker updates wait for a review.

## Build & ship

**Web / PWA** — produces a static site in `dist/` (relative paths, so it works at a domain root or in a sub-folder). Serve it over HTTPS and browsers offer "Install app"; it registers as a handler for `.stl` files. The first visit stores the whole app (about 1.6 MB), so from then on it opens and works fully offline, installed or not.

**GitHub Pages** — every push to `main` publishes the landing page in `site/` at [modakoda.github.io/stl-editor](https://modakoda.github.io/stl-editor/) and the web app under [`/app/`](https://modakoda.github.io/stl-editor/app/) (`.github/workflows/pages.yml`). Set *Settings ▸ Pages ▸ Source* to *GitHub Actions* once.

```bash
npm run build
```

**Docker** — every push to `main` publishes the web app to GitHub Packages as `ghcr.io/modakoda/stl-editor` for amd64 and arm64, tagged with the UTC date (e.g. `2026.11.07`; a later push the same day replaces it) and `latest` (`.github/workflows/release.yml`). *Actions ▸ Release ▸ Run workflow* releases on demand. It's nginx serving `dist/` on port 80. Put it behind HTTPS if you open it from other machines: browsers allow offline use and installing only over HTTPS or on `localhost`.

```bash
docker run -d -p 8080:80 ghcr.io/modakoda/stl-editor:latest
```

**Desktop (Electron)** — installers land in `release/`. Build each platform on its own OS (or in CI) for signed, native packages.

```bash
npm run dist:mac
```

```bash
npm run dist:win
```

```bash
npm run dist:linux
```

Run the desktop shell locally, or the headless smoke test that boots it and exercises the geometry kernel:

```bash
npm run electron:dev
```

```bash
npm run electron:smoke
```

## Project layout

```
src/core/      units, expression evaluator, STL I/O, mesh analysis/repair, Manifold CSG, document + history
src/viewer/    three.js viewport, view cube, snapping
src/commands/  tools: transform, modelling, measure, mesh, import/export
src/ui/        toolbar, browser, properties panel, command dialogs, expression fields
electron/      desktop main process and preload bridge
public/        icons, PWA manifest and the offline service worker
site/          landing page
tests/         unit tests (vitest) and fixtures
e2e/           UI tests (Playwright)
```

## Precision notes

- STL stores 32-bit floats (~7 significant digits). Body placement (position, rotation, scale) is kept in 64-bit and only baked into the float32 mesh when an operation needs it. ASCII export writes 9 significant digits so float32 values round-trip exactly.
- Curved primitives and holes are polygonal; raise *Segments* (or the default in Preferences) for tighter tolerances.

## License

Open source under the [MIT License](LICENSE). Bundled libraries keep their own licenses: [three.js](https://github.com/mrdoob/three.js) and [three-mesh-bvh](https://github.com/gkjohnson/three-mesh-bvh) are MIT, [Manifold](https://github.com/elalish/manifold) is Apache-2.0.
