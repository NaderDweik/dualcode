'use strict';
// The pet: a small companion at the right end of the strip above the input box. It wanders, blinks, wags its tail,
// watches you type, sleeps when you are away, and reacts to the session: it jumps and talks when a task ships, gets a
// rain cloud when one fails, purrs when petted, eats when fed. Kind, colour and name are yours (/pet).
// draw() paints onto a vibes canvas; everything is a pure function of time, so it can be tested.

const fx = require('./fx');

// Sprites: three rows; L and R are the eyes, M the mouth. feet is the bottom row; tail trails behind when walking.
const KINDS = {
  cat: { name: 'Cat', top: '/\\_/\\', face: '( LMR )', feet: '(")_(")', tail: ['~', '-'], mouth: '.' },
  dog: { name: 'Dog', top: '.---.', face: '∪(LMR)∪', feet: '(") (")', tail: ['~', '´'], mouth: 'ᴥ' },
  bunny: { name: 'Bunny', top: '(\\ /)', face: '( LMR )', feet: 'c(")(")', tail: ['°', '°'], mouth: '.' },
  fox: { name: 'Fox', top: '/\\   /\\', face: '( LMR )', feet: '\\_▾_/', tail: ['≋', '≈'], mouth: '.' },
  bear: { name: 'Bear', top: '∩   ∩', face: 'ʕ LMR ʔ', feet: '(_ _)', tail: ['', ''], mouth: 'ᴥ' },
  panda: { name: 'Panda', top: '●   ●', face: '( LMR )', feet: '(")_(")', tail: ['', ''], mouth: '.', eyes: { o: '●' } },
  frog: { name: 'Frog', top: '(L)_(R)', face: '(  M  )', feet: '^^   ^^', tail: ['', ''], mouth: '‿' },
  robot: { name: 'Robot', top: '┌─┴─┐', face: '│LMR│', feet: '└┬─┬┘', tail: ['', ''], mouth: '▭', eyes: { o: '◉', '^': '▴', '-': '━' }, alt: '└┴─┴┘' },
  ghost: { name: 'Ghost', top: '.-"-.', face: '( LMR )', feet: '╰╮╭╮╭╯', tail: ['', ''], mouth: '◡', alt: '╭╯╰╯╰╮' },
  blob: { name: 'Blob', top: '.---.', face: '( LMR )', feet: '(_____)', tail: ['', ''], mouth: '‿', alt: '(~___~)' }
};
const COLORS = {
  ginger: [240, 160, 90], cream: [236, 222, 196], charcoal: [160, 162, 178], snow: [242, 244, 252], pink: [255, 150, 190],
  mint: [120, 230, 180], sky: [120, 180, 255], lilac: [190, 160, 255], gold: [250, 210, 110], rainbow: null
};
// Faces: [left eye, right eye, mouth]; null mouth = the kind's own.
const FACES = {
  idle: ['o', 'o', null], blink: ['-', '-', null], look: ['•', '•', null], happy: ['^', '^', '▽'], sad: ['╥', '╥', '_'],
  love: ['♥', '♥', 'ω'], sleep: ['-', '-', '.'], eat: ['>', '<', 'ω'], chew: ['>', '<', 'o'], wow: ['O', 'O', 'o'], yawn: ['-', '-', 'O'], wink: ['-', 'o', '‿']
};
// How long each mood lasts (seconds).
const LASTS = { cheer: 7, level: 7, sad: 7, love: 4.5, treat: 4.5, hello: 6.5 };
const SW = 9; // sprite width
// Hats for the season, from the strip's scene: [hat, colour, tip?]
const HATS = {
  christmas: ['◢█◣', [225, 60, 60], ['•', [250, 250, 250]]], halloween: ['◢▲◣', [150, 90, 220]], newyear: ['◢▲◣', [250, 210, 110], ['✦', [255, 140, 190]]],
  birthday: ['◢▲◣', [255, 140, 190], ['✦', [250, 210, 110]]], dcbday: ['◢▲◣', [168, 140, 255], ['✦', [96, 150, 255]]], stpatrick: ['▄█▄', [60, 180, 90]], july4: ['▄█▄', [80, 120, 230], ['★', [240, 240, 255]]], mexico: ['◢▀◣', [210, 160, 70]], cinco: ['◢▀◣', [210, 160, 70]]
};

const hs = (i, k = 0) => { const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453; return x - Math.floor(x); };
const center = (s, w = SW) => { const n = [...s].length, l = Math.max(0, Math.floor((w - n) / 2)); return ' '.repeat(l) + s + ' '.repeat(Math.max(0, w - n - l)); };
const DIM = [44, 46, 58];

const settings = (store, fallbackName = 'Mochi') => {
  const s = store?.get?.('cli.pet', null) || {};
  return { kind: KINDS[s.kind] ? s.kind : 'cat', color: s.color in COLORS ? s.color : 'ginger', name: s.name || fallbackName, on: s.on !== false, style: s.style === 'pixel' ? 'pixel' : 'ascii' };
};
const colorOf = (name, t) => (COLORS[name] || (name === 'rainbow' ? fx.mix([255, 120, 120], [120, 160, 255], 0.5 + 0.5 * Math.sin(t * 1.3)) : COLORS.ginger));
const moodNow = (pet, now) => { const age = pet?.at ? (now - pet.at) / 1000 : 99; return pet?.mood && age >= 0 && age < (LASTS[pet.mood] || 4) ? { mood: pet.mood, age } : { mood: null, age }; };
const sayFor = text => Math.max(3.8, [...text].length / 30 + 2.6);
// True while a speech bubble is up (the strip hides its greeting then).
const talking = (pet, now) => { const age = pet?.at ? (now - pet.at) / 1000 : 99; return !!pet?.say && age >= 0 && age < sayFor(pet.say); };

// Where the pet stands at time t: a new spot in the zone every 7 s, walked to over 1.6 s.
function place(t, x0, x1) {
  const span = Math.max(0, x1 - x0 - SW), seg = Math.floor(t / 7), into = t - seg * 7;
  const at = k => x0 + Math.round(hs(k, 4) * span), from = at(seg - 1), to = at(seg), k = Math.min(1, into / 1.6);
  return { x: Math.round(from + (to - from) * fx.ease.inOut(k)), moving: k < 1 && from !== to, facing: to >= from ? 1 : -1 };
}

// The sprite rows for a kind and face. tail goes on the side away from where it faces.
function sprite(kind, face, { facing = 1, step = 0, mouth = null } = {}) {
  const K = KINDS[kind] || KINDS.cat, eye = e => (K.eyes && K.eyes[e]) || e;
  const [L, R, M] = FACES[face] || FACES.idle;
  const fill = s => s.replace('L', eye(L)).replace('R', eye(R)).replace('M', mouth || M || K.mouth);
  let feet = step && K.alt ? K.alt : K.feet;
  const tail = K.tail[step % 2] || '';
  if (tail) feet = facing > 0 ? tail + feet : feet + tail;
  return [center(fill(K.top)), center(fill(K.face)), center(feet)];
}

// Pixel style: 9×6 pixel maps drawn with half blocks (two pixels per cell), so the pet gets real shape and shading.
// . empty  b body  d shade  e eye  m mouth  w belly  p inner ear  k patch  a light. alt: bottom row on the other step.
const PIXELS = {
  cat: { rows: ['.d.....d.', '.bp...pb.', '.bbbbbbb.', '.bebbbeb.', '.bbbmbbb.', '.dd...dd.'], alt: '..dd.dd..', tail: 4 },
  dog: { rows: ['..bbbbb..', '.dbbbbbd.', 'ddebbbedd', 'd.bbkbb.d', '..bbmbb..', '..d...d..'], alt: '...d.d...', tail: 3 },
  bunny: { rows: ['..bp.pb..', '..bp.pb..', '.bbbbbbb.', '.bebbbeb.', '.bbbmbbb.', '.dd...dd.'], alt: '..dd.dd..', tail: 4, tailCode: 'w' },
  fox: { rows: ['.d.....d.', '.bd...db.', 'bbbbbbbbb', '.bebbbeb.', '..wwmww..', '..d...d..'], alt: '...d.d...', tail: 4 },
  bear: { rows: ['.dd...dd.', '.dbbbbbd.', '.bbbbbbb.', '.bebbbeb.', '.bbwmwbb.', '.dd...dd.'], alt: '..dd.dd..' },
  panda: { rows: ['.kk...kk.', '.kbbbbbk.', '.bbbbbbb.', '.kekbkek.', '.bbbmbbb.', '.kk...kk.'], alt: '..kk.kk..' },
  frog: { rows: ['.bb...bb.', '.be...eb.', 'bbbbbbbbb', 'bbddmddbb', '.bbbbbbb.', '.dd...dd.'], alt: 'dd.....dd' },
  robot: { rows: ['....a....', '....d....', '.ddddddd.', '.debbbed.', '.dbbmbbd.', '..dd.dd..'], alt: '.dd...dd.' },
  ghost: { rows: ['..bbbbb..', '.bbbbbbb.', '.bebbbeb.', '.bbbmbbb.', '.bbbbbbb.', 'b.b.b.b.b'], alt: '.b.b.b.b.' },
  blob: { rows: ['.........', '...bbb...', '..bbbbb..', '.bebbbeb.', '.bbbmbbb.', 'bbbbbbbbb'], alt: '.bbbbbbb.' }
};
const CLOSED = new Set(['blink', 'sleep', 'happy', 'eat', 'chew', 'yawn']);
const OPEN = new Set(['o', 'O', '▽']);

// The pixel grid (6 rows × SW, rgb or null) for a kind and face.
function pixelSprite(kind, face, { facing = 1, step = 0, mouth = null, body = COLORS.ginger, light = false, t = 0 } = {}) {
  const P = PIXELS[kind] || PIXELS.cat, rows = P.rows.map(r => [...r]);
  if (step && P.alt) rows[5] = [...P.alt];
  if (P.tail != null) { const r = P.tail - (step ? 1 : 0), c = facing > 0 ? 0 : SW - 1; if (rows[r][c] === '.') rows[r][c] = P.tailCode || 'd'; }
  const shade = fx.mix(body, [0, 0, 0], 0.35), patch = [52, 54, 68], dark = [26, 26, 34];
  const eyeOn = kind === 'panda' ? [250, 250, 255] : fx.mix(body, [0, 0, 0], 0.82);
  const eyeR = rows.findIndex(r => r.includes('e')), eyes = eyeR < 0 ? [] : rows[eyeR].map((c, i) => c === 'e' ? i : -1).filter(i => i >= 0);
  if (face === 'look' && eyes.length) { const d = facing > 0 ? 1 : -1, under = kind === 'panda' ? 'k' : 'b'; eyes.forEach(i => { rows[eyeR][i] = under; }); eyes.forEach(i => { if (rows[eyeR][i + d] && rows[eyeR][i + d] !== '.') rows[eyeR][i + d] = 'e'; }); }
  const open = (mouth && OPEN.has(mouth)) || face === 'wow' || face === 'yawn' || face === 'chew';
  const grid = rows.map((r, y) => r.map((ch, x) => {
    switch (ch) {
      case 'b': return body;
      case 'd': return shade;
      case 'k': return patch;
      case 'w': return fx.mix(body, [255, 255, 255], 0.6);
      case 'p': return [255, 160, 185];
      case 'a': return fx.mix([255, 90, 90], [255, 220, 120], 0.5 + 0.5 * Math.sin(t * 4));
      case 'm': return open ? [255, 140, 170] : fx.mix(body, dark, 0.55);
      case 'e': {
        const right = x > SW / 2;
        if (CLOSED.has(face) || (face === 'wink' && right)) return kind === 'panda' ? patch : shade;
        if (face === 'love') return [255, 90, 140];
        return light && kind !== 'panda' ? dark : eyeOn;
      }
      default: return null;
    }
  }));
  if (face === 'sad' && eyes.length && grid[eyeR + 1]) grid[eyeR + 1][eyes[0]] = [120, 170, 255];
  return grid;
}

// Paints the pet on cv (rows 0..3: one row above the sprite for hearts, sparkles and z's) inside columns x0..x1.
// pet: { kind, color, name, on, mood, at, say, idle }; typing: the time of the last key while text is in the box.
function draw(cv, now, pet, { x0, x1, light = false, reduced = false, typing = 0, pixel = false } = {}) {
  const t = reduced ? 3.3 : now / 1000, { mood, age } = reduced ? { mood: null, age: 99 } : moodNow(pet, now);
  const body = colorOf(pet.color, t), eyeCol = light ? [40, 42, 54] : [255, 255, 255], mouthCol = [255, 140, 170];
  const busy = !!mood, watching = !busy && typing && now - typing < 2200, asleep = !busy && !watching && (pet.idle || 0) > 120000;
  let { x, moving, facing } = place(busy || watching || asleep ? (pet.at && busy ? pet.at / 1000 : t) : t, x0, x1);
  if (busy || watching || asleep) moving = false;
  if (watching) facing = -1;
  let y = 1, face = 'idle', mouth = null;
  if (mood === 'cheer' || mood === 'level' || mood === 'hello') {
    face = 'happy';
    if (mood !== 'hello' && age < 2.6) y = Math.abs(Math.sin(age * Math.PI / 0.42)) > 0.5 ? 0 : 1;
  } else if (mood === 'sad') face = 'sad';
  else if (mood === 'love') face = 'love';
  else if (mood === 'treat') face = age < 0.8 ? 'wow' : Math.floor(age * 6) % 2 ? 'eat' : 'chew';
  else if (asleep) face = 'sleep';
  else if (watching) face = 'look';
  else if (t % 4.3 < 0.14) face = 'blink';
  else if (t % 23 < 0.9) face = 'yawn';
  else if (t % 31 < 0.6) face = 'wink';
  // Lip sync: while the words type out, the mouth opens on vowels.
  const sayAge = pet.say ? (now - pet.at) / 1000 : 99, typed = pet.say ? Math.max(0, Math.floor((sayAge - 0.25) * 32)) : 0;
  const speaking = !reduced && pet.say && sayAge >= 0 && typed < [...pet.say].length;
  if (speaking) { const ch = [...pet.say][typed] || ' '; mouth = /[aeiouy]/i.test(ch) ? 'o' : /\s/.test(ch) ? '‿' : '▽'; }
  const rows = sprite(pet.kind, face, { facing, step: moving ? Math.floor(t * 6) % 2 : Math.floor(t * 1.2) % 2, mouth });
  // The sprite is solid: what the scene drew behind it is cleared first.
  for (let r = 0; r < 3; r++) cv.clear(x, y + r, SW);
  if (pet.style === 'pixel' && pixel) {
    fx.pixels(pixelSprite(pet.kind, face, { facing, step: moving ? Math.floor(t * 6) % 2 : Math.floor(t * 1.2) % 2, mouth, body, light, t })).forEach((row, r) =>
      row.forEach((c, i) => { if (c) cv.put(x + i, y + r, c.ch, c.col, false, c.bg); }));
  } else rows.forEach((row, r) => [...row].forEach((ch, i) => {
    if (ch === ' ') return;
    const isEye = r === (pet.kind === 'frog' ? 0 : 1) && 'o•-^♥>OXx◉▴━●╥<'.includes(ch) && row.indexOf(ch) > 0;
    const isMouth = mouth ? ch === mouth && r === (pet.kind === 'frog' ? 1 : 1) && i === [...row].indexOf(ch) : false;
    cv.put(x + i, y + r, ch, isEye ? eyeCol : isMouth ? mouthCol : body, isEye);
  }));
  const top = y === 0 ? -1 : 0, mid = x + Math.floor(SW / 2);
  // Above the head.
  if (mood === 'love') for (let i = 0; i < 3; i++) { const a = (age * 1.4 + i * 0.5) % 1.8; cv.put(mid - 2 + i * 2 + Math.round(Math.sin(a * 5 + i)), 0, a < 0.9 ? '♥' : '♡', fx.mix([255, 110, 160], DIM, a / 1.8), true); }
  else if (mood === 'cheer' || mood === 'level') {
    for (let i = 0; i < 7; i++) {
      const k = Math.floor(age * 5), px = x - 3 + Math.round(hs(i, k) * (SW + 6)), py = Math.round(hs(i, k + 9) * 3);
      if (px < x || px >= x + SW || py < y || py > y + 2) cv.put(px, py, '✦·*✧'[i % 4], fx.mix(DIM, [[250, 210, 110], [255, 140, 190], [120, 200, 255]][i % 3], Math.max(0, 1 - age / LASTS.cheer)), true);
    }
  } else if (mood === 'sad' && top === 0) cv.text(mid - 2, 0, '.~~~.', [130, 140, 165]);
  else if (mood === 'treat' && age < 0.8 && top === 0) cv.put(mid, 0, '◦', [240, 190, 120], true);
  else if (asleep) { const k = Math.floor(t * 1.5) % 3; cv.put(x + SW - 1 + k, 0, 'zZz'[k], [150, 160, 205]); }
  else if (watching && top === 0) cv.text(mid - 1, 0, ['·  ', '·· ', '···'][Math.floor(t * 3) % 3], fx.mix(DIM, body, 0.7));
  else if (top === 0 && HATS[pet.hat]) { const [hat, col, tip] = HATS[pet.hat]; cv.text(mid - 1, 0, hat, col, true); if (tip) cv.put(mid + 2, 0, tip[0], tip[1], true); }
  else if (!busy && top === 0 && pet.name && cv.W >= 60) cv.text(mid - Math.floor([...pet.name].length / 2), 0, pet.name, fx.mix(DIM, body, 0.45));
  // The speech bubble, to the left, its middle row level with the face.
  if (pet.say && (reduced || talking(pet, now))) bubble(cv, pet.say, reduced ? 999 : typed, x - 1, y, body, reduced ? 0 : Math.max(0, sayAge - sayFor(pet.say) + 0.5) / 0.5);
}

function bubble(cv, text, typed, right, y, tint, fade) {
  const chars = [...text], room = right - 4;
  if (room < 8) return;
  const shown = chars.length > room - 2 ? chars.slice(0, room - 3).concat('…') : chars;
  const w = shown.length + 4, bx = right - w - 1;
  const edge = fx.mix(fx.mix(DIM, tint, 0.75), DIM, fade), ink = fx.mix([245, 246, 252], DIM, fade);
  for (let r = 0; r < 3; r++) cv.clear(bx, y + r, w + 2);
  cv.text(bx, y, '╭' + '─'.repeat(w - 2) + '╮', edge);
  cv.text(bx, y + 1, '│', edge); cv.text(bx + w - 1, y + 1, '├╴', edge);
  cv.text(bx, y + 2, '╰' + '─'.repeat(w - 2) + '╯', edge);
  shown.slice(0, Math.min(shown.length, typed)).forEach((ch, i) => cv.put(bx + 2 + i, y + 1, ch, ink, true));
}

// What the pet says after a task, a level, a badge.
const LINES = {
  ship: [n => 'shipped! ' + n + ' ✦', () => 'we did that. high five?', () => 'another one. ship it!', () => 'clean. very clean.', () => 'the team is cooking'],
  fail: [() => "oof. we'll get it next time", () => 'that one fought back. /resume?', () => 'deep breath. try again?'],
  hello: [name => "hi! I'm " + name + ' · /pet to change me'],
  pet: [() => 'prrr ♥', () => 'more pets pls', () => '10/10 human'],
  feed: [() => 'nom nom nom', () => 'crunchy!', () => 'treat acquired']
};
const line = (kind, arg, seed = Date.now()) => { const l = LINES[kind]; return l[Math.floor(hs(seed % 997, 3) * l.length)](arg); };

module.exports = { HATS, KINDS, COLORS, FACES, LASTS, SW, PIXELS, pixelSprite, settings, sprite, draw, talking, place, line, colorOf };
