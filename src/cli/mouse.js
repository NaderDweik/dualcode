'use strict';
// Mouse input for lists: SGR mouse reports (clicks and the wheel) and the cursor-position reply that tells where on
// the screen a list was drawn. Tracking is turned on only while a list is open, so selecting text works otherwise.

const ON = '\x1b[?1000h\x1b[?1006h';
// MOVE_ON adds hover: every movement over the window is reported (only while a menu is open).
const MOVE_ON = '\x1b[?1003h';
const OFF = '\x1b[?1003l\x1b[?1000l\x1b[?1006l';
const ASK_POSITION = '\x1b[6n';

// Splits raw input into mouse events, a cursor-position reply, and the rest (ordinary keys), in that order of need.
// Mouse: { button: 'left'|'middle'|'right'|'up'|'down', x, y, press } with 1-based screen columns and rows.
function parse(data) {
  const s = String(data), mouse = [];
  let position = null;
  const rest = s
    .replace(/\x1b\[<(\d+);(\d+);(\d+)([Mm])/g, (_, b, x, y, kind) => {
      const n = Number(b), base = n & ~(4 | 8 | 16 | 32);
      const button = base === 64 ? 'up' : base === 65 ? 'down' : ['left', 'middle', 'right'][base & 3] || 'left';
      if (!(n & 32)) mouse.push({ button, x: Number(x), y: Number(y), press: kind === 'M' });
      else mouse.push({ button: 'move', x: Number(x), y: Number(y), press: false });
      return '';
    })
    .replace(/\x1b\[(\d+);(\d+)R/g, (_, row, col) => { position = { row: Number(row), col: Number(col) }; return ''; });
  return { mouse, position, rest };
}

// Tracks double clicks: true when the same row is clicked twice within 450 ms.
function clicker() {
  let last = { at: 0, row: -1 };
  return (row, now = Date.now()) => { const twice = last.row === row && now - last.at < 450; last = { at: twice ? 0 : now, row }; return twice; };
}

module.exports = { ON, OFF, MOVE_ON, ASK_POSITION, parse, clicker };
