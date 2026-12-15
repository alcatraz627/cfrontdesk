// A writing box that shows markdown as it is written: bold looks bold, a heading looks like one, and a pasted
// image appears where it was pasted. What it holds is still plain markdown text.
//
// rich(el) turns an empty element into that box. It answers like a textarea (value, selectionStart, selectionEnd,
// setRangeText, setSelectionRange, and an `input` event on every change), so code written for one works with it.
//
// The text is the truth and the page is drawn from it. Typing, deleting and pasting change the text, then only the
// lines that changed are drawn again. Writing through an input method (Japanese, or a phone keyboard) is left to the
// browser until it finishes a word, because redrawing under it loses letters.

const FILE = /^!?\[([^\]\n]*)\]\(fd-file:([0-9a-f]{64})\)$/;
const TOKENS = /(?<file>!?\[[^\]\n]*\]\(fd-file:[0-9a-f]{64}\))|(?<code>`[^`\n]+`)|(?<bold>\*\*[^*\n]+\*\*)|(?<em>(?<![\w*])\*[^*\s](?:[^*\n]*[^*\s])?\*(?![\w*]))|(?<link>\[[^\]\n]+\]\(https?:\/\/[^\s)]+\))|(?<url>https?:\/\/[^\s<)]+)|(?<ref>\bFD-\d{1,9}\b)/g;
const LIST = /^(\s*)([-*]|(\d+)([.)]))(\s+)/;
const PAUSE_MS = 700;

const span = (cls, ...kids) => { const s = document.createElement('span'); if (cls) s.className = cls; s.append(...kids); return s; };
const isFile = (n) => n.nodeType === 1 && n.dataset.src !== undefined;
const isEnd = (n) => n.nodeName === 'BR' && n.hasAttribute('data-end');

// A file is drawn as one piece: its picture if it has one, and its name. The caret steps over it whole.
function fileNode(src) {
  const [, name, sha] = FILE.exec(src);
  const chip = span('fd-r-file', span('fd-r-name', name || 'file'));
  chip.contentEditable = 'false';
  chip.dataset.src = src;
  const img = new Image();
  img.alt = '';
  img.draggable = false;
  img.onload = () => chip.classList.add('is-image');
  img.onerror = () => img.remove();
  img.src = '/api/files/' + sha;
  chip.prepend(img);
  return chip;
}
const marked = (cls, text, n) => span(cls, span('fd-r-mark', text.slice(0, n)), text.slice(n, -n), span('fd-r-mark', text.slice(-n)));
function inline(text) {
  const out = [];
  let at = 0;
  for (const m of text.matchAll(TOKENS)) {
    if (m.index > at) out.push(text.slice(at, m.index));
    const g = m.groups;
    if (g.file) out.push(fileNode(g.file));
    else if (g.code) out.push(marked('fd-r-code', g.code, 1));
    else if (g.bold) out.push(marked('fd-r-bold', g.bold, 2));
    else if (g.em) out.push(marked('fd-r-em', g.em, 1));
    else if (g.link) { const cut = g.link.indexOf(']('); out.push(span('', span('fd-r-mark', '['), span('fd-r-link', g.link.slice(1, cut)), span('fd-r-mark', g.link.slice(cut)))); }
    else out.push(span(g.ref ? 'fd-r-ref' : 'fd-r-link', m[0]));
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
function lineNode({ raw, kind, last }) {
  const line = span('fd-r-line' + (kind ? ' is-' + kind : ''));
  const lead = kind === 'head' ? /^#{1,3}\s+/ : kind === 'quote' ? /^>\s?/ : kind === 'list' ? LIST : null;
  const mark = lead ? lead.exec(raw)[0] : '';
  if (mark) line.append(span(kind === 'list' ? 'fd-r-bullet' : 'fd-r-mark', mark));
  const rest = raw.slice(mark.length);
  if (kind === 'fence' || kind === 'block' || kind === 'rule') { if (rest) line.append(rest); }
  else line.append(...inline(rest));
  if (last) { const br = document.createElement('br'); br.setAttribute('data-end', ''); line.append(br); } else line.append('\n');
  return line;
}
// Every line with what it is, so a line is redrawn when it or the code block around it changes.
function linesOf(text) {
  let code = false;
  const raws = text.split('\n');
  return raws.map((raw, i) => {
    let kind = '';
    if (raw.startsWith('```')) { kind = 'fence'; code = !code; }
    else if (code) kind = 'block';
    else if (/^#{1,3}\s+\S/.test(raw)) kind = 'head';
    else if (/^>\s?/.test(raw)) kind = 'quote';
    else if (/^[ \t]*-{3,}[ \t]*$/.test(raw)) kind = 'rule';
    else if (LIST.test(raw)) kind = 'list';
    return { raw, kind, last: i === raws.length - 1 };
  });
}
const same = (a, b) => a.raw === b.raw && a.kind === b.kind && a.last === b.last;

function textOf(n) {
  if (n.nodeType === 3) return n.data;
  if (isEnd(n)) return '';
  if (n.nodeName === 'BR') return '\n';
  if (isFile(n)) return n.dataset.src;
  let s = '';
  for (const c of n.childNodes) s += textOf(c);
  return s;
}

export function rich(el) {
  if (el.isRich) return el;
  el.isRich = true;
  el.contentEditable = 'plaintext-only';
  if (el.contentEditable !== 'plaintext-only') el.contentEditable = 'true';
  el.classList.add('fd-rich');
  el.setAttribute('role', 'textbox');
  el.setAttribute('aria-multiline', 'true');
  el.spellcheck = true;

  let text = '';
  let drawn = [];
  let sel = [0, 0];
  let composing = false;
  let pointed = false;
  let shifted = false;
  const past = [];
  const ahead = [];

  function draw(fresh) {
    const next = text ? linesOf(text) : [];
    if (fresh) { el.replaceChildren(); drawn = []; }
    let a = 0;
    while (a < drawn.length && a < next.length && same(drawn[a], next[a])) a++;
    let b = 0;
    while (b < drawn.length - a && b < next.length - a && same(drawn[drawn.length - 1 - b], next[next.length - 1 - b])) b++;
    const gone = [...el.childNodes].slice(a, drawn.length - b);
    const after = el.childNodes[drawn.length - b] || null;
    for (const l of next.slice(a, next.length - b)) el.insertBefore(lineNode(l), after);
    gone.forEach((n) => n.remove());
    drawn = next;
    el.classList.toggle('is-empty', !text);
  }

  // where the caret is, as a place in the text, and back

  function offsetAt(node, offset) {
    let n = 0;
    const walk = (x) => {
      if (x === node && x.nodeType !== 3 && !isFile(x)) {
        for (const c of [...x.childNodes].slice(0, offset)) n += textOf(c).length;
        return true;
      }
      if (x === node && x.nodeType === 3) { n += offset; return true; }
      if (isFile(x) && x.contains(node)) { n += x.dataset.src.length; return true; }
      if (x.nodeType === 3 || isFile(x) || x.nodeName === 'BR') { n += textOf(x).length; return false; }
      for (const c of x.childNodes) if (walk(c)) return true;
      return false;
    };
    walk(el);
    return Math.min(n, text.length);
  }
  function pointAt(offset) {
    let left = offset;
    let found = null;
    const beside = (n, after) => [n.parentNode, [...n.parentNode.childNodes].indexOf(n) + (after ? 1 : 0)];
    const walk = (x) => {
      if (x.nodeType === 3) {
        if (left < x.data.length || (left === x.data.length && !x.data.endsWith('\n'))) { found = [x, left]; return true; }
        left -= x.data.length;
        return false;
      }
      if (x.nodeName === 'BR') { found = beside(x, false); return true; }
      if (isFile(x)) {
        if (left === 0) { found = beside(x, false); return true; }
        if (left < x.dataset.src.length) { found = beside(x, true); return true; }
        left -= x.dataset.src.length;
        return false;
      }
      for (const c of x.childNodes) if (walk(c)) return true;
      return false;
    };
    for (const c of el.childNodes) if (walk(c)) break;
    return found || [el, el.childNodes.length];
  }
  function readSel() {
    const s = document.getSelection();
    if (composing || !s.rangeCount || !el.contains(s.anchorNode)) return;
    const r = s.getRangeAt(0);
    sel = [offsetAt(r.startContainer, r.startOffset), offsetAt(r.endContainer, r.endOffset)];
  }
  function showSel() {
    if (document.activeElement !== el) return;
    const r = document.createRange();
    r.setStart(...pointAt(sel[0]));
    r.setEnd(...pointAt(sel[1]));
    const s = document.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    const mark = r.getClientRects()[0];
    const box = el.getBoundingClientRect();
    if (mark && mark.bottom > box.bottom) el.scrollTop += mark.bottom - box.bottom + 6;
    else if (mark && mark.top < box.top) el.scrollTop -= box.top - mark.top + 6;
    else if (!mark && sel[0] === text.length) el.scrollTop = el.scrollHeight;
  }

  // changes, each one a step that Undo takes back; a run of typing is one step

  let typedAt = 0;
  function remember(typing) {
    const run = typing && Date.now() - typedAt < PAUSE_MS && past.length && !ahead.length;
    typedAt = typing ? Date.now() : 0;
    ahead.length = 0;
    if (!run) { past.push([text, [...sel]]); if (past.length > 300) past.shift(); }
  }
  const tell = () => el.dispatchEvent(new Event('input', { bubbles: true }));
  function change(from, to, words, o = {}) {
    remember(o.typing);
    text = text.slice(0, from) + words + text.slice(to);
    sel = o.sel || [from + words.length, from + words.length];
    draw();
    showSel();
    tell();
  }
  function step(takes, gives) {
    if (!takes.length) return;
    gives.push([text, [...sel]]);
    [text, sel] = takes.pop();
    typedAt = 0;
    draw();
    showSel();
    tell();
  }

  // Enter in a list starts the next item, and Enter on an empty item ends the list.
  function enter() {
    const [a, b] = sel;
    const start = text.lastIndexOf('\n', a - 1) + 1;
    const line = linesOf(text.slice(0, b) + '\n')[text.slice(0, a).split('\n').length - 1];
    const m = line.kind === 'list' ? LIST.exec(line.raw) : null;
    if (!m || a - start < m[0].length) return change(a, b, '\n');
    const full = text.slice(start, (text + '\n').indexOf('\n', a));
    if (a === b && full.trim() === m[0].trim()) return change(start, start + full.length, '');
    return change(a, b, '\n' + m[1] + (m[3] ? Number(m[3]) + 1 + m[4] : m[2]) + m[5]);
  }
  function wrap(mark) {
    const [a, b] = sel;
    const n = mark.length;
    if (text.slice(a - n, a) === mark && text.slice(b, b + n) === mark && a >= n) return change(a - n, b + n, text.slice(a, b), { sel: [a - n, b - n] });
    return change(a, b, mark + text.slice(a, b) + mark, { sel: [a + n, b + n] });
  }
  // The file that ends (or starts) right at this place, so one press of Delete takes all of it.
  function fileBeside(at, back) {
    for (const m of text.matchAll(TOKENS)) if (m.groups.file && (back ? m.index + m[0].length : m.index) === at) return m[0].length;
    return 0;
  }
  function erase(e) {
    let [a, b] = sel;
    let whole = a !== b;
    if (a === b) {
      const back = !/Forward/.test(e.inputType);
      const file = fileBeside(a, back);
      const r = e.getTargetRanges ? e.getTargetRanges()[0] : null;
      if (file) { whole = true; if (back) a -= file; else b += file; }
      else if (r && !r.collapsed) { a = offsetAt(r.startContainer, r.startOffset); b = offsetAt(r.endContainer, r.endOffset); }
      if (a === b) { if (back) a = Math.max(0, a - ([...text.slice(0, a)].pop() || '').length); else b = Math.min(text.length, b + ([...text.slice(b)][0] || '').length); }
    }
    if (a !== b) change(a, b, '', { typing: !whole });
  }

  el.addEventListener('beforeinput', (e) => {
    if (composing || e.isComposing || e.inputType === 'insertCompositionText') return;
    readSel();
    const kind = e.inputType;
    e.preventDefault();
    if (kind === 'historyUndo') step(past, ahead);
    else if (kind === 'historyRedo') step(ahead, past);
    // A plain-text box reports Enter as a line break, with or without Shift; Shift Enter is a bare new line.
    else if (kind === 'insertParagraph' || kind === 'insertLineBreak') { if (shifted) change(sel[0], sel[1], '\n'); else enter(); }
    else if (kind.startsWith('delete')) erase(e);
    else if (kind.startsWith('insert')) {
      const words = (e.data ?? (e.dataTransfer ? e.dataTransfer.getData('text/plain') : '')).replace(/\r\n?/g, '\n');
      let [a, b] = sel;
      const r = kind === 'insertReplacementText' || kind === 'insertFromDrop' ? (e.getTargetRanges()[0] || null) : null;
      if (r) { a = offsetAt(r.startContainer, r.startOffset); b = offsetAt(r.endContainer, r.endOffset); }
      // The next item's mark is already there, so typing it again by habit does not double it.
      const twice = words === ' ' && a === b ? /(?:^|\n)([ \t]*)(?:[-*]|\d+[.)]) ([-*]|\d+[.)])$/.exec(text.slice(0, a)) : null;
      if (twice) return change(a - twice[0].replace(/^\n/, '').length, a, twice[1] + twice[2] + ' ');
      if (words || a !== b) change(a, b, words, { typing: kind === 'insertText' && words.length === 1 });
    }
  });
  el.addEventListener('compositionstart', () => { readSel(); remember(false); composing = true; });
  // While a word is being composed the browser owns the page, so the text follows it.
  el.addEventListener('input', (e) => { if (composing && e.isTrusted) text = textOf(el); }, true);
  el.addEventListener('compositionend', () => {
    composing = false;
    text = textOf(el);
    readSel();
    draw(true);
    showSel();
    tell();
  });
  el.addEventListener('paste', (e) => {
    if (e.defaultPrevented || !e.clipboardData) return;
    e.preventDefault();
    readSel();
    const words = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
    if (!words) return;
    const picked = text.slice(...sel);
    const link = picked && !/[\n\]]/.test(picked) && /^https?:\/\/[^\s)]+$/.test(words.trim());
    change(sel[0], sel[1], link ? '[' + picked + '](' + words.trim() + ')' : words);
  });
  for (const kind of ['copy', 'cut']) el.addEventListener(kind, (e) => {
    readSel();
    if (sel[0] === sel[1]) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', text.slice(...sel));
    if (kind === 'cut') change(sel[0], sel[1], '');
  });
  el.addEventListener('keydown', (e) => {
    shifted = e.shiftKey;
    if (!(e.metaKey || e.ctrlKey) || e.altKey || e.isComposing) return;
    const key = e.key.toLowerCase();
    const mark = e.shiftKey ? null : { b: '**', i: '*', e: '`' }[key];
    if (key !== 'z' && !(key === 'y' && e.ctrlKey) && !(mark && (key !== 'e' || e.metaKey))) return;
    e.preventDefault();
    readSel();
    if (mark) wrap(mark);
    else if (key === 'y' || e.shiftKey) step(ahead, past);
    else step(past, ahead);
  });
  document.addEventListener('selectionchange', () => { if (document.activeElement === el) readSel(); });
  el.addEventListener('pointerdown', () => { pointed = true; });
  el.addEventListener('click', () => { pointed = false; });
  // Coming back by the keyboard or by code puts the caret where it was; a click puts it where it was clicked.
  el.addEventListener('focus', () => { if (!pointed) showSel(); pointed = false; });

  Object.defineProperties(el, {
    value: {
      get: () => text,
      set: (v) => {
        const words = String(v ?? '').replace(/\r\n?/g, '\n');
        if (words === text) return;
        if (words) remember(false); else { past.length = 0; ahead.length = 0; }
        text = words;
        sel = [text.length, text.length];
        draw();
        showSel();
      },
    },
    selectionStart: { get: () => sel[0] },
    selectionEnd: { get: () => sel[1] },
    setSelectionRange: { value: (a, b) => { sel = [Math.min(a, text.length), Math.min(b, text.length)]; showSel(); } },
    setRangeText: { value: (words, a = sel[0], b = sel[1]) => {
      remember(false);
      text = text.slice(0, a) + words + text.slice(b);
      sel = [a + words.length, a + words.length];
      draw();
      showSel();
    } },
  });
  draw(true);
  return el;
}
