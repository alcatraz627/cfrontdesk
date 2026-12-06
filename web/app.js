// Frontdesk's dashboard: write cards for agents, see where each one is, answer what came back.
//
// One set of items is drawn four ways (list, table, board, recent). Every action
// has a button and a key. The page polls and redraws a region only when what it
// shows changed, so text being written is never wiped by a refresh.

(function () {
  'use strict';

  const POLL_MS = 4000;
  const $ = (id) => document.getElementById(id);

  // The four kinds of card. `mark` is what the owner can type first to pick the kind.
  const KINDS = [
    { verb: 'note', word: 'Note', icon: 'note', mark: '-', help: 'Read at the agent’s next pause. No answer expected.' },
    { verb: 'ask', word: 'Question', icon: 'ask', mark: '?', help: 'Wakes an agent and waits for an answer.' },
    { verb: 'task', word: 'Task', icon: 'task', mark: '!', help: 'Asks an agent to take this on.' },
    { verb: 'steer', word: 'Steer', icon: 'steer', mark: '>', help: 'Changes what an agent is doing now.' },
  ];
  const kindOf = (verb) => KINDS.find((k) => k.verb === verb) || KINDS[0];

  // Where a card is, as the owner would say it. `col` is its column on the board.
  const STAGES = {
    draft: { word: 'Draft', icon: 'pencil', col: 'drafts' },
    unsorted: { word: 'Unsorted', icon: 'inbox', col: 'waiting' },
    waiting: { word: 'Waiting', icon: 'clock', col: 'waiting' },
    pulled: { word: 'Pulled back', icon: 'alert', col: 'waiting', tone: 'warn' },
    blocked: { word: 'Blocked', icon: 'alert', col: 'waiting', tone: 'bad' },
    sent: { word: 'Sent', icon: 'send', col: 'sent' },
    seen: { word: 'Seen', icon: 'eye', col: 'agent' },
    working: { word: 'Working', icon: 'work', col: 'agent' },
    gated: { word: 'Waiting on you', icon: 'alert', col: 'you', tone: 'warn' },
    answered: { word: 'Answered', icon: 'reply', col: 'you', tone: 'you' },
    asked: { word: 'Asks you', icon: 'ask', col: 'you', tone: 'you' },
    done: { word: 'Done', icon: 'check', col: 'done' },
  };
  // Needs you leads, so the cards waiting on the owner never sit past the right edge.
  const COLUMNS = [
    { id: 'you', title: 'Needs you', empty: 'Nothing needs you.' },
    { id: 'drafts', title: 'Drafts', empty: 'Nothing saved for later.' },
    { id: 'waiting', title: 'Waiting to go out', empty: 'Nothing is held back.' },
    { id: 'sent', title: 'Sent', empty: 'Nothing unseen.' },
    { id: 'agent', title: 'With an agent', empty: 'No agent has a card.' },
    { id: 'done', title: 'Done', empty: 'Nothing finished yet.' },
  ];
  const VIEWS = [
    { id: 'list', word: 'List', icon: 'list', key: '1' },
    { id: 'table', word: 'Table', icon: 'table', key: '2' },
    { id: 'board', word: 'Board', icon: 'board', key: '3' },
    { id: 'recent', word: 'Recent', icon: 'clock', key: '4' },
    { id: 'journal', word: 'Journal', icon: 'journal', key: '5' },
  ];
  const JOURNAL_PARTS = [
    { id: 'now', title: 'Now', icon: 'work' },
    { id: 'queued', title: 'Queued', icon: 'clock' },
    { id: 'waiting', title: 'Waiting on you', icon: 'reply' },
    { id: 'done', title: 'Done this week', icon: 'check' },
  ];
  const JOURNAL_SOURCE = { commit: ['commit', 'From commit'], goal: ['goal', 'From goal row'], card: ['note', 'From card'] };
  const KEYS = [
    ['c', 'Write a card'], ['/', 'Find a card'], ['1 2 3 4 5', 'List, table, board, recent, journal'],
    ['j k', 'Next and previous card'], ['Enter', 'Open the card and answer'], ['r', 'Reply or follow up'],
    ['e', 'Mark done'], ['s', 'Send a draft'], ['x x', 'Withdraw, pressed twice'], ['[ ]', 'Previous and next place'],
    ['Esc', 'Close or step back'], ['?', 'Show these keys'],
    ['⌘ Enter', 'Send what you are writing'], ['⌘ S', 'Save it as a draft'],
    ['? ! > -', 'Start a card with one to pick question, task, steer or note'], ['@name', 'Start a card with a place name to aim it'],
  ];

  function stored(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  }
  function store(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* private mode */ } }

  const state = {
    view: stored('fd-view', 'list'),
    // Always starts as a note: a kind left over from last week must not turn today's note into a steer.
    verb: 'note',
    place: stored('fd-place', undefined), // { project, session } for the next card, null for unsorted, undefined until chosen
    filter: null, // a project path, or 'unsorted'
    query: '',
    sort: stored('fd-sort', { by: 'updated', dir: -1 }),
    sel: null,
    showDone: false,
    showKeys: false,
    showPlaces: false,
    data: null,
    threads: {},
    extras: {},
    found: null,
    journals: {},
    journalFailed: {},
    loadedAt: null,
    order: [],
    known: new Set(),
    settled: false,
    armed: null,
  };
  const seen = new Set(stored('fd-seen', []));

  // small helpers

  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'on') for (const [ev, fn] of Object.entries(v)) el.addEventListener(ev, fn);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(3)) if (kid !== null && kid !== undefined && kid !== false) el.append(kid);
    return el;
  }
  function icon(name, extra) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'kit-i' + (extra ? ' ' + extra : ''));
    svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
    use.setAttribute('href', '#kit-i-' + name);
    svg.append(use);
    return svg;
  }
  const kbd = (k) => h('kbd', {}, k);
  // A named button with an icon, and its key shown beside the word when it has one.
  function button(label, iconName, onClick, opts) {
    const o = opts || {};
    return h('button', { type: 'button', class: 'kit-btn' + (o.cls ? ' ' + o.cls : ''), disabled: o.disabled, 'data-act': o.act, on: { click: onClick } }, icon(iconName), h('span', {}, label), o.key ? kbd(o.key) : null);
  }
  // An icon-only button for a dense row: it carries a tooltip and a spoken name.
  // After one is pressed the next press waits a moment: when a row moves away, a second
  // quick click must not land on the row that slid under the pointer.
  let lastQuick = 0;
  function quick(label, iconName, onClick, key) {
    return h('button', { type: 'button', class: 'kit-btn kit-icon-only fd-quick', 'aria-label': label, 'data-tip': label + (key ? ' (' + key + ')' : ''), on: { click: (e) => {
      e.stopPropagation();
      if (Date.now() - lastQuick < 450) return;
      lastQuick = Date.now();
      onClick(e);
    } } }, icon(iconName));
  }
  const baseName = (p) => (p || '').split('/').filter(Boolean).pop() || p || '';

  function ago(ts) {
    const s = Math.max(0, Math.floor(Date.now() / 1000) - ts);
    if (s < 60) return 'just now';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' min ago';
    const hr = Math.floor(m / 60);
    if (hr < 24) return hr + (hr === 1 ? ' hour ago' : ' hours ago');
    const d = Math.floor(hr / 24);
    return d + (d === 1 ? ' day ago' : ' days ago');
  }
  const clock = (date) => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  function dayWord(ts) {
    const d = new Date(ts * 1000);
    const today = new Date();
    const days = Math.round((new Date(today.getFullYear(), today.getMonth(), today.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
    if (days === 0) return 'Today';
    if (days === 1) return 'Yesterday';
    return d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  }

  async function api(path, body) {
    const init = body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-frontdesk': '1' }, body: JSON.stringify(body) };
    // A request that never reached the service is reported in the page's words, not the browser's.
    const r = await fetch(path, init).catch(() => { throw new Error('Frontdesk is not answering.'); });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j.error && j.error.message) || 'The request failed');
    return j;
  }
  const newId = () => (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random().toString(16).slice(2)).replace(/[^A-Za-z0-9_-]/g, '');

  // Each place keeps one colour and two letters, so it can be recognised at a glance anywhere.
  // Blues through magentas only: green, amber and red are kept for "fine", "careful" and "broken".
  const HUES = [220, 245, 270, 295, 320];
  function hueOf(path) { let n = 0; for (const ch of path) n = (n * 31 + ch.charCodeAt(0)) >>> 0; return HUES[n % HUES.length]; }
  function tile(path, cls) {
    if (!path) return h('span', { class: 'fd-tile fd-tile-none ' + (cls || ''), 'aria-hidden': 'true' }, icon('inbox'));
    const name = baseName(path).replace(/^[^A-Za-z0-9]+/, '') || baseName(path);
    const parts = name.split(/[-_. ]+/).filter(Boolean);
    const letters = (parts.length > 1 ? parts[0][0] + parts[1][0] : name.slice(0, 2)).toLowerCase();
    return h('span', { class: 'fd-tile ' + (cls || ''), style: '--h:' + hueOf(path), 'aria-hidden': 'true' }, letters);
  }
  const face = (alias) => h('span', { class: 'fd-face', 'aria-hidden': 'true' }, alias.replace(/[^A-Za-z0-9]/g, '').slice(0, 2).toLowerCase());

  function who(card) {
    if (!card.routedTo) return '';
    return card.routedTo.startsWith('proj:') ? 'whoever is working in ' + baseName(card.routedTo.slice(5)) : card.routedTo;
  }
  function stageOf(card) {
    // An agent's "I cannot go on without you" outranks wherever the card otherwise is.
    if (card.needsOwner && card.state !== 'closed' && card.state !== 'expired') return 'gated';
    switch (card.state) {
      case 'draft': return 'draft';
      case 'captured': case 'routed': return 'sent';
      case 'delivered': return 'seen';
      case 'claimed': return 'working';
      case 'answered': return 'answered';
      case 'closed': case 'expired': return 'done';
      default:
        if (card.reason === 'no-target') return 'unsorted';
        if (card.reason === 'session-gone') return 'pulled';
        if (card.reason === 'broker-down') return 'blocked';
        return 'waiting';
    }
  }
  // A draft whose words came from a program rather than the owner's page or phone, named as it named itself.
  function foreignWriter(card) {
    const w = card.writtenBy;
    return card.state === 'draft' && w && w.via === 'api' ? (w.by || 'a program') : null;
  }
  // Where a card is right now, as one full sentence for the detail pane.
  function whereabouts(card) {
    switch (stageOf(card)) {
      case 'draft':
        if (foreignWriter(card)) return 'Written by ' + foreignWriter(card) + ', not by you. Read it before you send it as yours.';
        return card.writtenBy && card.writtenBy.via === 'phone' ? 'A draft you wrote on your phone. It goes nowhere until you send it.' : 'A draft. It goes nowhere until you send it.';
      case 'unsorted': return 'Not sorted into a place yet.';
      case 'waiting': return 'Waiting for someone to open ' + baseName(card.project) + '. It goes out as soon as an agent starts there.';
      case 'pulled': return 'The session' + (card.session ? ' ' + card.session : '') + ' went away before answering. It goes out again when someone is back.';
      case 'blocked': return 'The message broker cannot be reached. This goes out when it is back.';
      case 'sent': return card.routedTo ? 'Sent to ' + who(card) + '. Not seen yet.' : 'Just added.';
      case 'seen': return 'Seen by ' + who(card) + '.';
      case 'working': return 'Being worked on by ' + who(card) + '.';
      case 'answered': return '';
      default: return card.state === 'expired' ? 'Ran out of time before anyone took it.' : 'Finished.';
    }
  }
  function placeName(place) {
    if (!place) return 'Unsorted';
    if (place.session) return place.session + (place.project ? ' in ' + baseName(place.project) : '');
    return baseName(place.project);
  }

  // items: everything the page can show, in one shape

  function buildItems() {
    const d = state.data;
    if (!d) return [];
    const last = new Map(d.waiting.replies.map((r) => [r.card.id, r.last]));
    const cards = [...d.cards, ...d.closed].map((card) => {
      const stage = stageOf(card);
      const reply = last.get(card.id) || null;
      const key = 'card:' + card.id;
      const mark = key + ':' + (reply ? reply.msgId : '');
      return { key, type: 'card', card, stage, kind: kindOf(card.verb), text: card.text, project: card.project, withWho: who(card), ts: card.updated, reply, unread: stage === 'answered' && !seen.has(mark), mark };
    });
    const asks = d.waiting.asks.map((a) => ({ key: 'ask:' + a.msgId, type: 'ask', ask: a, stage: 'asked', kind: KINDS[1], text: a.body, project: null, withWho: a.from, ts: a.ts, reply: null, unread: !seen.has('ask:' + a.msgId), mark: 'ask:' + a.msgId }));
    return [...asks, ...cards];
  }
  function visible(items) {
    const q = state.query.trim().toLowerCase();
    return items.filter((it) => {
      if (state.filter === 'unsorted' && it.project) return false;
      if (state.filter && state.filter !== 'unsorted' && it.project !== state.filter) return false;
      // A card matches by what its row shows, by its number, or because the desk found the words in its thread.
      const shown = (it.text + ' ' + baseName(it.project) + ' ' + it.withWho + ' ' + STAGES[it.stage].word + ' ' + it.kind.word + (it.type === 'card' ? ' ' + refWord(it.card) : '')).toLowerCase();
      if (q && !shown.includes(q) && !(it.type === 'card' && state.found && state.found.has(it.card.id))) return false;
      return true;
    });
  }
  const needsYou = (it) => it.stage === 'gated' || it.stage === 'answered' || it.stage === 'asked' || it.stage === 'unsorted';
  const byTime = (a, b) => b.ts - a.ts;

  // actions, each usable from a button or a key

  // One action at a time: a second press while the first is still going is dropped.
  let acting = false;
  async function act(fn) {
    if (acting) return;
    acting = true;
    try { await fn(); } catch (e) { flash('That did not work. ' + e.message, true); }
    acting = false;
    refresh();
  }
  const markSeen = (it) => { if (!it || !it.unread) return; seen.add(it.mark); store('fd-seen', [...seen].slice(-500)); };
  function select(key, opts) {
    state.sel = key;
    state.armed = null;
    state.showKeys = false;
    state.showPlaces = false;
    const it = findItem(key);
    markSeen(it);
    if (it && it.type === 'card') loadThread(it.card.id);
    drawAll(true);
    if (opts && opts.focus) focusDraft('detail');
    if (opts && opts.scroll) { const el = document.querySelector('[data-sel="' + key + '"]'); if (el) el.scrollIntoView({ block: 'nearest' }); }
  }
  const findItem = (key) => buildItems().find((it) => it.key === key) || null;
  const close = (it) => act(() => api('/api/cards/' + it.card.id + '/close', {}));
  // Done is how the owner works through what needs them, so it moves straight on to the
  // next card that does, the one below first.
  function done(it) {
    const waiting = new Set(buildItems().filter((x) => needsYou(x) && x.key !== it.key).map((x) => x.key));
    const at = state.order.indexOf(it.key);
    const next = state.order.slice(at + 1).find((k) => waiting.has(k)) || state.order.slice(0, Math.max(0, at)).reverse().find((k) => waiting.has(k)) || null;
    return act(async () => {
      await api('/api/cards/' + it.card.id + '/close', {});
      if (state.sel !== it.key) return;
      // Keyboard focus follows the selection, so only one row is ever ringed.
      const onRow = document.activeElement instanceof HTMLElement && document.activeElement.classList.contains('fd-row');
      if (next) select(next); else { state.sel = null; drawAll(true); }
      if (next && onRow) { const row = document.querySelector('.fd-row[data-sel="' + next + '"]'); if (row) row.focus({ preventScroll: true }); }
    });
  }
  const sendDraft = (it) => act(() => api('/api/cards/' + it.card.id + '/send', {}));
  const assign = (it, project) => act(() => api('/api/cards/' + it.card.id + '/assign', { project }));
  function withdraw(it) {
    if (state.armed !== it.key) { state.armed = it.key; drawAll(true); setTimeout(() => { if (state.armed === it.key) { state.armed = null; drawAll(true); } }, 4000); return; }
    state.armed = null;
    close(it);
  }
  async function loadThread(id) {
    try {
      const r = await api('/api/cards/' + id);
      state.threads[id] = r.thread;
      state.extras[id] = { links: r.links || [], mentionedBy: r.mentionedBy || [], files: r.files || {} };
      if (state.sel === 'card:' + id) drawDetail(false);
    } catch (e) { /* shown on the next refresh */ }
  }

  // writing with structure: markdown, card numbers, files

  const refWord = (card) => 'FD-' + card.ref;
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Row text stays one plain line: a file shows as its name, and the marks are left out.
  const plain = (text) => text.replace(/!?\[([^\]]*)\]\(fd-file:[0-9a-f]{64}\)/g, '[$1]').replace(/^\|[\s:|-]+\|\s*$/gm, '').replace(/^(#{1,3}|>|[-*])\s+/gm, '').replace(/[*`]{1,3}/g, '').replace(/\s*\|\s*/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
  function inline(s) {
    // Code spans are lifted out first so nothing inside them is read as markup.
    const held = [];
    let t = esc(s).replace(/`([^`\n]+)`/g, (_, c) => { held.push('<code>' + c + '</code>'); return '\u0000' + (held.length - 1) + '\u0000'; });
    t = t.replace(/!\[([^\]]*)\]\(fd-file:([0-9a-f]{64})\)/g, '<a class="fd-md-img" href="/api/files/$2" target="_blank" rel="noopener"><img src="/api/files/$2" alt="$1" loading="lazy"></a>')
      .replace(/\[([^\]]+)\]\(fd-file:([0-9a-f]{64})\)/g, '<a class="fd-md-file" href="/api/files/$2" target="_blank" rel="noopener">$1</a>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<em>$2</em>')
      .replace(/\bFD-(\d{1,9})\b/g, '<a class="fd-md-ref" href="#FD-$1" data-ref="$1">FD-$1</a>');
    return t.replace(/\u0000(\d+)\u0000/g, (_, i) => held[Number(i)]);
  }
  // A small, strict markdown reader. Everything is escaped first, and only the tags written here can come out.
  function md(text) {
    const out = [];
    const lines = text.replace(/\r/g, '').split('\n');
    let i = 0;
    const para = [];
    const flush = () => { if (para.length) { out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para.length = 0; } };
    while (i < lines.length) {
      const line = lines[i];
      if (/^```/.test(line)) {
        flush();
        const code = [];
        i++;
        while (i < lines.length && !/^```/.test(lines[i])) code.push(lines[i++]);
        i++;
        out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
        continue;
      }
      const head = /^(#{1,3})\s+(.*)$/.exec(line);
      if (head) { flush(); out.push('<h' + (head[1].length + 2) + '>' + inline(head[2]) + '</h' + (head[1].length + 2) + '>'); i++; continue; }
      if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
        flush();
        const ordered = /^\s*\d/.test(line);
        const items = [];
        while (i < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[i])) items.push('<li>' + inline(lines[i++].replace(/^\s*([-*]|\d+[.)])\s+/, '')) + '</li>');
        out.push((ordered ? '<ol>' : '<ul>') + items.join('') + (ordered ? '</ol>' : '</ul>'));
        continue;
      }
      if (/^>\s?/.test(line)) {
        flush();
        const quoted = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) quoted.push(inline(lines[i++].replace(/^>\s?/, '')));
        out.push('<blockquote>' + quoted.join('<br>') + '</blockquote>');
        continue;
      }
      if (/^\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
        flush();
        const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
        const headRow = cells(line);
        i += 2;
        const rows = [];
        while (i < lines.length && /^\|.*\|\s*$/.test(lines[i])) rows.push(cells(lines[i++]));
        out.push('<div class="fd-md-table"><table><thead><tr>' + headRow.map((c) => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' + rows.map((r) => '<tr>' + r.map((c) => '<td>' + c + '</td>').join('') + '</tr>').join('') + '</tbody></table></div>');
        continue;
      }
      if (line.trim() === '') { flush(); i++; continue; }
      para.push(line);
      i++;
    }
    flush();
    const box = h('div', { class: 'fd-md' });
    box.innerHTML = out.join('');
    // Each code block gets a Copy button that takes just the code.
    for (const pre of box.querySelectorAll('pre')) {
      const code = pre.querySelector('code');
      // The button sits beside the block, not inside it, so it stays put when long code scrolls sideways.
      const wrap = h('div', { class: 'fd-code' });
      pre.replaceWith(wrap);
      wrap.append(pre);
      wrap.prepend(h('button', { type: 'button', class: 'fd-copy', 'aria-label': 'Copy this code', 'data-tip': 'Copy this code',
        on: { click: () => (navigator.clipboard ? navigator.clipboard.writeText(code.textContent) : Promise.reject()).then(() => flash('Copied the code.'), () => flash('The code could not be copied here.', true)) } }, icon('copy'), 'Copy'));
    }
    return box;
  }
  const sizeWord = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  function fileList(files) {
    if (!files || !files.length) return null;
    return h('div', { class: 'fd-files' }, files.map((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type)
      ? h('a', { class: 'fd-file is-image', href: '/api/files/' + f.sha, target: '_blank', rel: 'noopener', 'data-tip': f.name }, h('img', { src: '/api/files/' + f.sha, alt: f.name, loading: 'lazy' }))
      : h('a', { class: 'fd-file', href: '/api/files/' + f.sha, target: '_blank', rel: 'noopener' }, icon('save'), h('span', { class: 'fd-file-name' }, f.name), h('span', { class: 'fd-file-size' }, sizeWord(f.size)))));
  }
  async function uploadFile(file) {
    const r = await fetch('/api/files', { method: 'POST', headers: { 'x-frontdesk': '1', 'content-type': file.type || 'application/octet-stream', 'x-filename': encodeURIComponent(file.name || 'pasted') }, body: file });
    const j = await r.json();
    if (!r.ok) throw new Error((j.error && j.error.message) || 'The file was refused.');
    return j.markdown;
  }
  function insertAt(area, text) {
    const a = area.selectionStart, b = area.selectionEnd;
    const lead = a > 0 && !/\s$/.test(area.value.slice(0, a)) ? ' ' : '';
    area.setRangeText(lead + text + ' ', a, b, 'end');
    area.dispatchEvent(new Event('input', { bubbles: true }));
  }
  async function addFiles(area, files) {
    for (const f of files) {
      try { insertAt(area, await uploadFile(f)); } catch (e) { flash('Not attached. ' + e.message, true); }
    }
    area.focus();
  }
  // Any writing box takes files three ways: pasted, dropped, or picked with the Attach button.
  function takesFiles(area) {
    area.addEventListener('paste', (e) => { const fs = [...(e.clipboardData ? e.clipboardData.files : [])]; if (fs.length) { e.preventDefault(); addFiles(area, fs); } });
    area.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); area.classList.add('is-drop'); } });
    area.addEventListener('dragleave', () => area.classList.remove('is-drop'));
    area.addEventListener('drop', (e) => { area.classList.remove('is-drop'); const fs = [...(e.dataTransfer ? e.dataTransfer.files : [])]; if (fs.length) { e.preventDefault(); addFiles(area, fs); } });
  }
  function writeTools(area) {
    const pick = h('input', { type: 'file', multiple: true, hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
    pick.addEventListener('change', () => { addFiles(area, [...pick.files]); pick.value = ''; });
    const view = h('div', { class: 'fd-preview', hidden: true, 'aria-live': 'polite' });
    const show = h('button', { type: 'button', class: 'kit-btn fd-tool', 'aria-pressed': 'false', 'aria-label': 'Preview', 'data-tip': 'Preview how it will read' }, icon('eye'), h('span', {}, 'Preview'));
    const redraw = () => { if (!view.hidden) view.replaceChildren(area.value.trim() ? md(area.value) : h('p', { class: 'fd-quiet' }, 'Nothing written yet.')); };
    show.addEventListener('click', () => { view.hidden = !view.hidden; show.setAttribute('aria-pressed', String(!view.hidden)); redraw(); });
    area.addEventListener('input', redraw);
    takesFiles(area);
    return [h('div', { class: 'fd-tools' }, h('button', { type: 'button', class: 'kit-btn fd-tool', 'aria-label': 'Attach', 'data-tip': 'Attach a file, or paste or drop one', on: { click: () => pick.click() } }, icon('save'), h('span', {}, 'Attach')), show, pick), view];
  }
  function copyRef(card) {
    const word = refWord(card);
    (navigator.clipboard ? navigator.clipboard.writeText(word) : Promise.reject()).then(() => flash('Copied ' + word + '.'), () => flash(word + ' could not be copied here.', true));
  }
  // The chip stays small to read; on a touch screen its button grows around it to a thumb's size.
  const refChip = (card) => h('button', { type: 'button', class: 'fd-refbtn', 'data-tip': 'Copy ' + refWord(card), 'aria-label': 'Copy the number ' + refWord(card), on: { click: (e) => { e.stopPropagation(); copyRef(card); } } }, h('span', { class: 'fd-ref' }, refWord(card)));
  function openRef(n) {
    const d = state.data;
    const card = d && [...d.cards, ...d.closed].find((c) => c.ref === n);
    if (!card) { flash('FD-' + n + ' is not on this desk.', true); return; }
    if (card.state === 'closed' || card.state === 'expired') state.showDone = true;
    state.filter = null;
    select('card:' + card.id, { scroll: true });
  }

  // the capture box

  function drawKinds() {
    $('fd-kinds').replaceChildren(...KINDS.map((k) => h('button', {
      type: 'button', role: 'radio', class: 'kit-btn fd-kind', 'aria-checked': String(k.verb === state.verb), 'data-tip': k.help, 'data-tip-start': true,
      on: { click: () => setVerb(k.verb, true) },
    }, icon(k.icon), h('span', {}, k.word))));
    $('fd-hint').replaceChildren(kindOf(state.verb).help, ' Start with ', ...KINDS.slice(1).flatMap((k) => [kbd(k.mark), ' ']), 'or ', kbd('@place'), ' to set these as you type. A line of ', kbd('---'), ' starts another card.');
  }
  function setVerb(verb, focus) { state.verb = verb; store('fd-verb', verb); drawKinds(); drawPlace(); if (focus) $('fd-text').focus(); }

  function drawPlace() {
    $('fd-place-name').textContent = placeName(state.place);
    // The empty box says what kind of card it will be and where it will go.
    $('fd-text').placeholder = 'Write a ' + kindOf(state.verb).word.toLowerCase() + (state.place ? ' for ' + placeName(state.place) : ', to sort later');
    // With no place chosen nothing goes out, so the button does not claim to send.
    syncSend();
    $('fd-place-tile').replaceChildren(tile(state.place ? state.place.project : null, 'is-small'));
    const panel = $('fd-place-panel');
    if (panel.hidden) return;
    const projects = (state.data && state.data.projects) || [];
    const same = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
    const opt = (place, label, sub, cls) => h('button', {
      type: 'button', role: 'radio', class: 'kit-btn fd-place-opt' + (cls ? ' ' + cls : ''), 'aria-checked': String(same(place, state.place)),
      on: { click: () => { setPlace(place); togglePlace(false); $('fd-text').focus(); } },
    }, place && place.session ? face(place.session) : tile(place ? place.project : null, 'is-small'), h('span', {}, label, sub ? h('span', { class: 'fd-place-sub' }, ' ' + sub) : null), icon('check', 'fd-check'));
    const rows = [opt(null, 'Unsorted', 'Kept until you choose a place')];
    for (const p of projects) {
      rows.push(opt({ project: p.path, session: null }, p.slug, p.live.length ? (p.live.length === 1 ? '1 agent working here' : p.live.length + ' agents working here') : 'Nobody here now, so it waits'));
      for (const s of p.live) rows.push(opt({ project: p.path, session: s.alias }, 'Only ' + s.alias, '', 'is-session'));
    }
    panel.replaceChildren(...rows);
  }
  function setPlace(place) { state.place = place; store('fd-place', place); drawPlace(); }
  function togglePlace(open) {
    const panel = $('fd-place-panel');
    const next = open === undefined ? panel.hidden : open;
    panel.hidden = !next;
    $('fd-place').setAttribute('aria-expanded', String(next));
    drawPlace();
  }

  function flash(text, bad) {
    const el = $('fd-sent');
    el.textContent = text;
    el.className = 'fd-sent' + (bad ? ' is-bad' : '') + ' is-new';
    el.addEventListener('animationend', () => el.classList.remove('is-new'), { once: true });
  }

  // Typing a mark first picks the kind, and @name aims the card, so neither needs the mouse.
  function readMarks() {
    const box = $('fd-text');
    let v = box.value;
    const kind = KINDS.find((k) => v.startsWith(k.mark + ' '));
    if (kind) { v = v.slice(2); setVerb(kind.verb, false); }
    const at = v.match(/^@([A-Za-z0-9._-]+)\s/);
    if (at) {
      const want = at[1].toLowerCase();
      const projects = (state.data && state.data.projects) || [];
      const proj = projects.find((p) => p.slug.toLowerCase().startsWith(want));
      const sess = projects.flatMap((p) => p.live.map((s) => ({ project: p.path, session: s.alias }))).find((s) => s.session.toLowerCase().startsWith(want));
      if (proj || sess) { setPlace(proj ? { project: proj.path, session: null } : sess); v = v.slice(at[0].length); }
    }
    if (v !== box.value) box.value = v;
    store('fd-scratch', box.value);
    syncSend();
  }
  // A line of three or more dashes splits what you wrote into separate cards.
  // Each piece may start with its own kind mark and @place; one without them takes the box's.
  function pieces(text) {
    const projects = (state.data && state.data.projects) || [];
    return text.split(/^[ \t]*-{3,}[ \t]*$/m).map((s) => s.trim()).filter(Boolean).map((s) => {
      let verb = state.verb;
      let place = state.place;
      const kind = KINDS.find((k) => s.startsWith(k.mark + ' '));
      if (kind) { verb = kind.verb; s = s.slice(2).trimStart(); }
      const at = s.match(/^@([A-Za-z0-9._-]+)\s/);
      if (at) {
        const want = at[1].toLowerCase();
        const proj = projects.find((p) => p.slug.toLowerCase().startsWith(want));
        const sess = projects.flatMap((p) => p.live.map((x) => ({ project: p.path, session: x.alias }))).find((x) => x.session.toLowerCase().startsWith(want));
        if (proj || sess) { place = proj ? { project: proj.path, session: null } : sess; s = s.slice(at[0].length).trim(); }
      }
      return { verb, place, text: s };
    }).filter((p) => p.text);
  }
  function syncSend() {
    const blank = $('fd-text').value.trim() === '';
    $('fd-send').disabled = blank;
    $('fd-draft').disabled = blank;
    const n = blank ? 0 : pieces($('fd-text').value).length;
    $('fd-send-word').textContent = n > 1 ? 'Send ' + n + ' cards' : state.place ? 'Send' : 'Keep unsorted';
  }
  let sending = false;
  async function submit(asDraft) {
    const box = $('fd-text');
    const text = box.value.trim();
    if (!text || sending) return;
    sending = true;
    $('fd-send').disabled = true;
    $('fd-draft').disabled = true;
    const all = pieces(text);
    if (all.length > 1) {
      // Several cards go one at a time; whatever did not go stays in the box to try again.
      let done = 0;
      try {
        for (const p of all) {
          await api('/api/cards', { id: newId(), verb: p.verb, text: p.text, project: p.place ? p.place.project : null, session: p.place ? p.place.session : null, draft: asDraft });
          done += 1;
        }
        box.value = '';
        flash(all.length + (asDraft ? ' cards saved as drafts.' : ' cards sent.'));
      } catch (e) {
        box.value = all.slice(done).map((p) => p.text).join('\n\n---\n\n');
        flash((done ? done + ' of ' + all.length + ' sent. The rest are still in the box. ' : 'Not sent. ') + e.message, true);
      }
      store('fd-scratch', box.value);
      refresh();
      sending = false;
      syncSend();
      return;
    }
    try {
      const r = await api('/api/cards', { id: newId(), verb: state.verb, text, project: state.place ? state.place.project : null, session: state.place ? state.place.session : null, draft: asDraft });
      box.value = '';
      store('fd-scratch', '');
      const word = kindOf(state.verb).word;
      flash(asDraft ? word + ' saved as a draft.' : r.card.state === 'routed' ? word + ' sent to ' + who(r.card) + '.' : word + ' saved. ' + whereabouts(r.card));
      refresh();
    } catch (e) {
      flash('Not sent. ' + e.message, true);
    }
    sending = false;
    syncSend();
    box.focus();
  }

  // rows, shared by the list and the board

  function stagePip(it) {
    const s = STAGES[it.stage];
    const other = it.type === 'card' ? foreignWriter(it.card) : null;
    if (other) return h('span', { class: 'fd-pip is-warn', 'data-foreign': '1' }, icon('alert'), 'Draft by ' + other);
    return h('span', { class: 'fd-pip' + (s.tone ? ' is-' + s.tone : '') }, icon(s.icon), s.word);
  }
  function rowActions(it) {
    if (it.type === 'ask') return [quick('Answer', 'reply', () => select(it.key, { focus: true }), 'r')];
    const out = [];
    if (it.stage === 'draft') out.push(quick('Send', 'send', () => sendDraft(it), 's'));
    if (it.stage === 'gated') out.push(quick('Answer', 'reply', () => select(it.key, { focus: true }), 'r'));
    if (it.stage === 'answered') out.push(quick('Follow up', 'reply', () => select(it.key, { focus: true }), 'r'));
    if (it.stage === 'answered') out.push(quick('Mark done', 'check', () => done(it), 'e'));
    const hint = hintFor(it);
    if (hint) out.push(quick('Send to ' + baseName(hint.project), 'send', () => assign(it, hint.project)));
    return out;
  }
  // The clerk's guess at a place for an unsorted card. It is only ever offered, never applied.
  function hintFor(it) {
    const hints = state.data && state.data.waiting.hints;
    return it.type === 'card' && it.stage === 'unsorted' && hints ? hints[it.card.id] || null : null;
  }
  function row(it, compact) {
    const sel = state.sel === it.key;
    const tone = STAGES[it.stage].tone;
    return h('article', {
      class: 'fd-row' + (sel ? ' is-sel' : '') + (it.unread ? ' is-unread' : '') + (tone === 'warn' || tone === 'bad' ? ' is-' + tone : '') + (compact ? ' is-compact' : ''), 'data-sel': it.key, 'data-key': it.key, tabindex: '0', 'aria-current': sel ? 'true' : null,
      on: { click: () => select(it.key), keydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); select(it.key, { focus: true }); } } },
    },
      it.unread ? h('span', { class: 'fd-unseen', role: 'img', 'aria-label': 'Not read yet' }) : null,
      h('p', { class: 'fd-meta' },
        stagePip(it),
        it.project ? h('span', { class: 'fd-where-chip' }, tile(it.project, 'is-small'), baseName(it.project)) : null,
        it.type === 'ask' ? h('span', { class: 'fd-with' }, face(it.ask.from), it.ask.from) : null,
        h('span', { class: 'fd-time' }, ago(it.ts))),
      h('p', { class: it.type === 'ask' ? 'fd-back-body fd-clip' : 'fd-said fd-clip' }, plain(it.text)),
      it.reply && !compact ? h('p', { class: 'fd-snippet is-answer fd-clip' }, h('span', { class: 'fd-snippet-who' }, it.reply.from + ' answered '), plain(it.reply.body)) : null,
      it.type === 'card' && it.stage === 'gated' && !compact ? h('p', { class: 'fd-snippet fd-clip', 'data-gate': '1' }, h('span', { class: 'fd-snippet-who' }, it.card.needsOwner.by + ' needs you: '), it.card.needsOwner.why) : null,
      hintFor(it) && !compact ? h('p', { class: 'fd-snippet fd-clip', 'data-hint': '1' }, h('span', { class: 'fd-snippet-who' }, 'The clerk suggests ' + baseName(hintFor(it).project) + ': '), hintFor(it).why) : null,
      it.type === 'card' ? h('p', { class: 'fd-book' },
        h('span', { class: 'fd-kindmark' }, icon(it.kind.icon), it.kind.word),
        // In a row on a touch screen the number is only shown: a chip that small is no target for a thumb. The opened card has the button.
        matchMedia('(pointer: coarse)').matches ? h('span', { class: 'fd-ref is-flat' }, refWord(it.card)) : refChip(it.card),
        it.withWho && !compact ? h('span', { class: 'fd-with' }, it.card.routedTo.startsWith('proj:') ? null : face(it.withWho), it.withWho) : null) : null,
      compact ? null : h('div', { class: 'fd-quicks' }, rowActions(it)));
  }
  const empty = (text) => h('p', { class: 'fd-empty' }, text);
  const loading = () => h('p', { class: 'fd-empty fd-loading' }, h('span', { class: 'kit-spin', role: 'img', 'aria-label': 'Loading' }), 'Loading');
  function group(title, items, emptyText, extra, id) {
    return h('section', { class: 'fd-group', 'data-group': id || null }, h('h2', {}, title, h('span', { class: 'fd-count' }, String(items.length)), extra || null), items.length ? items.map((it) => row(it)) : empty(emptyText));
  }

  // the four views

  function listView(items) {
    const rank = (it) => it.stage === 'gated' ? 2 : it.stage === 'asked' ? 1 : 0;
    const you = items.filter(needsYou).sort((a, b) => rank(b) - rank(a) || byTime(a, b));
    const drafts = items.filter((it) => it.stage === 'draft').sort(byTime);
    const out = items.filter((it) => !needsYou(it) && it.stage !== 'draft' && it.stage !== 'done').sort(byTime);
    const finished = items.filter((it) => it.stage === 'done').sort(byTime);
    state.order = [...you, ...drafts, ...out, ...(state.showDone ? finished : [])].map((it) => it.key);
    const toggle = h('button', { type: 'button', class: 'kit-btn fd-group-toggle', 'aria-expanded': String(state.showDone), on: { click: () => { state.showDone = !state.showDone; drawAll(true); } } }, state.showDone ? 'Hide' : 'Show', icon('chevron', 'fd-chev'));
    return [
      group('Needs you', you, state.filter || state.query ? 'Nothing here needs you.' : 'Nothing needs you. Answers and questions from your agents show up here.', null, 'you'),
      drafts.length ? group('Drafts', drafts, '', null, 'drafts') : null,
      group('Out with agents', out, 'Nothing is out with an agent. Cards you send appear here until they are answered.', null, 'out'),
      h('section', { class: 'fd-group', 'data-group': 'done' }, h('h2', {}, 'Done', h('span', { class: 'fd-count' }, String(finished.length)), finished.length ? toggle : null), state.showDone ? finished.map((it) => row(it)) : null),
    ];
  }

  const COLS = [
    { id: 'kind', title: 'Kind', get: (it) => it.kind.word },
    { id: 'text', title: 'Card', get: (it) => it.text.toLowerCase() },
    { id: 'place', title: 'Place', get: (it) => baseName(it.project) },
    { id: 'with', title: 'With', get: (it) => it.withWho },
    { id: 'stage', title: 'Where it is', get: (it) => Object.keys(STAGES).indexOf(it.stage) },
    { id: 'updated', title: 'Last change', get: (it) => it.ts },
  ];
  function tableView(items) {
    const col = COLS.find((c) => c.id === state.sort.by) || COLS[5];
    const sorted = [...items].sort((a, b) => { const x = col.get(a), y = col.get(b); return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir; });
    state.order = sorted.map((it) => it.key);
    const head = h('tr', {}, COLS.map((c) => h('th', { scope: 'col', 'aria-sort': state.sort.by === c.id ? (state.sort.dir === 1 ? 'ascending' : 'descending') : null },
      h('button', { type: 'button', class: 'kit-btn fd-th', on: { click: () => { state.sort = { by: c.id, dir: state.sort.by === c.id ? -state.sort.dir : 1 }; store('fd-sort', state.sort); drawAll(true); } } }, c.title, state.sort.by === c.id ? icon('chevron', 'fd-chev' + (state.sort.dir === 1 ? ' is-up' : '')) : icon('sort', 'fd-sort-idle')))));
    const body = sorted.map((it) => h('tr', { class: 'fd-tr' + (state.sel === it.key ? ' is-sel' : '') + (it.unread ? ' is-unread' : ''), 'data-sel': it.key, tabindex: '0', on: { click: () => select(it.key), keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); select(it.key, { focus: true }); } } } },
      h('td', {}, h('span', { class: 'fd-kindmark' }, icon(it.kind.icon), it.kind.word)),
      h('td', { class: 'fd-td-text' }, h('span', { class: it.type === 'ask' ? '' : 'fd-voice' }, it.text)),
      h('td', {}, it.project ? h('span', { class: 'fd-where-chip' }, tile(it.project, 'is-small'), baseName(it.project)) : h('span', { class: 'fd-quiet' }, 'Unsorted')),
      h('td', {}, it.withWho || h('span', { class: 'fd-quiet' }, 'Nobody yet')),
      h('td', {}, stagePip(it)),
      h('td', { class: 'fd-time' }, ago(it.ts))));
    if (!sorted.length) return [empty('No cards match. Clear the search or pick another place.')];
    return [h('div', { class: 'fd-table-wrap' }, h('table', { class: 'fd-table' }, h('thead', {}, head), h('tbody', {}, body)))];
  }

  function boardView(items) {
    const cols = COLUMNS.map((c) => ({ ...c, items: items.filter((it) => STAGES[it.stage].col === c.id).sort(byTime) }));
    state.order = cols.flatMap((c) => c.items.map((it) => it.key));
    // One button per lane, so a lane past the edge of a narrow board is a press away.
    const jump = (id) => { const lane = document.querySelector('.fd-lane[data-lane="' + id + '"]'); if (lane) lane.scrollIntoView({ block: 'nearest', inline: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); };
    return [h('nav', { class: 'fd-lanejumps', 'aria-label': 'Jump to a lane' }, cols.map((c) => h('button', { type: 'button', class: 'kit-btn fd-lanejump' + (c.id === 'you' && c.items.length ? ' is-you' : ''), on: { click: () => jump(c.id) } }, c.title, h('span', { class: 'fd-count' }, String(c.items.length))))),
      h('div', { class: 'fd-board' }, cols.map((c) => h('section', { class: 'fd-lane', 'data-lane': c.id },
      h('h2', {}, c.title, h('span', { class: 'fd-count' }, String(c.items.length))),
      c.items.length ? c.items.map((it) => row(it, true)) : empty(c.empty))))];
  }

  const HAPPENED = { created: ['pencil', 'You wrote'], sent: ['send', 'Went out'], reply: ['reply', 'answered'], progress: ['work', 'said'], notice: ['clock', 'Reminder'] };
  function recentView() {
    const all = (state.data && state.data.recent) || [];
    const q = state.query.trim().toLowerCase();
    const list = all.filter((e) => (!state.filter || (state.filter === 'unsorted' ? !e.card.project : e.card.project === state.filter)) && (!q || (e.body + ' ' + e.card.text + ' ' + e.from).toLowerCase().includes(q)));
    state.order = [...new Set(list.map((e) => 'card:' + e.card.id))];
    if (!list.length) return [empty('Nothing has happened yet. Cards and answers are listed here as they come.')];
    const out = [];
    let day = '';
    for (const e of list) {
      const d = dayWord(e.ts);
      if (d !== day) { day = d; out.push(h('h2', { class: 'fd-day' }, d)); }
      const [ic, word] = e.kind === 'notice' && e.from === 'frontdesk' ? ['goal', 'Filed on the goal'] : HAPPENED[e.kind] || HAPPENED.sent;
      const key = 'card:' + e.card.id;
      const lead = e.kind === 'reply' || e.kind === 'progress' ? e.from + ' ' + word : word;
      out.push(h('article', { class: 'fd-event' + (state.sel === key ? ' is-sel' : ''), 'data-sel': key, tabindex: '0', on: { click: () => select(key), keydown: (ev) => { if (ev.key === 'Enter') select(key, { focus: true }); } } },
        h('span', { class: 'fd-event-icon' }, icon(ic)),
        h('p', { class: 'fd-meta' }, h('span', { class: 'fd-event-lead' }, lead), h('span', { class: 'fd-kindmark' }, icon(kindOf(e.card.verb).icon), kindOf(e.card.verb).word), e.card.project ? h('span', { class: 'fd-where-chip' }, tile(e.card.project, 'is-small'), baseName(e.card.project)) : null, h('span', { class: 'fd-time' }, clock(new Date(e.ts * 1000)))),
        h('p', { class: (e.kind === 'reply' || e.kind === 'progress' ? 'fd-back-body' : 'fd-said') + ' fd-clip' }, e.kind === 'sent' || e.kind === 'created' ? e.card.text : e.body)));
    }
    return out;
  }

  // One block per place: four short lists nobody writes by hand, each line showing where it came from.
  function journalView() {
    const d = state.data;
    state.order = [];
    const places = d.projects.filter((p) => !state.filter || p.path === state.filter);
    if (state.filter === 'unsorted' || !places.length) return [empty('A journal belongs to a place. Pick one on the left, or wait for an agent to start working in a folder.')];
    return places.map((p) => {
      const j = state.journals[p.slug];
      const head = h('h2', { class: 'fd-journal-head' }, tile(p.path, 'is-small'), h('span', {}, p.slug),
        p.live.length ? h('span', { class: 'fd-journal-who' }, p.live.map((s) => face(s.alias)), p.live.map((s) => s.alias).join(', ')) : null);
      if (!j) return h('section', { class: 'fd-journal', 'data-journal': p.slug }, head, state.journalFailed[p.slug]
        ? h('div', { class: 'fd-empty fd-retry' }, h('span', {}, 'The journal for this place could not be read.'), button('Try again', 'clock', () => { state.journalFailed[p.slug] = false; drawAll(true); loadJournals(true); }))
        : loading());
      const total = JOURNAL_PARTS.reduce((n, part) => n + j.sections[part.id].lines.length, 0);
      if (!total) return h('section', { class: 'fd-journal', 'data-journal': p.slug }, head, empty('Nothing recorded here this week: no commits, goal rows or cards.'));
      const line = (l) => {
        const kind = l.src.split(':')[0];
        const [ic, word] = JOURNAL_SOURCE[kind] || JOURNAL_SOURCE.card;
        const ref = l.src.slice(kind.length + 1);
        const mark = h('span', { class: 'fd-jsrc', 'data-tip': word + ' ' + ref, 'aria-label': word + ' ' + ref }, icon(ic));
        const text = kind === 'card'
          ? h('button', { type: 'button', class: 'fd-jtext fd-jlink', on: { click: () => select('card:' + ref) } }, l.text)
          : h('span', { class: 'fd-jtext' }, l.text);
        return h('li', { class: 'fd-jline', 'data-src': l.src }, mark, text, h('span', { class: 'fd-time' }, ago(l.ts)));
      };
      return h('section', { class: 'fd-journal', 'data-journal': p.slug }, head, h('div', { class: 'fd-journal-grid' }, JOURNAL_PARTS.map((part) => {
        const s = j.sections[part.id];
        return h('div', { class: 'fd-jpart', 'data-part': part.id },
          h('h3', {}, icon(part.icon), part.title, s.lines.length ? h('span', { class: 'fd-count' }, String(s.lines.length + s.more)) : null),
          s.lines.length ? h('ul', {}, s.lines.map(line)) : h('p', { class: 'fd-jnone' }, 'Nothing'),
          s.more ? h('p', { class: 'fd-jmore' }, s.more + ' more not shown') : null);
      })));
    });
  }
  // A journal costs a few commands to build, so it is read when the view opens and then twice a minute.
  let journalAt = 0;
  async function loadJournals(now) {
    if (state.view !== 'journal' || !state.data) return;
    if (!now && Date.now() - journalAt < 30000) return;
    journalAt = Date.now();
    await Promise.all(state.data.projects.map(async (p) => {
      try { state.journals[p.slug] = (await api('/api/projects/' + encodeURIComponent(p.slug) + '/journal')).journal; state.journalFailed[p.slug] = false; }
      catch (e) { state.journalFailed[p.slug] = true; }
    }));
    drawAll(false);
  }

  // the rail of places

  function drawRail(items, force) {
    const d = state.data;
    zone('fd-rail', JSON.stringify([d && d.projects, state.filter, state.showPlaces, items.map((it) => [it.project, it.stage, it.unread])]), () => {
      const count = (f) => items.filter(f).length;
      const entry = (id, glyph, name, line, counts, cls) => h('button', { type: 'button', class: 'kit-btn fd-placecard' + (cls ? ' ' + cls : ''), 'aria-pressed': String(state.filter === id), 'data-place': id === null ? 'all' : id,
        on: { click: () => pickPlace(id) } },
        glyph, h('span', { class: 'fd-placecard-text' }, h('span', { class: 'fd-placecard-name' }, name), line ? h('span', { class: 'fd-placecard-line' + (line.quiet ? ' is-quiet' : '') }, line.faces || null, line.text) : null),
        h('span', { class: 'fd-badges' }, counts.filter((c) => c.n).map((c) => h('span', { class: 'fd-badge' + (c.tone ? ' is-' + c.tone : ''), 'data-tip': c.n + ' ' + c.label, 'aria-label': c.n + ' ' + c.label }, c.tone === 'you' ? h('span', { class: 'fd-badge-dot', 'aria-hidden': 'true' }) : null, icon(c.icon), String(c.n)))));
      // The need-you count uses the same rule as the Needs you list, so the two always agree.
      const badges = (f) => [
        { n: count((it) => f(it) && needsYou(it)), icon: 'reply', label: 'need you', tone: 'you' },
        { n: count((it) => f(it) && ['sent', 'seen', 'working'].includes(it.stage)), icon: 'send', label: 'out with agents' },
        { n: count((it) => f(it) && !needsYou(it) && ['waiting', 'pulled', 'blocked', 'unsorted'].includes(it.stage)), icon: 'clock', label: 'waiting to go out' },
        { n: count((it) => f(it) && it.stage === 'draft'), icon: 'pencil', label: 'drafts' },
      ];
      const manage = h('button', { type: 'button', class: 'kit-btn kit-icon-only fd-manage', 'aria-label': 'Add, rename or merge places', 'data-tip': 'Add, rename or merge places', 'aria-pressed': String(state.showPlaces),
        on: { click: () => { state.showPlaces = !state.showPlaces; state.showKeys = false; if (state.showPlaces) state.sel = null; drawAll(true); } } }, icon('pencil'));
      const out = [h('div', { class: 'fd-rail-head' }, h('h2', {}, 'Places'), manage), entry(null, h('span', { class: 'fd-tile fd-tile-none', 'aria-hidden': 'true' }, icon('all')), 'Everything', null, badges(() => true))];
      if (!d) return [...out, loading()];
      for (const p of d.projects) {
        out.push(entry(p.path, tile(p.path), p.slug, p.live.length ? { faces: p.live.map((s) => face(s.alias)), text: p.live.map((s) => s.alias).join(', ') } : { text: 'Nobody here now', quiet: true }, badges((it) => it.project === p.path)));
      }
      out.push(entry('unsorted', tile(null), 'Unsorted', null, badges((it) => !it.project)));
      if (!d.projects.length) out.push(empty('No places yet. One appears when an agent starts working in a folder.'));
      return out;
    }, force);
  }
  function pickPlace(id) {
    state.filter = state.filter === id ? null : id;
    if (state.filter && state.filter !== 'unsorted') setPlace({ project: state.filter, session: null });
    drawAll(true);
  }
  function stepPlace(dir) {
    const ids = [null, ...((state.data && state.data.projects) || []).map((p) => p.path), 'unsorted'];
    const next = ids[(ids.indexOf(state.filter) + dir + ids.length) % ids.length];
    state.filter = next;
    if (next && next !== 'unsorted') setPlace({ project: next, session: null });
    drawAll(true);
  }

  // the detail pane: one card, its thread, and what can be done with it

  function replyBox(key, placeholder, label, send) {
    const err = h('p', { class: 'fd-err', role: 'alert' });
    const area = h('textarea', { class: 'fd-draft', rows: '1', 'aria-label': placeholder, placeholder, 'data-draft': key });
    const go = h('button', { type: 'button', class: 'kit-btn fd-send', disabled: true }, icon('send'), h('span', {}, label), kbd('⌘↵'));
    area.addEventListener('input', () => { go.disabled = area.value.trim() === ''; });
    area.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !go.disabled) { e.preventDefault(); go.click(); } });
    go.addEventListener('click', async () => {
      go.disabled = true;
      err.textContent = '';
      try { await send(area.value.trim()); area.value = ''; refresh(); }
      catch (e) { err.textContent = 'Not sent. ' + e.message; go.disabled = false; }
    });
    const [tools, view] = writeTools(area);
    return h('div', { class: 'fd-reply-box' }, area, view, h('div', { class: 'fd-reply-foot' }, tools, err, go));
  }
  function keysSheet() {
    return [h('div', { class: 'fd-detail-head' }, h('h2', {}, 'Keyboard'), quick('Close', 'close', () => { state.showKeys = false; drawAll(true); }, 'Esc')),
      h('dl', { class: 'fd-keys' }, KEYS.map(([k, what]) => [h('dt', {}, k.split(' ').map((x) => kbd(x))), h('dd', {}, what)]))];
  }
  // The place manager: add a place by its folder before any agent is there, rename one, or fold one into another.
  function placesSheet() {
    const places = (state.data && state.data.projects) || [];
    const close = quick('Close', 'close', () => { state.showPlaces = false; drawAll(true); }, 'Esc');
    const field = (key, placeholder, value) => h('input', { class: 'fd-prop-input', 'data-draft': key, placeholder, 'aria-label': placeholder, value: value || '' });
    const read = (key) => { const el = document.querySelector('[data-draft="' + key + '"]'); return el ? el.value.trim() : ''; };
    const add = () => act(async () => {
      const path = read('place-new-path');
      if (!path) { flash('Write the folder for the new place first.', true); return; }
      await api('/api/places', { path, name: read('place-new-name') || null });
      flash('Added the place ' + (read('place-new-name') || baseName(path)) + '.');
      for (const k of ['place-new-path', 'place-new-name']) { const el = document.querySelector('[data-draft="' + k + '"]'); if (el) el.value = ''; }
    });
    const rows = places.map((p) => {
      const others = places.filter((o) => o.path !== p.path);
      return h('section', { class: 'fd-placerow', 'data-place-row': p.path },
        h('p', { class: 'fd-placerow-head' }, tile(p.path), h('span', { class: 'fd-placerow-name' }, p.slug), h('span', { class: 'fd-quiet fd-placerow-path' }, p.path)),
        h('div', { class: 'fd-placerow-acts' },
          field('place-name:' + p.path, 'New name for ' + p.slug, ''),
          button('Rename', 'pencil', () => act(async () => { const name = read('place-name:' + p.path); if (!name) return; await api('/api/places', { path: p.path, name }); flash('Renamed to ' + name + '.'); })),
          others.length ? h('select', { class: 'fd-prop-input', 'data-draft': 'place-into:' + p.path, 'aria-label': 'Merge ' + p.slug + ' into' }, others.map((o) => h('option', { value: o.path }, o.slug))) : null,
          others.length ? button('Merge into', 'folder', () => act(async () => {
            const into = read('place-into:' + p.path);
            const r = await api('/api/places/merge', { from: p.path, into });
            flash('Moved ' + r.moved + (r.moved === 1 ? ' card' : ' cards') + ' from ' + p.slug + ' to ' + baseName(into) + '.');
          })) : null));
    });
    return [h('div', { class: 'fd-detail-head' }, h('h2', {}, 'Places'), close),
      h('section', { class: 'fd-placerow is-new' },
        h('p', { class: 'fd-label' }, 'A new place, before any agent works there'),
        h('div', { class: 'fd-placerow-acts' }, field('place-new-path', 'Folder, like ~/Code/new-project'), field('place-new-name', 'Name, if not the folder’s'), button('Add place', 'folder', add))),
      rows.length ? rows : empty('No places yet.')];
  }
  // Move or copy an open card to another place, from the card itself.
  function moveCopy(card) {
    const places = ((state.data && state.data.projects) || []).filter((p) => p.path !== card.project);
    if (!places.length) return null;
    const pick = () => { const el = document.querySelector('[data-draft="move-to:' + card.id + '"]'); return el ? el.value : ''; };
    const go = (how) => act(async () => {
      const to = pick();
      const r = await api('/api/cards/' + card.id + '/' + how, { project: to });
      flash((how === 'move' ? 'Moved ' + refWord(card) : 'Copied ' + refWord(card) + ' as ' + refWord(r.card)) + ' to ' + baseName(to) + '.');
    });
    return h('div', { class: 'fd-movecopy' },
      h('p', { class: 'fd-label' }, 'File under another place'),
      h('div', { class: 'fd-placerow-acts' },
        h('select', { class: 'fd-prop-input', 'data-draft': 'move-to:' + card.id, 'aria-label': 'Place for ' + refWord(card) }, places.map((p) => h('option', { value: p.path }, p.slug))),
        button('Move', 'send', () => go('move')),
        button('Copy', 'copy', () => go('copy'))));
  }
  function editor(it) {
    const card = it.card;
    const projects = (state.data && state.data.projects) || [];
    const err = h('p', { class: 'fd-err', role: 'alert' });
    const area = h('textarea', { class: 'fd-draft fd-edit', rows: '3', 'aria-label': 'Card text', 'data-draft': 'edit:' + card.id }, card.text);
    const save = (patch) => act(() => api('/api/cards/' + card.id + '/edit', patch));
    area.addEventListener('keydown', (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); save({ text: area.value }); }
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && it.stage === 'draft') { e.preventDefault(); act(async () => { await api('/api/cards/' + card.id + '/edit', { text: area.value }); await api('/api/cards/' + card.id + '/send', {}); }); }
    });
    return [
      h('div', { class: 'fd-kinds', role: 'radiogroup', 'aria-label': 'Kind of card' }, KINDS.map((k) => h('button', { type: 'button', role: 'radio', class: 'kit-btn fd-kind', 'aria-checked': String(k.verb === card.verb), on: { click: () => save({ verb: k.verb, text: area.value }) } }, icon(k.icon), h('span', {}, k.word)))),
      h('div', { class: 'fd-reply-box' }, area, ...writeTools(area).reverse()),
      h('p', { class: 'fd-label' }, 'Place'),
      h('div', { class: 'fd-chips' },
        h('button', { type: 'button', class: 'kit-btn fd-chip', 'aria-pressed': String(!card.project), on: { click: () => save({ project: null, session: null, text: area.value }) } }, tile(null, 'is-small'), 'Unsorted'),
        projects.map((p) => h('button', { type: 'button', class: 'kit-btn fd-chip', 'aria-pressed': String(card.project === p.path), on: { click: () => save({ project: p.path, session: null, text: area.value }) } }, tile(p.path, 'is-small'), p.slug))),
      err,
      h('div', { class: 'fd-actions' },
        button('Save', 'save', () => save({ text: area.value }), { key: '⌘S' }),
        it.stage === 'draft' ? button('Send', 'send', () => act(async () => { await api('/api/cards/' + card.id + '/edit', { text: area.value }); await api('/api/cards/' + card.id + '/send', {}); }), { cls: 'fd-send', key: '⌘↵' }) : null,
        button(state.armed === it.key ? 'Confirm discard' : 'Discard', 'close', () => withdraw(it), { cls: state.armed === it.key ? 'is-armed' : '', key: 'x' })),
    ];
  }
  // A card becomes a gcc proposal in steps the owner drives: pick a model, read the draft, change it, file it.
  const PROPOSAL_KINDS = ['hooks', 'scripts', 'skills', 'config', 'docs', 'other'];
  const PROPOSAL_EFFORTS = ['small', 'medium', 'large'];
  function setProposal(patch) { state.proposal = patch && { ...state.proposal, ...patch }; drawAll(true); }
  async function openProposal(card) {
    state.proposal = { id: card.id, phase: 'pick', models: [], model: null, draft: null, error: null };
    try {
      const { models } = await api('/api/proposals/models');
      setProposal(models.length ? { models, model: models[0] } : { error: 'Drafting proposals is not set up on this desk.' });
    } catch (e) { setProposal({ error: e.message }); }
  }
  async function draftIt(card) {
    const p = state.proposal;
    setProposal({ phase: 'drafting', error: null });
    try {
      const { draft } = await api('/api/cards/' + card.id + '/proposal/draft', { model: p.model });
      if (state.proposal && state.proposal.id === card.id) setProposal({ phase: 'edit', draft });
    } catch (e) { if (state.proposal) setProposal({ phase: 'pick', error: e.message }); }
  }
  async function fileIt(card) {
    const read = (name) => { const el = document.querySelector('[data-draft="prop-' + name + ':' + card.id + '"]'); return el ? el.value : ''; };
    const draft = { title: read('title'), body: read('body'), category: read('category'), effort: read('effort'), tags: read('tags').split(/[\s,]+/).filter(Boolean) };
    setProposal({ phase: 'filing', error: null, draft });
    try {
      const r = await api('/api/cards/' + card.id + '/proposal/file', draft);
      state.proposal = null;
      flash(r.said);
      drawAll(true);
    } catch (e) { if (state.proposal) setProposal({ phase: 'edit', error: e.message }); }
  }
  function proposalPanel(card) {
    const p = state.proposal && state.proposal.id === card.id ? state.proposal : null;
    if (!p) return h('div', { class: 'fd-actions' }, button('Draft a gcc proposal', 'goal', () => openProposal(card), { act: 'proposal' }));
    const head = h('div', { class: 'fd-detail-head' }, h('p', { class: 'fd-label' }, 'gcc proposal from this card'), quick('Close the proposal', 'close', () => setProposal(null)));
    const err = p.error ? h('p', { class: 'fd-err', role: 'alert' }, p.error) : null;
    if (p.phase === 'pick' || p.phase === 'drafting') {
      return h('section', { class: 'fd-proposal', 'data-proposal': p.phase }, head,
        h('p', { class: 'fd-quiet' }, 'Pick the model that writes the draft. Nothing is filed until you approve it.'),
        p.models.length ? h('div', { class: 'fd-chips', role: 'radiogroup', 'aria-label': 'Model' }, p.models.map((m) => h('button', { type: 'button', role: 'radio', class: 'kit-btn fd-chip', 'aria-checked': String(m === p.model), disabled: p.phase === 'drafting', on: { click: () => setProposal({ model: m }) } }, m))) : null,
        err,
        p.model ? h('div', { class: 'fd-actions' }, p.phase === 'drafting'
          ? h('p', { class: 'fd-quiet', role: 'status' }, 'Writing the draft with ' + p.model + '. This can take a minute.')
          : button('Write the draft with ' + p.model, 'pencil', () => draftIt(card), { cls: 'fd-send', act: 'proposal-draft' })) : null);
    }
    const f = p.draft;
    const key = (name) => 'prop-' + name + ':' + card.id;
    const choose = (name, label, options, value) => h('label', { class: 'fd-prop-field' }, h('span', { class: 'fd-label' }, label),
      h('select', { class: 'fd-prop-input', 'data-draft': key(name) }, options.map((o) => h('option', { value: o, selected: o === value }, o))));
    return h('section', { class: 'fd-proposal', 'data-proposal': p.phase }, head,
      h('p', { class: 'fd-quiet' }, 'Written by ' + p.model + '. Change anything that is wrong, then file it.'),
      h('label', { class: 'fd-prop-field' }, h('span', { class: 'fd-label' }, 'Title'), h('input', { class: 'fd-prop-input', 'data-draft': key('title'), value: f.title })),
      h('label', { class: 'fd-prop-field' }, h('span', { class: 'fd-label' }, 'What to change and why'), h('textarea', { class: 'fd-prop-input', rows: '6', 'data-draft': key('body') }, f.body)),
      h('div', { class: 'fd-prop-pair' }, choose('category', 'Part of the gcc', PROPOSAL_KINDS, f.category), choose('effort', 'Effort', PROPOSAL_EFFORTS, f.effort)),
      h('label', { class: 'fd-prop-field' }, h('span', { class: 'fd-label' }, 'Tags, separated by spaces'), h('input', { class: 'fd-prop-input', 'data-draft': key('tags'), value: f.tags.join(' ') })),
      err,
      h('div', { class: 'fd-actions' },
        button(p.phase === 'filing' ? 'Filing the proposal' : 'File the proposal', 'check', () => fileIt(card), { cls: 'fd-send', disabled: p.phase === 'filing', act: 'proposal-file' }),
        button('Write it again', 'pencil', () => setProposal({ phase: 'pick', error: null }), { disabled: p.phase === 'filing' })));
  }
  function detailBody(it) {
    if (it.type === 'ask') {
      return [h('div', { class: 'fd-back' },
        h('p', { class: 'fd-back-who' }, face(it.ask.from), h('span', { class: 'fd-back-name' }, it.ask.from), 'asks you', h('span', { class: 'fd-time' }, ago(it.ts))),
        h('p', { class: 'fd-back-body' }, it.ask.body)),
        replyBox('detail', 'Write your answer', 'Answer', (text) => api('/api/inbound/' + it.ask.msgId + '/reply', { text }))];
    }
    const card = it.card;
    const s = STAGES[it.stage];
    const head = [h('p', { class: 'fd-detail-meta' }, h('span', { class: 'fd-kindmark' }, icon(it.kind.icon), it.kind.word), card.project ? h('span', { class: 'fd-where-chip' }, tile(card.project, 'is-small'), baseName(card.project)) : null, h('span', { class: 'fd-time' }, ago(it.ts))),
      it.stage === 'gated'
        ? h('div', { class: 'fd-where is-warn is-gate', 'data-gate': '1' },
          h('div', { class: 'fd-gate-row' }, icon('alert'), h('span', {}, card.needsOwner.by + ' cannot go on without you: ' + card.needsOwner.why + ' Answering below clears this.')),
          h('div', { class: 'fd-gate-act' }, button('Not needed', 'check', () => act(() => api('/api/cards/' + card.id + '/ungate', {})))))
        : foreignWriter(card) ? h('p', { class: 'fd-where is-warn', 'data-foreign': '1' }, icon('alert'), h('span', {}, whereabouts(card)))
        : whereabouts(card) ? h('p', { class: 'fd-where' + (s.tone ? ' is-' + s.tone : '') }, icon(s.icon), h('span', {}, whereabouts(card))) : null];
    const unsent = it.stage === 'draft' || ((it.stage === 'unsorted' || it.stage === 'waiting') && card.attempts === 0);
    if (unsent) return [...head, editor(it), moveCopy(card), proposalPanel(card)];
    const thread = (state.threads[card.id] || []).filter((e) => e.kind !== 'notice');
    // Until the full thread arrives, show what the list already knows: the card and its latest answer.
    const said = thread.length ? thread : [{ kind: 'sent', from: 'user', body: card.text }, ...(it.reply ? [it.reply] : [])];
    const extra = state.extras[card.id] || { links: [], mentionedBy: [], files: {} };
    // Quoting puts the agent's words into the follow-up box, marked as a quote, ready to answer under.
    const quote = (e) => { const area = document.querySelector('[data-draft="detail"]'); if (!area) return; area.value = (area.value ? area.value.trimEnd() + '\n\n' : '') + e.body.split('\n').map((l) => '> ' + l).join('\n') + '\n\n'; area.dispatchEvent(new Event('input', { bubbles: true })); area.focus(); };
    const lines = said.map((e) => e.kind === 'sent'
      ? h('div', { class: 'fd-turn-you' },
        h('p', { class: 'fd-turn-who' }, 'You', e.ts ? h('span', { class: 'fd-time' }, ago(e.ts)) : null),
        h('div', { class: 'fd-said' }, md(e.body)))
      : h('div', { class: 'fd-back' },
        h('p', { class: 'fd-back-who' }, face(e.from), h('span', { class: 'fd-back-name' }, e.from), e.kind === 'progress' ? 'said' : 'answered', e.ts ? h('span', { class: 'fd-time' }, ago(e.ts)) : null,
          it.stage !== 'done' && card.routedTo ? h('button', { type: 'button', class: 'fd-quote', 'data-tip': 'Quote this in your follow-up', on: { click: () => quote(e) } }, icon('reply'), 'Quote') : null),
        h('div', { class: 'fd-back-body' }, md(e.body)), fileList(extra.files[e.msgId])));
    const projects = (state.data && state.data.projects) || [];
    const open = it.stage !== 'done';
    const related = [...extra.links.map((c) => ({ c, word: 'Mentions' })), ...extra.mentionedBy.map((c) => ({ c, word: 'Mentioned by' }))];
    const about = () => { const area = $('fd-text'); area.value = 'Re ' + refWord(card) + ': '; area.dispatchEvent(new Event('input', { bubbles: true })); if (card.project) setPlace({ project: card.project, session: null }); area.focus(); };
    return [...head, h('div', { class: 'fd-thread' }, lines),
      related.length ? h('div', { class: 'fd-related' }, h('p', { class: 'fd-label' }, 'Linked cards'), related.map(({ c, word }) => h('button', { type: 'button', class: 'kit-btn fd-relcard', on: { click: () => openRef(c.ref) } }, h('span', { class: 'fd-ref is-flat' }, 'FD-' + c.ref), h('span', { class: 'fd-relcard-word' }, word), h('span', { class: 'fd-relcard-text' }, plain(c.text))))) : null,
      !open ? h('div', { class: 'fd-actions' }, button('New card about this', 'pencil', about)) : null,
      it.stage === 'unsorted' ? [h('p', { class: 'fd-label' }, 'Send it to'), h('div', { class: 'fd-chips' }, projects.length ? projects.map((p) => button(p.slug, 'folder', () => assign(it, p.path), { cls: 'fd-chip' })) : h('span', { class: 'fd-quiet' }, 'No places yet.'))] : null,
      moveCopy(card),
      proposalPanel(card),
      // The follow-up box and the card's actions stay pinned at the bottom of a long thread.
      open ? h('div', { class: 'fd-detail-foot' },
        card.routedTo ? replyBox('detail', 'Write a follow-up', 'Send', (text) => api('/api/cards/' + card.id + '/followup', { text })) : null,
        h('div', { class: 'fd-actions' },
          it.stage === 'answered' ? button('Done', 'check', () => done(it), { cls: 'fd-act-done', key: 'e', act: 'done' }) : null,
          it.stage !== 'answered' ? button(state.armed === it.key ? 'Confirm withdraw' : 'Withdraw', 'close', () => withdraw(it), { cls: state.armed === it.key ? 'is-armed' : '', key: 'x' }) : null)) : null];
  }
  function drawDetail(force) {
    const pane = $('fd-detail');
    const it = state.sel ? findItem(state.sel) : null;
    const show = state.showKeys || state.showPlaces || !!it;
    pane.hidden = !show;
    $('fd-shell').classList.toggle('has-detail', show);
    $('fd-keys').setAttribute('aria-expanded', String(state.showKeys));
    // A half-written reply belongs to its card: moving to another card puts it away, and coming back brings it out.
    const putAway = () => { const area = pane.querySelector('[data-draft="detail"]'); if (area && pane.dataset.shows) { replies.set(pane.dataset.shows, area.value); area.value = ''; } };
    if (!show) { putAway(); pane.dataset.shows = ''; drawn['fd-detail'] = ''; pane.replaceChildren(); return; }
    const shows = state.showKeys ? 'keys' : state.showPlaces ? 'places' : String(state.sel);
    const moved = pane.dataset.shows !== shows;
    if (moved) putAway();
    const sig = state.showKeys ? 'keys' : state.showPlaces ? JSON.stringify(['places', state.data && state.data.projects]) : JSON.stringify([it, state.threads[it.type === 'card' ? it.card.id : ''], state.extras[it.type === 'card' ? it.card.id : ''], state.armed, state.data && state.data.projects, state.proposal]);
    zone('fd-detail', sig, () => state.showKeys ? keysSheet() : state.showPlaces ? placesSheet() : [h('div', { class: 'fd-detail-head' }, h('div', { class: 'fd-detail-id' }, stagePip(it), it.type === 'card' ? refChip(it.card) : null), quick('Close', 'close', () => { state.sel = null; drawAll(true); }, 'Esc')), ...detailBody(it).flat(3).filter(Boolean)], force);
    if (moved) {
      const area = pane.querySelector('[data-draft="detail"]');
      if (area && replies.get(shows)) { area.value = replies.get(shows); area.dispatchEvent(new Event('input')); }
      pane.dataset.shows = shows;
    }
  }

  // drawing

  const drawn = {};
  // Half-written replies, kept per card while the owner looks at another one.
  const replies = new Map();
  // Redraw a region only when what it shows has changed, keeping any half-written text and the focus.
  function zone(id, signature, build, force) {
    const el = $(id);
    if (!force && drawn[id] === signature) return;
    drawn[id] = signature;
    const drafts = new Map();
    el.querySelectorAll('[data-draft]').forEach((a) => drafts.set(a.dataset.draft, a.value));
    const active = document.activeElement && el.contains(document.activeElement) ? document.activeElement : null;
    const activeDraft = active && active.dataset ? active.dataset.draft : null;
    const activeSel = active && active.dataset ? active.dataset.sel : null;
    const kids = build().flat(3).filter(Boolean);
    for (const kid of kids) {
      for (const node of [kid, ...(kid.querySelectorAll ? kid.querySelectorAll('[data-key]') : [])]) {
        const key = node.dataset && node.dataset.key;
        if (!key || state.known.has(key)) continue;
        state.known.add(key);
        // Only a row that arrives while the owner is looking settles in; the first full draw does not move.
        if (state.settled) { node.classList.add('is-new'); node.addEventListener('animationend', () => node.classList.remove('is-new'), { once: true }); }
      }
    }
    el.replaceChildren(...kids);
    el.querySelectorAll('[data-draft]').forEach((a) => { if (drafts.has(a.dataset.draft)) { a.value = drafts.get(a.dataset.draft); a.dispatchEvent(new Event('input')); } });
    if (activeDraft) focusDraft(activeDraft);
    else if (activeSel) { const again = el.querySelector('[data-sel="' + activeSel + '"]'); if (again) again.focus({ preventScroll: true }); }
    markClipped(el);
  }
  // Long text in a dense row is faded at the bottom instead of being cut with dots.
  function markClipped(root) {
    root.querySelectorAll('.fd-clip').forEach((p) => p.classList.toggle('is-long', p.scrollHeight > p.clientHeight + 1));
  }
  function focusDraft(key) { const a = document.querySelector('[data-draft="' + key + '"]'); if (a) a.focus(); }

  function drawViews() {
    $('fd-views').replaceChildren(...VIEWS.map((v) => h('button', { type: 'button', role: 'tab', class: 'kit-btn fd-viewtab', 'aria-selected': String(state.view === v.id), 'data-tip': v.word + ' (' + v.key + ')', 'data-view': v.id, on: { click: () => setView(v.id) } }, icon(v.icon), h('span', {}, v.word))));
  }
  function setView(id) { state.view = id; store('fd-view', id); drawViews(); drawAll(true); loadJournals(true); }

  // A healthy connection is a quiet green dot named on hover; trouble is said in words.
  function health(tone, words) {
    const el = $('fd-health');
    el.className = 'fd-health is-' + tone;
    el.dataset.tip = words;
    el.setAttribute('aria-label', words);
    $('fd-health-text').textContent = tone === 'ok' ? '' : words;
  }
  function drawAll(force) {
    const items = buildItems();
    drawRail(items, force);
    drawPlace();
    const shown = visible(items);
    const d = state.data;
    const sig = d ? JSON.stringify([state.view, shown, state.sel, state.sort, state.showDone, state.view === 'recent' ? d.recent : 0, state.filter, state.query, state.view === 'journal' ? [state.journals, state.journalFailed, d.projects] : 0]) : 'loading';
    zone('fd-view', sig, () => {
      if (!d) return [state.failed ? empty('Not loaded yet.') : loading()];
      $('fd-view').dataset.view = state.view;
      // A filter is always said out loud, with what it hides and a way out.
      const hidden = items.filter(needsYou).length - shown.filter(needsYou).length;
      const where = state.filter === 'unsorted' ? 'unsorted cards' : state.filter ? baseName(state.filter) : '';
      const note = state.filter || state.query.trim() ? h('p', { class: 'fd-filter' },
        h('span', {}, (where ? 'Showing only ' + where + '.' : 'Showing only cards that match your search.') + (hidden > 0 ? ' ' + hidden + (hidden === 1 ? ' more needs you elsewhere.' : ' more need you elsewhere.') : '') + (state.filter && state.filter !== 'unsorted' ? ' New cards go there too.' : '')),
        button('Show everything', 'all', () => { state.filter = null; state.query = ''; $('fd-search').value = ''; drawAll(true); })) : null;
      return [note, state.view === 'table' ? tableView(shown) : state.view === 'board' ? boardView(shown) : state.view === 'recent' ? recentView() : state.view === 'journal' ? journalView() : listView(shown)];
    }, force);
    drawDetail(force);
    if (d) {
      state.settled = true;
      const down = d.health.broker !== 'up';
      // A broker that is down is one loud fact at the top, said once.
      if (!state.failed) {
        $('fd-notice').hidden = !down;
        if (down) $('fd-notice-text').textContent = 'The message broker cannot be reached. Your cards are kept and go out when it is back.';
      }
      health(down ? 'bad' : 'ok', down ? 'Message broker unreachable' : 'Connected');
    }
  }

  // loading

  let busy = false;
  async function refresh() {
    if (busy) return;
    busy = true;
    try {
      const [waiting, cards, projects, health, closed, recent] = await Promise.all([
        api('/api/waiting'), api('/api/cards?open=1'), api('/api/projects'), api('/api/health'), api('/api/cards?state=closed'), api('/api/recent'),
      ]);
      state.data = { waiting, cards: cards.cards, projects: projects.projects, health, closed: closed.cards, recent: recent.recent };
      state.loadedAt = new Date();
      state.failed = false;
      // Until a place has ever been chosen, aim at the one place where an agent is working.
      if (state.place === undefined) {
        const busy = projects.projects.filter((p) => p.live.length);
        state.place = busy.length === 1 ? { project: busy[0].path, session: null } : null;
      }
      $('fd-notice').hidden = true;
      if (state.sel && state.sel.startsWith('card:')) loadThread(state.sel.slice(5));
    } catch (e) {
      state.failed = true;
      $('fd-notice-text').textContent = state.loadedAt
        ? 'Frontdesk is not answering. This is what it showed at ' + clock(state.loadedAt) + '. It reconnects by itself.'
        : 'Frontdesk is not answering, so nothing can be shown yet. It reconnects by itself.';
      $('fd-notice').hidden = false;
      health('bad', 'Not connected');
      busy = false;
      if (!state.data) drawAll(true);
      return;
    }
    busy = false;
    drawAll(false);
    loadJournals(false);
  }

  // keys

  function move(dir) {
    if (!state.order.length) return;
    const i = state.order.indexOf(state.sel);
    const next = state.order[Math.max(0, Math.min(state.order.length - 1, i === -1 ? (dir > 0 ? 0 : state.order.length - 1) : i + dir))];
    select(next, { scroll: true });
  }
  document.addEventListener('keydown', (e) => {
    const t = e.target;
    const typing = t instanceof HTMLElement && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable);
    if (e.key === 'Escape') {
      if (typing) {
        // Closing an empty search hands focus back to the button that opened it, when there is one.
        if (t.id === 'fd-search' && !t.value) { searchOpen(false); if ($('fd-find').offsetParent) { $('fd-find').focus(); return; } }
        t.blur();
        return;
      }
      if (!$('fd-size-menu').hidden) { sizeMenu(false); $('fd-size').focus(); return; }
      if (!$('fd-place-panel').hidden) { togglePlace(false); return; }
      if (state.showKeys || state.showPlaces) { state.showKeys = false; state.showPlaces = false; drawAll(true); return; }
      if (state.sel) { state.sel = null; drawAll(true); }
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    // Inside the text size menu the arrows move between sizes and no page shortcut fires.
    if (t instanceof Element && t.closest('#fd-size-menu')) {
      const items = [...$('fd-size-menu').querySelectorAll('[role^="menuitem"]')];
      const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (step) { e.preventDefault(); items[(items.indexOf(t) + step + items.length) % items.length].focus(); }
      return;
    }
    const it = state.sel ? findItem(state.sel) : null;
    const k = e.key;
    // A held key must not work through several cards: the owner reads each one first.
    if (e.repeat && 'esx'.includes(k)) return;
    if (k === 'c' || k === 'n') { e.preventDefault(); $('fd-text').focus(); }
    else if (k === '/') { e.preventDefault(); $('fd-search-wrap').classList.add('is-open'); $('fd-find').setAttribute('aria-expanded', 'true'); $('fd-search').focus(); }
    else if (k === '?') { state.showKeys = !state.showKeys; drawAll(true); }
    else if ('12345'.includes(k)) setView(VIEWS['12345'.indexOf(k)].id);
    else if (k === 'j' || k === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (k === 'k' || k === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (k === '[') stepPlace(-1);
    else if (k === ']') stepPlace(1);
    else if (!it) return;
    else if (k === 'Enter' || k === 'r' || k === 'o') { e.preventDefault(); focusDraft(document.querySelector('[data-draft^="edit:"]') ? 'edit:' + it.card.id : 'detail'); }
    else if (k === 'e' && it.type === 'card' && it.stage === 'answered') done(it);
    else if (k === 's' && it.stage === 'draft') sendDraft(it);
    else if (k === 'x' && it.type === 'card' && it.stage !== 'done' && it.stage !== 'answered') withdraw(it);
  });

  // start

  const SIZES = ['sm', 'md', 'lg'];
  const SIZE_WORD = { sm: 'small', md: 'medium', lg: 'large' };
  function syncSize() {
    const now = document.documentElement.dataset.size || 'sm';
    const tip = 'Text size: ' + SIZE_WORD[now];
    $('fd-size').dataset.tip = tip;
    $('fd-size').setAttribute('aria-label', tip + '. Press to choose.');
    for (const b of $('fd-size-menu').querySelectorAll('[data-size]')) b.setAttribute('aria-checked', String(b.dataset.size === now));
  }
  // Text size opens a small menu of the three sizes, so the choice is seen, not cycled blind.
  function sizeMenu(open) {
    const menu = $('fd-size-menu');
    menu.hidden = !open;
    $('fd-size').setAttribute('aria-expanded', String(open));
    if (open) (menu.querySelector('[aria-checked="true"]') || menu.querySelector('button')).focus();
  }
  $('fd-size').addEventListener('click', () => sizeMenu($('fd-size-menu').hidden));
  $('fd-size-menu').addEventListener('click', (e) => {
    const b = e.target instanceof Element ? e.target.closest('[data-size]') : null;
    if (!b || !SIZES.includes(b.dataset.size)) return;
    document.documentElement.dataset.size = b.dataset.size;
    try { localStorage.setItem('fd-size', b.dataset.size); } catch (err) { /* private mode */ }
    syncSize();
    sizeMenu(false);
    $('fd-size').focus();
    markClipped(document);
  });
  // Motion can be switched off for this browser; the OS reduced-motion setting turns it off on its own.
  function syncMotion() {
    const on = document.documentElement.dataset.motion !== 'off';
    $('fd-motion').setAttribute('aria-checked', String(on));
    $('fd-motion-state').textContent = on ? 'On' : 'Off';
  }
  $('fd-motion').addEventListener('click', () => {
    const off = document.documentElement.dataset.motion !== 'off';
    if (off) document.documentElement.dataset.motion = 'off'; else delete document.documentElement.dataset.motion;
    try { localStorage.setItem('fd-motion', off ? 'off' : 'on'); } catch (err) { /* private mode */ }
    syncMotion();
  });
  try { if (localStorage.getItem('fd-motion') === 'off') document.documentElement.dataset.motion = 'off'; } catch (err) { /* private mode */ }
  syncMotion();
  document.addEventListener('pointerdown', (e) => { if (!$('fd-size-menu').hidden && e.target instanceof Element && !e.target.closest('.fd-size-wrap')) sizeMenu(false); });
  // On a phone, search is an icon that opens a full-width field with a way to close it.
  function searchOpen(open) {
    $('fd-search-wrap').classList.toggle('is-open', open);
    $('fd-find').setAttribute('aria-expanded', String(open));
    if (open) $('fd-search').focus();
  }
  $('fd-find').addEventListener('click', () => searchOpen(!$('fd-search-wrap').classList.contains('is-open')));
  $('fd-search-close').addEventListener('click', () => {
    if ($('fd-search').value) { $('fd-search').value = ''; $('fd-search').dispatchEvent(new Event('input', { bubbles: true })); }
    searchOpen(false);
    $('fd-find').focus();
  });
  $('fd-keys').addEventListener('click', () => { state.showKeys = !state.showKeys; state.showPlaces = false; drawAll(true); });
  $('fd-place').addEventListener('click', () => togglePlace());
  $('fd-send').addEventListener('click', () => submit(false));
  $('fd-draft').addEventListener('click', () => submit(true));
  $('fd-text').addEventListener('input', readMarks);
  {
    const [tools, view] = writeTools($('fd-text'));
    $('fd-text').after(view);
    $('fd-hint').before(tools);
  }
  // Typing FD- in the capture box offers the cards it could mean; Enter or Tab writes the number in.
  const suggest = { box: h('div', { id: 'fd-suggest', class: 'fd-suggest', role: 'listbox', 'aria-label': 'Cards with that number' }), picks: [], at: 0 };
  suggest.box.hidden = true;
  $('fd-text').after(suggest.box);
  function drawSuggest() {
    const ta = $('fd-text');
    const m = /(^|[\s(])FD-(\d*)$/i.exec(ta.value.slice(0, ta.selectionStart));
    suggest.picks = m ? buildItems().filter((it) => it.type === 'card' && String(it.card.ref).startsWith(m[2])).sort((a, b) => b.card.ref - a.card.ref).slice(0, 6) : [];
    suggest.at = Math.min(suggest.at, Math.max(0, suggest.picks.length - 1));
    suggest.box.hidden = !suggest.picks.length;
    ta.setAttribute('aria-expanded', String(!!suggest.picks.length));
    suggest.box.replaceChildren(...suggest.picks.map((it, i) => h('div', { role: 'option', class: 'fd-suggest-opt', 'aria-selected': String(i === suggest.at),
      on: { pointerdown: (e) => { e.preventDefault(); pickSuggest(i); } } }, h('span', { class: 'fd-ref' }, refWord(it.card)), h('span', { class: 'fd-suggest-text' }, plain(it.text)))));
  }
  function pickSuggest(i) {
    const it = suggest.picks[i];
    const ta = $('fd-text');
    if (!it) return;
    const head = ta.value.slice(0, ta.selectionStart).replace(/FD-\d*$/i, refWord(it.card) + ' ');
    // Picking in the middle of a number replaces the whole number, not just the part before the caret.
    ta.value = head + ta.value.slice(ta.selectionStart).replace(/^\d+\s?/, '');
    ta.setSelectionRange(head.length, head.length);
    suggest.at = 0;
    ta.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const hideSuggest = () => { suggest.picks = []; suggest.box.hidden = true; $('fd-text').setAttribute('aria-expanded', 'false'); };
  $('fd-text').addEventListener('input', drawSuggest);
  // The caret can leave a number without typing (a click, Home, the arrows); the list follows it.
  $('fd-text').addEventListener('click', drawSuggest);
  $('fd-text').addEventListener('keyup', (e) => { if (['Home', 'End', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'].includes(e.key)) drawSuggest(); });
  $('fd-text').addEventListener('blur', hideSuggest);
  $('fd-text').addEventListener('keydown', (e) => {
    if (suggest.box.hidden || !suggest.picks.length || e.metaKey || e.ctrlKey) return;
    const ta = $('fd-text');
    if (!/(^|[\s(])FD-\d*$/i.test(ta.value.slice(0, ta.selectionStart))) { hideSuggest(); return; }
    const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (step) { e.preventDefault(); suggest.at = (suggest.at + step + suggest.picks.length) % suggest.picks.length; drawSuggest(); }
    else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); pickSuggest(suggest.at); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideSuggest(); }
  });
  $('fd-text').addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submit(false); }
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); submit(true); }
  });
  let searchTimer = 0;
  $('fd-search').addEventListener('input', (e) => {
    state.query = e.target.value;
    state.found = null;
    drawAll(true);
    clearTimeout(searchTimer);
    const q = state.query.trim();
    if (q.length < 2) return;
    // The page only holds each card's own words; the desk also reads what agents wrote back.
    searchTimer = setTimeout(async () => {
      try {
        const r = await api('/api/search?q=' + encodeURIComponent(q));
        if (state.query.trim() !== q) return;
        state.found = new Set(r.cards.map((c) => c.id));
        if (r.cards.some((c) => c.state === 'closed' || c.state === 'expired')) state.showDone = true;
        drawAll(true);
      } catch (err) { /* the rows already show what matches on the page */ }
    }, 200);
  });
  // A card number written anywhere in a thread opens that card.
  document.addEventListener('click', (e) => {
    const link = e.target instanceof Element ? e.target.closest('a[data-ref]') : null;
    if (link) { e.preventDefault(); openRef(Number(link.dataset.ref)); }
  });
  window.addEventListener('resize', () => markClipped(document));

  $('fd-text').value = stored('fd-scratch', '');
  syncSize();
  syncSend();
  drawViews();
  drawKinds();
  drawAll(false);
  if (matchMedia('(min-width: 821px)').matches) $('fd-text').focus();
  refresh();
  setInterval(refresh, POLL_MS);
  // "5 min ago" has to keep up with the clock even when no card changes.
  setInterval(() => drawAll(true), 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
})();
