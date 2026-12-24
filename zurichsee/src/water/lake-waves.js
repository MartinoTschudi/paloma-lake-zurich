// The waves the boat feels: OceanCPU, scaled place by place with S(x, z) of the lake. Same interface as OceanCPU, plus `swell`.
import { OceanCPU } from '../ocean/ocean-cpu.js';

export class LakeWaves extends OceanCPU {
  // swell: the LakeSwell that OceanGPU was given too. LakeWaves drives it: call setSea() and update() here before those of OceanGPU.
  constructor({ swell = null, sea = null } = {}) { super(); this.swell = swell; if (sea) this.setSea(sea); }
  setSea(params, blendSeconds = 0) { super.setSea(params, blendSeconds); this.swell?.set(params, this.state); }
  update(time) { this.swell?.update(time); super.update(time); }
  // Share of the full wave height here, 0..1, and the significant wave height in m.
  shareAt(x, z) { return this.swell ? this.swell.at(x, z) : 1; }
  heightHere(x, z) { return this.hs * this.shareAt(x, z); }
}
