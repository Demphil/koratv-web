import { Scene, PerspectiveCamera, WebGLRenderer, PlaneGeometry, Mesh, MeshStandardMaterial,
  WireframeGeometry, LineSegments, LineBasicMaterial, AmbientLight, DirectionalLight } from 'three';

export function startKoratvDepth() {
  if (!document.documentElement.classList.contains('koratv-red-theme')) return;
  if (document.querySelector('.koratv-depth')) return;
  const canvas = document.createElement('canvas');
  canvas.className = 'koratv-depth';
  canvas.setAttribute('aria-hidden', 'true');
  document.body.prepend(canvas);
  let renderer;
  try {
    renderer = new WebGLRenderer({ canvas, alpha: true, antialias: false, powerPreference: 'low-power' });
  } catch { canvas.remove(); return; }
  const scene = new Scene();
  const camera = new PerspectiveCamera(52, 1, .1, 80);
  camera.position.set(0, 0, 14);
  const geometry = new PlaneGeometry(42, 30, 28, 20);
  const positions = geometry.attributes.position;
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i), y = positions.getY(i);
    positions.setZ(i, Math.sin(x * .22 + y * .13) * 1.4 + Math.abs(x + y * .65) * .1);
  }
  geometry.computeVertexNormals();
  const material = new MeshStandardMaterial({ color: 0x410712, roughness: .5, metalness: .45 });
  const surface = new Mesh(geometry, material);
  const wireGeometry = new WireframeGeometry(geometry);
  const wireMaterial = new LineBasicMaterial({ color: 0xff294a, transparent: true, opacity: .16 });
  const lines = new LineSegments(wireGeometry, wireMaterial);
  lines.position.z = .015;
  surface.add(lines);
  scene.add(surface, new AmbientLight(0xffb8c2, 1.5));
  const light = new DirectionalLight(0xff294a, 5);
  light.position.set(-8, 5, 8);
  scene.add(light);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let frame = 0, last = 0, disposed = false, targetX = 0, targetY = 0;
  function draw(time = 0) {
    if (disposed) return;
    const mobile = innerWidth <= 700;
    if (time - last >= (mobile ? 80 : 50) || !last) {
      const phase = reduced.matches ? 0 : time * .00008;
      surface.rotation.x = -.15 + Math.sin(phase) * .025 + targetY;
      surface.rotation.y = -.12 + Math.cos(phase) * .045 + targetX;
      renderer.render(scene, camera);
      last = time;
      canvas.dataset.frame = String(Math.round(time));
    }
    if (!reduced.matches && !document.hidden) frame = requestAnimationFrame(draw);
  }
  function resize() {
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, innerWidth <= 700 ? 1 : 1.25));
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
    if (reduced.matches || document.hidden) { last = 0; draw(); }
  }
  function restart() {
    cancelAnimationFrame(frame);
    last = 0;
    if (!document.hidden) draw();
  }
  function pointer(event) {
    if (reduced.matches || event.pointerType !== 'mouse') return;
    targetX = (event.clientX / innerWidth - .5) * .035;
    targetY = (event.clientY / innerHeight - .5) * .025;
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    cancelAnimationFrame(frame);
    removeEventListener('resize', resize);
    removeEventListener('pointermove', pointer);
    removeEventListener('pagehide', dispose);
    document.removeEventListener('visibilitychange', restart);
    reduced.removeEventListener('change', restart);
    wireGeometry.dispose(); wireMaterial.dispose(); geometry.dispose(); material.dispose();
    renderer.dispose(); renderer.forceContextLoss(); canvas.remove();
  }
  addEventListener('resize', resize, { passive: true });
  addEventListener('pointermove', pointer, { passive: true });
  addEventListener('pagehide', dispose, { once: true });
  function restore(event) {
    if (!event.persisted) return;
    removeEventListener('pageshow', restore);
    startKoratvDepth();
  }
  addEventListener('pageshow', restore);
  document.addEventListener('visibilitychange', restart);
  reduced.addEventListener('change', restart);
  resize();
  restart();
}
