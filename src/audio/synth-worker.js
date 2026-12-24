// Computes the sounds away from the page, so that the picture never waits for them. boat-audio.js does the same work itself, in
// slices, where a worker may not start.
import { recipes } from './recipes.js';
import { finish } from './dsp.js';

self.onmessage = e => {
  for (const { key, make } of recipes(e.data.quality)) { const piece = finish(make()); self.postMessage({ key, piece }, piece.channels.map(c => c.buffer)); }
  self.close();
};
