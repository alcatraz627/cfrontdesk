// Frontdesk Reskin v2: terminal-ergonomic 2-tier rows, pinned-action detail pane,
// floating place popover, batch triage (Space), rail collapse (b), and Cmd+K jump.

(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const nowSec = () => Math.floor(Date.now() / 1000);
  const NOW = nowSec();
  const PROJ_A = '/Users/someone/Code/alpha';
  const PROJ_B = '/Users/someone/Code/billing-service';
  const PROJ_C = '/Users/someone/Code/frontdesk';

  function chartImg() {
    const light = document.documentElement.dataset.theme === 'light';
    const bg = light ? '#f8fafc' : '#1a2233';
    const ink = light ? '#1e293b' : '#cbd5e1';
    const line = light ? '#2563eb' : '#5b9cf5';
    return 'data:image/svg+xml;utf8,' + encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="110" viewBox="0 0 320 110">' +
      '<rect width="320" height="110" rx="8" fill="' + bg + '"/>' +
      '<path d="M24 84 L78 58 L132 66 L188 30 L244 42 L296 20" fill="none" stroke="' + line + '" stroke-width="3" stroke-linecap="round"/>' +
      '<circle cx="188" cy="30" r="5" fill="#f59e0b"/>' +
      '<text x="24" y="24" fill="' + ink + '" font-family="system-ui,sans-serif" font-size="12" font-weight="600">Upload throughput before 2 GB limit</text>' +
      '</svg>'
    );
  }

  function makeInitialDb() {
    let nextRef = 12;
    const cards = [
      { id: 'f3', ref: 4, verb: 'task', text: 'Write the readme for the billing service, including how to run it locally without the payment sandbox, what each environment variable does, and which of the three seed scripts to run first on a clean machine. Then add a section on the nightly reconciliation job: where its logs go, how to re-run a single day by hand, and what to check before telling finance the numbers are final.', project: PROJ_B, session: null, state: 'claimed', reason: null, routedTo: 'ledger-2a', created: NOW - 900, updated: NOW - 240, attempts: 1, needsOwner: { by: 'ledger-2a', why: 'pick the bucket region, eu or us', since: NOW - 300 } },
      { id: 'md1', ref: 11, verb: 'ask', text: 'Why does the upload fail at 2 GB? ![shot.png](fd-file:' + 'a1'.repeat(32) + ')\n\nIs it the same as FD-1?', project: PROJ_A, session: null, state: 'answered', reason: null, routedTo: 'worker-7c', created: NOW - 820, updated: NOW - 160, attempts: 1 },
      { id: 'r1', ref: 1, verb: 'ask', text: 'Which port does the service hub listen on, and is it claimed in the ledger?', project: PROJ_A, session: null, state: 'answered', reason: null, routedTo: 'worker-7c', created: NOW - 950, updated: NOW - 300, attempts: 1 },
      { id: 'u1', ref: 8, verb: 'note', text: 'Idea: a weekly digest of what every project shipped.', project: null, session: null, state: 'held', reason: 'no-target', routedTo: null, created: NOW - 700, updated: NOW - 310, attempts: 0 },
      { id: 'dr1', ref: 9, verb: 'task', text: 'Draft: tidy the docs folder', project: PROJ_A, session: null, state: 'draft', reason: null, routedTo: null, created: NOW - 120, updated: NOW - 30, attempts: 0, writtenBy: { via: 'api', by: 'ledger-2a', ts: NOW - 30 } },
      { id: 'f1', ref: 2, verb: 'task', text: 'Add a health route to the hub and cover it with a test.', project: PROJ_A, session: null, state: 'routed', reason: null, routedTo: 'proj:' + PROJ_A, created: NOW - 500, updated: NOW - 60, attempts: 1 },
      { id: 'f2', ref: 3, verb: 'ask', text: 'Is the migration safe to run twice?', project: PROJ_A, session: null, state: 'delivered', reason: null, routedTo: 'worker-7c', created: NOW - 540, updated: NOW - 120, attempts: 1 },
      { id: 'f4', ref: 5, verb: 'note', text: 'The staging database moves on Friday.', project: PROJ_B, session: null, state: 'held', reason: 'no-live-session', routedTo: null, created: NOW - 600, updated: NOW - 320, attempts: 0 },
      { id: 'f5', ref: 6, verb: 'steer', text: 'Stay out of the build folder.', project: PROJ_A, session: 'worker-7c', state: 'held', reason: 'session-gone', routedTo: null, created: NOW - 650, updated: NOW - 330, attempts: 1 },
      { id: 'f6', ref: 7, verb: 'ask', text: 'Did the nightly run finish?', project: PROJ_A, session: null, state: 'held', reason: 'broker-down', routedTo: null, created: NOW - 680, updated: NOW - 340, attempts: 1 },
      { id: 'f7', ref: 10, verb: 'steer', text: 'Keep keyboard shortcut badges subtle in the top bar and preserve sidebar icons.', project: PROJ_C, session: 'desk-ui-4e', state: 'claimed', reason: null, routedTo: 'desk-ui-4e', created: NOW - 480, updated: NOW - 90, attempts: 1 },
    ];
    const closed = [
      { id: 'd1', ref: 0, verb: 'note', text: 'The hub moved to port 3999.', project: PROJ_A, session: null, state: 'closed', reason: null, routedTo: 'worker-7c', created: NOW - 95000, updated: NOW - 90000, attempts: 1 },
    ];
    const asks = [
      { msgId: 'm20', from: 'ledger-2a', kind: 'query', body: 'May I delete the old cache folder? It is 4 GB and nothing reads it.', ts: NOW - 95, answered: false },
    ];
    const threads = {
      r1: [
        { cardId: 'r1', msgId: 'm1', kind: 'sent', from: 'user', body: 'Which port does the service hub listen on, and is it claimed in the ledger?', ts: NOW - 320 },
        { cardId: 'r1', msgId: 'm9', kind: 'reply', from: 'worker-7c', body: 'It listens on 3999. The ledger lists it under service-hub, claimed on the first of the month.', ts: NOW - 280 },
      ],
      md1: [
        { cardId: 'md1', msgId: 'm30', kind: 'sent', from: 'user', body: cards[1].text, ts: NOW - 260 },
        { cardId: 'md1', msgId: 'm31', kind: 'reply', from: 'worker-7c', body: [
          '## What I found', '', 'The limit is in **two** places:', '', '- the proxy, at `client_max_body_size`', '- the uploader check', '',
          '```', 'client_max_body_size 2g;', '```', '', '| Layer | Limit |', '|---|---|', '| proxy | 2 GB |', '| uploader | 4 GB |', '',
          '> not the same bug as FD-1', '', 'The marker word is zephyrine.',
        ].join('\n'), ts: NOW - 160 },
      ],
      f3: [
        { cardId: 'f3', msgId: 'm40', kind: 'sent', from: 'user', body: cards[0].text, ts: NOW - 900 },
        { cardId: 'f3', msgId: 'm41', kind: 'progress', from: 'ledger-2a', body: 'Finished the local setup section. Waiting for your choice on the S3 bucket region before documenting the reconciliation job.', ts: NOW - 300 },
      ],
    };
    const extras = {
      md1: {
        links: [{ id: 'r1', ref: 1, verb: 'ask', state: 'answered', text: cards[2].text.slice(0, 140) }],
        mentionedBy: [{ id: 'd1', ref: 0, verb: 'note', state: 'closed', text: closed[0].text.slice(0, 140) }],
        files: {
          m31: [
            { sha: 'b2'.repeat(32), name: 'chart.png', type: 'image/png', size: 420 },
            { sha: 'c3'.repeat(32), name: 'proxy-trace.log', type: 'text/plain', size: 48213 },
          ],
        },
      },
    };
    const hints = { u1: { ts: NOW - 30, project: PROJ_B, why: 'it is about what projects shipped' } };
    const recent = [
      { card: cards[1], kind: 'reply', from: 'worker-7c', body: 'The limit is in two places: proxy client_max_body_size and uploader check.', ts: NOW - 160 },
      { card: cards[2], kind: 'reply', from: 'worker-7c', body: 'It listens on 3999. The ledger lists it under service-hub, claimed on the first of the month.', ts: NOW - 280 },
      { card: cards[2], kind: 'sent', from: 'user', body: cards[2].text, ts: NOW - 320 },
      { card: cards[0], kind: 'progress', from: 'ledger-2a', body: 'Waiting for your choice on bucket region (eu or us).', ts: NOW - 300 },
      { card: closed[0], kind: 'created', from: 'user', body: closed[0].text, ts: NOW - 90000 },
    ];
    const projects = [
      { slug: 'alpha', path: PROJ_A, live: [{ alias: 'worker-7c', status: 'live' }] },
      { slug: 'billing-service', path: PROJ_B, live: [] },
      { slug: 'frontdesk', path: PROJ_C, live: [{ alias: 'desk-ui-4e', status: 'live' }] },
    ];
    const journals = {
      alpha: {
        project: PROJ_A,
        built: NOW,
        sections: {
          now: { lines: [{ text: 'Wire the importer to the new queue', src: 'goal:ca34a3fee86e#3', ts: NOW - 600 }, { text: 'Sent: Add a health route to the hub', src: 'card:f1', ts: NOW - 1200 }], more: 0 },
          queued: { lines: [{ text: 'Write the operator guide', src: 'goal:ca34a3fee86e#5', ts: NOW - 7200 }], more: 0 },
          waiting: { lines: [{ text: 'Answered: Which port does the hub use?', src: 'card:r1', ts: NOW - 400 }, { text: 'Answered: Why does upload fail at 2 GB?', src: 'card:md1', ts: NOW - 160 }], more: 0 },
          done: { lines: [
            { text: 'Refuse other hosts and cross-site writes', src: 'commit:ca2a8ae', ts: NOW - 5000 },
            { text: 'Rebuild the dashboard as a working tool', src: 'commit:3a2b6bd', ts: NOW - 40000 },
            { text: 'Closed: The hub moved to port 3999', src: 'card:d1', ts: NOW - 90000 },
          ], more: 4 },
        },
      },
      'billing-service': {
        project: PROJ_B,
        built: NOW,
        sections: { now: { lines: [], more: 0 }, queued: { lines: [], more: 0 }, waiting: { lines: [], more: 0 }, done: { lines: [], more: 0 } },
      },
      frontdesk: {
        project: PROJ_C,
        built: NOW,
        sections: {
          now: { lines: [{ text: 'UI reskinning for ergonomics and power usage', src: 'card:f7', ts: NOW - 90 }], more: 0 },
          queued: { lines: [{ text: 'Verify phone 48px touch targets and contrast', src: 'goal:ca34a3fee86e#18', ts: NOW - 1800 }], more: 0 },
          waiting: { lines: [], more: 0 },
          done: { lines: [{ text: 'Split several cards on a line of dashes', src: 'commit:a2d8e62', ts: NOW - 3600 }], more: 0 },
        },
      },
    };
    return { nextRef, cards, closed, asks, threads, extras, hints, recent, projects, journals, scenario: 'normal' };
  }

  let db = makeInitialDb();

  const KINDS = [
    { verb: 'note', word: 'Note', icon: 'note', mark: '-', help: 'Read at the agent’s next pause. No answer expected.' },
    { verb: 'ask', word: 'Question', icon: 'ask', mark: '?', help: 'Wakes an agent and waits for an answer.' },
    { verb: 'task', word: 'Task', icon: 'task', mark: '!', help: 'Asks an agent to take this on.' },
    { verb: 'steer', word: 'Steer', icon: 'steer', mark: '>', help: 'Changes what an agent is doing now.' },
  ];
  const kindOf = (verb) => KINDS.find((k) => k.verb === verb) || KINDS[0];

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
    ['⌘ K', 'Open command palette'], ['b', 'Collapse or open places sidebar'], ['c', 'Write a card'], ['/', 'Find a card'],
    ['1 2 3 4 5', 'List, table, board, recent, journal'], ['j k', 'Next and previous card'],
    ['Space', 'Select cards for batch actions'], ['Enter', 'Open the card and answer'],
    ['r', 'Reply or follow up'], ['Shift+R', 'Quick inline reply in list'], ['e', 'Mark done and advance'], ['s', 'Send a draft'],
    ['x x', 'Withdraw, pressed twice'], ['[ ]', 'Previous and next place'],
    ['Esc', 'Close or step back'], ['?', 'Show these keys'],
    ['⌘ Enter', 'Send what you are writing'], ['⌘ S', 'Save it as a draft'],
    ['? ! > -', 'Start a card with one to pick question, task, steer or note'],
    ['@name', 'Start a card with a place name to aim it'],
  ];

  function stored(key, fallback) {
    try { const v = localStorage.getItem(key); return v === null ? fallback : JSON.parse(v); } catch (e) { return fallback; }
  }
  function store(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ } }

  const state = {
    view: stored('fd-mock-view', 'list'),
    verb: 'note',
    place: { project: PROJ_A, session: null },
    filter: null,
    triage: 'all',
    railCollapsed: false,
    query: '',
    sort: stored('fd-mock-sort', { by: 'updated', dir: -1 }),
    sel: null,
    inlineReply: null,
    checked: new Set(),
    showDone: false,
    showKeys: false,
    cmdOpen: false,
    cmdQuery: '',
    cmdIdx: 0,
    data: null,
    threads: {},
    extras: {},
    order: [],
    known: new Set(),
    settled: false,
    armed: null,
    proposal: null,
    copiedRef: null,
  };
  const seen = new Set(stored('fd-mock-seen', []));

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
  function button(label, iconName, onClick, opts) {
    const o = opts || {};
    return h('button', { type: 'button', class: 'kit-btn m-press' + (o.cls ? ' ' + o.cls : ''), disabled: o.disabled, 'data-act': o.act, on: { click: onClick } }, icon(iconName), h('span', {}, label), o.key ? kbd(o.key) : null);
  }
  let lastQuick = 0;
  function quick(label, iconName, onClick, key) {
    return h('button', { type: 'button', class: 'kit-btn kit-icon-only fd-quick m-press', 'aria-label': label, 'data-tip': label + (key ? ' (' + key + ')' : ''), on: { click: (e) => {
      e.stopPropagation();
      if (Date.now() - lastQuick < 450) return;
      lastQuick = Date.now();
      onClick(e);
    } } }, icon(iconName));
  }
  const baseName = (p) => (p || '').split('/').filter(Boolean).pop() || p || '';

  function ago(ts) {
    const s = Math.max(0, nowSec() - ts);
    if (s < 60) return 'just now';
    const m = Math.floor(s / 60);
    if (m < 60) return m + ' min ago';
    const hr = Math.floor(m / 60);
    if (hr < 24) return hr + (hr === 1 ? ' hour ago' : ' hours ago');
    const d = Math.floor(hr / 24);
    return d + (d === 1 ? ' day ago' : ' days ago');
  }
  function shortAgo(ts) {
    const s = Math.max(0, nowSec() - ts);
    if (s < 60) return 'now';
    const m = Math.floor(s / 60);
    if (m < 60) return m + 'm';
    const hr = Math.floor(m / 60);
    if (hr < 24) return hr + 'h';
    return Math.floor(hr / 24) + 'd';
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

  function snapshotFromDb() {
    if (db.scenario === 'empty') {
      return {
        waiting: { replies: [], asks: [], unsorted: [], hints: {} },
        cards: [],
        projects: [],
        health: { ok: true, broker: 'up', brokerError: null, held: 0, version: '0.1.0' },
        closed: [],
        recent: [],
      };
    }
    const replies = db.cards.filter((c) => c.state === 'answered').map((c) => {
      const th = db.threads[c.id] || [];
      const last = [...th].reverse().find((e) => e.kind === 'reply') || null;
      return { card: c, last, thread: th };
    });
    return {
      waiting: { replies, asks: db.asks.filter((a) => !a.answered), unsorted: db.cards.filter((c) => c.state === 'held' && c.reason === 'no-target'), hints: db.hints },
      cards: db.cards,
      projects: db.projects,
      health: { ok: true, broker: db.scenario === 'broker-down' ? 'down' : 'up', brokerError: db.scenario === 'broker-down' ? 'broker offline' : null, held: db.cards.filter((c) => c.state === 'held').length, version: '0.1.0' },
      closed: db.closed,
      recent: db.recent,
    };
  }

  async function api(path, body) {
    const ts = nowSec();
    if (path === '/api/cards' && body) {
      const proj = db.projects.find((p) => p.path === body.project);
      const hasLive = proj && proj.live.length > 0;
      const st = body.draft ? 'draft' : !body.project ? 'held' : hasLive ? 'routed' : 'held';
      const reason = body.draft ? null : !body.project ? 'no-target' : hasLive ? null : 'no-live-session';
      const routedTo = st === 'routed' ? (body.session || 'proj:' + body.project) : null;
      const card = {
        id: body.id || ('c-' + ts + '-' + Math.random().toString(16).slice(2, 6)),
        ref: db.nextRef++,
        verb: body.verb,
        text: body.text,
        project: body.project,
        session: body.session || null,
        state: st,
        reason,
        routedTo,
        created: ts,
        updated: ts,
        attempts: st === 'routed' ? 1 : 0,
      };
      db.cards.unshift(card);
      db.threads[card.id] = [{ cardId: card.id, msgId: 'm-' + ts, kind: 'sent', from: 'user', body: card.text, ts }];
      db.recent.unshift({ card, kind: st === 'draft' ? 'created' : 'sent', from: 'user', body: card.text, ts });
      return { card, created: true };
    }
    const cardMatch = /^\/api\/cards\/([^/]+)(?:\/(.+))?$/.exec(path);
    if (cardMatch) {
      const id = cardMatch[1];
      const sub = cardMatch[2] || '';
      const card = db.cards.find((c) => c.id === id) || db.closed.find((c) => c.id === id);
      if (!sub) return { card, thread: db.threads[id] || [], ...(db.extras[id] || {}) };
      if (sub === 'close') {
        const idx = db.cards.findIndex((c) => c.id === id);
        if (idx !== -1) {
          const [c] = db.cards.splice(idx, 1);
          c.state = 'closed';
          c.needsOwner = null;
          c.updated = ts;
          db.closed.unshift(c);
          return { card: c };
        }
      }
      if (sub === 'reopen') {
        const idx = db.closed.findIndex((c) => c.id === id);
        if (idx !== -1) {
          const [c] = db.closed.splice(idx, 1);
          const hasReply = (db.threads[id] || []).some((e) => e.kind === 'reply');
          c.state = hasReply ? 'answered' : (c.project ? 'routed' : 'held');
          c.reason = c.state === 'held' ? 'no-target' : null;
          c.updated = ts;
          db.cards.unshift(c);
          return { card: c };
        }
      }
      if (sub === 'send') {
        card.state = card.project ? 'routed' : 'held';
        card.reason = card.project ? null : 'no-target';
        card.routedTo = card.project ? 'proj:' + card.project : null;
        card.updated = ts;
        card.writtenBy = null;
        return { card };
      }
      if (sub === 'edit') {
        if (body.text !== undefined) card.text = body.text;
        if (body.verb !== undefined) card.verb = body.verb;
        if (body.project !== undefined) card.project = body.project;
        card.updated = ts;
        return { card };
      }
      if (sub === 'assign') {
        card.project = body.project;
        const proj = db.projects.find((p) => p.path === body.project);
        const live = proj && proj.live.length > 0;
        card.state = live ? 'routed' : 'held';
        card.reason = live ? null : 'no-live-session';
        card.routedTo = live ? 'proj:' + body.project : null;
        card.updated = ts;
        delete db.hints[card.id];
        return { card };
      }
      if (sub === 'ungate') {
        card.needsOwner = null;
        card.updated = ts;
        return { card };
      }
      if (sub === 'followup') {
        card.needsOwner = null;
        card.state = 'routed';
        card.updated = ts;
        db.threads[card.id] = db.threads[card.id] || [];
        db.threads[card.id].push({ cardId: card.id, msgId: 'fu-' + ts, kind: 'sent', from: 'user', body: body.text, ts });
        return { card, thread: db.threads[card.id] };
      }
      if (sub === 'proposal/draft') {
        return { draft: { title: 'Reskin ' + baseName(card.project || 'frontdesk') + ' for power users', body: 'Apply the approved hierarchy, icon+count rail, click-to-copy badge, and command palette.', category: 'skills', effort: 'medium', tags: ['ui', 'frontdesk'] } };
      }
      if (sub === 'proposal/file') {
        return { id: 'prop-20261206-172500-ab', outcome: 'filed', said: 'Filed as gcc proposal prop-20261206-172500-ab.' };
      }
    }
    const inb = /^\/api\/inbound\/([^/]+)\/reply$/.exec(path);
    if (inb) {
      const a = db.asks.find((x) => x.msgId === inb[1]);
      if (a) a.answered = true;
      return { ok: true };
    }
    if (path === '/api/proposals/models') return { models: ['haiku', 'sonnet', 'opus'] };
    return {};
  }

  const newId = () => 'c-' + Date.now() + '-' + Math.random().toString(16).slice(2, 7);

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
  function foreignWriter(card) {
    const w = card.writtenBy;
    return card.state === 'draft' && w && w.via === 'api' ? (w.by || 'a program') : null;
  }
  function whereabouts(card) {
    switch (stageOf(card)) {
      case 'draft':
        if (foreignWriter(card)) return 'Written by ' + foreignWriter(card) + ', not by you. Read it before you send it as yours.';
        return 'A draft. It goes nowhere until you send it.';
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

  const needsYou = (it) => it.stage === 'gated' || it.stage === 'answered' || it.stage === 'asked' || it.stage === 'unsorted';
  const isHeld = (it) => ['waiting', 'pulled', 'blocked', 'unsorted'].includes(it.stage);
  const isAgent = (it) => ['sent', 'seen', 'working'].includes(it.stage);
  const byTime = (a, b) => b.ts - a.ts;

  function visible(items) {
    const q = state.query.trim().toLowerCase();
    return items.filter((it) => {
      if (state.filter === 'unsorted' && it.project) return false;
      if (state.filter && state.filter !== 'unsorted' && it.project !== state.filter) return false;
      if (state.triage === 'you' && !needsYou(it)) return false;
      if (state.triage === 'held' && !isHeld(it)) return false;
      if (state.triage === 'agent' && !isAgent(it)) return false;
      const th = it.type === 'card' ? (state.threads[it.card.id] || []).map((e) => e.body).join(' ') : '';
      const shown = (it.text + ' ' + th + ' ' + baseName(it.project) + ' ' + it.withWho + ' ' + STAGES[it.stage].word + ' ' + it.kind.word + (it.type === 'card' ? ' ' + refWord(it.card) : '')).toLowerCase();
      if (q && !shown.includes(q)) return false;
      return true;
    });
  }

  let acting = false;
  async function act(fn) {
    if (acting) return;
    acting = true;
    try { await fn(); } catch (e) { flash('That did not work. ' + e.message, true); }
    acting = false;
    refresh();
  }
  const markSeen = (it) => { if (!it || !it.unread) return; seen.add(it.mark); store('fd-mock-seen', [...seen].slice(-500)); };
  function select(key, opts) {
    state.sel = key;
    state.armed = null;
    state.showKeys = false;
    const it = findItem(key);
    markSeen(it);
    if (it && it.type === 'card') loadThread(it.card.id);
    drawAll(true);
    if (opts && opts.focus) focusDraft('detail');
    if (opts && opts.scroll) { const el = document.querySelector('[data-sel="' + key + '"]'); if (el) el.scrollIntoView({ block: 'nearest' }); }
  }
  const findItem = (key) => buildItems().find((it) => it.key === key) || null;
  const done = (it) => act(async () => {
    const rowEl = document.querySelector('.fd-row[data-sel="' + it.key + '"], .fd-tr[data-sel="' + it.key + '"]');
    if (rowEl && !Motion.reduced()) {
      rowEl.classList.add('m-done-exit');
      await new Promise((r) => setTimeout(r, 210));
    }
    const orderIdx = state.order.indexOf(it.key);
    await api('/api/cards/' + it.card.id + '/close', {});
    state.checked.delete(it.key);
    if (state.inlineReply === it.key) state.inlineReply = null;
    // Inbox-zero advance: keep selection on the next item needing you (or next open item)
    if (state.sel === it.key) {
      const remaining = buildItems().filter((x) => x.stage !== 'done');
      const nextNeed = remaining.find((x) => needsYou(x));
      const fallbackKey = state.order.slice(orderIdx + 1).find((k) => remaining.some((x) => x.key === k))
        || state.order.slice(0, Math.max(0, orderIdx)).reverse().find((k) => remaining.some((x) => x.key === k));
      state.sel = nextNeed ? nextNeed.key : (fallbackKey || null);
      if (state.sel && state.sel.startsWith('card:')) loadThread(state.sel.slice(5));
    }
    flash('Marked ' + refWord(it.card) + ' done.');
  });
  const reopenCard = (it) => act(async () => {
    await api('/api/cards/' + it.card.id + '/reopen', {});
    flash('Reopened ' + refWord(it.card) + '.');
  });
  const sendDraft = (it) => act(async () => { await api('/api/cards/' + it.card.id + '/send', {}); state.checked.delete(it.key); flash('Sent ' + refWord(it.card) + '.'); });
  const assign = (it, project) => act(async () => { await api('/api/cards/' + it.card.id + '/assign', { project }); state.checked.delete(it.key); flash('Sent ' + refWord(it.card) + ' to ' + baseName(project) + '.'); });
  function withdraw(it) {
    if (state.armed !== it.key) {
      state.armed = it.key;
      drawAll(true);
      const armedBtn = document.querySelector('#fd-detail .is-armed');
      if (armedBtn) Motion.pulse(armedBtn, 'm-shake', 280);
      setTimeout(() => { if (state.armed === it.key) { state.armed = null; drawAll(true); } }, 4000);
      return;
    }
    state.armed = null;
    done(it);
  }
  async function loadThread(id) {
    const r = await api('/api/cards/' + id);
    state.threads[id] = r.thread;
    state.extras[id] = { links: r.links || [], mentionedBy: r.mentionedBy || [], files: r.files || {} };
    if (state.sel === 'card:' + id) drawDetail(false);
  }

  function toggleChecked(key) {
    if (state.checked.has(key)) state.checked.delete(key);
    else state.checked.add(key);
    drawAll(true);
  }
  async function batchDone() {
    const keys = [...state.checked];
    if (!Motion.reduced()) {
      const els = keys.map((k) => document.querySelector('.fd-row[data-sel="' + k + '"], .fd-tr[data-sel="' + k + '"]')).filter(Boolean);
      if (els.length) {
        els.forEach((el) => el.classList.add('m-done-exit'));
        await new Promise((r) => setTimeout(r, 210));
      }
    }
    let n = 0;
    for (const k of keys) {
      const it = findItem(k);
      if (it && it.type === 'card' && it.stage !== 'done') {
        await api('/api/cards/' + it.card.id + '/close', {});
        n++;
      }
    }
    state.checked.clear();
    if (n) flash('Marked ' + n + (n === 1 ? ' card' : ' cards') + ' done.');
    refresh();
  }
  async function batchAssign(project) {
    const keys = [...state.checked];
    let n = 0;
    for (const k of keys) {
      const it = findItem(k);
      if (it && it.type === 'card' && it.stage !== 'done') {
        await api('/api/cards/' + it.card.id + '/assign', { project });
        n++;
      }
    }
    state.checked.clear();
    if (n) flash('Moved ' + n + (n === 1 ? ' card' : ' cards') + ' to ' + baseName(project) + '.');
    refresh();
  }

  // Markdown & refs
  const refWord = (card) => 'FD-' + card.ref;
  const esc = (s) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const plain = (text) => text.replace(/!?\[([^\]]*)\]\(fd-file:[0-9a-f]{64}\)/g, '[$1]').replace(/^\|[\s:|-]+\|\s*$/gm, '').replace(/^(#{1,3}|>|[-*])\s+/gm, '').replace(/[*`]{1,3}/g, '').replace(/\s*\|\s*/g, ' ').replace(/\s*\n\s*/g, ' ').trim();
  function inline(s) {
    const held = [];
    let t = esc(s).replace(/`([^`\n]+)`/g, (_, c) => { held.push('<code>' + c + '</code>'); return '\u0000' + (held.length - 1) + '\u0000'; });
    t = t.replace(/!\[([^\]]*)\]\(fd-file:([0-9a-f]{64})\)/g, '<span class="fd-md-img"><img src="' + chartImg() + '" alt="$1"></span>')
      .replace(/\[([^\]]+)\]\(fd-file:([0-9a-f]{64})\)/g, '<a class="fd-md-file" href="#file-$2">$1</a>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
      .replace(/(^|[\s(])(https?:\/\/[^\s<)]+)/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>')
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<em>$2</em>')
      .replace(/\bFD-(\d{1,9})\b/g, '<a class="fd-md-ref" href="#FD-$1" data-ref="$1">FD-$1</a>');
    return t.replace(/\u0000(\d+)\u0000/g, (_, i) => held[Number(i)]);
  }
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
    box.querySelectorAll('pre').forEach((pre) => {
      const wrap = h('div', { class: 'fd-pre-wrap' });
      pre.parentNode.insertBefore(wrap, pre);
      const copyBtn = h('button', {
        type: 'button',
        class: 'fd-code-copy m-press',
        'aria-label': 'Copy code',
        on: { click: (e) => {
          e.stopPropagation();
          if (navigator.clipboard) navigator.clipboard.writeText(pre.innerText).catch(() => {});
          copyBtn.classList.add('is-copied', 'm-pop');
          copyBtn.replaceChildren(icon('check'), 'Copied');
          setTimeout(() => {
            copyBtn.classList.remove('is-copied', 'm-pop');
            copyBtn.replaceChildren(icon('copy'), 'Copy');
          }, 1400);
        } },
      }, icon('copy'), 'Copy');
      wrap.append(pre, copyBtn);
    });
    return box;
  }
  const sizeWord = (n) => n > 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
  function fileList(files) {
    if (!files || !files.length) return null;
    return h('div', { class: 'fd-files' }, files.map((f) => /^image\/(png|jpeg|gif|webp)$/.test(f.type)
      ? h('a', { class: 'fd-file is-image', href: '#file-' + f.sha, 'data-tip': f.name }, h('img', { src: chartImg(), alt: f.name }))
      : h('a', { class: 'fd-file', href: '#file-' + f.sha }, icon('save'), h('span', { class: 'fd-file-name' }, f.name), h('span', { class: 'fd-file-size' }, sizeWord(f.size)))));
  }
  function writeTools(area) {
    const pick = h('input', { type: 'file', multiple: true, hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
    pick.addEventListener('change', () => {
      if (pick.files.length) {
        const f = pick.files[0];
        area.value = (area.value ? area.value + ' ' : '') + '[' + f.name + '](fd-file:' + 'f0'.repeat(32) + ') ';
        area.dispatchEvent(new Event('input', { bubbles: true }));
      }
      pick.value = '';
    });
    const inner = h('div', { class: 'fd-preview', 'aria-live': 'polite' });
    const wrap = h('div', { class: 'm-collapse', hidden: true }, h('div', { class: 'm-collapse-inner' }, inner));
    const show = h('button', { type: 'button', class: 'kit-btn fd-tool', 'aria-pressed': 'false', 'aria-label': 'Preview', 'data-tip': 'Preview how it will read' }, icon('eye'), h('span', {}, 'Preview'));
    const redraw = () => { if (!wrap.hidden) inner.replaceChildren(area.value.trim() ? md(area.value) : h('p', { class: 'fd-quiet' }, 'Nothing written yet.')); };
    show.addEventListener('click', () => {
      const opening = wrap.hidden;
      if (opening) {
        wrap.hidden = false;
        redraw();
        requestAnimationFrame(() => wrap.classList.add('is-open'));
      } else {
        wrap.classList.remove('is-open');
        setTimeout(() => { if (!wrap.classList.contains('is-open')) wrap.hidden = true; }, Motion.reduced() ? 0 : 210);
      }
      show.setAttribute('aria-pressed', String(opening));
    });
    area.addEventListener('input', redraw);
    attachAutocomplete(area);
    return [h('div', { class: 'fd-tools' }, h('button', { type: 'button', class: 'kit-btn fd-tool', 'aria-label': 'Attach', 'data-tip': 'Attach a file', on: { click: () => pick.click() } }, icon('save'), h('span', {}, 'Attach')), show, pick), wrap];
  }
  function copyRef(card) {
    const word = refWord(card);
    state.copiedRef = card.id;
    drawAll(true);
    setTimeout(() => { if (state.copiedRef === card.id) { state.copiedRef = null; drawAll(true); } }, 1400);
    if (navigator.clipboard) navigator.clipboard.writeText(word).catch(() => {});
    flash('Copied ' + word + '.');
  }
  const refChip = (card, showCopyIcon) => {
    const copied = state.copiedRef === card.id;
    return h('button', {
      type: 'button',
      class: 'fd-ref m-press' + (copied ? ' is-copied m-pop' : ''),
      'data-tip': copied ? 'Copied ' + refWord(card) : 'Copy ' + refWord(card),
      'aria-label': 'Copy the number ' + refWord(card),
      on: { click: (e) => { e.stopPropagation(); copyRef(card); } },
    }, refWord(card), showCopyIcon ? icon(copied ? 'check' : 'copy') : null);
  };
  function openRef(n) {
    const d = state.data;
    const card = d && [...d.cards, ...d.closed].find((c) => c.ref === n);
    if (!card) { flash('FD-' + n + ' is not on this desk.', true); return; }
    if (card.state === 'closed' || card.state === 'expired') state.showDone = true;
    state.filter = null;
    state.triage = 'all';
    select('card:' + card.id, { scroll: true });
  }

  // Capture box
  function drawKinds() {
    $('fd-kinds').replaceChildren(...KINDS.map((k) => h('button', {
      type: 'button', role: 'radio', class: 'kit-btn fd-kind', 'aria-checked': String(k.verb === state.verb), 'data-tip': k.help + ' (start with ' + k.mark + ')', 'data-tip-start': true,
      on: { click: () => setVerb(k.verb, true) },
    }, icon(k.icon), h('span', {}, k.word))));
    $('fd-hint').replaceChildren(kindOf(state.verb).help, ' Start with ', ...KINDS.slice(1).flatMap((k) => [kbd(k.mark), ' ']), 'or ', kbd('@place'), '. Line of ', kbd('---'), ' splits cards.');
  }
  function setVerb(verb, focus) { state.verb = verb; drawKinds(); drawPlace(); if (focus) $('fd-text').focus(); }

  function drawPlace() {
    $('fd-place-name').textContent = placeName(state.place);
    $('fd-text').placeholder = 'Write a ' + kindOf(state.verb).word.toLowerCase() + (state.place ? ' for ' + placeName(state.place) : ', to sort later');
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
  function setPlace(place) { state.place = place; drawPlace(); }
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
    syncSend();
  }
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
  // In-editor @place and FD- autocomplete menu
  let acArea = null;
  let acItems = [];
  let acIdx = 0;
  let acMatch = null;
  function closeAc() {
    acArea = null;
    acItems = [];
    acMatch = null;
    $('fd-ac').hidden = true;
  }
  function drawAc() {
    const box = $('fd-ac');
    if (!acItems.length || !acArea) { box.hidden = true; return; }
    acIdx = Math.max(0, Math.min(acItems.length - 1, acIdx));
    const rect = acArea.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(window.innerWidth - 280, rect.left)) + 'px';
    const openUp = rect.bottom + 200 > window.innerHeight;
    box.style.top = openUp ? Math.max(8, rect.top - 180) + 'px' : (rect.bottom + 4) + 'px';
    box.hidden = false;
    box.replaceChildren(...acItems.map((item, i) => h('button', {
      type: 'button',
      role: 'option',
      class: 'fd-ac-item',
      'aria-selected': String(i === acIdx),
      on: { mousedown: (e) => { e.preventDefault(); applyAc(item); } },
    }, icon(item.icon), h('span', {}, item.label), h('span', { class: 'fd-ac-sub' }, item.sub))));
  }
  function applyAc(item) {
    if (!acArea || !acMatch) return;
    const before = acArea.value.slice(0, acMatch.start);
    const after = acArea.value.slice(acMatch.end);
    acArea.value = before + item.insert + ' ' + after;
    const pos = before.length + item.insert.length + 1;
    acArea.setSelectionRange(pos, pos);
    acArea.dispatchEvent(new Event('input', { bubbles: true }));
    acArea.focus();
    closeAc();
  }
  function attachAutocomplete(area) {
    if (!area || area.dataset.acBound) return;
    area.dataset.acBound = '1';
    area.addEventListener('input', () => {
      const pos = area.selectionStart;
      const head = area.value.slice(0, pos);
      const mAt = /(?:^|\s)@([A-Za-z0-9._-]*)$/.exec(head);
      const mFd = /(?:^|\s)FD-(\d*)$/i.exec(head);
      if (mAt && state.data) {
        const q = mAt[1].toLowerCase();
        const opts = [];
        for (const p of state.data.projects) {
          if (p.slug.toLowerCase().includes(q)) opts.push({ icon: 'folder', label: '@' + p.slug, sub: p.live.length ? p.live.map((s) => s.alias).join(', ') : 'place', insert: '@' + p.slug });
          for (const s of p.live) if (s.alias.toLowerCase().includes(q)) opts.push({ icon: 'work', label: '@' + s.alias, sub: p.slug, insert: '@' + s.alias });
        }
        acArea = area;
        acItems = opts.slice(0, 6);
        acIdx = 0;
        acMatch = { start: pos - mAt[1].length - 1, end: pos };
        drawAc();
      } else if (mFd && state.data) {
        const q = mFd[1];
        const all = [...state.data.cards, ...state.data.closed].filter((c) => !q || String(c.ref).startsWith(q));
        acArea = area;
        acItems = all.slice(0, 6).map((c) => ({ icon: kindOf(c.verb).icon, label: 'FD-' + c.ref, sub: plain(c.text).slice(0, 28), insert: 'FD-' + c.ref }));
        acIdx = 0;
        acMatch = { start: pos - mFd[1].length - 3, end: pos };
        drawAc();
      } else {
        closeAc();
      }
    });
    area.addEventListener('keydown', (e) => {
      if ($('fd-ac').hidden || acArea !== area || !acItems.length) return;
      if (e.key === 'ArrowDown') { e.preventDefault(); acIdx = (acIdx + 1) % acItems.length; drawAc(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); acIdx = (acIdx - 1 + acItems.length) % acItems.length; drawAc(); }
      else if ((e.key === 'Enter' || e.key === 'Tab') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); applyAc(acItems[acIdx]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeAc(); }
    });
    area.addEventListener('blur', () => setTimeout(() => { if (acArea === area) closeAc(); }, 120));
  }

  function syncSend() {
    const blank = $('fd-text').value.trim() === '';
    $('fd-send').disabled = blank;
    $('fd-draft').disabled = blank;
    const cap = document.querySelector('.fd-capture');
    if (cap) cap.classList.toggle('is-empty', blank);
    const n = blank ? 0 : pieces($('fd-text').value).length;
    $('fd-send-word').textContent = n > 1 ? 'Send ' + n + ' cards' : state.place ? 'Send' : 'Keep unsorted';
  }
  async function submit(asDraft) {
    const box = $('fd-text');
    const text = box.value.trim();
    if (!text) return;
    const all = pieces(text);
    if (!asDraft) {
      Motion.pulse($('fd-send'), 'is-launching', 320);
      Motion.pulse(document.querySelector('.fd-capture'), 'm-launch-flash', 400);
    }
    for (const p of all) {
      await api('/api/cards', { id: newId(), verb: p.verb, text: p.text, project: p.place ? p.place.project : null, session: p.place ? p.place.session : null, draft: asDraft });
    }
    box.value = '';
    flash(all.length > 1 ? all.length + (asDraft ? ' cards saved as drafts.' : ' cards sent.') : (asDraft ? kindOf(state.verb).word + ' saved as a draft.' : kindOf(state.verb).word + ' sent to ' + placeName(state.place) + '.'));
    syncSend();
    refresh();
    box.focus();
  }

  // Rows: compact 2-tier layout with gutter batch-check + click-to-copy FD-N in header
  function stagePip(it) {
    const s = STAGES[it.stage];
    const other = it.type === 'card' ? foreignWriter(it.card) : null;
    if (other) return h('span', { class: 'fd-pip is-warn', 'data-foreign': '1' }, icon('alert'), 'Draft by ' + other);
    return h('span', { class: 'fd-pip' + (s.tone ? ' is-' + s.tone : '') + (it.stage === 'working' ? ' m-sheen' : ''), 'data-stage': it.stage }, icon(s.icon), s.word);
  }
  function rowActions(it) {
    if (it.type === 'ask') return [quick('Quick reply', 'reply', () => toggleInlineReply(it.key), 'Shift+R')];
    const out = [];
    if (it.stage === 'draft') out.push(quick('Send', 'send', () => sendDraft(it), 's'));
    if (it.stage === 'gated' || it.stage === 'answered') out.push(quick('Quick reply', 'reply', () => toggleInlineReply(it.key), 'Shift+R'));
    if (it.stage === 'answered') out.push(quick('Mark done', 'check', () => done(it), 'e'));
    if (it.stage === 'done') out.push(quick('Reopen', 'reply', () => reopenCard(it)));
    const hint = hintFor(it);
    if (hint) out.push(quick('Send to ' + baseName(hint.project), 'send', () => assign(it, hint.project)));
    return out;
  }
  function toggleInlineReply(key) {
    state.inlineReply = state.inlineReply === key ? null : key;
    drawAll(true);
    if (state.inlineReply === key) {
      const inp = document.querySelector('.fd-inline-reply[data-inline="' + key + '"] input');
      if (inp) inp.focus();
    }
  }
  function hintFor(it) {
    const hints = state.data && state.data.waiting.hints;
    return it.type === 'card' && it.stage === 'unsorted' && hints ? hints[it.card.id] || null : null;
  }
  function row(it, compact) {
    const sel = state.sel === it.key;
    const checked = state.checked.has(it.key);
    const tone = STAGES[it.stage].tone;
    const hint = hintFor(it);
    return h('article', {
      class: 'fd-row' + (sel ? ' is-sel' : '') + (checked ? ' is-checked' : '') + (it.unread ? ' is-unread' : '') + (tone === 'warn' || tone === 'bad' ? ' is-' + tone : '') + (compact ? ' is-compact' : ''),
      'data-sel': it.key, 'data-key': it.key, tabindex: '0', 'aria-current': sel ? 'true' : null,
      on: { click: () => select(it.key), keydown: (e) => { if (e.key === 'Enter' && e.target === e.currentTarget) { e.preventDefault(); select(it.key, { focus: true }); } } },
    },
      compact ? null : h('div', { class: 'fd-gutter' },
        it.unread ? h('span', { class: 'fd-unseen', role: 'img', 'aria-label': 'Not read yet' }) : null,
        it.type === 'card' && it.stage !== 'done' ? h('input', {
          type: 'checkbox', class: 'fd-check-box', 'aria-label': 'Select ' + refWord(it.card), checked: checked ? true : null,
          on: { click: (e) => { e.stopPropagation(); toggleChecked(it.key); } },
        }) : null),
      h('p', { class: 'fd-meta' },
        stagePip(it),
        it.type === 'card' ? (matchMedia('(pointer: coarse)').matches ? h('span', { class: 'fd-ref is-flat' }, refWord(it.card)) : refChip(it.card, false)) : null,
        it.type === 'card' && !compact ? h('span', { class: 'fd-kindmark' }, icon(it.kind.icon), it.kind.word) : null,
        it.project ? h('span', { class: 'fd-where-chip' }, tile(it.project, 'is-small'), baseName(it.project)) : null,
        it.type === 'ask' ? h('span', { class: 'fd-with' }, face(it.ask.from), it.ask.from) : null,
        it.type === 'card' && it.withWho && !compact ? h('span', { class: 'fd-with' }, it.card.routedTo.startsWith('proj:') ? null : face(it.withWho), it.withWho) : null,
        h('span', { class: 'fd-time', 'data-tip': ago(it.ts) }, shortAgo(it.ts))),
      h('p', { class: it.type === 'ask' ? 'fd-back-body fd-clip' : 'fd-said fd-clip' }, plain(it.text)),
      it.reply && !compact ? h('p', { class: 'fd-snippet is-answer fd-clip' }, h('span', { class: 'fd-snippet-who' }, it.reply.from + ': '), plain(it.reply.body)) : null,
      it.type === 'card' && it.stage === 'gated' && !compact ? h('p', { class: 'fd-snippet fd-clip', 'data-gate': '1' }, h('span', { class: 'fd-snippet-who' }, it.card.needsOwner.by + ' needs you: '), it.card.needsOwner.why) : null,
      hint && !compact ? h('div', { class: 'fd-snippet', 'data-hint': '1' },
        h('span', {}, h('span', { class: 'fd-snippet-who' }, 'Clerk suggests ' + baseName(hint.project) + ': '), hint.why),
        h('button', { type: 'button', class: 'kit-btn fd-hint-apply', on: { click: (e) => { e.stopPropagation(); assign(it, hint.project); } } }, icon('send'), 'Send to ' + baseName(hint.project))) : null,
      !compact && state.inlineReply === it.key ? h('form', {
        class: 'fd-inline-reply m-reveal-in',
        'data-inline': it.key,
        on: {
          click: (e) => e.stopPropagation(),
          submit: (e) => {
            e.preventDefault();
            const inp = e.currentTarget.querySelector('input');
            const text = inp.value.trim();
            if (!text) return;
            state.inlineReply = null;
            if (it.type === 'ask') act(() => api('/api/inbound/' + it.ask.msgId + '/reply', { text }));
            else act(() => api('/api/cards/' + it.card.id + '/followup', { text }));
          },
        },
      },
        h('input', { type: 'text', placeholder: it.type === 'ask' ? 'Quick answer' : 'Quick follow-up', 'aria-label': 'Quick reply', on: { keydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); state.inlineReply = null; drawAll(true); } } } }),
        button('Send', 'send', null, { cls: 'fd-send' })) : null,
      compact ? null : h('div', { class: 'fd-quicks' }, rowActions(it)));
  }
  const empty = (text) => h('p', { class: 'fd-empty' }, text);
  function group(title, items, emptyText, extra, id) {
    return h('section', { class: 'fd-group', 'data-group': id || null }, h('h2', {}, title, h('span', { class: 'fd-count' }, String(items.length)), extra || null), items.length ? items.map((it) => row(it)) : empty(emptyText));
  }

  function drawBatchBar() {
    const bar = $('fd-batch-bar');
    const n = state.checked.size;
    const wasHidden = bar.hidden;
    bar.hidden = n === 0;
    if (!n) { bar.replaceChildren(); return; }
    const projects = (state.data && state.data.projects) || [];
    bar.replaceChildren(
      h('span', { class: 'fd-batch-count' }, n + (n === 1 ? ' card selected' : ' cards selected')),
      button('Mark done', 'check', batchDone, { cls: 'fd-act-done' }),
      ...projects.map((p) => button('Move to ' + p.slug, 'folder', () => batchAssign(p.path), { cls: 'fd-chip' })),
      button('Clear', 'close', () => { state.checked.clear(); drawAll(true); })
    );
    if (wasHidden) Motion.pulse(bar, 'm-reveal-in', 200);
  }

  function triageBar(items) {
    const placeFiltered = items.filter((it) => {
      if (state.filter === 'unsorted' && it.project) return false;
      if (state.filter && state.filter !== 'unsorted' && it.project !== state.filter) return false;
      return true;
    });
    const counts = {
      all: placeFiltered.filter((it) => it.stage !== 'done').length,
      you: placeFiltered.filter(needsYou).length,
      held: placeFiltered.filter(isHeld).length,
      agent: placeFiltered.filter(isAgent).length,
    };
    const pills = [
      ['all', 'Open', counts.all],
      ['you', 'Needs you', counts.you],
      ['held', 'Held', counts.held],
      ['agent', 'Agents', counts.agent],
    ];
    return h('div', { class: 'fd-triage-bar', role: 'group', 'aria-label': 'Quick filter' },
      pills.map(([id, label, n]) => h('button', {
        type: 'button',
        class: 'fd-triage-pill m-press',
        'aria-pressed': String(state.triage === id),
        on: { click: (e) => {
          const prev = document.querySelector('.fd-triage-pill[aria-pressed="true"]');
          const prevRect = prev ? prev.getBoundingClientRect() : null;
          state.triage = id;
          state.staggerNext = true;
          drawAll(true);
          const next = document.querySelector('.fd-triage-pill[aria-pressed="true"]');
          if (next) Motion.flipTab(prevRect, next);
        } },
      }, label, h('span', { class: 'fd-pill-n' }, String(n)))),
      h('span', { class: 'fd-triage-tip' }, 'j/k · Space select · r reply · e done'));
  }

  function listView(items) {
    const rank = (it) => it.stage === 'gated' ? 2 : it.stage === 'asked' ? 1 : 0;
    const you = items.filter(needsYou).sort((a, b) => rank(b) - rank(a) || byTime(a, b));
    const drafts = items.filter((it) => it.stage === 'draft').sort(byTime);
    const out = items.filter((it) => !needsYou(it) && it.stage !== 'draft' && it.stage !== 'done').sort(byTime);
    const finished = items.filter((it) => it.stage === 'done').sort(byTime);
    state.order = [...you, ...drafts, ...out, ...(state.showDone ? finished : [])].map((it) => it.key);
    const toggle = h('button', { type: 'button', class: 'kit-btn fd-group-toggle', 'aria-expanded': String(state.showDone), on: { click: () => { state.showDone = !state.showDone; drawAll(true); } } }, state.showDone ? 'Hide' : 'Show', icon('chevron', 'fd-chev'));
    const sections = [];
    if (state.triage === 'all' || state.triage === 'you') sections.push(group('Needs you', you, state.filter || state.query ? 'Nothing here needs you.' : 'Nothing needs you. Answers and questions from your agents show up here.', null, 'you'));
    if (state.triage === 'all' && drafts.length) sections.push(group('Drafts', drafts, '', null, 'drafts'));
    if (state.triage === 'all' || state.triage === 'held' || state.triage === 'agent') sections.push(group(state.triage === 'held' ? 'Held or waiting' : 'Out with agents', out, 'Nothing is out with an agent. Cards you send appear here until they are answered.', null, 'out'));
    if (state.triage === 'all') sections.push(h('section', { class: 'fd-group', 'data-group': 'done' },
      h('h2', {}, 'Done', h('span', { class: 'fd-count' }, String(finished.length)), finished.length ? toggle : null),
      finished.length ? h('div', { class: 'm-collapse' + (state.showDone ? ' is-open' : '') }, h('div', { class: 'm-collapse-inner' }, state.showDone ? finished.map((it) => row(it)) : null)) : null));
    return sections;
  }

  const COLS = [
    { id: 'kind', title: 'Kind', get: (it) => it.kind.word },
    { id: 'text', title: 'Card', get: (it) => it.text.toLowerCase() },
    { id: 'place', title: 'Place', get: (it) => baseName(it.project) },
    { id: 'with', title: 'With', get: (it) => it.withWho },
    { id: 'stage', title: 'Where it is', get: (it) => Object.keys(STAGES).indexOf(it.stage) },
    { id: 'updated', title: 'Changed', get: (it) => it.ts },
  ];
  function tableView(items) {
    const col = COLS.find((c) => c.id === state.sort.by) || COLS[5];
    const sorted = [...items].sort((a, b) => { const x = col.get(a), y = col.get(b); return (x < y ? -1 : x > y ? 1 : 0) * state.sort.dir; });
    state.order = sorted.map((it) => it.key);
    const head = h('tr', {}, COLS.map((c) => h('th', { scope: 'col', 'aria-sort': state.sort.by === c.id ? (state.sort.dir === 1 ? 'ascending' : 'descending') : null },
      h('button', { type: 'button', class: 'kit-btn fd-th', on: { click: () => { state.sort = { by: c.id, dir: state.sort.by === c.id ? -state.sort.dir : 1 }; store('fd-mock-sort', state.sort); drawAll(true); } } }, c.title, state.sort.by === c.id ? icon('chevron', 'fd-chev' + (state.sort.dir === 1 ? ' is-up' : '')) : icon('sort', 'fd-sort-idle')))));
    const body = sorted.map((it) => h('tr', { class: 'fd-tr' + (state.sel === it.key ? ' is-sel' : '') + (it.unread ? ' is-unread' : ''), 'data-sel': it.key, tabindex: '0', on: { click: () => select(it.key), keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); select(it.key, { focus: true }); } } } },
      h('td', {}, h('span', { class: 'fd-kindmark' }, icon(it.kind.icon), it.type === 'card' ? refWord(it.card) : 'Ask')),
      h('td', { class: 'fd-td-text' }, h('span', { class: 'fd-voice' }, plain(it.text))),
      h('td', {}, it.project ? h('span', { class: 'fd-where-chip' }, tile(it.project, 'is-small'), baseName(it.project)) : h('span', { class: 'fd-quiet' }, 'Unsorted')),
      h('td', {}, it.withWho || h('span', { class: 'fd-quiet' }, 'Nobody')),
      h('td', {}, stagePip(it)),
      h('td', { class: 'fd-time', 'data-tip': ago(it.ts) }, shortAgo(it.ts))));
    if (!sorted.length) return [empty('No cards match. Clear the search or pick another place.')];
    return [h('div', { class: 'fd-table-wrap' }, h('table', { class: 'fd-table' }, h('thead', {}, head), h('tbody', {}, body)))];
  }

  function boardView(items) {
    const cols = COLUMNS.map((c) => ({ ...c, items: items.filter((it) => STAGES[it.stage].col === c.id).sort(byTime) }));
    state.order = cols.flatMap((c) => c.items.map((it) => it.key));
    const nav = h('div', { class: 'fd-board-nav', role: 'navigation', 'aria-label': 'Jump to board lane' },
      cols.map((c) => h('button', {
        type: 'button',
        class: 'fd-board-pill m-press',
        'data-lane': c.id,
        on: { click: () => { const el = document.querySelector('.fd-lane[data-lane="' + c.id + '"]'); if (el) el.scrollIntoView({ behavior: Motion.reduced() ? 'auto' : 'smooth', inline: 'start', block: 'nearest' }); } },
      }, c.title, h('span', { class: 'fd-pill-n' }, String(c.items.length)))));
    return [nav, h('div', { class: 'fd-board' }, cols.map((c) => h('section', { class: 'fd-lane', 'data-lane': c.id },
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
      const [ic, word] = HAPPENED[e.kind] || HAPPENED.sent;
      const key = 'card:' + e.card.id;
      const lead = e.kind === 'reply' || e.kind === 'progress' ? e.from + ' ' + word : word;
      out.push(h('article', { class: 'fd-event' + (state.sel === key ? ' is-sel' : ''), 'data-sel': key, tabindex: '0', on: { click: () => select(key), keydown: (ev) => { if (ev.key === 'Enter') select(key, { focus: true }); } } },
        h('span', { class: 'fd-event-icon' }, icon(ic)),
        h('p', { class: 'fd-meta' }, h('span', { class: 'fd-event-lead' }, lead), h('span', { class: 'fd-kindmark' }, icon(kindOf(e.card.verb).icon), kindOf(e.card.verb).word), e.card.project ? h('span', { class: 'fd-where-chip' }, tile(e.card.project, 'is-small'), baseName(e.card.project)) : null, h('span', { class: 'fd-time' }, clock(new Date(e.ts * 1000)))),
        h('p', { class: (e.kind === 'reply' || e.kind === 'progress' ? 'fd-back-body' : 'fd-said') + ' fd-clip' }, e.kind === 'sent' || e.kind === 'created' ? plain(e.card.text) : e.body)));
    }
    return out;
  }

  function journalView() {
    const d = state.data;
    state.order = [];
    const places = d.projects.filter((p) => !state.filter || p.path === state.filter);
    if (state.filter === 'unsorted' || !places.length) return [empty('A journal belongs to a place. Pick one on the left, or wait for an agent to start working in a folder.')];
    return places.map((p) => {
      const j = db.journals[p.slug];
      const head = h('h2', { class: 'fd-journal-head' }, tile(p.path, 'is-small'), h('span', {}, p.slug),
        p.live.length ? h('span', { class: 'fd-journal-who' }, p.live.map((s) => face(s.alias)), p.live.map((s) => s.alias).join(', ')) : null);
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
        return h('li', { class: 'fd-jline', 'data-src': l.src }, mark, text, h('span', { class: 'fd-time' }, shortAgo(l.ts)));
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

  // Places rail
  function drawRail(items, force) {
    const d = state.data;
    zone('fd-rail', JSON.stringify([d && d.projects, state.filter, items.map((it) => [it.project, it.stage, it.unread])]), () => {
      const count = (f) => items.filter(f).length;
      const entry = (id, glyph, name, line, counts, cls, composePlace) => h('div', { class: 'fd-place-wrap' },
        h('button', { type: 'button', class: 'kit-btn fd-placecard' + (cls ? ' ' + cls : ''), 'aria-pressed': String(state.filter === id), 'data-place': id === null ? 'all' : id, on: { click: () => pickPlace(id) } },
          glyph,
          h('span', { class: 'fd-placecard-text' },
            h('span', { class: 'fd-placecard-name' }, name),
            line ? h('span', { class: 'fd-placecard-line' }, line.live ? h('span', { class: 'fd-live-dot m-beacon', 'aria-hidden': 'true' }) : null, line.text) : null),
          h('span', { class: 'fd-badges' }, counts.filter((c) => c.n).map((c) => h('span', {
            class: 'fd-badge' + (c.tone ? ' is-' + c.tone : ''),
            'data-tip': c.n + ' ' + c.label,
            'data-tip-start': true,
            'aria-label': c.n + ' ' + c.label,
          }, c.tone === 'you' ? h('span', { class: 'fd-badge-dot', 'aria-hidden': 'true' }) : null, icon(c.icon), String(c.n))))),
        composePlace !== undefined ? h('button', {
          type: 'button',
          class: 'kit-btn kit-icon-only fd-place-new',
          'aria-label': 'Write card for ' + name,
          'data-tip': 'Write card for ' + name,
          on: { click: (e) => { e.stopPropagation(); setPlace(composePlace); $('fd-text').focus(); } },
        }, icon('plus')) : null);

      const badges = (f) => [
        { n: count((it) => f(it) && (it.stage === 'gated' || it.stage === 'answered' || it.stage === 'asked')), icon: 'reply', label: 'need you', tone: 'you' },
        { n: count((it) => f(it) && ['sent', 'seen', 'working'].includes(it.stage)), icon: 'send', label: 'out with agents' },
        { n: count((it) => f(it) && ['waiting', 'pulled', 'blocked', 'unsorted'].includes(it.stage)), icon: 'clock', label: 'waiting to go out' },
        { n: count((it) => f(it) && it.stage === 'draft'), icon: 'pencil', label: 'drafts' },
      ];
      const out = [
        h('div', { class: 'fd-rail-head' }, h('h2', {}, 'Places'), h('span', { class: 'fd-rail-keys' }, kbd('['), kbd(']'))),
        entry(null, h('span', { class: 'fd-tile fd-tile-none', 'aria-hidden': 'true' }, icon('all')), 'Everything', null, badges(() => true)),
      ];
      for (const p of d.projects) {
        out.push(entry(p.path, tile(p.path), p.slug, p.live.length ? { live: true, text: p.live.map((s) => s.alias).join(', ') } : { live: false, text: 'Nobody here now' }, badges((it) => it.project === p.path), '', { project: p.path, session: null }));
      }
      out.push(entry('unsorted', tile(null), 'Unsorted', null, badges((it) => !it.project), '', null));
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

  // Detail pane: pinned header + scrollable thread + pinned bottom reply & Done
  function replyBox(key, placeholder, label, send, compact) {
    const err = h('p', { class: 'fd-err', role: 'alert' });
    const area = h('textarea', { class: 'fd-draft', rows: '1', 'aria-label': placeholder, placeholder, 'data-draft': key });
    const go = h('button', { type: 'button', class: 'kit-btn fd-send m-press m-send-btn', disabled: true }, icon('send'), h('span', {}, label), kbd('⌘↵'));
    const box = h('div', { class: 'fd-reply-box' + (compact ? ' is-compact' : '') });
    area.addEventListener('input', () => {
      const blank = area.value.trim() === '';
      go.disabled = blank;
      if (compact) box.classList.toggle('is-compact', blank);
    });
    area.addEventListener('keydown', (e) => { if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !go.disabled) { e.preventDefault(); go.click(); } });
    go.addEventListener('click', async () => {
      go.disabled = true;
      err.textContent = '';
      try { await send(area.value.trim()); area.value = ''; if (compact) box.classList.add('is-compact'); refresh(); }
      catch (e) { err.textContent = 'Not sent. ' + e.message; go.disabled = false; }
    });
    const [tools, view] = writeTools(area);
    box.append(area, view, h('div', { class: 'fd-reply-foot' }, tools, err, go));
    return box;
  }
  function keysSheet() {
    return [
      h('div', { class: 'fd-detail-top' },
        h('div', { class: 'fd-detail-head' }, h('h2', {}, 'Keyboard shortcuts'), quick('Close', 'close', () => { state.showKeys = false; drawAll(true); }, 'Esc'))),
      h('div', { class: 'fd-detail-scroll' },
        h('dl', { class: 'fd-keys' }, KEYS.map(([k, what]) => [h('dt', {}, k.split(' ').map((x) => kbd(x))), h('dd', {}, what)]))),
    ];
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
  const PROPOSAL_KINDS = ['hooks', 'scripts', 'skills', 'config', 'docs', 'other'];
  const PROPOSAL_EFFORTS = ['small', 'medium', 'large'];
  function setProposal(patch) { state.proposal = patch && { ...state.proposal, ...patch }; drawAll(true); }
  async function openProposal(card) {
    state.proposal = { id: card.id, phase: 'pick', models: [], model: null, draft: null, error: null };
    const { models } = await api('/api/proposals/models');
    setProposal({ models, model: models[0] });
  }
  async function draftIt(card) {
    const p = state.proposal;
    setProposal({ phase: 'drafting', error: null });
    const { draft } = await api('/api/cards/' + card.id + '/proposal/draft', { model: p.model });
    if (state.proposal && state.proposal.id === card.id) setProposal({ phase: 'edit', draft });
  }
  async function fileIt(card) {
    const read = (name) => { const el = document.querySelector('[data-draft="prop-' + name + ':' + card.id + '"]'); return el ? el.value : ''; };
    const draft = { title: read('title'), body: read('body'), category: read('category'), effort: read('effort'), tags: read('tags').split(/[\s,]+/).filter(Boolean) };
    const r = await api('/api/cards/' + card.id + '/proposal/file', draft);
    state.proposal = null;
    flash(r.said);
    drawAll(true);
  }
  function proposalPanel(card) {
    const p = state.proposal && state.proposal.id === card.id ? state.proposal : null;
    if (!p) return button('Draft gcc proposal', 'goal', () => openProposal(card), { act: 'proposal' });
    const head = h('div', { class: 'fd-detail-head' }, h('p', { class: 'fd-label' }, 'gcc proposal from this card'), quick('Close the proposal', 'close', () => setProposal(null)));
    if (p.phase === 'pick' || p.phase === 'drafting') {
      return h('section', { class: 'fd-proposal m-reveal-in', 'data-proposal': p.phase }, head,
        h('p', { class: 'fd-quiet' }, 'Pick the model that writes the draft. Nothing is filed until you approve it.'),
        h('div', { class: 'fd-chips', role: 'radiogroup', 'aria-label': 'Model' }, p.models.map((m) => h('button', { type: 'button', role: 'radio', class: 'kit-btn fd-chip', 'aria-checked': String(m === p.model), on: { click: () => setProposal({ model: m }) } }, m))),
        h('div', { class: 'fd-actions' }, button('Write the draft with ' + p.model, 'pencil', () => draftIt(card), { cls: 'fd-send', act: 'proposal-draft' })));
    }
    const f = p.draft;
    const key = (name) => 'prop-' + name + ':' + card.id;
    const choose = (name, label, options, value) => h('label', { class: 'fd-prop-field' }, h('span', { class: 'fd-label' }, label),
      h('select', { class: 'fd-prop-input', 'data-draft': key(name) }, options.map((o) => h('option', { value: o, selected: o === value }, o))));
    return h('section', { class: 'fd-proposal', 'data-proposal': p.phase }, head,
      h('p', { class: 'fd-quiet' }, 'Written by ' + p.model + '. Change anything that is wrong, then file it.'),
      h('label', { class: 'fd-prop-field' }, h('span', { class: 'fd-label' }, 'Title'), h('input', { class: 'fd-prop-input', 'data-draft': key('title'), value: f.title })),
      h('label', { class: 'fd-prop-field' }, h('span', { class: 'fd-label' }, 'What to change and why'), h('textarea', { class: 'fd-prop-input', rows: '5', 'data-draft': key('body') }, f.body)),
      h('div', { class: 'fd-prop-pair' }, choose('category', 'Part of the gcc', PROPOSAL_KINDS, f.category), choose('effort', 'Effort', PROPOSAL_EFFORTS, f.effort)),
      h('label', { class: 'fd-prop-field' }, h('span', { class: 'fd-label' }, 'Tags, separated by spaces'), h('input', { class: 'fd-prop-input', 'data-draft': key('tags'), value: f.tags.join(' ') })),
      h('div', { class: 'fd-actions' },
        button('File the proposal', 'check', () => fileIt(card), { cls: 'fd-send', act: 'proposal-file' }),
        button('Write it again', 'pencil', () => setProposal({ phase: 'pick', error: null }))));
  }

  function buildDetailSections(it) {
    const prevBtn = quick('Previous card', 'chevron', () => move(-1), 'k');
    prevBtn.querySelector('svg').classList.add('fd-chev', 'is-up');
    const nextBtn = quick('Next card', 'chevron', () => move(1), 'j');
    const navBtns = h('div', { class: 'fd-detail-nav' },
      prevBtn,
      nextBtn,
      quick('Close', 'close', () => { state.sel = null; drawAll(true); }, 'Esc'));
    const topHead = h('div', { class: 'fd-detail-head' },
      h('div', { class: 'fd-detail-id' }, stagePip(it), it.type === 'card' ? refChip(it.card, true) : null),
      navBtns);

    if (it.type === 'ask') {
      return [
        h('div', { class: 'fd-detail-top' }, topHead),
        h('div', { class: 'fd-detail-scroll' },
          h('div', { class: 'fd-back' },
            h('p', { class: 'fd-back-who' }, face(it.ask.from), h('span', { class: 'fd-back-name' }, it.ask.from), 'asks you', h('span', { class: 'fd-time' }, ago(it.ts))),
            h('p', { class: 'fd-back-body' }, it.ask.body))),
        h('div', { class: 'fd-detail-foot' }, replyBox('detail', 'Write your answer', 'Answer', (text) => api('/api/inbound/' + it.ask.msgId + '/reply', { text }))),
      ];
    }

    const card = it.card;
    const s = STAGES[it.stage];
    const meta = h('p', { class: 'fd-detail-meta' },
      h('span', { class: 'fd-kindmark' }, icon(it.kind.icon), it.kind.word),
      card.project ? h('span', { class: 'fd-where-chip' }, tile(card.project, 'is-small'), baseName(card.project)) : h('span', {}, 'Unsorted'),
      it.withWho ? h('span', { class: 'fd-with' }, card.routedTo.startsWith('proj:') ? null : face(it.withWho), it.withWho) : null,
      h('span', { class: 'fd-time' }, ago(it.ts)));

    const whereBanner = it.stage === 'gated'
      ? h('div', { class: 'fd-where is-warn is-gate', 'data-gate': '1' },
        h('div', { class: 'fd-gate-row' }, icon('alert'), h('span', {}, card.needsOwner.by + ' cannot go on without you: ' + card.needsOwner.why + '. Answering below clears this.')),
        h('div', { class: 'fd-gate-act' }, button('Not needed', 'check', () => act(() => api('/api/cards/' + card.id + '/ungate', {})))))
      : foreignWriter(card) ? h('p', { class: 'fd-where is-warn', 'data-foreign': '1' }, icon('alert'), h('span', {}, whereabouts(card)))
      : whereabouts(card) ? h('p', { class: 'fd-where' + (s.tone ? ' is-' + s.tone : '') }, icon(s.icon), h('span', {}, whereabouts(card))) : null;

    const top = h('div', { class: 'fd-detail-top' }, topHead, meta, whereBanner);

    const unsent = it.stage === 'draft' || ((it.stage === 'unsorted' || it.stage === 'waiting') && card.attempts === 0);
    if (unsent) {
      return [
        top,
        h('div', { class: 'fd-detail-scroll' }, ...editor(it), h('div', { class: 'fd-actions' }, proposalPanel(card))),
      ];
    }

    const thread = (state.threads[card.id] || []).filter((e) => e.kind !== 'notice');
    const said = thread.length ? thread : [{ kind: 'sent', from: 'user', body: card.text }, ...(it.reply ? [it.reply] : [])];
    const extra = state.extras[card.id] || { links: [], mentionedBy: [], files: {} };
    const quote = (e) => { const area = document.querySelector('[data-draft="detail"]'); if (!area) return; area.value = (area.value ? area.value.trimEnd() + '\n\n' : '') + e.body.split('\n').map((l) => '> ' + l).join('\n') + '\n\n'; area.dispatchEvent(new Event('input', { bubbles: true })); area.focus(); };
    const lines = said.map((e) => e.kind === 'sent'
      ? h('div', { class: 'fd-turn-you' },
        h('p', { class: 'fd-turn-who' }, 'You', e.ts ? h('span', { class: 'fd-time' }, ago(e.ts)) : null),
        h('div', { class: 'fd-said' }, md(e.body)))
      : h('div', { class: 'fd-back m-spotlight' },
        h('p', { class: 'fd-back-who' }, face(e.from), h('span', { class: 'fd-back-name' }, e.from), e.kind === 'progress' ? 'said' : 'answered', e.ts ? h('span', { class: 'fd-time' }, ago(e.ts)) : null,
          it.stage !== 'done' && card.routedTo ? h('button', { type: 'button', class: 'fd-quote', 'data-tip': 'Quote this in your follow-up', on: { click: () => quote(e) } }, icon('reply'), 'Quote') : null),
        h('div', { class: 'fd-back-body' }, md(e.body)), fileList(extra.files[e.msgId])));

    const projects = (state.data && state.data.projects) || [];
    const open = it.stage !== 'done';
    const related = [...extra.links.map((c) => ({ c, word: 'Mentions' })), ...extra.mentionedBy.map((c) => ({ c, word: 'Mentioned by' }))];
    const about = () => { const area = $('fd-text'); area.value = 'Re ' + refWord(card) + ': '; area.dispatchEvent(new Event('input', { bubbles: true })); if (card.project) setPlace({ project: card.project, session: null }); area.focus(); };
    const propBlock = proposalPanel(card);
    const showStandaloneProp = propBlock.tagName !== 'BUTTON';

    const scroll = h('div', { class: 'fd-detail-scroll' },
      h('div', { class: 'fd-thread' }, lines),
      related.length ? h('div', { class: 'fd-related' }, h('p', { class: 'fd-label' }, 'Linked cards'), related.map(({ c, word }) => h('button', { type: 'button', class: 'kit-btn fd-relcard', on: { click: () => openRef(c.ref) } }, h('span', { class: 'fd-ref is-flat' }, 'FD-' + c.ref), h('span', { class: 'fd-relcard-word' }, word), h('span', { class: 'fd-relcard-text' }, plain(c.text))))) : null,
      it.stage === 'unsorted' ? [h('p', { class: 'fd-label' }, 'Send it to'), h('div', { class: 'fd-chips' }, projects.length ? projects.map((p) => button(p.slug, 'folder', () => assign(it, p.path), { cls: 'fd-chip' })) : h('span', { class: 'fd-quiet' }, 'No places yet.'))] : null,
      showStandaloneProp ? propBlock : null);

    const foot = h('div', { class: 'fd-detail-foot' },
      open && card.routedTo ? replyBox('detail', 'Write a follow-up', 'Send', (text) => api('/api/cards/' + card.id + '/followup', { text }), true) : null,
      open ? h('div', { class: 'fd-actions' },
        it.stage === 'answered' ? button('Done', 'check', () => done(it), { cls: 'fd-act-done', key: 'e' }) : null,
        it.stage !== 'answered' ? button(state.armed === it.key ? 'Confirm withdraw' : 'Withdraw', 'close', () => withdraw(it), { cls: state.armed === it.key ? 'is-armed' : '', key: 'x' }) : null,
        !showStandaloneProp ? propBlock : null)
      : h('div', { class: 'fd-actions' }, button('Reopen', 'reply', () => reopenCard(it), { cls: 'fd-act-done' }), button('New card about this', 'pencil', about), !showStandaloneProp ? propBlock : null));

    return [top, scroll, foot];
  }

  function drawDetail(force) {
    const pane = $('fd-detail');
    const wasHidden = pane.hidden;
    const it = state.sel ? findItem(state.sel) : null;
    const show = state.showKeys || !!it;
    pane.hidden = !show;
    $('fd-shell').classList.toggle('has-detail', show);
    $('fd-keys').setAttribute('aria-expanded', String(state.showKeys));
    if (!show) { drawn['fd-detail'] = ''; pane.replaceChildren(); return; }
    const sig = state.showKeys ? 'keys' : JSON.stringify([it, state.threads[it.type === 'card' ? it.card.id : ''], state.extras[it.type === 'card' ? it.card.id : ''], state.armed, state.data && state.data.projects, state.proposal, state.copiedRef, document.documentElement.dataset.theme]);
    zone('fd-detail', sig, () => state.showKeys ? keysSheet() : buildDetailSections(it), force);
    pane.querySelectorAll('.fd-back').forEach((b) => Motion.spotlight(b));
    if (wasHidden) Motion.pulse(pane, 'm-drawer-in', 240);
  }

  // Command palette
  function cmdItems() {
    const items = buildItems();
    const out = [];
    for (const v of VIEWS) out.push({ group: 'Views', icon: v.icon, title: 'Switch to ' + v.word + ' view', sub: v.key, run: () => setView(v.id) });
    out.push({ group: 'Places', icon: 'all', title: 'Show everything', sub: 'All places', run: () => { state.filter = null; drawAll(true); } });
    for (const p of (state.data && state.data.projects) || []) {
      out.push({ group: 'Places', icon: 'folder', title: 'Filter to ' + p.slug, sub: p.live.length ? p.live.map((s) => s.alias).join(', ') : 'Nobody here', run: () => { state.filter = p.path; setPlace({ project: p.path, session: null }); drawAll(true); } });
      out.push({ group: 'Compose', icon: 'plus', title: 'Write a new card for ' + p.slug, sub: 'Focus composer', run: () => { setPlace({ project: p.path, session: null }); $('fd-text').focus(); } });
    }
    for (const it of items) {
      const label = (it.type === 'card' ? refWord(it.card) + ' · ' : 'Ask · ') + plain(it.text);
      out.push({ group: 'Cards', icon: it.kind.icon, title: label, sub: STAGES[it.stage].word, run: () => { if (it.stage === 'done') state.showDone = true; select(it.key, { scroll: true }); } });
    }
    out.push({ group: 'Tools & Mock States', icon: 'sidebar', title: (state.railCollapsed ? 'Show' : 'Collapse') + ' places sidebar', sub: 'b', run: () => toggleRail() });
    out.push({ group: 'Tools & Mock States', icon: 'work', title: 'Toggle animations (' + (Motion.reduced() ? 'Off' : 'On') + ')', sub: 'Motion kit', run: () => { Motion.setEnabled(document.documentElement.dataset.motion === 'off'); flash(document.documentElement.dataset.motion === 'off' ? 'Animations turned off.' : 'Animations turned on.'); } });
    out.push({ group: 'Tools & Mock States', icon: 'sun', title: 'Toggle Dark / Light theme', sub: document.documentElement.dataset.theme, run: () => document.querySelector('[data-kit-theme]').click() });
    out.push({ group: 'Tools & Mock States', icon: 'size', title: 'Cycle text size (sm / md / lg)', sub: document.documentElement.dataset.size || 'sm', run: () => $('fd-size').click() });
    out.push({ group: 'Tools & Mock States', icon: 'alert', title: 'Simulate: Broker unreachable', sub: 'Mock state', run: () => { db.scenario = 'broker-down'; refresh(); } });
    out.push({ group: 'Tools & Mock States', icon: 'inbox', title: 'Simulate: Empty desk', sub: 'Mock state', run: () => { db.scenario = 'empty'; refresh(); } });
    out.push({ group: 'Tools & Mock States', icon: 'check', title: 'Restore normal mock desk', sub: 'Reset mock', run: () => { db = makeInitialDb(); state.filter = null; state.triage = 'all'; state.sel = null; state.checked.clear(); refresh(); } });
    const q = state.cmdQuery.trim().toLowerCase();
    return q ? out.filter((x) => (x.title + ' ' + x.group + ' ' + x.sub).toLowerCase().includes(q)) : out;
  }
  function drawCmd() {
    const backdrop = $('fd-cmd-backdrop');
    backdrop.hidden = !state.cmdOpen;
    $('fd-cmd').setAttribute('aria-expanded', String(state.cmdOpen));
    if (!state.cmdOpen) return;
    const list = cmdItems();
    state.cmdIdx = Math.max(0, Math.min(list.length - 1, state.cmdIdx));
    const nodes = [];
    let lastGroup = '';
    list.forEach((item, idx) => {
      if (item.group !== lastGroup) { lastGroup = item.group; nodes.push(h('li', { class: 'fd-cmd-group', role: 'presentation' }, item.group)); }
      nodes.push(h('li', { role: 'presentation' }, h('button', {
        type: 'button', role: 'option', class: 'fd-cmd-item', 'aria-selected': String(idx === state.cmdIdx),
        on: { click: () => { closeCmd(false); item.run(); } },
      }, icon(item.icon), h('span', { class: 'fd-cmd-item-title' }, item.title), h('span', { class: 'fd-cmd-item-sub' }, item.sub))));
    });
    if (!list.length) nodes.push(h('li', { class: 'fd-empty' }, 'No matching command or card.'));
    $('fd-cmd-list').replaceChildren(...nodes);
    const active = $('fd-cmd-list').querySelector('[aria-selected="true"]');
    if (active) active.scrollIntoView({ block: 'nearest' });
  }
  let cmdPrevFocus = null;
  function openCmd() {
    cmdPrevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    state.cmdOpen = true;
    state.cmdQuery = '';
    state.cmdIdx = 0;
    $('fd-cmd-input').value = '';
    drawCmd();
    $('fd-cmd-input').focus();
  }
  function closeCmd(restoreFocus) {
    state.cmdOpen = false;
    $('fd-cmd-input').blur();
    drawCmd();
    if (restoreFocus && cmdPrevFocus && document.contains(cmdPrevFocus)) cmdPrevFocus.focus();
    cmdPrevFocus = null;
  }

  function toggleRail() {
    state.railCollapsed = !state.railCollapsed;
    $('fd-shell').classList.toggle('rail-collapsed', state.railCollapsed);
    $('fd-rail-toggle').setAttribute('aria-pressed', String(state.railCollapsed));
  }

  const drawn = {};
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
    let enterIdx = 0;
    for (const kid of kids) {
      for (const node of [kid, ...(kid.querySelectorAll ? kid.querySelectorAll('[data-key]') : [])]) {
        const key = node.dataset && node.dataset.key;
        if (!key || state.known.has(key)) continue;
        state.known.add(key);
        if (state.settled) {
          node.style.setProperty('--m-i', String(enterIdx++));
          node.classList.add('m-enter-item');
          node.addEventListener('animationend', () => node.classList.remove('m-enter-item'), { once: true });
        }
      }
    }
    el.replaceChildren(...kids);
    if (id === 'fd-view' && state.staggerNext) {
      state.staggerNext = false;
      Motion.stagger([...el.querySelectorAll('.fd-row, .fd-tr, .fd-lane, .fd-event, .fd-journal')], 'm-stagger-item');
    }
    el.querySelectorAll('[data-draft]').forEach((a) => { if (drafts.has(a.dataset.draft)) { a.value = drafts.get(a.dataset.draft); a.dispatchEvent(new Event('input')); } });
    if (activeDraft) focusDraft(activeDraft);
    else if (activeSel) { const again = el.querySelector('[data-sel="' + activeSel + '"]'); if (again) again.focus({ preventScroll: true }); }
    markClipped(el);
  }
  function markClipped(root) {
    root.querySelectorAll('.fd-clip').forEach((p) => p.classList.toggle('is-long', p.scrollHeight > p.clientHeight + 1));
  }
  function focusDraft(key) { const a = document.querySelector('[data-draft="' + key + '"]'); if (a) a.focus(); }

  function drawViews() {
    $('fd-views').replaceChildren(...VIEWS.map((v) => h('button', { type: 'button', role: 'tab', class: 'kit-btn fd-viewtab m-press', 'aria-selected': String(state.view === v.id), 'data-tip': v.word + ' (' + v.key + ')', 'data-view': v.id, on: { click: () => setView(v.id) } }, icon(v.icon), h('span', {}, v.word))));
  }
  function setView(id) {
    const prev = document.querySelector('.fd-viewtab[aria-selected="true"]');
    const prevRect = prev ? prev.getBoundingClientRect() : null;
    state.view = id;
    state.staggerNext = true;
    store('fd-mock-view', id);
    drawViews();
    drawAll(true);
    const next = document.querySelector('.fd-viewtab[aria-selected="true"]');
    if (next) Motion.flipTab(prevRect, next);
  }

  function drawAll(force) {
    const items = buildItems();
    drawRail(items, force);
    drawPlace();
    drawBatchBar();
    const shown = visible(items);
    const d = state.data;
    const sig = JSON.stringify([state.view, state.triage, shown, state.sel, state.inlineReply, [...state.checked], state.sort, state.showDone, state.filter, state.query, state.copiedRef, d.projects, document.documentElement.dataset.theme]);
    zone('fd-view', sig, () => {
      $('fd-view').dataset.view = state.view;
      const hidden = items.filter(needsYou).length - shown.filter(needsYou).length;
      const where = state.filter === 'unsorted' ? 'unsorted cards' : state.filter ? baseName(state.filter) : '';
      const note = state.filter || state.query.trim() ? h('p', { class: 'fd-filter' },
        h('span', {}, (where ? 'Showing only ' + where + '.' : 'Showing only cards that match your search.') + (hidden > 0 ? ' ' + hidden + (hidden === 1 ? ' more needs you elsewhere.' : ' more need you elsewhere.') : '') + (state.filter && state.filter !== 'unsorted' ? ' New cards go there too.' : '')),
        button('Show everything', 'all', () => { state.filter = null; state.triage = 'all'; state.query = ''; $('fd-search').value = ''; $('fd-search-clear').hidden = true; drawAll(true); })) : null;
      const bar = state.view === 'list' && d.cards.length ? triageBar(items) : null;
      return [note, bar, state.view === 'table' ? tableView(shown) : state.view === 'board' ? boardView(shown) : state.view === 'recent' ? recentView() : state.view === 'journal' ? journalView() : listView(shown)];
    }, force);
    drawDetail(force);
    state.settled = true;
    const down = d.health.broker !== 'up';
    $('fd-notice').hidden = !down;
    if (down) $('fd-notice-text').textContent = 'The message broker cannot be reached. Your cards are kept and go out when it is back.';
    $('fd-health').className = 'fd-health ' + (down ? 'is-bad' : 'is-ok');
    $('fd-health').querySelector('.fd-dot').className = 'fd-dot' + (down ? '' : ' m-beacon');
    $('fd-health').dataset.tip = down ? 'Message broker unreachable' : 'Connected — message broker up';
    $('fd-health').setAttribute('aria-label', down ? 'Message broker unreachable' : 'Connected');
    $('fd-health-text').textContent = down ? 'Message broker unreachable' : 'Connected';
  }

  function refresh() {
    state.data = snapshotFromDb();
    drawAll(false);
  }

  function move(dir) {
    if (!state.order.length) return;
    const i = state.order.indexOf(state.sel);
    const next = state.order[Math.max(0, Math.min(state.order.length - 1, i === -1 ? (dir > 0 ? 0 : state.order.length - 1) : i + dir))];
    select(next, { scroll: true });
  }
  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (state.cmdOpen) closeCmd(true);
      else openCmd();
      return;
    }
    if (state.cmdOpen) {
      const list = cmdItems();
      if (e.key === 'Escape') { e.preventDefault(); closeCmd(true); return; }
      if (e.key === 'ArrowDown') { e.preventDefault(); state.cmdIdx = Math.min(list.length - 1, state.cmdIdx + 1); drawCmd(); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); state.cmdIdx = Math.max(0, state.cmdIdx - 1); drawCmd(); return; }
      if (e.key === 'Enter' && list[state.cmdIdx]) { e.preventDefault(); const fn = list[state.cmdIdx].run; closeCmd(false); fn(); return; }
      return;
    }
    const t = e.target;
    const typing = t instanceof HTMLElement && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' && t.type !== 'checkbox' || t.isContentEditable);
    if (e.key === 'Escape') {
      if (typing) {
        if (t.id === 'fd-search' && !t.value) { $('fd-search-wrap').classList.remove('is-open'); $('fd-find').setAttribute('aria-expanded', 'false'); }
        t.blur();
        return;
      }
      if (!$('fd-place-panel').hidden) { togglePlace(false); return; }
      if (state.checked.size) { state.checked.clear(); drawAll(true); return; }
      if (state.showKeys) { state.showKeys = false; drawAll(true); return; }
      if (state.sel) { state.sel = null; drawAll(true); }
      return;
    }
    if (typing || e.metaKey || e.ctrlKey || e.altKey) return;
    const it = state.sel ? findItem(state.sel) : null;
    const k = e.key;
    if (k === 'c' || k === 'n') { e.preventDefault(); $('fd-text').focus(); }
    else if (k === 'b') { e.preventDefault(); toggleRail(); }
    else if (k === '/') { e.preventDefault(); $('fd-search-wrap').classList.add('is-open'); $('fd-find').setAttribute('aria-expanded', 'true'); $('fd-search').focus(); }
    else if (k === '?') { state.showKeys = !state.showKeys; drawAll(true); }
    else if ('12345'.includes(k)) setView(VIEWS['12345'.indexOf(k)].id);
    else if (k === 'j' || k === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (k === 'k' || k === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (k === '[') stepPlace(-1);
    else if (k === ']') stepPlace(1);
    else if (k === ' ') {
      const rowEl = t instanceof HTMLElement ? t.closest('.fd-row[data-sel]') : null;
      const targetKey = (rowEl && rowEl.dataset.sel) || state.sel;
      if (targetKey && targetKey.startsWith('card:')) { e.preventDefault(); toggleChecked(targetKey); }
    }
    else if (!it) return;
    else if (k === 'R' && e.shiftKey && (it.type === 'ask' || it.stage === 'gated' || it.stage === 'answered')) { e.preventDefault(); toggleInlineReply(it.key); }
    else if (k === 'Enter' || k === 'r' || k === 'o') { e.preventDefault(); focusDraft(document.querySelector('[data-draft^="edit:"]') ? 'edit:' + it.card.id : 'detail'); }
    else if (k === 'e' && it.type === 'card' && it.stage === 'answered') done(it);
    else if (k === 's' && it.stage === 'draft') sendDraft(it);
    else if (k === 'x' && it.type === 'card' && it.stage !== 'done' && it.stage !== 'answered') withdraw(it);
  });

  const SIZES = ['sm', 'md', 'lg'];
  const SIZE_WORD = { sm: 'small', md: 'medium', lg: 'large' };
  function syncSize() {
    const tip = 'Text size: ' + SIZE_WORD[document.documentElement.dataset.size || 'sm'];
    $('fd-size').dataset.tip = tip;
    $('fd-size').setAttribute('aria-label', tip + '. Press to change.');
  }
  $('fd-size').addEventListener('click', () => {
    const next = SIZES[(SIZES.indexOf(document.documentElement.dataset.size || 'sm') + 1) % SIZES.length];
    document.documentElement.dataset.size = next;
    try { localStorage.setItem('fd-size', next); } catch (e) { /* ignore */ }
    syncSize();
    markClipped(document);
  });
  $('fd-rail-toggle').addEventListener('click', toggleRail);
  $('fd-find').addEventListener('click', () => {
    const wrap = $('fd-search-wrap');
    const open = wrap.classList.toggle('is-open');
    $('fd-find').setAttribute('aria-expanded', String(open));
    if (open) $('fd-search').focus();
  });
  $('fd-cmd').addEventListener('click', () => openCmd());
  $('fd-cmd-backdrop').addEventListener('click', (e) => { if (e.target === $('fd-cmd-backdrop')) closeCmd(true); });
  $('fd-cmd-input').addEventListener('input', (e) => { state.cmdQuery = e.target.value; state.cmdIdx = 0; drawCmd(); });
  $('fd-keys').addEventListener('click', () => { state.showKeys = !state.showKeys; drawAll(true); });
  $('fd-place').addEventListener('click', () => togglePlace());
  $('fd-send').addEventListener('click', () => submit(false));
  $('fd-draft').addEventListener('click', () => submit(true));
  $('fd-text').addEventListener('input', readMarks);
  {
    const [tools, view] = writeTools($('fd-text'));
    $('fd-text').after(view);
    $('fd-hint').before(tools);
  }
  $('fd-text').addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') { e.preventDefault(); submit(false); }
    if ((e.metaKey || e.ctrlKey) && e.key === 's') { e.preventDefault(); submit(true); }
  });
  $('fd-search').addEventListener('input', (e) => {
    state.query = e.target.value;
    $('fd-search-clear').hidden = !state.query;
    drawAll(true);
  });
  $('fd-search-clear').addEventListener('click', () => {
    state.query = '';
    $('fd-search').value = '';
    $('fd-search-clear').hidden = true;
    drawAll(true);
    $('fd-search').focus();
  });
  document.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    if (target && target.closest('[data-kit-theme]')) setTimeout(() => drawAll(true), 0);
    if (target && !$('fd-place-panel').hidden && !target.closest('.fd-place-anchor')) togglePlace(false);
    const link = target ? target.closest('a[data-ref]') : null;
    if (link) { e.preventDefault(); openRef(Number(link.dataset.ref)); }
  });
  window.addEventListener('resize', () => markClipped(document));

  syncSize();
  syncSend();
  drawViews();
  drawKinds();
  refresh();
  Motion.spotlight(document.querySelector('.fd-capture'));
  Motion.spotlight(document.querySelector('.fd-cmd-dialog'));
  if (matchMedia('(min-width: 821px)').matches) $('fd-text').focus();
})();
