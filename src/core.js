// ===== Núcleo: lee los datos directamente de la ROM de Pokémon Esmeralda =====
const CHARS = (() => {
  const m = {};
  m[0x00] = ' ';
  for (let i = 0; i < 26; i++) { m[0xBB + i] = String.fromCharCode(65 + i); m[0xD5 + i] = String.fromCharCode(97 + i); }
  for (let i = 0; i < 10; i++) m[0xA1 + i] = String(i);
  Object.assign(m, { 0xAB: '!', 0xAC: '?', 0xAD: '.', 0xAE: '-', 0xB0: '…', 0xB1: '“', 0xB2: '”', 0xB3: '‘', 0xB4: '’', 0xB5: '♂', 0xB6: '♀', 0xB8: ',', 0xBA: '/', 0x1B: 'é', 0xF0: ':' });
  return m;
})();
const CHARS_REV = (() => { const r = {}; for (const k in CHARS) r[CHARS[k]] = +k; return r; })();

function decodeStr(rom, off, max = 40) {
  let s = '';
  for (let i = 0; i < max && off + i < rom.length; i++) {
    const b = rom[off + i];
    if (b === 0xFF) break;
    if (b === 0xFE) { s += ' '; continue; }
    s += CHARS[b] !== undefined ? CHARS[b] : '';
  }
  return s;
}
function encodeStr(s) {
  const a = [];
  for (const ch of s) a.push(CHARS_REV[ch]);
  a.push(0xFF);
  return Uint8Array.from(a);
}
function findBytes(rom, pat, from = 0) {
  const f = pat[0], n = pat.length, end = rom.length - n;
  for (let i = rom.indexOf(f, from); i !== -1 && i <= end; i = rom.indexOf(f, i + 1)) {
    let ok = true;
    for (let j = 1; j < n; j++) if (rom[i + j] !== pat[j]) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
}
function lz77(rom, off) {
  if (off < 0 || off + 4 > rom.length || rom[off] !== 0x10) return null;
  const size = rom[off + 1] | (rom[off + 2] << 8) | (rom[off + 3] << 16);
  if (size === 0 || size > 0x20000) return null;
  const out = new Uint8Array(size);
  let o = 0, p = off + 4;
  while (o < size && p < rom.length) {
    const flags = rom[p++];
    for (let b = 7; b >= 0 && o < size; b--) {
      if (flags & (0x80 >> (7 - b))) {
        const b1 = rom[p++], b2 = rom[p++];
        const len = (b1 >> 4) + 3, disp = (((b1 & 0xF) << 8) | b2) + 1;
        for (let k = 0; k < len && o < size; k++) { out[o] = o - disp >= 0 ? out[o - disp] : 0; o++; }
      } else out[o++] = rom[p++];
    }
  }
  return out;
}

// Orden interno Gen 3 -> número de Pokédex Nacional (especies 277..411)
const HOENN_NAT = [252,253,254,255,256,257,258,259,260,261,262,263,264,265,266,267,268,269,270,271,272,273,274,275,290,291,292,276,277,285,286,327,278,279,283,284,320,321,300,301,352,343,344,299,324,302,339,340,370,341,342,349,350,318,319,328,329,330,296,297,309,310,322,323,363,364,365,331,332,361,362,337,338,298,325,326,311,312,303,307,308,333,334,360,355,356,315,287,288,289,316,317,357,293,294,295,366,367,368,359,353,354,336,335,369,304,305,306,351,313,314,345,346,347,348,280,281,282,371,372,373,374,375,376,377,378,379,382,383,384,380,381,385,386,358];
function natDex(s) { if (s >= 1 && s <= 251) return s; if (s >= 277 && s <= 411) return HOENN_NAT[s - 277]; return 0; }

const TYPES = ['Normal','Lucha','Volador','Veneno','Tierra','Roca','Bicho','Fantasma','Acero','???','Fuego','Agua','Planta','Eléctrico','Psíquico','Hielo','Dragón','Siniestro'];
const TYPE_COLORS = ['#9fa19f','#c03028','#8fa8dd','#9141cb','#915121','#afa981','#91a119','#704170','#60a1b8','#68a090','#e62829','#2980ef','#3fa129','#f8c000','#ef4179','#3dcef3','#5060e1','#50413f'];

const METHODS = [
  { key: 'land', name: 'Hierba / Cueva', icon: '🌿', slots: [20,20,10,10,10,10,5,5,4,4,1,1], from: 0 },
  { key: 'water', name: 'Surf', icon: '🌊', slots: [60,30,5,4,1], from: 0 },
  { key: 'rock', name: 'Golpe Roca', icon: '🪨', slots: [60,30,5,4,1], from: 0 },
  { key: 'old', name: 'Caña Vieja', icon: '🎣', src: 'fish', slots: [70,30], from: 0 },
  { key: 'good', name: 'Caña Buena', icon: '🎣', src: 'fish', slots: [60,20,20], from: 2 },
  { key: 'super', name: 'Supercaña', icon: '🎣', src: 'fish', slots: [40,40,15,4,1], from: 5 },
];

function parseRom(rom) {
  const dv = new DataView(rom.buffer, rom.byteOffset, rom.byteLength);
  const u8 = o => rom[o], u16 = o => dv.getUint16(o, true), u32 = o => dv.getUint32(o, true);
  const isPtr = v => v >= 0x08000000 && v < 0x08000000 + rom.length;
  const off = v => v - 0x08000000;
  const inRom = o => o >= 0 && o + 32 <= rom.length;
  const R = { warnings: [] };
  R.code = String.fromCharCode(rom[0xAC], rom[0xAD], rom[0xAE], rom[0xAF]);
  if (R.code !== 'BPEE') R.warnings.push('La ROM no parece Pokémon Esmeralda (USA) — código ' + R.code + '. Puede que algo no funcione.');

  // Nombres de especies
  let p = findBytes(rom, encodeStr('BULBASAUR'));
  if (p < 11) throw new Error('No encontré la tabla de nombres de Pokémon en la ROM.');
  R.namesOff = p - 11;
  // Stats base: Bulbasaur 45/49/49/45/65/65, Planta/Veneno, ratio captura 45
  p = findBytes(rom, Uint8Array.from([45,49,49,45,65,65,12,3,45]));
  if (p < 28) throw new Error('No encontré la tabla de stats base en la ROM.');
  R.statsOff = p - 28;

  // Tablas de sprites y paletas
  const validPal = o => { if (!inRom(o) || o + 8 * 40 > rom.length) return false; for (let i = 1; i <= 30; i++) { const e = o + i * 8; if (!isPtr(u32(e)) || u16(e + 4) !== i) return false; } return true; };
  const validPic = o => { if (!inRom(o) || o + 8 * 40 > rom.length) return false; for (let i = 1; i <= 30; i++) { const e = o + i * 8; if (!isPtr(u32(e)) || u16(e + 4) !== 0x800 || u16(e + 6) !== i) return false; } return true; };
  const scan = (fn, test) => { const res = []; for (let o = 0; o + 400 < rom.length; o += 4) if (test(o) && fn(o)) res.push(o); return res; };
  R.palOff = validPal(0x303678) ? 0x303678 : (scan(validPal, o => u16(o + 12) === 1 && u16(o + 20) === 2)[0] ?? -1);
  if (validPic(0x30A18C)) R.picOff = 0x30A18C;
  else { const c = scan(validPic, o => u16(o + 14) === 1 && u16(o + 22) === 2 && u16(o + 12) === 0x800); R.picOff = c.find(o => o > R.palOff) ?? c[c.length - 1] ?? -1; }
  if (R.palOff < 0 || R.picOff < 0) R.warnings.push('No encontré los sprites; se mostrarán sin imagen.');

  // Encuentros salvajes
  const validWild = (o, min = 20) => {
    let n = 0;
    for (; n < 600; n++) {
      const e = o + n * 20;
      if (e + 20 > rom.length) return false;
      if (rom[e] === 0xFF) break;
      if (u16(e + 2) !== 0) return false;
      let any = false;
      for (let k = 0; k < 4; k++) { const v = u32(e + 4 + k * 4); if (v === 0) continue; if (!isPtr(v)) return false; const inf = off(v); if (!inRom(inf) || rom[inf] > 100 || !isPtr(u32(inf + 4))) return false; any = true; }
      if (!any) return false;
    }
    return n >= min ? n : false;
  };
  let wo = 0x552D48;
  if (!validWild(wo)) { wo = -1; for (let o = 0; o + 400 < rom.length; o += 4) { if (rom[o + 2] === 0 && rom[o + 3] === 0 && rom[o + 7] === 0x08 && validWild(o)) { wo = o; break; } } }
  if (wo < 0) throw new Error('No encontré la tabla de Pokémon salvajes en la ROM.');
  R.wild = {};
  const readInfo = (v, count) => {
    if (!v) return null;
    const inf = off(v), arr = off(u32(inf + 4));
    const mons = [];
    for (let i = 0; i < count; i++) { const e = arr + i * 4; mons.push({ min: rom[e], max: rom[e + 1], species: u16(e + 2) }); }
    return { rate: rom[inf], mons };
  };
  for (let n = 0; ; n++) {
    const e = wo + n * 20;
    if (rom[e] === 0xFF || n > 600) break;
    const key = rom[e] + ':' + rom[e + 1];
    if (R.wild[key]) continue; // primera entrada gana (Cueva Alterada usa la primera)
    R.wild[key] = { land: readInfo(u32(e + 4), 12), water: readInfo(u32(e + 8), 5), rock: readInfo(u32(e + 12), 5), fish: readInfo(u32(e + 16), 10) };
  }

  // Nombres de zonas (mapa de la región)
  R.mapNames = [];
  const lt = encodeStr('LITTLEROOT TOWN'), od = 'OLDALE TOWN';
  for (let s = findBytes(rom, lt); s !== -1 && !R.mapNames.length; s = findBytes(rom, lt, s + 1)) {
    const ptr = 0x08000000 + s;
    const pb = Uint8Array.from([ptr & 255, (ptr >> 8) & 255, (ptr >> 16) & 255, ptr >>> 24]);
    for (let q = findBytes(rom, pb); q !== -1; q = findBytes(rom, pb, q + 1)) {
      if (q % 4 !== 0) continue;
      const t = q - 4;
      if (isPtr(u32(t + 12)) && decodeStr(rom, off(u32(t + 12))) === od) {
        for (let i = 0; i < 256; i++) { const v = u32(t + i * 8 + 4); if (!isPtr(v)) break; R.mapNames.push(decodeStr(rom, off(v), 30)); }
        break;
      }
    }
  }

  R.name = s => s > 0 && (R.namesOff + s * 11 + 11) <= rom.length ? decodeStr(rom, R.namesOff + s * 11, 10) : '???';
  R.stats = s => { const o = R.statsOff + s * 28; return { types: [rom[o + 6], rom[o + 7]], catchRate: rom[o + 8] }; };
  R.spriteData = s => {
    if (R.palOff < 0 || R.picOff < 0) return null;
    try {
      const pic = lz77(rom, off(u32(R.picOff + s * 8)));
      const pal = lz77(rom, off(u32(R.palOff + s * 8)));
      if (!pic || !pal || pic.length < 0x800 || pal.length < 32) return null;
      const px = new Uint8ClampedArray(64 * 64 * 4);
      for (let t = 0; t < 64; t++) {
        const tx = (t % 8) * 8, ty = Math.floor(t / 8) * 8;
        for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          const b = pic[t * 32 + y * 4 + (x >> 1)];
          const c = x & 1 ? b >> 4 : b & 15;
          if (!c) continue;
          const col = pal[c * 2] | (pal[c * 2 + 1] << 8);
          const i = ((ty + y) * 64 + tx + x) * 4;
          px[i] = (col & 31) * 255 / 31; px[i + 1] = ((col >> 5) & 31) * 255 / 31; px[i + 2] = ((col >> 10) & 31) * 255 / 31; px[i + 3] = 255;
        }
      }
      return px;
    } catch (e) { return null; }
  };
  R.zone = (g, n) => {
    const w = R.wild[g + ':' + n];
    if (!w) return [];
    const out = [];
    for (const m of METHODS) {
      const info = w[m.src || m.key];
      if (!info) continue;
      const agg = new Map();
      m.slots.forEach((pct, i) => {
        const mon = info.mons[m.from + i];
        if (!mon || !mon.species) return;
        const a = agg.get(mon.species) || { species: mon.species, pct: 0, min: 255, max: 0 };
        a.pct += pct; a.min = Math.min(a.min, mon.min); a.max = Math.max(a.max, mon.max);
        agg.set(mon.species, a);
      });
      out.push({ ...m, rate: info.rate, mons: [...agg.values()].sort((a, b) => b.pct - a.pct) });
    }
    return out;
  };
  return R;
}

// Fórmula de captura de Gen 3 (Esmeralda)
function catchChance(catchRate, ballMul, maxHP, hp, status1) {
  if (!maxHP) return 0;
  let odds = Math.floor(Math.floor(catchRate * ballMul / 10) * (maxHP * 3 - hp * 2) / (3 * maxHP));
  if (status1 & (7 | 0x20)) odds *= 2;
  if (status1 & (0x08 | 0x10 | 0x40 | 0x80)) odds = Math.floor(odds * 15 / 10);
  if (odds > 254) return 1;
  if (odds <= 0) return 0;
  const s = Math.floor(Math.sqrt(Math.floor(Math.sqrt(Math.floor(16711680 / odds)))));
  const shake = Math.min(1, Math.floor(1048560 / s) / 65536);
  return Math.pow(shake, 4);
}
function balls(ctx) {
  // ctx: {types, level, owned, underwater, safari}
  const waterBug = ctx.types.includes(11) || ctx.types.includes(6);
  const list = [
    ['Poké Ball', 10], ['Super Ball', 15], ['Ultra Ball', 20],
    ['Malla Ball', waterBug ? 30 : 10, waterBug ? 'x3 (Agua/Bicho)' : ''],
    ['Buceo Ball', ctx.underwater ? 35 : 10, ctx.underwater ? 'x3.5 bajo el agua' : 'solo buena bajo el agua'],
    ['Nido Ball', ctx.level < 40 ? Math.max(40 - ctx.level, 10) : 10, 'mejor con nivel bajo'],
    ['Acopio Ball', ctx.owned ? 30 : 10, ctx.owned ? 'x3 (ya lo tienes)' : 'x3 si ya lo tuvieras'],
    ['Turno Ball', 10, 'turno 1 — sube cada turno (máx x4)'],
    ['Lujo / Honor Ball', 10, ''],
  ];
  if (ctx.safari) list.unshift(['Safari Ball', 15, 'Zona Safari']);
  return list;
}
const STATUS_NAMES = s => (s & 7) ? 'Dormido' : (s & 0x20) ? 'Congelado' : (s & 0x40) ? 'Paralizado' : (s & 0x10) ? 'Quemado' : (s & 0x88) ? 'Envenenado' : '';

if (typeof module !== 'undefined') module.exports = { parseRom, catchChance, balls, natDex, encodeStr, decodeStr, lz77, METHODS, TYPES };
