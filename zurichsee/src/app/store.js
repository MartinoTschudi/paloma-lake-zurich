// What the browser remembers between visits. The lake keeps its own names, so that it never changes a setting of the game on the open sea.
const PREFIX = 'paloma.lake.';
export const store = { get(k, d) { try { return JSON.parse(localStorage.getItem(PREFIX + k)) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(PREFIX + k, JSON.stringify(v)); } catch { /* private mode: settings last for this visit only */ } } };
