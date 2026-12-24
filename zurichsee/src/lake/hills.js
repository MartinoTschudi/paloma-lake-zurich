// Does a hill hide the sun from the boat? Heights from data/lake/hills.bin (real, 200 m cells, tools/build_hills.py).
import { ask } from '../app/early.js';

const N = 260, CELL = 200, X0 = -24000, Z0 = -26000, BENT = 1 / (2 * 6371000 * 1.15);
export class Hills {
  static async load(url = new URL('../../data/lake/hills.bin', import.meta.url)) { const h = new Hills(), r = await ask(String(url)); if (!r.ok) throw new Error('HTTP ' + r.status); h.y = new Int16Array(await r.arrayBuffer()); return h; }
  at(x, z) { const u = Math.min(N - 1.001, Math.max(0, (x - X0) / CELL - 0.5)), v = Math.min(N - 1.001, Math.max(0, (z - Z0) / CELL - 0.5)), i = u | 0, j = v | 0, a = u - i, b = v - j, k = j * N + i, y = this.y; return (y[k] * (1 - a) + y[k + 1] * a) * (1 - b) + (y[k + N] * (1 - a) + y[k + N + 1] * a) * b; }
  // Share of the sun's disc (0..1) seen from a point; dir = unit vector towards the sun (y up). The disc is half a degree wide.
  sun(x, y, z, dir) {
    const flat = Math.hypot(dir.x, dir.z); if (flat < 1e-3) return 1; const up = dir.y / flat; if (up > 0.7) return 1; const dx = dir.x / flat, dz = dir.z / flat; let top = -1;
    for (let r = 300; r < 20000; r += r < 6000 ? 100 : 200) { const a = (this.at(x + dx * r, z + dz * r) - y - r * r * BENT) / r; if (a > top) top = a; }
    return Math.min(1, Math.max(0, (up - top) / 0.0093 + 0.5));
  }
}
