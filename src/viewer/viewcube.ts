import * as THREE from 'three';
import type { Viewport } from './viewport';

/** Fusion-style navigation cube: click a face, edge or corner to snap the view. */
export class ViewCube {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.OrthographicCamera(-1.6, 1.6, 1.6, -1.6, 0.1, 10);
  private cube: THREE.Mesh;
  private materials: THREE.MeshBasicMaterial[];
  private hoverIndex = -1;
  private raycaster = new THREE.Raycaster();

  constructor(container: HTMLElement, private viewport: Viewport) {
    const size = 112;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(size, size);
    this.renderer.domElement.className = 'viewcube';
    this.renderer.domElement.title = 'Click a face, edge or corner to orient the view';
    container.appendChild(this.renderer.domElement);

    // BoxGeometry face order: +X, -X, +Y, -Y, +Z, -Z
    // Rotations (deg) keep each label upright in a Z-up world given BoxGeometry's UV layout.
    const labels: [string, number][] = [['RIGHT', -90], ['LEFT', 90], ['BACK', 180], ['FRONT', 0], ['TOP', 0], ['BOTTOM', 180]];
    this.materials = labels.map(([l, r]) => new THREE.MeshBasicMaterial({ map: this.faceTexture(l, r) }));
    this.cube = new THREE.Mesh(new THREE.BoxGeometry(2, 2, 2), this.materials);
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(this.cube.geometry),
      new THREE.LineBasicMaterial({ color: 0x6b7785 }),
    );
    this.cube.add(edges);
    this.scene.add(this.cube);

    const axes = new THREE.Group();
    const axis = (dir: THREE.Vector3, color: number) => {
      const g = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-1.02, -1.02, -1.02), new THREE.Vector3(-1.02, -1.02, -1.02).addScaledVector(dir, 2.5)]);
      axes.add(new THREE.Line(g, new THREE.LineBasicMaterial({ color })));
    };
    axis(new THREE.Vector3(1, 0, 0), 0xd9534f);
    axis(new THREE.Vector3(0, 1, 0), 0x5cb85c);
    axis(new THREE.Vector3(0, 0, 1), 0x4a7fd6);
    this.scene.add(axes);

    const el = this.renderer.domElement;
    el.addEventListener('pointermove', (e) => this.hover(e));
    el.addEventListener('pointerleave', () => this.setHover(-1));
    el.addEventListener('click', (e) => this.click(e));
    viewport.addEventListener('render', () => this.render());
    this.render();
  }

  private faceTexture(text: string, rotationDeg: number) {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d')!;
    g.fillStyle = '#e9edf2';
    g.fillRect(0, 0, 128, 128);
    g.fillStyle = '#39424e';
    g.font = '600 22px system-ui, -apple-system, Segoe UI, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.translate(64, 64);
    g.rotate((rotationDeg * Math.PI) / 180);
    g.fillText(text, 0, 2);
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }

  private render() {
    const vp = this.viewport;
    const dir = vp.camera.position.clone().sub(vp.controls.target).normalize();
    this.camera.position.copy(dir.multiplyScalar(5));
    this.camera.up.copy(vp.camera.up);
    this.camera.quaternion.copy(vp.camera.quaternion);
    this.renderer.render(this.scene, this.camera);
  }

  private hitPoint(e: PointerEvent | MouseEvent) {
    const r = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster.intersectObject(this.cube, false)[0];
  }

  private hover(e: PointerEvent) {
    const hit = this.hitPoint(e);
    this.setHover(hit?.face ? hit.face.materialIndex : -1);
  }

  private setHover(i: number) {
    if (i === this.hoverIndex) return;
    this.hoverIndex = i;
    this.materials.forEach((m, k) => m.color.set(k === i ? 0xbcd4ff : 0xffffff));
    this.render();
  }

  private click(e: MouseEvent) {
    const hit = this.hitPoint(e);
    if (!hit) return;
    // Snap each coordinate to -1/0/1: near a face centre gives a face view, near edges/corners gives those.
    const p = hit.point;
    const snap = (v: number) => (Math.abs(v) > 0.6 ? Math.sign(v) : 0);
    const dir = new THREE.Vector3(snap(p.x), snap(p.y), snap(p.z));
    if (dir.lengthSq() === 0) return;
    const sel = this.viewport.doc.selected;
    const box = sel.length ? this.viewport.doc.boxOf(sel) : undefined;
    this.viewport.setView(dir, box);
  }
}
