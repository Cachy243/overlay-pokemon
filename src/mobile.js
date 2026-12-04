// ===== Esmeralda Overlay (Android): emulador + overlay + ajustes + shaders =====
const $ = s => document.querySelector(s);
const NATIVE = window.AndroidApp || null;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// ---------- Utilidades ----------
const DB = (() => {
  let p;
  const open = () => p || (p = new Promise((res, rej) => {
    const r = indexedDB.open('pkov', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (mode, fn) => { const db = await open(); return new Promise((res, rej) => { const t = db.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); };
  return { get: k => tx('readonly', s => s.get(k)), set: (k, v) => tx('readwrite', s => { s.put(v, k); }) };
})();
function toB64(buf) { const u = new Uint8Array(buf); let s = ''; for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
function fromB64(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; }
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1800); }

async function unzipGba(buf) {
  const u = new Uint8Array(buf), dv = new DataView(buf);
  for (let p = 0; p + 30 < u.length;) {
    if (dv.getUint32(p, true) !== 0x04034b50) break;
    const method = dv.getUint16(p + 8, true), flags = dv.getUint16(p + 6, true);
    let csize = dv.getUint32(p + 18, true);
    const nlen = dv.getUint16(p + 26, true), xlen = dv.getUint16(p + 28, true);
    const name = new TextDecoder().decode(u.subarray(p + 30, p + 30 + nlen));
    const start = p + 30 + nlen + xlen;
    if ((flags & 8) && csize === 0) {
      for (let q = u.length - 22; q >= 0; q--) if (dv.getUint32(q, true) === 0x06054b50) {
        let c = dv.getUint32(q + 16, true);
        for (let n = 0; n < dv.getUint16(q + 10, true); n++) {
          const cn = new TextDecoder().decode(u.subarray(c + 46, c + 46 + dv.getUint16(c + 28, true)));
          if (cn === name) { csize = dv.getUint32(c + 20, true); break; }
          c += 46 + dv.getUint16(c + 28, true) + dv.getUint16(c + 30, true) + dv.getUint16(c + 32, true);
        }
        break;
      }
    }
    const data = u.slice(start, start + csize);
    if (/\.gba$/i.test(name)) {
      if (method === 0) return data.buffer;
      if (method === 8) return await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      throw new Error('El .zip usa una compresión que no puedo abrir. Descomprímelo y elige el .gba.');
    }
    p = start + csize + ((flags & 8) ? 16 : 0);
  }
  throw new Error('No encontré un archivo .gba dentro del .zip.');
}

// ---------- Ajustes ----------
const DEFAULTS = {
  speed: 1, turbo: 3, turboMode: 'hold', muteFast: true, showFps: false,
  scale: 'fit', filter: 'nearest', gbaColor: false, bright: 100, contrast: 100, sat: 100,
  shader: 'none',
  touch: 'auto', touchOpacity: 45, touchSize: 100, swapAB: false,
  panelSide: 'right', panelMode: 'side', panelWidth: 38, panelOpacity: 92, panelBattle: true,
  volume: 80, sound: true,
};
const S = (() => { try { return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem('pkov.settings') || '{}')); } catch (e) { return Object.assign({}, DEFAULTS); } })();
function saveSettings() { try { localStorage.setItem('pkov.settings', JSON.stringify(S)); } catch (e) {} }
let customShaders = (() => { try { return JSON.parse(localStorage.getItem('pkov.shaders') || '[]'); } catch (e) { return []; } })();
function saveCustomShaders() { try { localStorage.setItem('pkov.shaders', JSON.stringify(customShaders)); } catch (e) { toast('No hay espacio para más shaders'); } }
const allShaders = () => BUILTIN_SHADERS.concat(customShaders.map(c => Object.assign({ custom: true, desc: 'Tuyo' }, c)));

// ---------- Emulador ----------
let gba = null, ROM = null, R = null, code = '', renderer = null, skipRender = false;
let running = false, paused = false, menuOpen = false, turboOn = false, turboToggle = false, appHidden = false;

async function initEmu() {
  const bios = await (await fetch('gbajs/resources/bios.bin')).arrayBuffer();
  GameBoyAdvanceKeypad.prototype.registerHandlers = function () {};
  GameBoyAdvanceKeypad.prototype.pollGamepads = function () {};
  gba = new GameBoyAdvance();
  gba.keypad.eatInput = false;
  gba.setLogger((level, err) => console.warn('GBA', level, err));
  gba.logLevel = gba.LOG_ERROR;
  gba.setCanvasDirect($('#src'));
  gba.setBios(bios);
  gba.retrieveSavedata = () => false;
  gba.storeSavedata = () => persistSave();
  // Saltar el dibujo de cuadros que no se ven (clave para que el turbo vaya fluido)
  const rp = gba.video.renderPath, drawLine = rp.drawScanline;
  rp.drawScanline = function (y) { if (!skipRender) drawLine.call(this, y); };
  renderer = new Renderer($('#gl'), () => rp.pixelData);
  if (renderer.gl) gba.video.finishDraw = function () { if (!skipRender) renderer.markFrame(); };
  else { const fd = gba.video.finishDraw; gba.video.finishDraw = function (px) { if (!skipRender) { fd.call(this, px); renderer.markFrame(); } }; renderer.src = $('#src'); }
  applyImage();
  applyShader(S.shader, true);
}

let saveTimer = null;
function persistSave() {
  if (!gba || !gba.mmu.save || !code) return;
  const buf = gba.mmu.save.buffer.slice(0);
  DB.set('sav:' + code, buf).catch(e => console.warn(e));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { NATIVE && NATIVE.backupSave(code + '.sav', toB64(buf)); } catch (e) {} }, 400);
}
function applySave(buf) {
  if (!gba.mmu.save) return false;
  const size = gba.mmu.save.buffer.byteLength, copy = new ArrayBuffer(size);
  new Uint8Array(copy).set(new Uint8Array(buf).subarray(0, size));
  if (buf.byteLength < size) new Uint8Array(copy).fill(0xFF, buf.byteLength);
  gba.setSavedata(copy);
  return true;
}

async function startRom(buf, remember) {
  if (new Uint8Array(buf)[0] === 0x50 && new Uint8Array(buf)[1] === 0x4B) buf = await unzipGba(buf);
  if (!gba.setRom(buf)) throw new Error('Ese archivo no parece una ROM de GBA.');
  ROM = new Uint8Array(buf);
  code = gba.mmu.cart.code || 'ROM';
  if (remember) await DB.set('rom', buf);
  let sav = await DB.get('sav:' + code);
  if (!sav && NATIVE) { try { const b = NATIVE.loadBackup(code + '.sav'); if (b) sav = fromB64(b); } catch (e) {} }
  if (sav) applySave(sav);
  R = null; spriteCache.clear(); last.zoneKey = last.battleKey = null;
  try { R = parseRom(ROM); $('#warnArea').innerHTML = R.warnings.length ? `<div class="msg warn">${R.warnings.map(esc).join('<br>')}</div>` : ''; }
  catch (e) { $('#warnArea').innerHTML = `<div class="msg warn">El panel no pudo leer esta ROM: ${esc(e.message)}<br>El juego funciona igual.</div>`; }
  $('#start').style.display = 'none';
  running = true; paused = false;
  applyAudio();
  toast(sav ? 'Partida cargada ✔' : 'ROM cargada ✔');
}
function resetGame() {
  if (!running) return;
  const sav = gba.mmu.save ? gba.mmu.save.buffer.slice(0) : null;
  gba.setRom(ROM.buffer); if (sav) applySave(sav);
  last.zoneKey = last.battleKey = null; toast('Juego reiniciado');
}

// ---------- Bucle principal ----------
// Emula con un presupuesto de tiempo por pantalla: si el equipo no da para la velocidad pedida,
// baja la velocidad real con suavidad en vez de trabarse. En turbo solo se dibuja el último cuadro.
const FRAME = 1000 / 59.7275;
// costDraw = cuadro dibujado, costSkip = cuadro sin dibujar (turbo). Se miden por separado
// para no quedarse "atascado" en x1 cuando dibujar es lento.
let lastT = 0, acc = 0, fpsCount = 0, fpsT = 0, costDraw = 6, costSkip = 3, rafEMA = 16.7, realSpeed = 1;
function curSpeed() { return (turboOn || turboToggle) ? S.turbo : S.speed; }
function loop(t) {
  requestAnimationFrame(loop);
  pollGamepadAPI();
  const dt = Math.min(Math.max(t - lastT, 0), 50);
  rafEMA = rafEMA * 0.9 + dt * 0.1;
  lastT = t;
  const active = running && !paused && !menuOpen && !appHidden;
  if (active) {
    const sp = curSpeed();
    acc += dt * sp;
    const want = Math.floor(acc / FRAME);
    // Tiempo disponible por pantalla para emular (el resto es para dibujar y el sistema)
    // Normal: emular sin pasar de ~12 ms por pantalla. Turbo: se permite bajar la fluidez
    // de la pantalla (hasta ~30 fps) para emular muchos más cuadros.
    const budget = sp > 1 ? 28 : 12;
    let canDo = 1;
    if (budget > costDraw) canDo = 1 + Math.floor((budget - costDraw) / Math.max(costSkip, 0.2));
    const n = Math.min(want, canDo, 24);
    if (want > n) acc -= (want - n) * FRAME;
    try {
      for (let i = 0; i < n; i++) {
        skipRender = i < n - 1;
        const t0 = performance.now();
        gba.advanceFrame();
        const c = performance.now() - t0;
        if (skipRender) costSkip = costSkip * 0.9 + c * 0.1; else costDraw = costDraw * 0.9 + c * 0.1;
        acc -= FRAME; fpsCount++;
      }
    } catch (e) { console.error(e); toast('Error del emulador: ' + e.message); paused = true; }
    skipRender = false;
  } else acc = 0;
  if (renderer) renderer.draw();
  if (t - fpsT >= 1000) {
    const fps = fpsCount * 1000 / (t - fpsT); fpsCount = 0; fpsT = t;
    realSpeed = fps / 59.7275;
    $('#fps').textContent = Math.round(fps) + ' fps · x' + realSpeed.toFixed(1);
  }
  const sp = curSpeed();
  const tag = $('#speedTag');
  tag.style.display = running && sp !== 1 ? 'block' : 'none';
  tag.textContent = '⏩ x' + sp + (active && realSpeed < sp * 0.85 ? ' (real x' + realSpeed.toFixed(1) + ')' : '');
}

// ---------- Sonido ----------
let lastAudioOn = null;
function applyAudio() {
  if (!gba) return;
  gba.audio.masterVolume = S.volume / 100;
  const fast = curSpeed() !== 1;
  const on = running && S.sound && !paused && !menuOpen && !appHidden && !(fast && S.muteFast);
  if (on !== lastAudioOn) { gba.audio.pause(!on); lastAudioOn = on; }
}
function wakeAudio() { try { gba && gba.audio.context && gba.audio.context.state !== 'running' && gba.audio.context.resume(); } catch (e) {} }
['keydown', 'pointerdown'].forEach(ev => window.addEventListener(ev, wakeAudio, true));
setInterval(applyAudio, 250);

// ---------- Imagen ----------
function applyImage() {
  if (!renderer) return;
  renderer.setOptions({ scale: S.scale, filter: S.filter, gba: S.gbaColor, bright: S.bright / 100, contrast: S.contrast / 100, sat: S.sat / 100 });
}
function applyShader(id, quiet) {
  const sh = allShaders().find(s => s.id === id) || BUILTIN_SHADERS[0];
  try { renderer.setShader(sh); S.shader = sh.id; saveSettings(); if (!quiet) toast('Shader: ' + sh.name); return null; }
  catch (e) { if (!quiet) toast('Ese shader no funciona'); try { renderer.setShader(BUILTIN_SHADERS[0]); } catch (e2) {} S.shader = 'none'; return e.message; }
}

// ---------- Controles ----------
// Bits de la GBA: 0 A, 1 B, 2 Select, 3 Start, 4 Derecha, 5 Izquierda, 6 Arriba, 7 Abajo, 8 R, 9 L
const KC = { A: 96, B: 97, X: 99, Y: 100, L1: 102, R1: 103, L2: 104, R2: 105, L3: 106, R3: 107, START: 108, SELECT: 109, MODE: 110, UP: 19, DOWN: 20, LEFT: 21, RIGHT: 22, CENTER: 23 };
const pressed = new Set();
let axisMask = 0, touchMask = 0, kbMask = 0, nativeSeen = false;
function gameMaskFromPressed() {
  let m = 0;
  const a = S.swapAB ? 1 : 0, b = S.swapAB ? 0 : 1;
  if (pressed.has(KC.A) || pressed.has(KC.CENTER)) m |= 1 << a;
  if (pressed.has(KC.B)) m |= 1 << b;
  if (pressed.has(KC.SELECT)) m |= 1 << 2;
  if (pressed.has(KC.START)) m |= 1 << 3;
  if (pressed.has(KC.RIGHT)) m |= 1 << 4;
  if (pressed.has(KC.LEFT)) m |= 1 << 5;
  if (pressed.has(KC.UP)) m |= 1 << 6;
  if (pressed.has(KC.DOWN)) m |= 1 << 7;
  if (pressed.has(KC.R1)) m |= 1 << 8;
  if (pressed.has(KC.L1)) m |= 1 << 9;
  return m;
}
function applyKeys() {
  if (!gba) return;
  const m = menuOpen ? 0 : (gameMaskFromPressed() | axisMask | touchMask | kbMask);
  gba.keypad.currentDown = 0x3FF & ~m;
}
function setTouchVisible(v) { document.body.classList.toggle('touch-on', v); }
function updateTouchMode(src) {
  if (S.touch === 'on') setTouchVisible(true);
  else if (S.touch === 'off') setTouchVisible(false);
  else if (src === 'pad') setTouchVisible(false);
  else if (src === 'touch') setTouchVisible(true);
}

function padButton(code, down) {
  if (down) pressed.add(code); else pressed.delete(code);
  updateTouchMode('pad');
  if (down) wakeAudio();
  // Atajos
  if (down && (code === KC.MODE || code === KC.L3 || (code === KC.START && pressed.has(KC.SELECT)) || (code === KC.SELECT && pressed.has(KC.START)))) {
    pressed.delete(KC.START); pressed.delete(KC.SELECT);
    toggleMenu(); applyKeys(); return;
  }
  if (menuOpen) { if (down) menuNav(code); applyKeys(); return; }
  if (code === KC.R2) { if (S.turboMode === 'hold') turboOn = down; else if (down) { turboToggle = !turboToggle; toast(turboToggle ? 'Turbo activado' : 'Turbo desactivado'); } }
  if (down && (code === KC.Y || code === KC.L2 || code === KC.R3)) togglePanel();
  applyKeys();
}
window.nativePad = (code, down) => { nativeSeen = true; padButton(code, down); };
window.nativeBack = () => { if (menuOpen) closeMenu(); else openMenu(); };
let trigL = false, trigR = false;
window.nativeAxes = (x, y, hx, hy, lt, rt) => {
  nativeSeen = true;
  let m = 0;
  const dz = 0.5;
  if (x > dz || hx > 0.5) m |= 1 << 4; if (x < -dz || hx < -0.5) m |= 1 << 5;
  if (y < -dz || hy < -0.5) m |= 1 << 6; if (y > dz || hy > 0.5) m |= 1 << 7;
  if (menuOpen) {
    const changed = m & ~axisMask;
    if (changed & (1 << 6)) menuNav(KC.UP); if (changed & (1 << 7)) menuNav(KC.DOWN);
    if (changed & (1 << 5)) menuNav(KC.LEFT); if (changed & (1 << 4)) menuNav(KC.RIGHT);
  }
  if (m) updateTouchMode('pad');
  axisMask = m;
  const l = lt > 0.5, r = rt > 0.5;
  if (l !== trigL) { trigL = l; padButton(KC.L2, l); }
  if (r !== trigR) { trigR = r; padButton(KC.R2, r); }
  applyKeys();
};
window.nativeLifecycle = state => {
  appHidden = state === 'pause';
  if (appHidden) { persistSave(); pressed.clear(); axisMask = touchMask = kbMask = 0; turboOn = false; applyKeys(); }
  applyAudio();
};
document.addEventListener('visibilitychange', () => window.nativeLifecycle(document.hidden ? 'pause' : 'resume'));

// Mando por Gamepad API (si el mando no llega por Android)
const GP_MAP = { 0: KC.A, 1: KC.B, 2: KC.X, 3: KC.Y, 4: KC.L1, 5: KC.R1, 6: KC.L2, 7: KC.R2, 8: KC.SELECT, 9: KC.START, 10: KC.L3, 11: KC.R3, 12: KC.UP, 13: KC.DOWN, 14: KC.LEFT, 15: KC.RIGHT, 16: KC.MODE };
const gpPrev = {};
function pollGamepadAPI() {
  if (nativeSeen || !navigator.getGamepads) return;
  for (const gp of navigator.getGamepads()) {
    if (!gp) continue;
    for (const [i, kc] of Object.entries(GP_MAP)) {
      const b = gp.buttons[i]; const v = !!(b && (b.pressed || b.value > 0.5));
      const k = gp.index + ':' + i;
      if (v !== !!gpPrev[k]) { gpPrev[k] = v; padButton(kc, v); }
    }
    const ax = gp.axes || [];
    let m = 0;
    if (ax[0] > 0.5) m |= 1 << 4; if (ax[0] < -0.5) m |= 1 << 5; if (ax[1] < -0.5) m |= 1 << 6; if (ax[1] > 0.5) m |= 1 << 7;
    if (m !== axisMask) {
      if (menuOpen) { const c = m & ~axisMask; if (c & 64) menuNav(KC.UP); if (c & 128) menuNav(KC.DOWN); if (c & 32) menuNav(KC.LEFT); if (c & 16) menuNav(KC.RIGHT); }
      axisMask = m; applyKeys();
    }
  }
}

// Teclado (para probar en PC)
const KEYS = { ArrowUp: KC.UP, ArrowDown: KC.DOWN, ArrowLeft: KC.LEFT, ArrowRight: KC.RIGHT, KeyX: KC.A, KeyZ: KC.B, Enter: KC.START, Backspace: KC.SELECT, KeyA: KC.L1, KeyS: KC.R1, Space: KC.R2, KeyH: KC.Y, Escape: KC.MODE };
window.addEventListener('keydown', e => { const k = KEYS[e.code]; if (k === undefined || e.repeat) return; e.preventDefault(); padButton(k, true); });
window.addEventListener('keyup', e => { const k = KEYS[e.code]; if (k === undefined) return; e.preventDefault(); padButton(k, false); });

// Controles táctiles
const touchPtr = new Map();
function dpadBits(el, x, y) {
  const r = el.getBoundingClientRect();
  const dx = (x - (r.left + r.width / 2)) / (r.width / 2), dy = (y - (r.top + r.height / 2)) / (r.height / 2);
  if (Math.hypot(dx, dy) < 0.22) return 0;
  const ang = Math.atan2(dy, dx) * 180 / Math.PI; // 0 = derecha, 90 = abajo
  let m = 0;
  if (ang > -67.5 && ang < 67.5) m |= 1 << 4;
  if (ang > 112.5 || ang < -112.5) m |= 1 << 5;
  if (ang < -22.5 && ang > -157.5) m |= 1 << 6;
  if (ang > 22.5 && ang < 157.5) m |= 1 << 7;
  return m;
}
function recalcTouch() {
  let m = 0;
  document.querySelectorAll('#touch .tb').forEach(el => el.classList.remove('on'));
  for (const t of touchPtr.values()) {
    if (t.k === 'dpad') m |= t.bits;
    else if (t.k !== 'turbo') { const bit = +t.k; m |= 1 << (S.swapAB && bit < 2 ? 1 - bit : bit); }
    t.el.classList.add('on');
  }
  touchMask = m; applyKeys();
}
document.querySelectorAll('#touch .tb').forEach(el => {
  el.addEventListener('pointerdown', e => {
    e.preventDefault(); el.setPointerCapture(e.pointerId); wakeAudio();
    const k = el.dataset.k;
    if (k === 'turbo') { turboToggle = !turboToggle; toast(turboToggle ? 'Turbo activado' : 'Turbo desactivado'); }
    touchPtr.set(e.pointerId, { k, el, bits: k === 'dpad' ? dpadBits(el, e.clientX, e.clientY) : 0 });
    recalcTouch();
  });
  el.addEventListener('pointermove', e => { const t = touchPtr.get(e.pointerId); if (t && t.k === 'dpad') { const b = dpadBits(el, e.clientX, e.clientY); if (b !== t.bits) { t.bits = b; recalcTouch(); } } });
  const up = e => { if (touchPtr.delete(e.pointerId)) recalcTouch(); };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
});
$('#gameBox').addEventListener('pointerdown', () => updateTouchMode('touch'));
function applyTouchLook() {
  document.documentElement.style.setProperty('--tc', S.touchOpacity / 100);
  document.documentElement.style.setProperty('--ts', S.touchSize / 100);
  updateTouchMode(S.touch === 'auto' ? (nativeSeen ? 'pad' : 'touch') : null);
}

// ---------- Panel ----------
let panelAuto = false;
function applyPanel() {
  document.body.classList.toggle('panel-left', S.panelSide === 'left');
  document.body.classList.toggle('panel-float', S.panelMode === 'float');
  document.documentElement.style.setProperty('--pw', S.panelWidth + 'vw');
  document.documentElement.style.setProperty('--po', S.panelOpacity / 100);
}
function setPanel(open) { document.body.classList.toggle('panel-open', open); try { localStorage.setItem('pkov.panel', open ? '1' : '0'); } catch (e) {} }
function togglePanel() { panelAuto = false; setPanel(!document.body.classList.contains('panel-open')); }
$('#fabPanel').onclick = togglePanel;
$('#closePanel').onclick = () => setPanel(false);

const SB1_PTR = 0x03005D8C, SB2_PTR = 0x03005D90, MAP_HEADER = 0x02037318, MAIN_FLAGS = 0x030026F9, BATTLE_TYPE = 0x02022FEC, BATTLE_MONS = 0x02024084;
const ewram = p => p >= 0x02000000 && p < 0x02040000;
function readState() {
  const m = gba.mmu;
  const r8 = a => m.load8(a) & 0xFF, r16 = a => m.load16(a) & 0xFFFF, r32 = a => m.load32(a) >>> 0;
  const sb1 = r32(SB1_PTR), sb2 = r32(SB2_PTR);
  const e = BATTLE_MONS + 0x58, btype = r32(BATTLE_TYPE);
  const owned = new Uint8Array(52);
  if (ewram(sb2)) for (let i = 0; i < 52; i++) owned[i] = r8(sb2 + 0x28 + i);
  return {
    group: ewram(sb1) ? r8(sb1 + 4) : -1, num: ewram(sb1) ? r8(sb1 + 5) : -1,
    mapsec: r8(MAP_HEADER + 0x14), mapType: r8(MAP_HEADER + 0x17),
    battle: (r8(MAIN_FLAGS) & 2) !== 0, trainer: (btype & 8) !== 0, safari: (btype & 128) !== 0,
    enemy: { species: r16(e), hp: r16(e + 0x28), maxhp: r16(e + 0x2C), level: r8(e + 0x2A), status: r32(e + 0x4C) },
    owned,
  };
}
let last = { zoneKey: null, battleKey: null, inBattle: false }, spriteCache = new Map(), owned = new Uint8Array(52);
function sprite(s) {
  if (spriteCache.has(s)) return spriteCache.get(s);
  let url = '';
  const px = R.spriteData(s);
  if (px) { const c = document.createElement('canvas'); c.width = c.height = 64; c.getContext('2d').putImageData(new ImageData(px, 64, 64), 0, 0); url = c.toDataURL(); }
  spriteCache.set(s, url);
  return url;
}
const isOwned = s => { const n = natDex(s); return n > 0 && (owned[(n - 1) >> 3] >> ((n - 1) & 7)) & 1; };
const typeTags = s => [...new Set(R.stats(s).types)].map(x => `<span class="tp" style="background:${TYPE_COLORS[x] || '#555'}">${TYPES[x] || '?'}</span>`).join('');
function renderZone(st) {
  const zone = R.zone(st.group, st.num);
  $('#zone').textContent = R.mapNames[st.mapsec] || `Mapa ${st.group}-${st.num}`;
  $('#sub').textContent = zone.length ? `Mapa ${st.group}-${st.num}` : `Mapa ${st.group}-${st.num} · sin Pokémon salvajes`;
  let h = '';
  for (const m of zone) {
    h += `<h2>${m.icon} ${m.name} <small>· tasa ${m.rate}</small></h2><div class="grid">`;
    for (const p of m.mons) {
      h += `<div class="card"><img src="${sprite(p.species)}" alt=""><div class="info">
        <div class="nm">${esc(R.name(p.species))} <span class="dex">#${String(natDex(p.species)).padStart(3, '0')}</span>${isOwned(p.species) ? '<span class="own">✔</span>' : ''}</div>
        <div>${typeTags(p.species)}</div>
        <div class="row"><span>Nv. ${p.min === p.max ? p.min : p.min + '–' + p.max}</span><span class="pct">${p.pct}%</span></div>
        <div class="bar"><i style="width:${p.pct}%"></i></div></div></div>`;
    }
    h += '</div>';
  }
  if (!zone.length) h = `<div class="msg">No hay Pokémon salvajes en esta zona.</div>`;
  $('#zoneArea').innerHTML = h;
}
function renderBattle(st) {
  const el = $('#battleArea');
  const e = st.enemy, s = e.species;
  if (!st.battle || !s || s > 411 || !e.maxhp) { el.innerHTML = ''; return; }
  if (st.trainer) { el.innerHTML = `<div class="battle"><b>⚔️ Combate contra entrenador</b> — no se puede capturar a ${esc(R.name(s))}.</div>`; return; }
  const stt = R.stats(s), stName = STATUS_NAMES(e.status);
  const hpPct = e.hp / e.maxhp * 100;
  const hpCol = hpPct > 50 ? 'var(--acc)' : hpPct > 20 ? 'var(--warn)' : 'var(--bad)';
  const own = isOwned(s);
  let h = `<div class="battle"><div class="bhead"><img class="spr" src="${sprite(s)}" alt=""><div style="flex:1">
    <div class="nm" style="font-size:16px">${esc(R.name(s))} <span class="dex">Nv. ${e.level}</span>${own ? '<span class="own">✔</span>' : ''}${stName ? `<span class="st">${stName}</span>` : ''}</div>
    <div>${typeTags(s)} <span class="note">Ratio ${stt.catchRate}</span></div>
    <div class="row"><span>PS ${e.hp} / ${e.maxhp}</span><span>${Math.round(hpPct)}%</span></div>
    <div class="bar"><i style="width:${hpPct}%;background:${hpCol}"></i></div></div></div>
    <div class="balls"><div class="ball">Master Ball <b style="color:var(--acc)">100%</b></div>`;
  for (const [name, mul, note] of balls({ types: stt.types, level: e.level, owned: own, underwater: st.mapType === 5, safari: st.safari })) {
    const c = catchChance(stt.catchRate, mul, e.maxhp, e.hp, e.status) * 100;
    const col = c >= 60 ? 'var(--acc)' : c >= 25 ? 'var(--warn)' : 'var(--bad)';
    h += `<div class="ball">${name} <b style="color:${col}">${c >= 99.95 ? '100' : c.toFixed(1)}%</b><div class="bar" style="margin:3px 0 1px"><i style="width:${c}%;background:${col}"></i></div>${note ? `<div class="note">${note}</div>` : ''}</div>`;
  }
  el.innerHTML = h + '</div></div>';
}
function overlayTick() {
  if (!running || !R || appHidden) return;
  try {
    const st = readState();
    owned = st.owned;
    const ok = st.group >= 0 && st.num >= 0;
    const zk = ok ? st.group + ':' + st.num + ':' + Array.from(owned).join(',') : 'none';
    if (zk !== last.zoneKey) {
      last.zoneKey = zk;
      if (ok) renderZone(st); else { $('#zone').textContent = 'Esperando…'; $('#sub').textContent = 'Entra a tu partida'; $('#zoneArea').innerHTML = ''; }
    }
    const inWild = st.battle && !st.trainer && st.enemy.species > 0 && st.enemy.species <= 411 && st.enemy.maxhp > 0;
    if (S.panelBattle && inWild !== last.inBattle) {
      if (inWild && !document.body.classList.contains('panel-open')) { setPanel(true); panelAuto = true; }
      if (!inWild && panelAuto) { setPanel(false); panelAuto = false; }
    }
    last.inBattle = inWild;
    const bk = st.battle ? JSON.stringify(st.enemy) + st.trainer + zk : 'none';
    if (bk !== last.battleKey) { last.battleKey = bk; renderBattle(st); }
  } catch (e) { console.warn(e); }
}
setInterval(overlayTick, 300);

// ---------- Menú ----------
const TABS = [
  ['juego', '▶ Juego'], ['vel', '⏩ Velocidad'], ['img', '🖼 Imagen'], ['shader', '✨ Shaders'],
  ['ctrl', '🎮 Controles'], ['panel', '📋 Panel'], ['sonido', '🔊 Sonido'],
];
let curTab = 'juego', focusCol = 'tabs', focusIdx = 0, shaderErr = '', pasteOpen = false;
const seg = (key, label, hint, options) => ({ t: 'seg', key, label, hint, options });
const range = (key, label, hint, min, max, step, fmt) => ({ t: 'range', key, label, hint, min, max, step, fmt: fmt || (v => v) });
const btn = (label, action, hint) => ({ t: 'btn', label, action, hint });
const yesno = [[true, 'Sí'], [false, 'No']];
function tabItems(tab) {
  switch (tab) {
    case 'juego': return [
      btn('▶ Continuar', closeMenu),
      ...(updateInfo ? [btn('⬇ Actualizar a la versión ' + updateInfo.n, doUpdate, 'Tu partida se guarda antes de actualizar')] : []),
      btn('🔄 Buscar actualizaciones', () => checkUpdate(true), 'Versión instalada: ' + (NATIVE ? NATIVE.versionCode() : '—')),
      btn('📂 Elegir otra ROM', () => $('#fRom').click()),
      btn('⬆ Importar partida (.sav)', () => { if (!running) return toast('Primero carga la ROM'); $('#fSav').click(); }, 'Trae tu partida de mGBA u otro emulador'),
      btn('⬇ Exportar partida (.sav)', exportSav, 'Se guarda en Descargas/EsmeraldaOverlay'),
      btn('🔄 Reiniciar juego', () => { resetGame(); closeMenu(); }),
      btn('🚪 Salir de la app', () => { persistSave(); setTimeout(() => NATIVE ? NATIVE.exitApp() : toast('Cierra la pestaña'), 300); }),
    ];
    case 'vel': return [
      seg('speed', 'Velocidad normal', 'Velocidad del juego todo el tiempo', [[1, '1x'], [1.5, '1.5x'], [2, '2x'], [3, '3x'], [4, '4x']]),
      seg('turbo', 'Velocidad del turbo', 'Con R2 o el botón ⏩', [[2, '2x'], [3, '3x'], [4, '4x'], [6, '6x'], [8, '8x']]),
      seg('turboMode', 'Botón R2', '', [['hold', 'Mantener'], ['toggle', 'Activar/Desactivar']]),
      seg('muteFast', 'Silenciar al acelerar', 'Evita que el sonido se escuche raro', yesno),
      seg('showFps', 'Mostrar FPS', '', yesno),
    ];
    case 'img': return [
      seg('scale', 'Tamaño de la imagen', '', [['fit', 'Ajustar'], ['int', 'Entera (nítida)'], ['stretch', 'Estirar']]),
      seg('filter', 'Filtro', 'Algunos shaders usan su propio filtro', [['nearest', 'Nítido'], ['linear', 'Suave']]),
      seg('gbaColor', 'Colores de GBA real', 'Colores más apagados como la consola', yesno),
      range('bright', 'Brillo', '', 50, 150, 5, v => v + '%'),
      range('contrast', 'Contraste', '', 50, 150, 5, v => v + '%'),
      range('sat', 'Saturación', '', 0, 200, 10, v => v + '%'),
      btn('↺ Restablecer imagen', () => { Object.assign(S, { scale: 'fit', filter: 'nearest', gbaColor: false, bright: 100, contrast: 100, sat: 100 }); saveSettings(); applyImage(); renderMenu(); }),
    ];
    case 'shader': {
      const items = allShaders().map(s => ({ t: 'shader', s }));
      items.push(btn('➕ Añadir shader desde archivo (.glsl)', () => $('#fShader').click(), 'Shaders de RetroArch de una sola pasada o del formato simple'));
      items.push(btn(pasteOpen ? '✕ Cerrar editor' : '✍️ Pegar código de shader', () => { pasteOpen = !pasteOpen; renderMenu(); }));
      const cur = customShaders.find(c => c.id === S.shader);
      if (cur) items.push(btn('🗑 Borrar "' + cur.name + '"', () => { customShaders = customShaders.filter(c => c.id !== cur.id); saveCustomShaders(); applyShader('none', true); renderMenu(); }));
      return items;
    }
    case 'ctrl': return [
      seg('touch', 'Controles táctiles', 'Automático: se ocultan al usar el mando', [['auto', 'Auto'], ['on', 'Siempre'], ['off', 'Nunca']]),
      range('touchOpacity', 'Opacidad táctil', '', 10, 100, 5, v => v + '%'),
      range('touchSize', 'Tamaño táctil', '', 60, 150, 5, v => v + '%'),
      seg('swapAB', 'Intercambiar A y B', 'Si los botones se sienten al revés', yesno),
      { t: 'info', html: `<div class="kv"><b>Menú</b><span>Select + Start, L3, o botón Atrás</span><b>Panel Pokémon</b><span>Y, L2 o R3</span><b>Turbo</b><span>R2</span><b>En el menú</b><span>Cruceta para moverte · A elegir · B volver</span></div>` },
    ];
    case 'panel': return [
      seg('panelSide', 'Lado del panel', '', [['right', 'Derecha'], ['left', 'Izquierda']]),
      seg('panelMode', 'Modo', 'Al lado achica el juego; flotante va encima', [['side', 'Al lado'], ['float', 'Flotante']]),
      range('panelWidth', 'Ancho', '', 25, 60, 1, v => v + '%'),
      range('panelOpacity', 'Opacidad (flotante)', '', 40, 100, 5, v => v + '%'),
      seg('panelBattle', 'Abrir solo en combate salvaje', 'Se cierra al terminar el combate', yesno),
    ];
    case 'sonido': return [
      seg('sound', 'Sonido', '', yesno),
      range('volume', 'Volumen', '', 0, 100, 5, v => v + '%'),
    ];
  }
  return [];
}
function onSettingChange(key) {
  saveSettings();
  if (['scale', 'filter', 'gbaColor', 'bright', 'contrast', 'sat'].includes(key)) applyImage();
  if (['touch', 'touchOpacity', 'touchSize'].includes(key)) applyTouchLook();
  if (key.startsWith('panel')) applyPanel();
  if (key === 'showFps') $('#fps').style.display = S.showFps ? 'block' : 'none';
  if (key === 'swapAB') applyKeys();
  applyAudio();
}
let menuEls = [];
function renderMenu() {
  $('#tabs').innerHTML = TABS.map(([id, l]) => `<button data-tab="${id}" class="${id === curTab ? 'sel' : ''}">${l}</button>`).join('');
  $('#tabs').querySelectorAll('button').forEach(b => b.onclick = () => { curTab = b.dataset.tab; focusCol = 'content'; focusIdx = 0; renderMenu(); });
  const items = tabItems(curTab);
  const c = $('#menuContent');
  c.innerHTML = `<h3>${TABS.find(t => t[0] === curTab)[1]}</h3>`;
  menuEls = [];
  let shaderGrid = null;
  for (const it of items) {
    let el;
    if (it.t === 'seg') {
      el = document.createElement('div'); el.className = 'opt';
      el.innerHTML = `<div class="l">${it.label}${it.hint ? `<small>${it.hint}</small>` : ''}</div><div class="seg">${it.options.map(([v, l], i) => `<button data-i="${i}" class="${S[it.key] === v ? 'sel' : ''}">${l}</button>`).join('')}</div>`;
      el.querySelectorAll('button').forEach(b => b.onclick = () => { S[it.key] = it.options[+b.dataset.i][0]; onSettingChange(it.key); renderMenu(); });
      el._adj = d => { const i = it.options.findIndex(o => o[0] === S[it.key]); const n = (i + d + it.options.length) % it.options.length; S[it.key] = it.options[n][0]; onSettingChange(it.key); renderMenu(); };
      el._act = () => el._adj(1);
    } else if (it.t === 'range') {
      el = document.createElement('div'); el.className = 'opt';
      el.innerHTML = `<div class="l">${it.label}${it.hint ? `<small>${it.hint}</small>` : ''}</div><input type="range" min="${it.min}" max="${it.max}" step="${it.step}" value="${S[it.key]}"><span class="val">${it.fmt(S[it.key])}</span>`;
      const inp = el.querySelector('input'), val = el.querySelector('.val');
      inp.oninput = () => { S[it.key] = +inp.value; val.textContent = it.fmt(S[it.key]); onSettingChange(it.key); };
      el._adj = d => { S[it.key] = Math.min(it.max, Math.max(it.min, S[it.key] + d * it.step)); inp.value = S[it.key]; val.textContent = it.fmt(S[it.key]); onSettingChange(it.key); };
    } else if (it.t === 'btn') {
      el = document.createElement('div'); el.className = 'opt';
      el.innerHTML = `<div class="l"><button style="width:100%;text-align:left">${it.label}</button>${it.hint ? `<small style="margin-top:4px">${it.hint}</small>` : ''}</div>`;
      el.querySelector('button').onclick = it.action;
      el._act = it.action;
    } else if (it.t === 'shader') {
      if (!shaderGrid) { shaderGrid = document.createElement('div'); shaderGrid.className = 'shlist'; c.appendChild(shaderGrid); }
      el = document.createElement('button');
      el.className = S.shader === it.s.id ? 'sel' : '';
      el.innerHTML = `<b>${esc(it.s.name)}</b><br><small style="color:var(--dim)">${esc(it.s.desc || '')}</small>`;
      el.onclick = () => { shaderErr = applyShader(it.s.id) || ''; renderMenu(); };
      el._act = el.onclick;
      shaderGrid.appendChild(el); menuEls.push(el); continue;
    } else if (it.t === 'info') {
      el = document.createElement('div'); el.className = 'opt'; el.innerHTML = it.html; c.appendChild(el); continue;
    }
    c.appendChild(el); menuEls.push(el);
  }
  if (curTab === 'shader') {
    if (shaderErr) { const e = document.createElement('div'); e.className = 'err'; e.textContent = 'Error del shader:\n' + shaderErr; c.appendChild(e); }
    if (pasteOpen) {
      const w = document.createElement('div');
      w.innerHTML = `<p class="note">Pega un shader de RetroArch (.glsl de una pasada) o del formato simple: usa <b>Texture</b>, <b>vTexCoord</b>, <b>TextureSize</b>, <b>InputSize</b>, <b>OutputSize</b> y escribe <b>gl_FragColor</b>.</p>
        <input id="shName" placeholder="Nombre del shader" style="width:100%;margin-bottom:6px;padding:8px;border-radius:8px;border:1px solid #2d3242;background:#0b0d12;color:#fff">
        <textarea id="shCode" spellcheck="false">void main() {\n  vec3 c = texture2D(Texture, vTexCoord).rgb;\n  gl_FragColor = vec4(c.bgr, 1.0); // ejemplo: cambia colores\n}</textarea>
        <button id="shSave" style="margin-top:6px">💾 Probar y guardar</button>`;
      c.appendChild(w);
      $('#shSave').onclick = () => addCustomShader($('#shName').value || 'Mi shader', $('#shCode').value);
      menuEls.push($('#shSave')); $('#shSave')._act = $('#shSave').onclick;
    }
    const note = document.createElement('p'); note.className = 'note';
    note.innerHTML = 'Los presets de varias pasadas (.glslp) y los .slang no se pueden usar; elige el archivo .glsl de una sola pasada.';
    c.appendChild(note);
  }
  paintFocus();
}
function paintFocus() {
  document.querySelectorAll('#menu .focus').forEach(e => e.classList.remove('focus'));
  const list = focusCol === 'tabs' ? [...$('#tabs').children] : menuEls;
  if (!list.length) return;
  focusIdx = Math.max(0, Math.min(focusIdx, list.length - 1));
  const el = list[focusIdx];
  el.classList.add('focus');
  el.scrollIntoView({ block: 'nearest' });
}
function menuNav(code) {
  const tabsEls = [...$('#tabs').children];
  const list = focusCol === 'tabs' ? tabsEls : menuEls;
  const cur = list[focusIdx];
  const isShaderGrid = focusCol === 'content' && cur && cur.parentElement && cur.parentElement.classList.contains('shlist');
  const A = S.swapAB ? KC.B : KC.A, B = S.swapAB ? KC.A : KC.B;
  if (code === KC.UP) focusIdx = Math.max(0, focusIdx - (isShaderGrid ? 2 : 1));
  else if (code === KC.DOWN) focusIdx = Math.min(list.length - 1, focusIdx + (isShaderGrid ? 2 : 1));
  else if (code === KC.LEFT) {
    if (focusCol === 'content' && cur && cur._adj) cur._adj(-1);
    else if (isShaderGrid && focusIdx > 0 && menuEls[focusIdx - 1].parentElement === cur.parentElement && (focusIdx % 2)) focusIdx--;
    else { focusCol = 'tabs'; focusIdx = TABS.findIndex(t => t[0] === curTab); }
  } else if (code === KC.RIGHT) {
    if (focusCol === 'tabs') { focusCol = 'content'; focusIdx = 0; }
    else if (cur && cur._adj) cur._adj(1);
    else if (isShaderGrid) focusIdx = Math.min(list.length - 1, focusIdx + 1);
  } else if (code === A || code === KC.CENTER) {
    if (focusCol === 'tabs') { curTab = TABS[focusIdx][0]; focusCol = 'content'; focusIdx = 0; renderMenu(); return; }
    if (cur && cur._act) { const keep = focusIdx; cur._act(); focusIdx = keep; }
  } else if (code === B) {
    if (focusCol === 'content') { focusCol = 'tabs'; focusIdx = TABS.findIndex(t => t[0] === curTab); }
    else { closeMenu(); return; }
  } else if (code === KC.START) { closeMenu(); return; }
  if (focusCol === 'tabs' && (code === KC.UP || code === KC.DOWN)) { curTab = TABS[focusIdx][0]; renderMenu(); return; }
  paintFocus();
}
function openMenu() { focusCol = 'tabs'; focusIdx = TABS.findIndex(t => t[0] === curTab); menuOpen = true; pressed.clear(); turboOn = false; applyKeys(); persistSave(); $('#menu').classList.add('open'); renderMenu(); applyAudio(); }
function closeMenu() { menuOpen = false; $('#menu').classList.remove('open'); pasteOpen = false; applyAudio(); }
function toggleMenu() { menuOpen ? closeMenu() : openMenu(); }
$('#fabMenu').onclick = openMenu;

function addCustomShader(name, codeText) {
  const id = 'c' + Date.now();
  try { renderer.buildShader(codeText); }
  catch (e) { shaderErr = e.message; renderMenu(); toast('El shader tiene errores'); return; }
  customShaders.push({ id, name: name.slice(0, 40), code: codeText });
  saveCustomShaders();
  shaderErr = applyShader(id) || ''; pasteOpen = false; renderMenu();
}
$('#fShader').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  if (/\.(glslp|slangp|slang)$/i.test(f.name)) { shaderErr = 'Ese tipo de archivo no se puede usar. Elige un .glsl de una sola pasada.'; renderMenu(); return; }
  addCustomShader(f.name.replace(/\.[^.]+$/, ''), await f.text());
};

function exportSav() {
  if (!running || !gba.mmu.save) return toast('No hay partida');
  const name = (code || 'partida') + '-' + new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-') + '.sav';
  if (NATIVE) { const p = NATIVE.saveDownload(name, toB64(gba.mmu.save.buffer)); toast(p ? 'Guardado en ' + p : 'No pude exportar'); }
  else { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([gba.mmu.save.buffer])); a.download = name; a.click(); }
}
$('#fSav').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || !running) return;
  if (!confirm('¿Reemplazar tu partida actual con "' + f.name + '"? El juego se reiniciará.')) return;
  const sav = await f.arrayBuffer();
  await DB.set('sav:' + code, sav);
  gba.setRom(ROM.buffer); applySave(sav); persistSave();
  last.zoneKey = last.battleKey = null;
  toast('Partida importada ✔'); closeMenu();
};
$('#fRom').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { $('#startMsg').textContent = 'Cargando…'; await startRom(await f.arrayBuffer(), true); closeMenu(); }
  catch (err) { $('#startMsg').textContent = err.message; toast(err.message); }
};
$('#bRomStart').onclick = () => $('#fRom').click();

// ---------- Actualizaciones por internet (desde GitHub Releases) ----------
const REPO = 'Cachy243/overlay-pokemon';
let updateInfo = null, lastCheck = 0;
async function checkUpdate(manual) {
  if (!NATIVE || !NATIVE.startUpdate) { if (manual) toast('Las actualizaciones solo funcionan en la app de Android'); return; }
  lastCheck = Date.now();
  try {
    if (manual) toast('Buscando actualizaciones…');
    const r = await fetch('https://api.github.com/repos/' + REPO + '/releases?per_page=20', { cache: 'no-store' });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const list = await r.json();
    const cur = NATIVE.versionCode();
    let best = null;
    for (const rel of list) {
      const m = /^android-v(\d+)$/.exec(rel.tag_name || '');
      const asset = (rel.assets || []).find(a => a.name === 'EsmeraldaOverlay.apk');
      if (m && asset && !rel.draft && (!best || +m[1] > best.n)) best = { n: +m[1], url: asset.browser_download_url };
    }
    if (best && best.n > cur) {
      updateInfo = best;
      $('#updTxt').textContent = '🆕 Nueva versión ' + best.n + ' disponible';
      $('#upd').classList.add('show');
      if (menuOpen) renderMenu();
    } else if (manual) toast('Ya tienes la última versión (' + cur + ')');
  } catch (e) { if (manual) toast('Sin conexión para buscar actualizaciones'); }
}
function doUpdate() {
  if (!updateInfo) return checkUpdate(true);
  persistSave();
  $('#updTxt').textContent = 'Descargando… 0%';
  $('#updGo').style.display = 'none';
  $('#upd').classList.add('show');
  setTimeout(() => NATIVE.startUpdate(updateInfo.url), 500);
}
window.nativeUpdate = (state, pct) => {
  const t = $('#updTxt');
  $('#upd').classList.add('show');
  if (state === 'bajando') t.textContent = 'Descargando… ' + pct + '%';
  else if (state === 'instalar') { t.textContent = 'Toca "Actualizar" en la ventana de Android'; $('#updGo').style.display = ''; }
  else if (state === 'permiso') { t.textContent = 'Activa "Permitir de esta fuente" y vuelve a tocar Actualizar'; $('#updGo').style.display = ''; }
  else { t.textContent = 'No se pudo descargar. Revisa tu internet.'; $('#updGo').style.display = ''; }
};
$('#updGo').onclick = doUpdate;
$('#updLater').onclick = () => $('#upd').classList.remove('show');
document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - lastCheck > 30 * 60 * 1000) checkUpdate(false); });

// ---------- Inicio ----------
(async () => {
  applyPanel(); applyTouchLook();
  $('#fps').style.display = S.showFps ? 'block' : 'none';
  try { if (localStorage.getItem('pkov.panel') === '1') setPanel(true); } catch (e) {}
  try { await initEmu(); }
  catch (e) { $('#startMsg').textContent = 'No pude iniciar el emulador: ' + e.message; return; }
  requestAnimationFrame(t => { lastT = fpsT = t; loop(t); });
  setTimeout(() => checkUpdate(false), 4000);
  try {
    const rom = await DB.get('rom');
    if (rom) { $('#startMsg').textContent = 'Cargando tu ROM…'; await startRom(rom, false); }
  } catch (e) { $('#startMsg').textContent = 'Elige tu ROM otra vez (' + e.message + ')'; }
})();
