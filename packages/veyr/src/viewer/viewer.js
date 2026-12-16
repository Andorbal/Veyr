/* Veyr's page. Plain JavaScript, no build step and no network: it reads the
   VEYR_DATA array that data.js defines and draws everything from that. */
(() => {
  const DATA = window.VEYR_DATA || [];
  const meta = DATA.find((r) => r.kind === 'meta') || {
    processes: [],
    problems: [],
    otherChanged: [],
    tour: true,
  };
  const scenarios = DATA.filter((r) => r.kind === 'scenario');
  const files = DATA.filter((r) => r.kind === 'file');
  const $ = (id) => document.getElementById(id);
  const esc = (v) =>
    String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;
  const norm = (ranges) => ranges.map((r) => (typeof r === 'number' ? [r, r] : r));
  const size = (ranges) => norm(ranges).reduce((n, [a, b]) => n + b - a + 1, 0);
  const setCache = new WeakMap();
  const setOf = (ranges) => {
    if (!setCache.has(ranges)) {
      const s = new Set();
      for (const [a, b] of norm(ranges)) for (let n = a; n <= b; n++) s.add(n);
      setCache.set(ranges, s);
    }
    return setCache.get(ranges);
  };
  const base = (p) => p.split('/').pop();
  const where = (p) =>
    p
      .split('/')
      .slice(0, -1)
      .filter((part) => part !== 'src' && part !== 'packages')
      .slice(-2)
      .join(' · ');
  const processOf = (i) => meta.processes[i] || { name: 'app', kind: 'other' };
  const isServer = (i) => processOf(i).kind === 'server';
  const hasBrowser = meta.processes.some((p) => p.kind === 'browser');
  const tour = Boolean(meta.tour);

  // ------------------------------------------------------------- totals
  const changedFiles = files.filter((f) => f.status !== 'as-is');
  let executable = 0;
  let never = 0;
  for (const f of changedFiles) {
    const exec = setOf(f.executable);
    for (const n of setOf(f.prLines)) if (exec.has(n)) executable++;
    never += size(f.unreached);
  }
  const ranCount = executable - never;
  const stepCount = scenarios.reduce((n, s) => n + s.steps.length, 0);

  // Files that run on nearly every active step are plumbing: fold them away.
  const seenIn = new Map();
  const active = new Map();
  const didWork = (r) => r.fns.length > 0 || r.anonymous > 0;
  for (const s of scenarios) {
    for (const step of s.steps) {
      const sides = new Set();
      for (const r of step.ranFiles) {
        if (!didWork(r)) continue;
        sides.add(r.side);
        const key = `${r.side}:${r.file}`;
        seenIn.set(key, (seenIn.get(key) || 0) + 1);
      }
      for (const side of sides) active.set(side, (active.get(side) || 0) + 1);
    }
  }
  const isRoutine = (r) =>
    files[r.file].status === 'as-is' &&
    (active.get(r.side) || 0) >= 5 &&
    (seenIn.get(`${r.side}:${r.file}`) || 0) / Math.max(1, active.get(r.side) || 0) >= 0.8;

  const fnNames = (r, max) => {
    const names = [];
    for (const fn of r.fns) {
      if (/^(get|set) |_\d+$|^\$/.test(fn.name)) continue;
      const label = fn.name + (fn.count > 1 ? ` ×${fn.count}` : '');
      if (!names.some((n) => n.split(' ×')[0] === fn.name)) names.push(label);
    }
    const shown = names.slice(0, max);
    if (names.length > max) shown.push(`+${names.length - max}`);
    return shown;
  };

  const stepTotals = (step) => {
    const perFile = new Map();
    for (const r of step.ranFiles) perFile.set(r.file, Math.max(perFile.get(r.file) || 0, r.prLinesRun));
    let lines = 0;
    for (const n of perFile.values()) lines += n;
    const writes = step.calls.filter((c) => c.method !== 'GET').length;
    return { lines, writes, rows: step.db.length, effects: step.effects.length };
  };

  /** Where each file first appears in the step's call order. */
  const firstSeen = (step) => {
    const order = new Map();
    if (step.trace) {
      step.trace.n.forEach((node, i) => {
        if (node[0] !== 0 || node[4] === null) return;
        const key = `${node[1]}:${node[4]}`;
        if (!order.has(key)) order.set(key, i);
      });
    }
    return order;
  };

  // -------------------------------------------------------------- state
  const state = {
    view: 'replay',
    scenario: 0,
    step: 0,
    frame: 0,
    stage: 'screen',
    seqMode: tour ? 'full' : 'focus',
    expanded: new Set(),
    unboxed: new Set(),
    rowCap: 400,
    open: new Set(), // scenarios whose steps the tree shows
  };
  const resetSequence = () => {
    state.expanded = new Set();
    state.unboxed = new Set();
    state.rowCap = 400;
  };
  const bestStep = (s) => {
    if (!s) return 0;
    const i = s.steps.findIndex((step) => step.ranFiles.some((r) => r.prLinesRun));
    return i < 0 ? 0 : i;
  };
  const anyFrames = scenarios.some((s) => s.steps.some((step) => step.frames.length));
  if (!anyFrames) state.stage = 'sequence';

  function readHash() {
    const h = location.hash.slice(1);
    const m = h.match(/^s(\d+)-(\d+)$/);
    if (m && scenarios[m[1] - 1] && scenarios[m[1] - 1].steps[m[2]]) {
      state.view = 'replay';
      state.scenario = m[1] - 1;
      state.step = Number(m[2]);
    } else if ((h === 'never-ran' && !tour) || h === 'how') state.view = h;
    else {
      state.view = 'replay';
      state.scenario = 0;
      state.step = bestStep(scenarios[0]);
    }
    state.frame = 0;
    state.open.add(state.scenario);
    resetSequence();
  }
  function writeHash() {
    const h = state.view === 'replay' ? `#s${state.scenario + 1}-${state.step}` : `#${state.view}`;
    try {
      history.replaceState(null, '', h);
    } catch {
      /* sandboxed frame */
    }
  }

  // ------------------------------------------------------------- header
  const subject = tour ? meta.repo || 'Recording' : meta.branch || meta.repo || 'Change';
  document.title = `Veyr: ${subject}`;
  $('title').innerHTML = tour
    ? `<span>Tour</span>${esc(subject)}`
    : `<span>${esc(meta.repo || '')}</span>${esc(subject)} <span style="margin-left:6px">since ${esc(meta.base)}</span>`;
  if (tour) {
    $('tally').innerHTML =
      `<span><b>${scenarios.length}</b> ${scenarios.length === 1 ? 'scenario' : 'scenarios'}, <b>${stepCount}</b> steps</span>`;
    $('never-tab').hidden = true;
  } else {
    $('tally').innerHTML = executable
      ? `<span class="meter" title="${ranCount} of ${executable}"><i style="width:${((100 * ranCount) / executable).toFixed(1)}%"></i></span>` +
        `<span><b>${ranCount}</b> of <b>${executable}</b> changed lines of code ran in a scenario</span>`
      : '<span>No changed line of application code was loaded in this recording</span>';
    $('never-count').textContent = never;
  }

  // ---------------------------------------------------------- step list
  // The tree on the left: a row for each scenario, and beneath a scenario that is open, its steps. The
  // scenario being shown opens by itself; any other opens and closes with a click on its row. From
  // FIND_FROM scenarios on, a box above the tree keeps only the scenarios and steps that match.
  const FIND_FROM = 8;
  let query = '';
  // A test's name is one long word: let it break after _ . ( and , rather than anywhere.
  const breakable = (text) => esc(text).replace(/([_.(,])/g, '$1<wbr>');
  function stepButton(si, step, i) {
    const t = stepTotals(step);
    const marks =
      (t.lines ? `<span class="mark code" title="Changed lines that ran">${t.lines} lines</span>` : '') +
      (t.writes ? `<span class="mark wire" title="Write requests">${plural(t.writes, 'write')}</span>` : '') +
      (t.rows ? `<span class="mark rows" title="Rows changed">${plural(t.rows, 'row')}</span>` : '') +
      (t.effects
        ? `<span class="mark wire" title="Other effects">${plural(t.effects, 'effect')}</span>`
        : '');
    const keyword = step.keyword ? `<span class="kw">${esc(step.keyword)}</span> ` : '';
    const failed = step.failed ? '<span class="mark failed">failed</span>' : '';
    const current = si === state.scenario && i === state.step;
    return `<button class="step${step.failed ? ' failed' : ''}" data-in="${si}" data-step="${i}" aria-current="${current}">${keyword}${breakable(step.text)}<span class="marks">${failed}${marks}</span></button>`;
  }
  function renderSteps(typing) {
    const nav = $('steps');
    if (!$('tree')) {
      nav.innerHTML =
        (scenarios.length >= FIND_FROM
          ? '<div class="find"><input id="find" type="search" autocomplete="off" placeholder="Find a scenario or step" aria-label="Find a scenario or step"></div>'
          : '') + '<div class="tree" id="tree"></div>';
    }
    const q = query.trim().toLowerCase();
    const has = (text) =>
      String(text || '')
        .toLowerCase()
        .includes(q);
    let html = '';
    let shownScenarios = 0;
    scenarios.forEach((sc, si) => {
      const titleHit = !q || has(sc.title);
      const stepHits = q
        ? sc.steps
            .map((step, i) => (has(`${step.keyword || ''} ${step.text}`) ? i : -1))
            .filter((i) => i >= 0)
        : [];
      if (!titleHit && !stepHits.length) return;
      shownScenarios++;
      // A search that matched steps opens their scenario, and shows those steps only.
      const only = !titleHit ? new Set(stepHits) : null;
      const isOpen = only !== null || state.open.has(si);
      const failed =
        sc.status && sc.status !== 'passed' ? ` <span class="fail">${esc(sc.status)}</span>` : '';
      html +=
        `<button class="scenario" data-scenario="${si}" aria-expanded="${isOpen}" aria-pressed="${si === state.scenario}">` +
        `<span class="title">${breakable(sc.title)}</span><small>${plural(sc.steps.length, 'step')}${failed}</small></button>`;
      if (!isOpen) return;
      html += '<div class="branch">';
      let group = null;
      sc.steps.forEach((step, i) => {
        if (only && !only.has(i)) return;
        if (step.group !== group) {
          group = step.group;
          if (group) html += `<div class="group">${esc(group)}</div>`;
        }
        html += stepButton(si, step, i);
      });
      html += '</div>';
    });
    if (!shownScenarios) html = `<p class="nofind">No scenario or step has “${esc(query.trim())}” in it.</p>`;
    $('tree').innerHTML = html;
    if (typing) return;
    const current =
      $('tree').querySelector('.step[aria-current="true"]') ||
      $('tree').querySelector('.scenario[aria-pressed="true"]');
    if (current) current.scrollIntoView({ block: 'nearest' });
  }

  // -------------------------------------------------------------- stage
  function renderStage(keepScroll) {
    const s = scenarios[state.scenario];
    const step = s.steps[state.step];
    const ref = step.source
      ? `${esc(base(step.source.file))}${step.source.line ? `:${step.source.line}` : ''}`
      : '';
    let html =
      `<div class="stepnav"><button id="prev" aria-label="Previous step" ${state.step === 0 ? 'disabled' : ''}>←</button>` +
      `<button id="next" aria-label="Next step" ${state.step === s.steps.length - 1 ? 'disabled' : ''}>→</button>` +
      `<span class="where">Step ${state.step + 1} of ${s.steps.length}</span>` +
      `<span class="stagetabs"><button class="stagetab" data-stage="screen" aria-pressed="${state.stage === 'screen'}">Screen</button>` +
      `<button class="stagetab" data-stage="sequence" aria-pressed="${state.stage === 'sequence'}">Sequence</button></span>` +
      `<span class="ref">${ref}</span></div>`;
    html += `<p class="sentence">${step.keyword ? `<b>${esc(step.keyword)}</b>` : ''}${esc(step.text)}</p>`;
    if (step.failed) {
      html += `<div class="failure" role="note"><b>This step failed.</b>${step.error ? `<pre>${esc(step.error)}</pre>` : ''}</div>`;
    }
    if (state.stage === 'sequence') {
      html += sequenceHtml(step);
    } else if (step.frames.length) {
      const frame = step.frames[Math.min(state.frame, step.frames.length - 1)];
      if (step.frames.length > 1) {
        html +=
          '<div class="frametabs">' +
          step.frames
            .map(
              (f, i) =>
                `<button class="frametab" data-frame="${i}" aria-pressed="${i === state.frame}">${esc(f.caption || `frame ${i + 1}`)}</button>`
            )
            .join('') +
          '</div>';
      }
      html += `<figure><img src="frames/${esc(frame.file)}" alt="The app's screen: ${esc(frame.caption)}"><figcaption>${esc(step.pageUrl || '')}</figcaption></figure>`;
    } else {
      html += '<div class="noscreen">No screen was captured for this step.</div>';
    }
    $('replay').classList.toggle('wide', state.stage === 'sequence');
    $('stage').innerHTML = html;
    if (!keepScroll) $('stage').scrollTop = 0;
  }

  // ----------------------------------------------------------- sequence
  const KIND = { CALL: 0, OUT: 1, IN: 2, RESPONSE: 3, EFFECT: 4 };
  const ROW_CAP = 400;
  const CLIENT = hasBrowser ? 'browser' : 'client';
  const actor = (key) => {
    if (key === 'browser') return ['Browser', 'a click, or the page itself'];
    if (key === 'client') return ['Client', 'the test, or another program'];
    if (key === 'ext') return ['Elsewhere', 'outside this recording'];
    if (key === 'fx:sql') return ['Database', 'SQL sent, in order'];
    if (key.startsWith('fx:')) return [key.slice(3), 'effects, in order'];
    if (key.startsWith('srv:')) return [processOf(Number(key.slice(4))).name, 'requests arrive here'];
    return null;
  };
  /** The lifeline a process's activity starts from when no recorded function is behind it. */
  const home = (process) => (processOf(process).kind === 'browser' ? 'browser' : `srv:${process}`);

  /**
   * Decide what to draw. "Around the change" shows calls into and out of the
   * functions the change wrote; an expanded call shows everything beneath it;
   * "Full call chain" shows everything recorded.
   */
  function sequenceRows(trace) {
    const N = trace.n,
      S = trace.s,
      count = N.length;
    const full = state.seqMode === 'full';
    const shown = new Uint8Array(count),
      under = new Uint8Array(count),
      chip = new Uint8Array(count),
      stands = new Uint8Array(count);
    const anc = new Int32Array(count);
    const receiver = new Map();
    for (let i = 0; i < count; i++) if (N[i][0] === KIND.IN && N[i][2] >= 0) receiver.set(N[i][2], N[i][1]);
    for (let i = 0; i < count; i++) {
      const [kind, , p, flags] = N[i];
      under[i] = p >= 0 && (state.expanded.has(p) || under[p]) ? 1 : 0;
      let a = p;
      while (a >= 0 && N[a][0] === KIND.CALL && !shown[a]) a = N[a][2];
      anc[i] = a >= 0 && N[a][0] === KIND.CALL ? a : -1;
      if (flags & 1) continue;
      let visible = Boolean(full || under[i]);
      if (kind === KIND.CALL) visible = (visible || Boolean(flags & 12)) && N[i][4] !== null;
      else if (kind === KIND.OUT || kind === KIND.EFFECT)
        visible = visible || anc[i] >= 0 || Boolean(flags & 64);
      else if (kind === KIND.IN) {
        // A request that the sender's arrow already draws is not drawn twice.
        if (p >= 0) {
          stands[i] = shown[p];
          visible = false;
        } else {
          visible = visible || Boolean(flags & 64);
          stands[i] = visible ? 1 : 0;
        }
      } else if (kind === KIND.RESPONSE) visible = p >= 0 && Boolean(stands[p]);
      shown[i] = visible ? 1 : 0;
      chip[i] =
        visible &&
        kind === KIND.CALL &&
        flags & 8 &&
        !(flags & 4) &&
        !full &&
        !under[i] &&
        !state.unboxed.has(i)
          ? 1
          : 0;
    }
    const hidden = new Int32Array(count);
    for (let i = count - 1; i >= 0; i--) {
      const [kind, , p, flags] = N[i];
      if (p < 0) continue;
      const self = !(flags & 1) && !shown[i] && (kind === KIND.CALL || kind === KIND.EFFECT) ? 1 : 0;
      hidden[p] += hidden[i] + self;
    }

    const key = (i) => (chip[i] ? home(N[i][1]) : `p${N[i][1]}:${N[i][4]}`);
    const rows = [];
    const fromOf = new Map();
    const add = (row) => {
      const last = rows[rows.length - 1];
      const same =
        last &&
        last.t === row.t &&
        last.from === row.from &&
        last.to === row.to &&
        last.label === row.label &&
        last.file === row.file;
      // A recorder folds a function called again from the same caller into one node, with a count.
      const times = row.ids.reduce((n, id) => n + (N[id][9] || 1), 0);
      if (same && (row.t === 'call' || row.t === 'fx' || row.t === 'self')) {
        last.ids.push(row.ids[0]);
        last.times += times;
      } else rows.push({ ...row, times });
    };
    for (let i = 0; i < count; i++) {
      if (!shown[i]) continue;
      const [kind, process, p, flags, file, line, text, label, lane] = N[i];
      const from = anc[i] >= 0 ? key(anc[i]) : home(process);
      if (kind === KIND.CALL) {
        if (chip[i]) {
          const name = S[text];
          const item = {
            id: i,
            label: name && !name.startsWith('(') ? name : `${base(files[file].path)} hook`,
            file,
            line,
            process,
          };
          const last = rows[rows.length - 1];
          if (last && last.t === 'hooks' && last.at === home(process)) last.items.push(item);
          else rows.push({ t: 'hooks', at: home(process), items: [item] });
          continue;
        }
        const to = key(i);
        const row = { label: S[label], file, line, process, changed: Boolean(flags & 2), ids: [i] };
        if (from === to) {
          if (full || under[i]) add({ t: 'self', at: to, from: to, to, ...row });
        } else add({ t: 'call', from, to, ...row });
      } else if (kind === KIND.OUT) {
        fromOf.set(i, from);
        const to = receiver.has(i) ? `srv:${receiver.get(i)}` : 'ext';
        rows.push({ t: 'http', from, to, label: S[label], title: S[text], ids: [i] });
      } else if (kind === KIND.IN) {
        fromOf.set(i, CLIENT);
        rows.push({
          t: 'http',
          from: CLIENT,
          to: `srv:${process}`,
          label: S[label],
          title: S[text],
          ids: [i],
        });
      } else if (kind === KIND.EFFECT) {
        add({
          t: 'fx',
          sql: S[lane] === 'sql',
          bad: Boolean(flags & 32),
          from,
          to: `fx:${S[lane]}`,
          label: S[label],
          title: S[text],
          ids: [i],
        });
      } else {
        const sender = N[p][2] >= 0 ? N[p][2] : p;
        rows.push({
          t: 'reply',
          from: `srv:${process}`,
          to: fromOf.get(sender) || CLIENT,
          label: S[label],
          bad: Boolean(flags & 32),
          ids: [i],
        });
      }
    }
    for (const row of rows) {
      if (row.t === 'hooks') continue;
      row.hidden = row.ids.reduce((n, id) => n + hidden[id], 0);
      row.open = row.ids.some((id) => state.expanded.has(id));
    }
    const used = new Set();
    for (const r of rows) for (const k of [r.from, r.to, r.at]) if (k) used.add(k);
    const order = [...used];
    const lifelines = [];
    for (const k of ['client', 'browser']) if (used.has(k)) lifelines.push(k);
    meta.processes.forEach((proc, i) => {
      if (proc.kind === 'browser') lifelines.push(...order.filter((k) => k.startsWith(`p${i}:`)));
    });
    meta.processes.forEach((proc, i) => {
      if (proc.kind === 'browser') return;
      if (used.has(`srv:${i}`)) lifelines.push(`srv:${i}`);
      lifelines.push(...order.filter((k) => k.startsWith(`p${i}:`)));
    });
    if (used.has('ext')) lifelines.push('ext');
    if (used.has('fx:sql')) lifelines.push('fx:sql');
    lifelines.push(...order.filter((k) => k.startsWith('fx:') && k !== 'fx:sql'));
    return { rows, lifelines };
  }

  function sequenceHtml(step) {
    if (!step.trace) {
      return '<div class="noscreen">Nothing to draw for this step. No application code ran.</div>';
    }
    const { rows: allRows, lifelines } = sequenceRows(step.trace);
    const full = state.seqMode === 'full';
    const opened = state.expanded.size + state.unboxed.size;
    let html = '<div class="seqbar">';
    if (!tour) {
      html +=
        '<span class="stagetabs" style="margin:0">' +
        `<button class="stagetab" data-seqmode="focus" aria-pressed="${!full}">Around the change</button>` +
        `<button class="stagetab" data-seqmode="full" aria-pressed="${full}">Full call chain</button></span>`;
    }
    html +=
      (opened && !full ? '<button class="linkish" data-collapse="1">Collapse all</button>' : '') +
      `<span class="quiet">${plural(allRows.length, 'row')}${full ? '' : '. ▸ opens everything a call does.'}</span></div>`;
    if (!allRows.length) {
      return (
        html +
        '<div class="noscreen">No function the change wrote was called in this step. The full call chain shows what did run.</div>'
      );
    }
    const rows = allRows.slice(0, state.rowCap);
    const COL = 122,
      ROW = 34,
      TOP = 14;
    const index = new Map(lifelines.map((k, i) => [k, i]));
    const width = lifelines.length * COL;
    const x = (k) => index.get(k) * COL + COL / 2;
    const fileOf = (k) => files[Number(k.split(':')[1])];
    let head = '';
    for (const k of lifelines) {
      const who = actor(k);
      if (who) {
        head += `<div class="life actor" style="width:${COL}px"><span class="badge none">.</span><span class="nm">${esc(who[0])}</span><span class="sub">${esc(who[1])}</span></div>`;
      } else {
        const f = fileOf(k);
        const badge =
          f.status === 'as-is'
            ? '<span class="badge none">.</span>'
            : `<span class="badge ${f.status}">${f.status}</span>`;
        head += `<button class="life" style="width:${COL}px" data-file="${f.id}" data-side="${k.slice(1).split(':')[0]}" title="${esc(f.path)}">${badge}<span class="nm">${esc(base(f.path))}</span><span class="sub">${esc(where(f.path))}</span></button>`;
      }
    }
    const expander = (r) => {
      if (!r.open && !r.hidden) return '';
      const ids = r.ids.join(',');
      return r.open
        ? `<button class="xp open" data-expand="${ids}" title="Hide what this call does">▾</button>`
        : `<button class="xp" data-expand="${ids}" title="Show everything this call does">▸ ${r.hidden}</button>`;
    };
    let y = TOP;
    let lines = '',
      labels = '';
    for (const r of rows) {
      if (r.t === 'hooks') {
        const room = width - x(r.at) - 16;
        const boxW = Math.max(250, Math.min(430, room));
        const left = room >= 250 ? x(r.at) + 8 : Math.max(8, x(r.at) - boxW - 8);
        const chars = r.items.reduce((n, it) => n + it.label.length + 3, 0);
        const chipLines = Math.max(1, Math.ceil((chars * 6.9) / (boxW - 18)));
        labels +=
          `<div class="hooks" style="left:${left}px;top:${y}px;width:${boxW}px"><small>Unchanged code the server runs here, in order ` +
          `<button class="xp" data-unbox="${r.items.map((it) => it.id).join(',')}" title="Draw these as calls">▸ as calls</button></small><div class="chips">` +
          r.items
            .map(
              (it) =>
                `<button data-file="${it.file}" data-side="${it.process}" data-goto="${it.line}">${esc(it.label)}</button>`
            )
            .join('') +
          '</div></div>';
        y += 34 + chipLines * 21 + 10;
        continue;
      }
      const cls =
        r.t === 'call' || r.t === 'self'
          ? r.changed
            ? 'new'
            : 'ctx'
          : (r.t === 'reply' || r.t === 'fx') && r.bad
            ? 'bad'
            : r.t === 'fx'
              ? r.sql
                ? 'sql'
                : 'fx'
              : r.t;
      const times = r.times || r.ids.length;
      const count = times > 1 ? ` <span class="x">×${times}</span>` : '';
      const text = esc(r.label) + count;
      const name =
        r.t === 'call' || r.t === 'self'
          ? `<button class="msg ${cls}" data-file="${r.file}" data-side="${r.process}" data-goto="${r.line}">${text}</button>`
          : `<span class="msg ${cls}" title="${esc(r.title || '')}">${text}</span>`;
      const ay = y + 25;
      if (r.t === 'self') {
        const x0 = x(r.at);
        lines += `<path class="arrow ${cls}" d="M${x0} ${ay - 9}h20v11h-17" marker-end="url(#mk-${cls})"/>`;
        labels += `<span class="msgwrap" style="left:${x0 + 26}px;top:${y + 9}px">${name}${expander(r)}</span>`;
      } else {
        const x1 = x(r.from),
          x2 = x(r.to);
        lines += `<line class="arrow ${cls}" x1="${x1}" y1="${ay}" x2="${x2 > x1 ? x2 - 2 : x2 + 2}" y2="${ay}" marker-end="url(#mk-${cls})"/>`;
        const place = x2 > x1 ? `left:${x1 + 8}px` : `right:${width - x1 + 8}px`;
        labels += `<span class="msgwrap" style="${place};top:${y + 3}px">${name}${expander(r)}</span>`;
      }
      y += ROW;
    }
    const height = y + 20;
    const rails = lifelines
      .map((k) => {
        const pr = !actor(k) && fileOf(k).status !== 'as-is';
        return `<line class="rail${pr ? ' pr' : ''}" x1="${x(k)}" y1="0" x2="${x(k)}" y2="${height}"/>`;
      })
      .join('');
    const marker = (name) =>
      `<marker id="mk-${name}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path class="mk-${name}" d="M0 0L10 5L0 10z"/></marker>`;
    const hasFx = allRows.some((r) => r.t === 'fx' && !r.sql);
    html +=
      '<div class="seqkey">' +
      (tour
        ? ''
        : '<span><i class="k-new"></i>into code the change wrote</span><span><i class="k-ctx"></i>into unchanged code</span>') +
      '<span><i class="k-http"></i>request and reply</span>' +
      (allRows.some((r) => r.t === 'fx' && r.sql) ? '<span><i class="k-sql"></i>SQL</span>' : '') +
      (hasFx ? '<span><i class="k-fx"></i>other effects</span>' : '') +
      '<span>Click a name to open that function.</span></div>' +
      `<div class="seq" id="seq"><div class="seq-head" style="width:${width}px">${head}</div>` +
      `<div class="seq-body" style="width:${width}px;height:${height}px"><svg width="${width}" height="${height}" aria-hidden="true"><defs>${['new', 'ctx', 'sql', 'fx', 'http', 'reply', 'bad'].map(marker).join('')}</defs>${rails}${lines}</svg>${labels}</div></div>`;
    if (allRows.length > rows.length) {
      html += `<button class="linkish" data-morerows="1">Show ${Math.min(ROW_CAP, allRows.length - rows.length)} more of the remaining ${allRows.length - rows.length} rows</button>`;
    }
    return html;
  }

  // --------------------------------------------------------------- path
  function laneFiles(step, side) {
    const seen = firstSeen(step);
    const byOrder = (a, b) =>
      (seen.get(`${a.side}:${a.file}`) ?? 1e9) - (seen.get(`${b.side}:${b.file}`) ?? 1e9) ||
      files[a.file].path.localeCompare(files[b.file].path);
    const all = step.ranFiles.filter((r) => r.side === side);
    const cards = all.filter((r) => r.prLinesRun > 0).sort(byOrder);
    const rest = all.filter((r) => r.prLinesRun === 0 && (didWork(r) || size(r.lines) > 0));
    const context = rest.filter((r) => !isRoutine(r)).sort(byOrder);
    const routine = rest.filter(isRoutine).sort(byOrder);
    return { all, cards, context, routine, loaded: all.length - cards.length - rest.length };
  }

  const card = (r) => {
    const f = files[r.file];
    const fns = fnNames(r, 6);
    const what = fns.length
      ? fns.join(' · ')
      : r.anonymous
        ? plural(r.anonymous, 'callback')
        : 'top-level code';
    return (
      `<button class="file" data-file="${r.file}" data-side="${r.side}"><span class="badge ${f.status}">${f.status}</span>` +
      `<span class="name">${esc(base(f.path))}</span><span class="dir">${esc(where(f.path))}</span>` +
      `<span class="fns">${esc(what)}</span><span class="count">${plural(r.prLinesRun, 'changed line')} ran</span></button>`
    );
  };
  const ctxRow = (r) => {
    const f = files[r.file];
    const fns = fnNames(r, 4);
    const tag = f.status === 'as-is' ? '' : `<span class="badge ${f.status}">${f.status}</span>`;
    const what =
      fns.join(' · ') || (r.anonymous ? plural(r.anonymous, 'callback') : plural(size(r.lines), 'line'));
    return `<button class="ctx" data-file="${r.file}" data-side="${r.side}" title="${esc(f.path)}">${tag}<span class="name">${esc(base(f.path))}</span><span class="fns">${esc(what)}</span></button>`;
  };

  function laneHtml(step, side) {
    const proc = processOf(side);
    const title = esc(proc.kind === 'browser' ? 'Browser' : proc.name);
    const { all, cards, context, routine, loaded } = laneFiles(step, side);
    if (!all.length)
      return `<section class="lane"><h2>${title}</h2><p class="quiet">No code ran here.</p></section>`;
    let html = `<section class="lane live"><h2>${title}</h2><div class="stack">`;
    html += cards.map(card).join('');
    if (context.length) {
      const head = context.slice(0, 8);
      const tail = context.slice(8);
      html += `<div>${cards.length ? '<p class="quiet" style="padding:6px 8px 2px">Unchanged code it passed through</p>' : ''}${head.map(ctxRow).join('')}`;
      if (tail.length)
        html += `<details class="fold"><summary>${plural(tail.length, 'more file')}</summary>${tail.map(ctxRow).join('')}</details>`;
      html += '</div>';
    }
    if (routine.length) {
      html += `<details class="fold"><summary>${plural(routine.length, 'file')} that run on nearly every ${proc.kind === 'browser' ? 'screen' : 'request'}</summary>${routine.map(ctxRow).join('')}</details>`;
    }
    if (loaded > 0)
      html += `<p class="quiet" style="padding:0 8px">${plural(loaded, 'more module')} only loaded.</p>`;
    return html + '</div></section>';
  }

  const json = (v) => `<pre class="json">${esc(JSON.stringify(v, null, 2))}</pre>`;
  const callHtml = (c, open) =>
    `<details class="call"${open ? ' open' : ''}><summary><span class="verb${c.method === 'GET' ? '' : ' write'}">${esc(c.method)}</span>` +
    `<span class="route">${esc(c.path)}</span><span class="status${c.status >= 400 ? ' bad' : ''}">${esc(c.status)}</span></summary><div class="bodies">` +
    (c.requestBody != null ? `<div><h3>Sent</h3>${json(c.requestBody)}</div>` : '') +
    `<div><h3>Came back</h3>${json(c.responseBody)}</div></div></details>`;

  function wireHtml(step) {
    if (!step.calls.length) return '';
    const main = step.calls.filter((c) => !c.routine);
    const routine = step.calls.filter((c) => c.routine);
    let html = '<section class="lane live"><h2>Requests</h2><div class="stack">';
    html += main.map((c) => callHtml(c, c.method !== 'GET')).join('');
    if (routine.length) {
      html += `<details class="fold"><summary>${plural(routine.length, 'request')} made again and again</summary><div class="stack">${routine.map((c) => callHtml(c, false)).join('')}</div></details>`;
    }
    return html + '</div></section>';
  }

  const show = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  const plumbing = (name) => /(^|_)id$|_at$/i.test(name);
  function dbHtml(step) {
    if (!step.db.length) return '';
    const groups = [];
    for (const change of step.db) {
      const last = groups[groups.length - 1];
      if (last && last.table === change.table && last.op === change.op) last.rows.push(change);
      else groups.push({ table: change.table, op: change.op, rows: [change] });
    }
    const verb = { insert: 'inserted', update: 'changed', delete: 'deleted' };
    const appRan = step.ranFiles.some((r) => isServer(r.side));
    let html = '<section class="lane live"><h2>Database</h2><div class="stack">';
    if (!appRan)
      html +=
        '<p class="quiet">No recorded application code ran in this step, so something else wrote these: usually the test’s own setup.</p>';
    for (const g of groups) {
      html += `<div class="rows"><header><b>${esc(g.table)}</b><span class="op ${g.op}">${plural(g.rows.length, 'row')} ${verb[g.op]}</span></header>`;
      for (const row of g.rows.slice(0, 3)) {
        const fields = [...row.fields].sort((a, b) => plumbing(a.name) - plumbing(b.name));
        html +=
          '<dl class="fields">' +
          fields
            .map((f) =>
              g.op === 'update'
                ? `<dt>${esc(f.name)}</dt><dd><s>${esc(show(f.before))}</s> → ${esc(show(f.after))}</dd>`
                : `<dt>${esc(f.name)}</dt><dd class="${plumbing(f.name) ? 'dim' : ''}">${esc(show(f.value))}</dd>`
            )
            .join('') +
          '</dl>';
      }
      if (g.rows.length > 3)
        html += `<p class="quiet" style="padding:6px 10px">and ${g.rows.length - 3} more</p>`;
      html += '</div>';
    }
    return html + '</div></section>';
  }

  /** Draw a custom effect the way its provider asked. */
  function shown(effect) {
    const s = effect.show;
    if (!s) return effect.text ? `<div class="body">${esc(effect.text)}</div>` : '';
    if (s.as === 'image' && typeof s.value === 'string')
      return `<div class="body"><img src="${esc(s.value)}" alt="${esc(effect.title)}"></div>`;
    if (s.as === 'table' && Array.isArray(s.value)) {
      return (
        '<div class="body"><table>' +
        s.value
          .map(
            (row) =>
              `<tr>${(Array.isArray(row) ? row : [row]).map((c) => `<td>${esc(show(c))}</td>`).join('')}</tr>`
          )
          .join('') +
        '</table></div>'
      );
    }
    if (s.as === 'diff' && s.value && typeof s.value === 'object') {
      return `<div class="body"><s>${esc(show(s.value.before))}</s> → ${esc(show(s.value.after))}</div>`;
    }
    if (s.as === 'text') return `<div class="body">${esc(show(s.value))}</div>`;
    return `<div class="body">${json(s.value)}</div>`;
  }
  function effectsHtml(step) {
    if (!step.effects.length) return '';
    let html = '<section class="lane live"><h2>Other effects</h2><div class="stack">';
    for (const effect of step.effects.slice(0, 40)) {
      html += `<div class="fx-card"><header><b>${esc(effect.title)}</b><span class="quiet">${esc(effect.kind)}</span></header>${shown(effect)}</div>`;
    }
    if (step.effects.length > 40) html += `<p class="quiet">and ${step.effects.length - 40} more</p>`;
    return html + '</div></section>';
  }

  function renderPath() {
    const step = scenarios[state.scenario].steps[state.step];
    const t = stepTotals(step);
    const quiet = !step.ranFiles.length && !step.calls.length && !step.db.length && !step.effects.length;
    let gist;
    if (quiet) gist = 'No recorded code ran in this step and nothing was written.';
    else {
      const parts = [];
      if (t.lines) parts.push(`<b>${t.lines}</b> of the change’s lines ran`);
      else if (step.ranFiles.length)
        parts.push(
          tour
            ? `Code ran in <b>${new Set(step.ranFiles.map((r) => r.file)).size}</b> files`
            : 'Only unchanged code ran'
        );
      if (t.writes) parts.push(`<b>${t.writes}</b> write ${t.writes === 1 ? 'request' : 'requests'}`);
      if (t.rows) parts.push(`<b>${t.rows}</b> ${t.rows === 1 ? 'row' : 'rows'} changed`);
      if (t.effects) parts.push(`<b>${t.effects}</b> other ${t.effects === 1 ? 'effect' : 'effects'}`);
      gist = parts.join(' · ');
    }
    const sides = [...new Set(step.ranFiles.map((r) => r.side))].sort((a, b) => a - b);
    const browsers = sides.filter((i) => processOf(i).kind === 'browser');
    const others = sides.filter((i) => processOf(i).kind !== 'browser');
    $('path').innerHTML =
      `<p class="gist">${gist}</p>` +
      (quiet
        ? ''
        : browsers.map((i) => laneHtml(step, i)).join('') +
          wireHtml(step) +
          others.map((i) => laneHtml(step, i)).join('') +
          dbHtml(step) +
          effectsHtml(step));
    $('path').scrollTop = 0;
  }

  // --------------------------------------------------------------- code
  const htmlLines = new Map();
  const TOKEN =
    /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\/\/.*$)|(\/\*.*?\*\/)|\b(import|from|export|const|let|var|function|return|if|else|for|foreach|while|await|async|new|throw|try|catch|finally|type|interface|extends|implements|class|default|switch|case|break|continue|typeof|instanceof|as|is|in|of|null|undefined|true|false|void|this|public|private|protected|internal|static|readonly|using|namespace|record|struct|enum|override|virtual|abstract|sealed|partial|string|int|bool|var|def|fn|func|package|go|defer|match|impl|pub|use|mod|self|None|True|False|elif|lambda|yield|with)\b|\b(\d[\d_.]*)\b/g;
  const tint = (cls, text) => (text ? `<span class="t-${cls}">${esc(text)}</span>` : '');
  function paintLine(line) {
    let out = '',
      last = 0;
    for (const m of line.matchAll(TOKEN)) {
      out += esc(line.slice(last, m.index));
      out += tint(m[1] ? 'str' : m[2] || m[3] ? 'com' : m[4] ? 'kw' : 'num', m[0]);
      last = m.index + m[0].length;
    }
    return out + esc(line.slice(last));
  }
  /** A small tokenizer: strings, comments, keywords and numbers, line by line. */
  function highlighted(f) {
    if (htmlLines.has(f.id)) return htmlLines.get(f.id);
    let inBlock = false;
    const lines = (f.text || '').split('\n').map((line) => {
      if (inBlock) {
        const end = line.indexOf('*/');
        if (end < 0) return tint('com', line);
        inBlock = false;
        return tint('com', line.slice(0, end + 2)) + paintLine(line.slice(end + 2));
      }
      const open = line.lastIndexOf('/*');
      if (open >= 0 && line.indexOf('*/', open) < 0 && !/["'`]/.test(line.slice(0, open))) {
        inBlock = true;
        return paintLine(line.slice(0, open)) + tint('com', line.slice(open));
      }
      return paintLine(line);
    });
    htmlLines.set(f.id, lines);
    return lines;
  }

  // A line of code reads like a diff: what the change added or rewrote has a green background and a +,
  // what it removed sits in red with a −, where it stood. Whether a line ran is in a column of its own,
  // left of the number: a bar for this step, a faint bar for another step, an orange ! for changed code
  // that no step ran. Code that could have run in this step and did not is faded.
  // Removed lines can be hidden (a button in the drawer; the page keeps the choice). Hidden, the line
  // they followed keeps a thin red mark, so a removal is not lost from sight.
  const HIDE_REMOVED_KEY = 'veyr.hideRemoved';
  let hideRemoved = false;
  try {
    hideRemoved = window.localStorage.getItem(HIDE_REMOVED_KEY) === '1';
  } catch {
    /* storage refused */
  }
  function rowHtml(f, n, html, stepLines, cut) {
    const pr = setOf(f.prLines).has(n);
    const neverRan = setOf(f.unreached).has(n);
    const ranNow = stepLines ? stepLines.has(n) : false;
    const ranEver = setOf(f.ranInScenarios).has(n) || setOf(f.ranAtStartup).has(n);
    const cls = ['row'];
    if (pr) cls.push('add');
    if (stepLines && !ranNow && setOf(f.executable).has(n)) cls.push('dim');
    const run = neverRan
      ? '<i class="run never" title="Changed, and no step ran it">!</i>'
      : ranNow
        ? '<i class="run now" title="Ran in this step"></i>'
        : ranEver
          ? '<i class="run ever" title="Ran in another step"></i>'
          : '<i class="run"></i>';
    if (neverRan) cls.push('never');
    else if (ranNow) cls.push('now');
    const removedHere = cut ? ` title="${plural(cut, 'removed line')} hidden below this one"` : '';
    if (cut) cls.push('cut');
    return `<div class="${cls.join(' ')}" id="L${n}"${removedHere}>${run}<span class="no">${n}</span><span class="sign">${pr ? '+' : ''}</span><span class="src">${html || ' '}</span></div>`;
  }
  const removedAfter = (f) => new Map((f.removed || []).map((r) => [r.after, r.lines]));
  const delRows = (texts) =>
    (hideRemoved ? [] : texts || [])
      .map(
        (t) =>
          `<div class="row del"><i class="run"></i><span class="no"></span><span class="sign">−</span><span class="src">${esc(t) || ' '}</span></div>`
      )
      .join('');

  // A changed file opens on its changes, three lines around each, like a diff; the rest folds into rows
  // that open the whole file. A file the change did not touch, or a line asked for outside the changes,
  // shows the whole file.
  const CONTEXT = 3;
  let drawn = null; // what the drawer shows: { f, stepLines, whole }
  function changesOnly(f) {
    if (f.status === 'as-is') return null;
    const show = new Set();
    const near = (n) => {
      for (let k = n - CONTEXT; k <= n + CONTEXT; k++) show.add(k);
    };
    for (const n of setOf(f.prLines)) near(n);
    for (const r of f.removed || []) {
      near(r.after);
      near(r.after + 1);
    }
    return show;
  }
  function drawFile() {
    const { f, stepLines, whole } = drawn;
    const lines = highlighted(f);
    const removed = removedAfter(f);
    const show = whole ? null : changesOnly(f);
    let html = delRows(removed.get(0));
    let folded = 0;
    const fold = () => {
      if (folded)
        html += `<button class="fold" data-whole="1">⋯ ${plural(folded, 'unchanged line')}</button>`;
      folded = 0;
    };
    lines.forEach((text, i) => {
      const n = i + 1;
      if (show && !show.has(n)) {
        folded++;
        return;
      }
      fold();
      const gone = removed.get(n);
      html += rowHtml(f, n, text, stepLines, hideRemoved && gone ? gone.length : 0) + delRows(gone);
    });
    fold();
    $('d-lines').innerHTML = html;
    $('d-legend').innerHTML =
      (f.status !== 'as-is'
        ? '<span><i class="k-add">+</i>added or changed</span>' +
          (f.removed && f.removed.length
            ? hideRemoved
              ? '<span><i class="k-cut"></i>removed lines hidden here</span>'
              : '<span><i class="k-del">−</i>removed</span>'
            : '')
        : '') +
      (drawn.stepLines ? '<span><i class="k-now"></i>ran in this step</span>' : '') +
      '<span><i class="k-ever"></i>ran in another step</span>' +
      (f.unreached.length ? '<span><i class="k-never">!</i>changed, and no step ran it</span>' : '') +
      (drawn.stepLines ? '<span class="k-dim">faded: code that did not run in this step</span>' : '');
    const hasRemoved = Boolean(f.removed && f.removed.length);
    $('d-removed').hidden = !hasRemoved;
    $('d-removed').textContent = hideRemoved ? 'Show removed lines' : 'Hide removed lines';
    $('d-removed').setAttribute('aria-pressed', String(hideRemoved));
    const toggle = $('d-whole');
    toggle.hidden = f.status === 'as-is';
    toggle.textContent = whole ? 'Changes only' : 'Whole file';
  }
  // Scroll the drawer to a line, opening the whole file first when the line is folded away.
  function showLine(n) {
    if (!$(`L${n}`) && drawn && !drawn.whole) {
      drawn.whole = true;
      drawFile();
    }
    const row = $(`L${n}`);
    if (row) $('d-code').scrollTop = Math.max(0, row.offsetTop - 90);
    return row;
  }

  function openFile(fileId, side, line) {
    const f = files[fileId];
    if (!f) return;
    const step = state.view === 'replay' ? scenarios[state.scenario].steps[state.step] : null;
    const entries = step ? step.ranFiles.filter((r) => r.file === fileId) : [];
    const stepLines = step ? new Set() : null;
    for (const r of entries) for (const n of setOf(r.lines)) stepLines.add(n);
    $('d-badge').className = `badge ${f.status}`;
    $('d-badge').textContent = f.status === 'as-is' ? 'unchanged' : f.status;
    $('d-badge').style.cssText =
      f.status === 'as-is' ? 'border:1px solid var(--line);color:var(--ink-3)' : '';
    $('d-name').textContent = f.path;
    const entry = entries.find((r) => String(r.side) === String(side)) || entries[0];
    const jumps = entry ? entry.fns.filter((fn) => !/^(get|set) |_\d+$|^\$/.test(fn.name)) : [];
    $('d-jumps').innerHTML = jumps
      .map((fn) => `<button class="jump" data-line="${fn.line}">${esc(fn.name)} :${fn.line}</button>`)
      .join('');
    drawn = { f, stepLines, whole: false };
    drawFile();
    $('drawer').hidden = false;
    $('scrim').hidden = false;
    const asked = line ? showLine(line) : null;
    if (asked) asked.classList.add('target');
    else {
      const lines = $('d-lines');
      const target =
        lines.querySelector('.row.add.now') ||
        lines.querySelector('.row.never') ||
        lines.querySelector('.row.add') ||
        lines.querySelector('.row.del') ||
        lines.querySelector('.row.now');
      $('d-code').scrollTop = target ? Math.max(0, target.offsetTop - 90) : 0;
    }
    $('d-close').focus();
  }
  function closeFile() {
    $('drawer').hidden = true;
    $('scrim').hidden = true;
  }

  // ---------------------------------------------------------- never ran
  function renderNever() {
    if (tour) return;
    const hit = changedFiles.filter((f) => f.unreached.length);
    let html =
      `<h2>${plural(never, 'changed line')} that no step ran</h2>` +
      `<p>The ${plural(scenarios.length, 'scenario')} ran ${ranCount} of the ${executable} lines of code this change wrote or rewrote. These are the rest. ` +
      'A replay cannot show them to you, so they are the part to read. Lower-level tests may still reach them: this page only knows about the scenarios that were recorded.</p>';
    for (const f of hit) {
      const lines = highlighted(f);
      const blocks = [];
      for (const [a, b] of norm(f.unreached)) {
        const from = Math.max(1, a - 3),
          to = Math.min(lines.length, b + 2);
        const last = blocks[blocks.length - 1];
        if (last && from <= last[1] + 2) last[1] = to;
        else blocks.push([from, to]);
      }
      html +=
        `<section class="excerpt"><header><span class="badge ${f.status}">${f.status}</span><span class="name">${esc(f.path)}</span>` +
        `<span class="c">${plural(size(f.unreached), 'line')}</span><button class="linkish" data-file="${f.id}">Open file</button></header><div class="code"><div class="lines">`;
      blocks.forEach(([from, to], i) => {
        if (i) html += '<div class="gap">⋯</div>';
        const removed = removedAfter(f);
        for (let n = from; n <= to; n++) {
          const gone = n < to ? removed.get(n) : null;
          html += rowHtml(f, n, lines[n - 1], null, hideRemoved && gone ? gone.length : 0) + delRows(gone);
        }
      });
      html += '</div></div></section>';
    }
    const quietFiles = changedFiles.filter((f) => !f.loaded);
    if (quietFiles.length || meta.otherChanged.length) {
      html +=
        '<h3>Changed, but outside what was recorded</h3><ul class="plainlist">' +
        quietFiles
          .map(
            (f) =>
              `<li>${esc(f.path)} <span style="color:var(--ink-3)">(never loaded by a recorded process)</span></li>`
          )
          .join('') +
        meta.otherChanged.map((o) => `<li>${esc(o.path)}</li>`).join('') +
        '</ul>';
    }
    $('never-body').innerHTML = html;
  }

  // ---------------------------------------------------------------- how
  function renderHow() {
    const list = meta.processes
      .map(
        (p) =>
          `<li><code>${esc(p.name)}</code>: ${esc(p.kind)}, recorded by the <code>${esc(p.provider)}</code> provider</li>`
      )
      .join('');
    const problems = (meta.problems || []).length
      ? `<div class="problems"><h3>Problems during the recording</h3><ul>${meta.problems.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>`
      : '';
    $('how-body').innerHTML =
      '<h2>How this page was made</h2>' +
      `<p>Veyr ran ${plural(scenarios.length, 'scenario')} (${plural(stepCount, 'step')}) against the real application on <code>${esc(meta.branch || '')}</code> at <code>${esc(meta.head || '')}</code>, on ${esc((meta.recordedAt || '').slice(0, 10))}. ` +
      'At the end of each step, every provider handed over what happened since the previous one.</p>' +
      problems +
      `<h3>What was recorded</h3><ul>${list}</ul>` +
      '<h3>What is real</h3><ul>' +
      '<li>Every screen, request, response, row and effect comes from the recorded run.</li>' +
      '<li>Call order comes from the recording, not from reading the code: for the recording run only, each function is wrapped so it reports who called it.</li>' +
      '<li>Lines marked as run come from the runtime’s own execution counters, mapped back to the source files.</li>' +
      (tour
        ? '<li>This is a tour: no base was given, so nothing is marked as changed.</li>'
        : `<li>Lines marked as changed are the lines <code>git diff</code> reports against <code>${esc(meta.base)}</code> (merge base <code>${esc(meta.baseCommit || '')}</code>), uncommitted edits included.</li>`) +
      '</ul><h3>Limits</h3><ul>' +
      '<li>Only what the recorded scenarios did is shown. A line that never ran here may still be covered by another test.</li>' +
      '<li>Values inside functions are not captured. The values shown are the ones that crossed a boundary: a request, a response, a row, an effect.</li>' +
      '<li>Compiler-generated code is never drawn; calls made through it are attached to the nearest function in a source file.</li>' +
      '<li>Fields whose names look like secrets are masked, and long values are shortened. The page still contains source code and recorded data: read it before you share it.</li></ul>';
  }

  // -------------------------------------------------------------- wiring
  function render() {
    for (const view of ['replay', 'never-ran', 'how']) $(view).hidden = view !== state.view;
    document
      .querySelectorAll('.tab')
      .forEach((tab) => tab.setAttribute('aria-selected', tab.dataset.view === state.view));
    if (state.view === 'replay') {
      if (!scenarios.length) {
        $('steps').innerHTML = '';
        $('path').innerHTML = '';
        $('stage').innerHTML =
          '<div class="noscreen">This recording has no scenarios. A step source has to report them: see “How this was made” for any problems, and docs/providers.md.</div>';
      } else {
        renderSteps();
        renderStage();
        renderPath();
      }
    }
    writeHash();
  }
  const go = (step) => {
    const max = scenarios[state.scenario].steps.length - 1;
    state.step = Math.max(0, Math.min(max, step));
    state.frame = 0;
    resetSequence();
    render();
  };

  document.addEventListener('click', (event) => {
    const el = event.target.closest('button, .scrim');
    if (!el) return;
    if (el.dataset.view) {
      state.view = el.dataset.view;
      closeFile();
      render();
    } else if (el.dataset.scenario) {
      const si = Number(el.dataset.scenario);
      // The row of the scenario being shown opens and closes it; another scenario's row shows that one.
      if (si === state.scenario) {
        if (!state.open.delete(si)) state.open.add(si);
        renderSteps();
      } else {
        state.open.add(si);
        state.scenario = si;
        go(bestStep(scenarios[si]));
      }
    } else if (el.dataset.step) {
      if (el.dataset.in !== undefined && Number(el.dataset.in) !== state.scenario) {
        state.scenario = Number(el.dataset.in);
        state.open.add(state.scenario);
      }
      go(Number(el.dataset.step));
    } else if (el.dataset.frame) {
      state.frame = Number(el.dataset.frame);
      renderStage();
    } else if (el.id === 'prev') go(state.step - 1);
    else if (el.id === 'next') go(state.step + 1);
    else if (el.dataset.stage) {
      state.stage = el.dataset.stage;
      renderStage();
    } else if (
      el.dataset.seqmode ||
      el.dataset.expand ||
      el.dataset.unbox ||
      el.dataset.collapse ||
      el.dataset.morerows
    ) {
      const box = $('seq');
      const at = box ? [box.scrollLeft, box.scrollTop] : [0, 0];
      const ids = (el.dataset.expand || el.dataset.unbox || '').split(',').filter(Boolean).map(Number);
      if (el.dataset.seqmode) {
        state.seqMode = el.dataset.seqmode;
        state.rowCap = ROW_CAP;
      } else if (el.dataset.collapse) resetSequence();
      else if (el.dataset.morerows) state.rowCap += ROW_CAP;
      else if (el.dataset.unbox) ids.forEach((id) => state.unboxed.add(id));
      else {
        const open = ids.some((id) => state.expanded.has(id));
        ids.forEach((id) => (open ? state.expanded.delete(id) : state.expanded.add(id)));
      }
      renderStage(true);
      // Columns shift when files appear, so hold the reader's place.
      const after = $('seq');
      if (after && !el.dataset.seqmode) {
        after.scrollLeft = at[0];
        after.scrollTop = at[1];
      }
    } else if (el.dataset.file)
      openFile(Number(el.dataset.file), el.dataset.side, Number(el.dataset.goto) || 0);
    else if (el.dataset.line) showLine(Number(el.dataset.line));
    else if (el.id === 'd-removed') {
      hideRemoved = !hideRemoved;
      try {
        window.localStorage.setItem(HIDE_REMOVED_KEY, hideRemoved ? '1' : '0');
      } catch {
        /* storage refused */
      }
      const keep = $('d-code').scrollTop;
      drawFile();
      $('d-code').scrollTop = keep;
      renderNever();
    } else if (el.dataset.whole || el.id === 'd-whole') {
      const keep = $('d-code').scrollTop;
      drawn.whole = el.id === 'd-whole' ? !drawn.whole : true;
      drawFile();
      $('d-code').scrollTop = el.dataset.whole ? keep : 0;
    } else if (el.id === 'd-close' || el.id === 'scrim') closeFile();
  });
  // The width of the list of steps: dragged on its edge, kept for the next time this page is opened.
  const WIDTH_KEY = 'veyr.stepsWidth';
  const setWidth = (px) => {
    const width = Math.round(Math.max(200, Math.min(px, window.innerWidth * 0.6)));
    document.documentElement.style.setProperty('--steps-w', `${width}px`);
    try {
      window.localStorage.setItem(WIDTH_KEY, String(width));
    } catch {
      /* storage refused (a file opened in a private window) */
    }
  };
  try {
    const kept = Number(window.localStorage.getItem(WIDTH_KEY));
    if (kept) document.documentElement.style.setProperty('--steps-w', `${kept}px`);
  } catch {
    /* storage refused */
  }
  const resizer = $('resizer');
  resizer.addEventListener('pointerdown', (event) => {
    event.preventDefault();
    resizer.setPointerCapture(event.pointerId);
    resizer.classList.add('dragging');
    const left = $('replay').getBoundingClientRect().left;
    const move = (e) => setWidth(e.clientX - left);
    const up = () => {
      resizer.classList.remove('dragging');
      resizer.removeEventListener('pointermove', move);
      resizer.removeEventListener('pointerup', up);
    };
    resizer.addEventListener('pointermove', move);
    resizer.addEventListener('pointerup', up);
  });
  resizer.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    event.stopPropagation();
    setWidth($('steps').getBoundingClientRect().width + (event.key === 'ArrowRight' ? 24 : -24));
  });

  document.addEventListener('input', (event) => {
    if (event.target.id !== 'find') return;
    query = event.target.value;
    renderSteps(true);
  });
  document.addEventListener('keydown', (event) => {
    if (event.target.id === 'find') return;
    if (event.key === 'Escape') return closeFile();
    if (
      !$('drawer').hidden ||
      state.view !== 'replay' ||
      !scenarios.length ||
      event.metaKey ||
      event.ctrlKey ||
      event.altKey
    )
      return;
    if (event.key === 'ArrowRight') {
      event.preventDefault();
      go(state.step + 1);
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      go(state.step - 1);
    }
  });
  window.addEventListener('hashchange', () => {
    readHash();
    render();
  });

  readHash();
  renderNever();
  renderHow();
  render();
})();
