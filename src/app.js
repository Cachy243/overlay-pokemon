// ===== App: emulador GBA (GBA.js) + overlay de Pokémon Esmeralda =====
const $ = s => document.querySelector(s);
const PY = () => window.pywebview && window.pywebview.api;
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---------- Guardado interno (IndexedDB) ----------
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

function toB64(buf) {
  const u = new Uint8Array(buf); let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(b64) { const s = atob(b64); const u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return u.buffer; }

let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1800); }

// ---------- Leer .zip (para ROMs comprimidas) ----------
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
      // tamaño en el directorio central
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

// ---------- Emulador ----------
let gba = null, BIOS = null, ROM = null, R = null, code = '';
let running = false, paused = false, fastKey = false, fastBtn = false, muted = false;
let keyMask = 0, padMask = 0;

async function initEmu() {
  BIOS = await (await fetch('gbajs/resources/bios.bin')).arrayBuffer();
  // Usamos nuestro propio teclado y mando (GBA.js usa otro mapeo)
  GameBoyAdvanceKeypad.prototype.registerHandlers = function () {};
  GameBoyAdvanceKeypad.prototype.pollGamepads = function () {};
  gba = new GameBoyAdvance();
  gba.keypad.eatInput = false;
  gba.setLogger((level, err) => console.warn('GBA', level, err));
  gba.logLevel = gba.LOG_ERROR;
  gba.setCanvasDirect($('#screen'));
  gba.setBios(BIOS);
  // Guardado de la partida: lo hacemos nosotros (IndexedDB + archivo en disco)
  gba.retrieveSavedata = () => false;
  gba.storeSavedata = () => { persistSave(); };
}

let saveTimer = null;
function persistSave() {
  if (!gba || !gba.mmu.save || !code) return;
  const buf = gba.mmu.save.buffer.slice(0);
  DB.set('sav:' + code, buf).catch(e => console.warn(e));
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => { try { PY() && PY().save_file(code + '.sav', toB64(buf)); } catch (e) {} }, 500);
}
function applySave(buf) {
  if (!gba.mmu.save) return false;
  const size = gba.mmu.save.buffer.byteLength;
  const copy = new ArrayBuffer(size);
  new Uint8Array(copy).set(new Uint8Array(buf).subarray(0, size));
  if (buf.byteLength < size) new Uint8Array(copy).fill(0xFF, buf.byteLength);
  gba.setSavedata(copy);
  return true;
}

async function startRom(buf, remember) {
  if (new Uint8Array(buf)[0] === 0x50 && new Uint8Array(buf)[1] === 0x4B) buf = await unzipGba(buf);
  pauseLoop();
  if (!gba.setRom(buf)) throw new Error('Ese archivo no parece una ROM de GBA.');
  ROM = new Uint8Array(buf);
  code = gba.mmu.cart.code || 'ROM';
  if (remember) await DB.set('rom', buf);
  // Cargar partida guardada (app → disco)
  let sav = await DB.get('sav:' + code);
  if (!sav && PY()) { try { const b = await PY().load_file(code + '.sav'); if (b) sav = fromB64(b); } catch (e) {} }
  if (sav) applySave(sav);
  // Overlay
  R = null; spriteCache.clear(); last.zoneKey = last.battleKey = null;
  try { R = parseRom(ROM); $('#warnArea').innerHTML = R.warnings.length ? `<div class="msg warn">${R.warnings.map(esc).join('<br>')}</div>` : ''; }
  catch (e) { $('#warnArea').innerHTML = `<div class="msg warn">El overlay no pudo leer esta ROM: ${esc(e.message)}<br>El juego funciona igual.</div>`; }
  $('#start').style.display = 'none';
  running = true; paused = false; updateBtns();
  startLoop();
  toast(sav ? 'Partida cargada ✔' : 'ROM cargada ✔');
}

// Bucle a ~59.7 fps, independiente de los Hz del monitor
const FRAME = 1000 / 59.7275;
let rafId = 0, lastT = 0, acc = 0;
function frameLoop(t) {
  rafId = requestAnimationFrame(frameLoop);
  pollPad();
  if (!running || paused) { lastT = t; return; }
  const speed = (fastKey || fastBtn) ? 3 : 1;
  acc += Math.min(t - lastT, 100) * speed; lastT = t;
  let n = 0;
  try {
    while (acc >= FRAME && n < 10) { gba.advanceFrame(); acc -= FRAME; n++; }
  } catch (e) { console.error(e); toast('Error del emulador: ' + e.message); paused = true; updateBtns(); }
  if (acc > FRAME * 10) acc = 0;
}
function startLoop() { gba.paused = false; gba.audio.pause(muted); lastT = performance.now(); acc = 0; if (!rafId) rafId = requestAnimationFrame(frameLoop); }
function pauseLoop() { if (gba) gba.audio.pause(true); }
function setPaused(p) { if (!running) return; paused = p; gba.audio.pause(p || muted); updateBtns(); toast(p ? 'Pausa' : 'Continuar'); }
function setMuted(m) { muted = m; if (gba) gba.audio.pause(m || paused); try { localStorage.setItem('pkov.mute', m ? '1' : ''); } catch (e) {} updateBtns(); }

// El sonido solo puede empezar después de tocar algo (regla de los navegadores)
function wakeAudio() { try { gba && gba.audio.context && gba.audio.context.state !== 'running' && gba.audio.context.resume(); } catch (e) {} }
['keydown', 'mousedown', 'pointerdown'].forEach(ev => window.addEventListener(ev, wakeAudio, true));

// ---------- Controles ----------
const KEYMAP = { ArrowRight: 4, ArrowLeft: 5, ArrowUp: 6, ArrowDown: 7, KeyX: 0, KeyZ: 1, Backspace: 2, Enter: 3, KeyS: 8, KeyA: 9 };
function applyKeys() { gba && (gba.keypad.currentDown = 0x3FF & ~(keyMask | padMask)); }
window.addEventListener('keydown', e => {
  if (e.target.tagName === 'INPUT') return;
  if (KEYMAP[e.code] !== undefined) { keyMask |= 1 << KEYMAP[e.code]; applyKeys(); e.preventDefault(); return; }
  if (e.repeat) return;
  if (e.code === 'Space') { fastKey = true; e.preventDefault(); }
  else if (e.code === 'KeyP') setPaused(!paused);
  else if (e.code === 'KeyM') setMuted(!muted);
  else if (e.code === 'KeyH') togglePanel();
});
window.addEventListener('keyup', e => {
  if (KEYMAP[e.code] !== undefined) { keyMask &= ~(1 << KEYMAP[e.code]); applyKeys(); }
  if (e.code === 'Space') fastKey = false;
});
window.addEventListener('blur', () => { keyMask = 0; fastKey = false; applyKeys(); });

let padFast = false;
function pollPad() {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  let m = 0, f = false;
  for (const gp of pads) {
    if (!gp) continue;
    const b = i => gp.buttons[i] && (gp.buttons[i].pressed || gp.buttons[i].value > 0.5);
    const ax = gp.axes || [];
    if (b(0)) m |= 1 << 0; if (b(1)) m |= 1 << 1;
    if (b(8)) m |= 1 << 2; if (b(9)) m |= 1 << 3;
    if (b(15) || ax[0] > 0.5) m |= 1 << 4; if (b(14) || ax[0] < -0.5) m |= 1 << 5;
    if (b(12) || ax[1] < -0.5) m |= 1 << 6; if (b(13) || ax[1] > 0.5) m |= 1 << 7;
    if (b(5)) m |= 1 << 8; if (b(4)) m |= 1 << 9;
    if (b(7)) f = true;
  }
  if (m !== padMask) { padMask = m; applyKeys(); if (m) wakeAudio(); }
  fastBtn = f;
}

// ---------- Botones ----------
function updateBtns() {
  $('#bPause').textContent = paused ? '▶ Seguir' : '⏸ Pausa';
  $('#bPause').classList.toggle('on', paused);
  $('#bMute').textContent = muted ? '🔇' : '🔊';
  $('#bFast').classList.toggle('on', fastBtnUI);
}
let fastBtnUI = false;
function togglePanel() { const s = $('#side'); s.classList.toggle('hidden'); try { localStorage.setItem('pkov.panel', s.classList.contains('hidden') ? '0' : '1'); } catch (e) {} }
$('#bRom').onclick = $('#bRom2').onclick = () => $('#fRom').click();
$('#fRom').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f) return;
  try { $('#startMsg').textContent = 'Cargando…'; await startRom(await f.arrayBuffer(), true); }
  catch (err) { $('#startMsg').textContent = err.message; toast(err.message); }
};
$('#bPause').onclick = () => setPaused(!paused);
$('#bFast').onclick = () => { fastBtnUI = !fastBtnUI; fastKey = fastBtnUI; updateBtns(); };
$('#bMute').onclick = () => setMuted(!muted);
$('#bPanel').onclick = togglePanel;
$('#bHelp').onclick = () => $('#help').showModal();
$('#bImport').onclick = () => { if (!running) { toast('Primero carga la ROM'); return; } $('#fSav').click(); };
$('#fSav').onchange = async e => {
  const f = e.target.files[0]; e.target.value = '';
  if (!f || !running) return;
  if (!confirm('¿Reemplazar la partida de la app con "' + f.name + '"? El juego se reiniciará.')) return;
  const sav = await f.arrayBuffer();
  await DB.set('sav:' + code, sav);
  const rom = ROM.buffer;
  gba.setRom(rom); applySave(sav); persistSave();
  last.zoneKey = last.battleKey = null;
  toast('Partida importada ✔');
};
$('#bExport').onclick = () => {
  if (!running || !gba.mmu.save) { toast('No hay partida'); return; }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([gba.mmu.save.buffer], { type: 'application/octet-stream' }));
  a.download = (code || 'partida') + '.sav'; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
window.addEventListener('pywebviewready', () => {
  const b = $('#bTop'); b.style.display = ''; b.classList.add('on');
  b.onclick = async () => { const on = await PY().toggle_top(); b.classList.toggle('on', on); };
});
window.addEventListener('beforeunload', () => persistSave());
setInterval(() => { if (running && !paused) persistSave(); }, 60000);

// ---------- Overlay (lee la memoria del emulador) ----------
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

let last = { zoneKey: null, battleKey: null }, spriteCache = new Map(), owned = new Uint8Array(52);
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
  $('#sub').textContent = zone.length ? `Mapa ${st.group}-${st.num}` : `Mapa ${st.group}-${st.num} · sin Pokémon salvajes aquí`;
  let h = '';
  for (const m of zone) {
    h += `<h2>${m.icon} ${m.name} <small>· tasa ${m.rate}</small></h2><div class="grid">`;
    for (const p of m.mons) {
      const own = isOwned(p.species);
      h += `<div class="card"><img src="${sprite(p.species)}" alt=""><div class="info">
        <div class="nm">${esc(R.name(p.species))} <span class="dex">#${String(natDex(p.species)).padStart(3, '0')}</span>${own ? '<span class="own" title="Capturado">✔</span>' : ''}</div>
        <div>${typeTags(p.species)}</div>
        <div class="row"><span>Nv. ${p.min === p.max ? p.min : p.min + '–' + p.max}</span><span class="pct">${p.pct}%</span></div>
        <div class="bar"><i style="width:${p.pct}%"></i></div></div></div>`;
    }
    h += '</div>';
  }
  if (!zone.length) h = `<div class="msg">No hay Pokémon salvajes en esta zona.</div>`;
  h += `<p class="note" style="margin-top:16px">Ruta 119: el Feebas sale solo en 6 casillas especiales. Algunas habilidades del primer Pokémon cambian las probabilidades.</p>`;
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
    <div class="nm" style="font-size:17px">${esc(R.name(s))} <span class="dex">Nv. ${e.level}</span>${own ? '<span class="own">✔</span>' : ''}${stName ? `<span class="st">${stName}</span>` : ''}</div>
    <div>${typeTags(s)} <span class="note">Ratio de captura: ${stt.catchRate}</span></div>
    <div class="row"><span>PS ${e.hp} / ${e.maxhp}</span><span>${Math.round(hpPct)}%</span></div>
    <div class="bar"><i style="width:${hpPct}%;background:${hpCol}"></i></div></div></div>
    <div class="balls"><div class="ball">Master Ball <b style="color:var(--acc)">100%</b></div>`;
  for (const [name, mul, note] of balls({ types: stt.types, level: e.level, owned: own, underwater: st.mapType === 5, safari: st.safari })) {
    const c = catchChance(stt.catchRate, mul, e.maxhp, e.hp, e.status) * 100;
    const col = c >= 60 ? 'var(--acc)' : c >= 25 ? 'var(--warn)' : 'var(--bad)';
    h += `<div class="ball">${name} <b style="color:${col}">${c >= 99.95 ? '100' : c.toFixed(1)}%</b><div class="bar" style="margin:4px 0 2px"><i style="width:${c}%;background:${col}"></i></div>${note ? `<div class="note">${note}</div>` : ''}</div>`;
  }
  h += `</div><div class="note" style="margin-top:6px">Consejo: baja su vida a rojo y duérmelo/congélalo (x2) o paralízalo/quémalo/envenénalo (x1.5).</div></div>`;
  el.innerHTML = h;
}

function overlayTick() {
  if (!running || !R) return;
  try {
    const st = readState();
    owned = st.owned;
    const ok = st.group >= 0 && st.num >= 0;
    const zk = ok ? st.group + ':' + st.num + ':' + Array.from(owned).join(',') : 'none';
    if (zk !== last.zoneKey) {
      last.zoneKey = zk;
      if (ok) renderZone(st); else { $('#zone').textContent = 'Esperando…'; $('#sub').textContent = 'Entra a tu partida'; $('#zoneArea').innerHTML = ''; }
    }
    const bk = st.battle ? JSON.stringify(st.enemy) + st.trainer + zk : 'none';
    if (bk !== last.battleKey) { last.battleKey = bk; renderBattle(st); }
  } catch (e) { console.warn(e); }
}
setInterval(overlayTick, 300);

// ---------- Inicio ----------
(async () => {
  try { muted = localStorage.getItem('pkov.mute') === '1'; if (localStorage.getItem('pkov.panel') === '0') $('#side').classList.add('hidden'); } catch (e) {}
  updateBtns();
  try { await initEmu(); }
  catch (e) { $('#startMsg').textContent = 'No pude iniciar el emulador: ' + e.message; return; }
  try {
    const rom = await DB.get('rom');
    if (rom) { $('#startMsg').textContent = 'Cargando tu ROM…'; await startRom(rom, false); }
  } catch (e) { $('#startMsg').textContent = 'Elige tu ROM otra vez (' + e.message + ')'; }
})();
