// Starting quickly: files asked for ahead of time, and shader programs that are ready before anybody needs them.
import { PerspectiveCamera } from 'three';

// index.html asks for some files before this code is there. Each of these answers is taken over once; whoever comes later, or finds that it failed, asks the server.
export function ask(url) { const early = globalThis.early, p = early?.get(url); if (!p) return fetch(url); early.delete(url); return p.catch(() => fetch(url)); }

// Compiles everything in a scene side by side and waits until it is done; then looks up the names of the uniforms, for which the page has to wait at each program's first use.
// Now that costs nothing. Later the chip's own process may be busy with the first drawing for seconds, and the page would stand still with it.
export async function linked(renderer, scene, camera = null) {
  let late; await Promise.race([renderer.compileAsync(scene, camera ?? new PerspectiveCamera()), new Promise(r => { late = setTimeout(r, 15000); })]).catch(() => {}); clearTimeout(late);
  for (const p of renderer.info.programs) if (p.isReady()) p.getUniforms();
}
// The materials that some modules hold in their fields, lists and passes: those a scene does not show.
export function materialsOf(modules, renderer) {
  const seen = new Set([renderer]), found = new Set(), look = (o, deep) => { if (!o || typeof o !== 'object' || seen.has(o) || ArrayBuffer.isView(o) || o.isTexture || o.isWebGLRenderTarget) return; seen.add(o); if (o.isMaterial) found.add(o); else if (o.isObject3D) o.traverse(c => { if (c.material) found.add(c.material); }); else if (deep) for (const v of o instanceof Map ? o.values() : Object.values(o)) look(v, deep - 1); };
  for (const m of modules) look(m, 3); return found;
}
// Waits, while the page goes on, until the chip has done everything it was told so far.
export async function drained(gl) { const s = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0); gl.flush(); while (s && !gl.isContextLost() && gl.getSyncParameter(s, gl.SYNC_STATUS) !== gl.SIGNALED) await new Promise(r => setTimeout(r, 8)); gl.deleteSync(s); }
