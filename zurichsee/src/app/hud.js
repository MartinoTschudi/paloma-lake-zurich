// The few things on screen besides the lake: readouts, map, settings. The sister of ../../../src/app/hud.js; depth, heading, places and the map are new here.
import { Sheet, Trail, SmallMap, LargeMap, INK } from './chart.js';
import { SKY_TIMES } from '../lake/skies.js';
const $ = id => document.getElementById(id);
// Wave heights: significant height on open water, from wind and fetch as in src/ocean/lake-seas.js. Near the shore and in the lee it is calmer.
const NAMES = { glass: ['Glass', 'waves under 0.05 m'], light: ['Light', 'waves about 0.1 m'], breeze: ['Breeze', 'waves about 0.2 m'], fresh: ['Fresh', 'waves about 0.35 m'], foehn: ['Foehn', 'waves about 0.6 m'], morning: ['Morning', ''], noon: ['Noon', ''], golden: ['Golden hour', ''], dusk: ['Dusk', ''], overcast: ['Overcast', ''], auto: ['Automatic', ''], high: ['High', ''], medium: ['Medium', ''], low: ['Low', ''], chase: ['Chase'], helm: ['Helm'], waterline: ['Waterline'], stern: ['Stern'], drone: ['Drone'] };
const POINTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'], TAU = 2 * Math.PI;
const SHALLOW = 1, DEEP_AGAIN = 1.15;              // m under the keel: the warning comes on, and goes off again a little later so that waves do not make it blink
const REFLOAT = { depth: 1.6, clear: 5, far: 400 }; // m of water, m to anything solid, m to look around when she is put back afloat
const mod = (a, n) => ((a % n) + n) % n;
export const compass = rad => { const d = mod(Math.round(rad * 360 / TAU), 360); return `${d}° ${POINTS[Math.round(d / 45) % 8]}`; };
export const metres = m => m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 9950 ? 1 : 0)} km`;

// ---- The start screen, before there is a game ----
// text: what is happening. share: 0..1 when it is really known; without it there is no bar.
export function say(text, share) { const s = $('status'), p = $('load'); s.textContent = text; p.hidden = share === undefined || s.className === 'bad'; if (share !== undefined) p.value = share; }
// The game cannot go on: everything else leaves the screen, the text says what failed and what to do.
export function failed(text) { for (const k of ['hud', 'panel', 'chart', 'keys', 'touchkeys', 'go', 'from', 'note']) $(k).hidden = true; $('start').hidden = false; $('status').className = 'bad'; say(text); $('again').hidden = false; $('again').onclick = () => location.reload(); $('again').focus({ preventScroll: true }); }

// The page stays, the game under it can be exchanged (another picture quality): attach() binds a new one.
// game: as in the sea game, plus goTo(place, progress(share)) -> Promise, and boat.state.{depthUnder, aground}.
export function bindHud(first, { SEAS, SKIES, VIEWS, store, quality, change, lake }) {
  let game, engineOn = false, started = false, wanted = quality; const c = () => game.controls, input = () => game.input;
  const radios = (box, list, value, pick) => { for (const k of list) { const l = document.createElement('label'), i = document.createElement('input'), [name, text] = NAMES[k] ?? [k, ''], note = box === 'skies' ? SKY_TIMES[k] ?? '' : text; i.type = 'radio'; i.name = box; i.value = k; i.checked = k === value; i.addEventListener('change', () => pick(k)); l.append(i, name); const s = document.createElement('span'); s.textContent = note; if (note || k === 'auto') l.append(s); $(box).append(l); } };
  radios('seas', Object.keys(SEAS), first.sea, k => { game.setSea(k, 5); store.set('sea', k); });
  radios('skies', Object.keys(SKIES), first.light, k => { game.setSky(k, 3); store.set('sky', k); });
  const small = matchMedia('(pointer: coarse)').matches; radios('qualities', small ? ['auto', 'medium', 'low'] : ['auto', 'high', 'medium', 'low'], quality, k => { if (!small) store.set('quality', k); change(k); });       // a phone that runs out of memory must not begin the next visit the same way
  const autoNote = $('qualities').querySelector('span'), showQuality = () => { for (const i of $('qualities').querySelectorAll('input')) i.checked = i.value === wanted; autoNote.textContent = wanted === 'auto' ? 'now ' + NAMES[game.quality][0].toLowerCase() : ''; };
  const vol = $('volume'); vol.value = store.get('volume', 80); vol.addEventListener('input', () => { game.audio.setVolume(vol.value / 100); store.set('volume', +vol.value); });
  const engine = on => { engineOn = on; c().engine = on; $('engine').textContent = on ? 'Stop the engine' : 'Start the engine'; show?.(); };
  const start = async () => { if (started || going) return; started = true; $('start').hidden = true; $('hud').hidden = false; $('go').blur(); engine(true); game.pace.reset(1200); awake(); holdBack(); try { await game.audio.start(); } catch (e) { console.warn('No sound:', e.message); } };
  // ---- A phone in the hand ----
  // The lever stays where it is put, so nobody touches the glass for minutes: the screen must not go dark. The wish is forgotten whenever the page is out of sight.
  const awake = () => { if (started && !document.hidden) navigator.wakeLock?.request('screen').catch(() => {}); }; document.addEventListener('visibilitychange', awake);
  // A call or an alarm may take the sound away without hiding the page; the next touch brings it back.
  addEventListener('pointerup', () => { if (started && !game.paused) game.audio.start()?.catch?.(() => {}); });
  // Going back is a swipe from the edge, where the thumb steers. On Android the first one only asks; Safari leaves alone what begins on the lake or the wheel strip.
  const holdBack = () => { if (!/Android/.test(navigator.userAgent)) return; history.pushState(0, ''); addEventListener('popstate', () => { tell('Go back once more to leave the game.', 4000); setTimeout(() => history.pushState(0, ''), 4000); }); };
  document.addEventListener('touchstart', e => { if (e.changedTouches[0].clientX < 30 && e.target.closest?.('#sea, #wheelpad')) e.preventDefault(); }, { passive: false });
  // Browsers make no click of a second finger while the first one steers: it is made here.
  let second = 0; $('hud').addEventListener('click', e => { if (e.isTrusted && performance.now() - second < 500) { e.stopPropagation(); e.preventDefault(); } }, true);
  for (const b of document.querySelectorAll('#hud button, #afloat')) b.addEventListener('pointerup', e => { if (e.pointerType === 'touch' && !e.isPrimary && b.contains(document.elementFromPoint(e.clientX, e.clientY))) { second = performance.now(); b.click(); } });

  const view = v => { game.rig.set(v); game.model.setView(v); game.post.wet = 0; const l = input().look; l.yaw = l.pitch = 0; l.zoom = 1; $('view').querySelector('b').textContent = NAMES[v][0]; }, next = () => view(VIEWS[(VIEWS.indexOf(game.rig.view) + 1) % VIEWS.length]);
  let byKey = false; const panel = (open, key = false) => { $('panel').hidden = !open; $('menu').setAttribute('aria-expanded', open); if (open) { byKey = key; $('panel').querySelector('input:checked')?.focus(); } else if (key || byKey) document.activeElement?.blur(); else $('menu').focus(); };

  // ---- One line of text at the top: what is happening, what went wrong, or that she sits on the ground ----
  const line = { busy: '', word: '', ground: false }; let wordTimer;
  const show = () => { const t = line.busy || line.word || (line.ground ? engineOn ? 'Aground. Pull the lever astern.' : 'Aground, with the engine off.' : ''); if ($('notetext').textContent !== t) $('notetext').textContent = t; $('afloat').hidden = !line.ground || !!line.busy || !!line.word; $('note').hidden = !t; };
  const busyWith = t => { line.busy = t; if (t) line.word = ''; show(); }, tell = (t, ms = 8000) => { line.word = t; clearTimeout(wordTimer); if (t) wordTimer = setTimeout(() => { line.word = ''; show(); }, ms); show(); };

  // ---- Map ----
  const sheet = new Sheet(lake), trail = new Trail(), mini = new SmallMap($('minimap'), sheet, trail), big = new LargeMap($('bigmap'), sheet, trail, { onPick: id => pick(id) });
  $('legend').querySelectorAll('i').forEach((e, i) => { e.style.background = [INK.shallow, INK.middle, INK.deep][i]; });
  let back = null; const chart = (open, key = false) => {
    if (open === !$('chart').hidden) return; if (open) { back = key ? null : document.activeElement; panelQuiet(); } $('chart').hidden = !open; big.open = open; game.cover?.(open); $('mini').setAttribute('aria-expanded', open); $('hud').inert = $('start').inert = open;
    if (open) { big.fit(); big.repaint(); $('bigmap').focus({ preventScroll: true }); } else if (back?.isConnected && back !== document.body && !started) back.focus(); else document.activeElement?.blur();
  }, panelQuiet = () => { $('panel').hidden = true; $('menu').setAttribute('aria-expanded', false); };
  $('mini').addEventListener('click', () => chart(true)); $('placemap').addEventListener('click', () => chart(true)); $('chartclose').addEventListener('click', () => chart(false)); $('zoomin').addEventListener('click', () => big.zoom(0.6)); $('zoomout').addEventListener('click', () => big.zoom(1 / 0.6)); $('whole').addEventListener('click', () => big.whole()); $('toboat').addEventListener('click', () => big.toBoat());

  // ---- Starting places ----
  const lists = [...document.querySelectorAll('select.place')], known = id => lake.starts.find(s => s.id === id); let here = known(first.start?.id ?? first.start ?? store.get('start'))?.id ?? lake.starts[0].id, going = 0, turn = 0;
  const pick = id => { for (const l of lists) l.value = id; big.pick(id); }; for (const l of lists) { for (const s of lake.starts) l.append(new Option(s.name, s.id)); l.addEventListener('change', () => { pick(l.value); if (l.id === 'place') goTo(l.value); }); } pick(here);
  // Takes her to a starting place. The newest wish wins. She keeps floating where she is when the shore there does not load.
  const goTo = async id => {
    const place = known(id); if (!place) return false; const mine = ++turn, out = t => started ? busyWith(t) : say(t, undefined), progress = share => { if (mine !== turn) return; const p = typeof share === 'number' && share >= 0 && share <= 1; if (started) busyWith(`Going to ${place.name}` + (p ? `, ${Math.round(share * 100)} %` : '')); else say(`Loading the shore at ${place.name}`, p ? share : undefined); };
    going++; $('go').disabled = true; for (const k of ['chartgo', 'panelgo']) $(k).disabled = true; pick(id); progress(); c().throttle = 0;
    try { await game.goTo(place, progress); if (mine !== turn) return false; here = id; store.set('start', id); trail.clear(); line.ground = false; out(started ? '' : 'Ready to cast off'); return true; }
    catch (e) { console.warn(e); if (mine !== turn) return false; pick(here); out(started ? '' : 'Ready to cast off'); const t = e.plain ? e.message : `The shore at ${place.name} did not load. Check the connection, then choose the place again.`; if (started) tell(t); else say(t); return false; }
    finally { if (!--going) { $('go').disabled = false; for (const k of ['chartgo', 'panelgo']) $(k).disabled = false; } }
  };
  $('chartgo').addEventListener('click', () => { const id = $('chartplace').value; chart(false); goTo(id); }); $('panelgo').addEventListener('click', () => { const id = $('panelplace').value; panelQuiet(); document.activeElement?.blur(); goTo(id); });

  // Level, at rest, and where she floats: the nearest spot with enough water and nothing solid beside it.
  const spot = {}, solid = {}, free = (x, z) => lake.inside(x, z) && lake.depth(x, z) > REFLOAT.depth && lake.shore(x, z) > REFLOAT.clear && (lake.contact ? lake.contact(x, z, solid)?.d ?? solid.d : 9) > REFLOAT.clear;
  const refloat = () => {
    const s = game.boat.state, [x, , z] = s.pos; spot.x = x; spot.z = z; spot.heading = s.heading; if (!free(x, z)) { let found = false; for (let r = 4; r <= REFLOAT.far && !found; r += 4) for (let i = 0, n = Math.max(8, Math.round(r)); i < n && !found; i++) { const a = i / n * TAU, u = x + r * Math.sin(a), v = z - r * Math.cos(a); if (free(u, v)) { found = true; spot.x = u; spot.z = v; spot.heading = a; } }
      if (!found) return goTo(here); }
    game.boat.reset({ x: spot.x, z: spot.z, heading: spot.heading, water: game.waves }); c().throttle = 0; game.rig.fresh = true; line.ground = false; show();
  };
  $('reset').addEventListener('click', refloat); $('afloat').addEventListener('click', e => { refloat(); e.currentTarget.blur(); });

  // ---- Buttons, lever, wheel strip: as on the open sea ----
  $('go').addEventListener('click', start); $('view').addEventListener('click', e => { next(); e.currentTarget.blur(); }); $('menu').addEventListener('click', () => panel($('panel').hidden)); $('close').addEventListener('click', () => { panel(false); document.activeElement?.blur(); });
  $('engine').addEventListener('click', () => engine(!engineOn)); $('panel').addEventListener('submit', e => e.preventDefault()); $('again').addEventListener('click', () => location.reload());
  const lever = $('lever'); lever.addEventListener('input', () => { const v = +lever.value; c().throttle = Math.abs(v) < 6 ? 0 : v / 100; }); for (const e of ['change', 'pointerup', 'pointercancel']) lever.addEventListener(e, () => setTimeout(() => lever.blur()));
  // By touch the whole plate is the handle and moves the lever by as much as the thumb moves: nobody has to find the knob. It stops in neutral on its way through.
  const plate = $('leverbox'); let held = null, y0 = 0, from = 0; plate.addEventListener('pointerdown', e => { if (e.target === lever || held !== null) return; held = e.pointerId; y0 = e.clientY; from = c().throttle * 100; plate.setPointerCapture(held); });
  plate.addEventListener('pointermove', e => { if (e.pointerId !== held) return; const v = Math.max(-100, Math.min(100, from + (y0 - e.clientY) / (lever.clientHeight - 28) * 200)); if (Math.abs(v) >= 100) { from = v; y0 = e.clientY; } c().throttle = Math.abs(v) < 8 ? 0 : v / 100; lever.value = c().throttle * 100; });
  for (const e of ['pointerup', 'pointercancel']) plate.addEventListener(e, q => { if (q.pointerId === held) held = null; });
  const pad = $('wheelpad'), knob = pad.querySelector('i'); let id = null, x0 = 0; const move = x => { const w = (pad.clientWidth - knob.offsetWidth) / 2, d = Math.max(-w, Math.min(w, x - x0)); input().touchSteer = d / w; knob.style.transform = `translateX(${d}px)`; pad.setAttribute('aria-valuenow', Math.round(100 * d / w)); };
  pad.addEventListener('pointerdown', e => { id = e.pointerId; x0 = e.clientX; pad.setPointerCapture(id); move(e.clientX); }); pad.addEventListener('pointermove', e => { if (e.pointerId === id) move(e.clientX); }); const end = e => { if (e.pointerId !== id) return; id = null; input().touchSteer = null; knob.style.transform = ''; pad.setAttribute('aria-valuenow', 0); }; pad.addEventListener('pointerup', end); pad.addEventListener('pointercancel', end);
  for (const [b, way] of [['trimout', 1], ['trimin', -1]]) { const set = v => () => { input().touchTrim = v; }; $(b).addEventListener('pointerdown', set(way)); for (const e of ['pointerup', 'pointercancel', 'pointerleave']) $(b).addEventListener(e, set(0)); }

  // ---- Readouts, eight times a second ----
  const field = {}; for (const k of ['speed', 'rpm', 'trim', 'gear', 'depth', 'keelword', 'heading', 'near', 'far']) field[k] = $(k); const shown = {}, put = (k, v) => { if (shown[k] !== v) { shown[k] = v; field[k].textContent = v; } }; let last = 0, under, state = 'deep', stuck = 0;
  const read = dt => {
    const s = game.boat.state, t = c().throttle; put('speed', String(Math.round(s.speed * 3.6))); put('rpm', String(Math.round(s.rpm / 50) * 50)); put('trim', String(Math.round(c().trim * 100))); put('gear', !engineOn ? 'Engine off' : t > 0 ? 'Ahead' : t < 0 ? 'Astern' : 'Neutral'); if (document.activeElement !== lever) lever.value = Math.round(t * 100);
    put('heading', compass(s.heading)); const p = lake.towards(s.pos[0], s.pos[2]); if (p) { put('near', p.name); put('far', p.distance < 50 ? 'here' : `${metres(p.distance)}, ${compass(p.bearing)}`); }
    const d = s.depthUnder < 500 ? Math.max(0, s.depthUnder) : NaN, hard = (s.aground ?? 0) > (state === 'aground' ? 0.05 : 0.25); under = !(Math.abs(d - under) < 5) ? d : under + (d - under) * Math.min(1, dt / 0.4);      // waves lift and drop her: the figure follows calmly
    const now = hard ? 'aground' : under < (state === 'deep' ? SHALLOW : DEEP_AGAIN) ? 'shallow' : 'deep'; if (now !== state) { state = now; $('keel').dataset.state = now; } put('keelword', now === 'aground' ? 'Aground' : now === 'shallow' ? 'Shallow' : 'Under keel'); put('depth', hard || !Number.isFinite(under) ? '' : `${under.toFixed(under < 99.95 ? 1 : 0)} m`);
    stuck = hard ? stuck + dt : 0; const ground = stuck > 0.7 && s.speed < 2; if (ground !== line.ground) { line.ground = ground; show(); }
  };
  const frame = dt => { const now = performance.now(), s = game.boat.state, grown = trail.add(s.pos[0], s.pos[2], now); if (!$('hud').hidden && $('chart').hidden) mini.update(s.pos[0], s.pos[2], s.heading, now, grown); big.update(s.pos[0], s.pos[2], s.heading, grown); last += dt; if (last < 0.12) return; read(last); last = 0; };
  const attach = (g, want = wanted) => {
    game = g; wanted = want; game.audio.setVolume(vol.value / 100); const on = game.input.on; on.KeyC = () => started && next(); VIEWS.forEach((v, i) => { on['Digit' + (i + 1)] = () => started && view(v); }); on.KeyH = () => { if (started && $('chart').hidden) $('hud').hidden = !$('hud').hidden; };
    on.KeyM = () => { if (started || !$('chart').hidden) chart($('chart').hidden, true); }; on.Escape = () => { if (!$('chart').hidden) chart(false, true); else if (started) panel($('panel').hidden, true); };
    game.onFrame = frame; game.cover?.(!$('chart').hidden); read(0.12); showQuality();
  };
  attach(first); $('from').hidden = false; say('Ready to cast off'); $('go').hidden = false; $('go').focus({ preventScroll: true });
  return { attach, busy: busyWith, view, goTo, chart, refloat, maps: { mini, big, sheet, trail }, dispose() { clearTimeout(wordTimer); mini.dispose(); big.dispose(); } };
}
