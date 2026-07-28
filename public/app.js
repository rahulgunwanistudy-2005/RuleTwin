const apiBase = String(window.RULETWIN_CONFIG?.apiBase || '').replace(/\/$/, '');
const websocketBase = String(window.RULETWIN_CONFIG?.websocketBase || '');

const sampleApplicant = {
  applicant_id: 'LIVE-DEMO-001',
  age: 24,
  country: 'Ghana',
  region: 'Greater Accra',
  status: 'recent_graduate',
  monthly_household_income_usd: 280,
  has_portfolio: true,
  experience_months: 3,
  prior_program_winner: false,
  identity_verified: true,
  application_complete: true,
  recommendation_count: 1,
  consent_to_processing: true,
};

const state = {
  sessionToken: '',
  bootstrap: null,
  compare: null,
  policyKey: 'broken',
  policyDoc: null,
  revision: 1,
  nodePositions: new Map(),
  selectedNode: 'region',
  undo: [],
  redo: [],
  socket: null,
  reconnectAttempts: 0,
  pollingTimer: null,
  activeRunId: null,
  activeRunToken: null,
};

const byId = (id) => document.getElementById(id);
const all = (selector) => [...document.querySelectorAll(selector)];

await initialise();

async function initialise() {
  try {
    setBusy(true, 'Loading the seeded workspace…');
    const session = await request('/api/session', { method: 'POST', auth: false, body: {} });
    state.sessionToken = session.token;
    state.bootstrap = await request('/api/bootstrap');
    state.compare = await request('/api/compare');
    selectPolicy('broken', { preserveHistory: false });
    bindNavigation();
    bindActions();
    bindInspectorTabs();
    populateDatasets();
    renderCountryComparison();
    renderChangedApplicants();
    renderExecutionEvidence();
    renderAudit(state.bootstrap.audit);
    byId('request').textContent = JSON.stringify(sampleApplicant, null, 2);
    setBusy(false);
  } catch (error) {
    setBusy(false);
    showFatal(error);
  }
}

function bindNavigation() {
  all('.nav').forEach((button) => {
    button.addEventListener('click', () => showView(button.dataset.view));
  });
}

function bindInspectorTabs() {
  all('.tab').forEach((button) => {
    button.addEventListener('click', () => {
      all('.tab').forEach((tab) => {
        const selected = tab === button;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-selected', String(selected));
      });
      all('.tab-panel').forEach((panel) => {
        const selected = panel.id === button.dataset.panel;
        panel.classList.toggle('active', selected);
        panel.hidden = !selected;
      });
    });
  });
}

function bindActions() {
  byId('compile').addEventListener('click', compileCurrentPolicy);
  byId('run').addEventListener('click', startSimulation);
  byId('startRun').addEventListener('click', startSimulation);
  byId('fix').addEventListener('click', applyCorrectScope);
  byId('applyScope').addEventListener('click', applyScopeFromInspector);
  byId('publish').addEventListener('click', publishCorrectedPolicy);
  byId('evaluate').addEventListener('click', evaluateSample);
  byId('webhook').addEventListener('click', replayWebhook);
  byId('immutable').addEventListener('click', testImmutability);
  byId('reset').addEventListener('click', resetDemo);
  byId('datasetFile').addEventListener('change', uploadDataset);

  document.addEventListener('keydown', (event) => {
    const modifier = event.ctrlKey || event.metaKey;
    if (modifier && event.key.toLowerCase() === 'z' && !event.shiftKey) {
      event.preventDefault();
      undoPolicy();
    }
    if (modifier && (event.key.toLowerCase() === 'y' || (event.shiftKey && event.key.toLowerCase() === 'z'))) {
      event.preventDefault();
      redoPolicy();
    }
  });
}

function showView(id) {
  all('.nav').forEach((button) => {
    const selected = button.dataset.view === id;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  all('.view').forEach((view) => {
    const selected = view.id === id;
    view.classList.toggle('active', selected);
    view.hidden = !selected;
  });
  byId(id)?.focus({ preventScroll: true });
}

function selectPolicy(key, { preserveHistory = true } = {}) {
  if (preserveHistory && state.policyDoc) pushUndo();
  state.policyKey = key;
  const record = state.bootstrap.policies[key];
  state.policyDoc = structuredClone(stripRuntimePolicyFields(record));
  state.revision = Number(record.revision || 1);
  state.redo = [];
  state.selectedNode = 'region';
  byId('scopeSelect').value = key === 'broken' ? 'global' : 'nigeria';
  updatePolicyHeader();
  renderGraph();
}

function stripRuntimePolicyFields(record) {
  const copy = structuredClone(record);
  delete copy.hash;
  delete copy.revision;
  delete copy.compile;
  return copy;
}

function updatePolicyHeader() {
  const fixed = state.policyDoc.version === '2-fixed';
  const published = state.bootstrap.published.some(
    (policy) => policy.version === state.policyDoc.version && policy.status === 'published',
  );
  byId('version').textContent = `${fixed ? 'v2' : 'v1'} · ${published ? 'Published' : fixed ? 'Corrected draft' : 'Draft'}`;
  byId('policyTitle').textContent = `${fixed ? 'Corrected policy' : 'Broken policy'} · ${fixed ? 'v2' : 'v1'}`;
  byId('policyIndicator').className = fixed ? 'good' : 'danger';
  const hash = state.bootstrap.policies[state.policyKey].hash;
  byId('hash').textContent = `hash ${hash.slice(0, 10)}…`;
}

function pushUndo() {
  state.undo.push(structuredClone(state.policyDoc));
  if (state.undo.length > 30) state.undo.shift();
}

function undoPolicy() {
  if (!state.undo.length) return toast('Nothing to undo.');
  state.redo.push(structuredClone(state.policyDoc));
  state.policyDoc = state.undo.pop();
  renderGraph();
  toast('Policy edit undone.');
}

function redoPolicy() {
  if (!state.redo.length) return toast('Nothing to redo.');
  state.undo.push(structuredClone(state.policyDoc));
  state.policyDoc = state.redo.pop();
  renderGraph();
  toast('Policy edit restored.');
}

function graphProjection() {
  const corrected = isCorrectedScope(state.policyDoc);
  const nodes = corrected
    ? [
        node('countries', 'INPUT', 'Target countries', '6 West African countries', 38, 58),
        node('branch', 'SCOPE', 'Country = Nigeria?', 'Conditional branch', 314, 58, 'good'),
        node('region', 'CONDITION', 'Pilot region', 'Nigeria branch only', 606, 24, 'good'),
        node('skip', 'ELSE', 'Other countries', 'Skip pilot-region rule', 606, 140),
        node('age', 'CONDITION', 'Age range', '18–30 inclusive', 86, 290),
        node('income', 'CONDITION', 'Income threshold', '≤ $350 / month', 374, 290),
        node('evidence', 'EVIDENCE', 'Portfolio or experience', 'Portfolio OR 6+ months', 662, 290),
        node('decision', 'OUTCOME', 'Eligible', 'All requirements pass', 662, 450),
      ]
    : [
        node('countries', 'INPUT', 'Target countries', '6 West African countries', 64, 68),
        node('region', 'CONDITION', 'Pilot region', 'Lagos · Abuja · Kano', 366, 68, 'danger'),
        node('age', 'CONDITION', 'Age range', '18–30 inclusive', 64, 246),
        node('income', 'CONDITION', 'Income threshold', '≤ $350 / month', 366, 246),
        node('evidence', 'EVIDENCE', 'Portfolio or experience', 'Portfolio OR 6+ months', 668, 246),
        node('decision', 'OUTCOME', 'Eligible', 'All requirements pass', 668, 418),
      ];

  const edges = corrected
    ? [
        edge('countries', 'branch'),
        edge('branch', 'region'),
        edge('branch', 'skip'),
        edge('region', 'age'),
        edge('skip', 'age'),
        edge('age', 'income'),
        edge('income', 'evidence'),
        edge('evidence', 'decision'),
      ]
    : [
        edge('countries', 'region', 'hot'),
        edge('region', 'age', 'hot'),
        edge('age', 'income'),
        edge('income', 'evidence'),
        edge('evidence', 'decision'),
      ];
  return { nodes, edges };
}

function node(id, kind, title, value, x, y, status = '') {
  const saved = state.nodePositions.get(`${state.policyDoc.version}:${id}`);
  return { id, kind, title, value, x: saved?.x ?? x, y: saved?.y ?? y, status };
}

function edge(from, to, status = '') {
  return { from, to, status };
}

function renderGraph() {
  const svg = byId('graph');
  const { nodes, edges } = graphProjection();
  const map = new Map(nodes.map((item) => [item.id, item]));
  const fragment = document.createDocumentFragment();

  edges.forEach((item) => {
    const from = map.get(item.from);
    const to = map.get(item.to);
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    const x1 = from.x + 212;
    const y1 = from.y + 43;
    const x2 = to.x;
    const y2 = to.y + 43;
    const midpoint = (x1 + x2) / 2;
    path.setAttribute('d', `M${x1} ${y1} C${midpoint} ${y1}, ${midpoint} ${y2}, ${x2} ${y2}`);
    path.setAttribute('class', `edge ${item.status}`.trim());
    path.dataset.from = item.from;
    path.dataset.to = item.to;
    fragment.append(path);
  });

  nodes.forEach((item) => fragment.append(createSvgNode(item)));
  svg.replaceChildren(fragment);
  byId('conditionCount').textContent = `${countExpressions(state.policyDoc.logic)} expressions`;
}

function createSvgNode(item) {
  const group = document.createElementNS('http://www.w3.org/2000/svg', 'g');
  const selected = state.selectedNode === item.id;
  group.setAttribute('class', `node ${item.status} ${selected ? 'selected' : ''}`.trim());
  group.setAttribute('transform', `translate(${item.x}, ${item.y})`);
  group.setAttribute('tabindex', '0');
  group.setAttribute('role', 'button');
  group.setAttribute('aria-label', `${item.title}: ${item.value}. Drag to move; press Enter to configure.`);
  group.dataset.nodeId = item.id;

  const rect = svgElement('rect', { width: 212, height: 86, rx: 14 });
  const leftPort = svgElement('circle', { class: 'port', cx: 0, cy: 43, r: 5 });
  const rightPort = svgElement('circle', { class: 'port', cx: 212, cy: 43, r: 5 });
  const kind = svgText(item.kind, 16, 22, 'kind');
  const title = svgText(item.title, 16, 47, 'title');
  const value = svgText(item.value, 16, 68, 'value');
  group.append(rect, leftPort, rightPort, kind, title, value);

  group.addEventListener('click', () => selectGraphNode(item.id));
  group.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      selectGraphNode(item.id);
    }
    const delta = event.shiftKey ? 10 : 2;
    const movements = { ArrowLeft: [-delta, 0], ArrowRight: [delta, 0], ArrowUp: [0, -delta], ArrowDown: [0, delta] };
    if (movements[event.key]) {
      event.preventDefault();
      moveNode(item.id, movements[event.key][0], movements[event.key][1]);
    }
  });
  makeDraggable(group, item);
  return group;
}

function svgElement(name, attributes) {
  const element = document.createElementNS('http://www.w3.org/2000/svg', name);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
  return element;
}

function svgText(text, x, y, className) {
  const element = svgElement('text', { x, y, class: className });
  element.textContent = text;
  return element;
}

function makeDraggable(group, item) {
  let start;
  group.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    group.setPointerCapture(event.pointerId);
    start = { pointerX: event.clientX, pointerY: event.clientY, x: item.x, y: item.y };
  });
  group.addEventListener('pointermove', (event) => {
    if (!start || !group.hasPointerCapture(event.pointerId)) return;
    const svg = byId('graph');
    const scaleX = svg.viewBox.baseVal.width / svg.getBoundingClientRect().width;
    const scaleY = svg.viewBox.baseVal.height / svg.getBoundingClientRect().height;
    const x = clamp(start.x + (event.clientX - start.pointerX) * scaleX, 0, 758);
    const y = clamp(start.y + (event.clientY - start.pointerY) * scaleY, 0, 482);
    state.nodePositions.set(`${state.policyDoc.version}:${item.id}`, { x, y });
    renderGraph();
  });
  const finish = () => {
    start = null;
  };
  group.addEventListener('pointerup', finish);
  group.addEventListener('pointercancel', finish);
}

function moveNode(id, deltaX, deltaY) {
  const current = graphProjection().nodes.find((item) => item.id === id);
  if (!current) return;
  state.nodePositions.set(`${state.policyDoc.version}:${id}`, {
    x: clamp(current.x + deltaX, 0, 758),
    y: clamp(current.y + deltaY, 0, 482),
  });
  renderGraph();
  requestAnimationFrame(() => byId('graph').querySelector(`[data-node-id="${id}"]`)?.focus());
}

function selectGraphNode(id) {
  state.selectedNode = id;
  renderGraph();
  if (id === 'region') {
    byId('scopeSelect').value = isCorrectedScope(state.policyDoc) ? 'nigeria' : 'global';
    activateInspectorPanel('configurePanel');
  } else {
    activateInspectorPanel('findingsPanel');
    toast(`${graphProjection().nodes.find((item) => item.id === id)?.title || 'Node'} selected.`);
  }
}

function activateInspectorPanel(panelId) {
  const tab = all('.tab').find((item) => item.dataset.panel === panelId);
  tab?.click();
}

async function applyScopeFromInspector() {
  if (byId('scopeSelect').value === 'nigeria') await applyCorrectScope();
  else selectPolicy('broken');
}

async function applyCorrectScope() {
  try {
    setButtonBusy(byId('fix'), true, 'Applying…');
    selectPolicy('fixed');
    const published = state.bootstrap.published.some(
      (policy) => policy.version === '2-fixed' && policy.status === 'published',
    );
    if (!published) {
      const result = await saveCurrentDraft();
      state.revision = result.revision;
      state.bootstrap.policies.fixed.hash = result.hash;
      state.bootstrap.policies.fixed.revision = result.revision;
    }
    updatePolicyHeader();
    await compileCurrentPolicy();
    showView('compare');
    toast('Pilot-region rule scoped to Nigerian applicants.');
  } catch (error) {
    showError(error);
  } finally {
    setButtonBusy(byId('fix'), false);
  }
}

async function saveCurrentDraft() {
  return request(`/api/policies/${encodeURIComponent(state.policyDoc.version)}`, {
    method: 'PUT',
    body: { policy: state.policyDoc, expectedRevision: state.revision },
  });
}

async function compileCurrentPolicy() {
  try {
    setButtonBusy(byId('compile'), true, 'Compiling…');
    const result = await request('/api/compile', { method: 'POST', body: { policy: state.policyDoc } });
    renderFindings(result);
    toast(result.findings.length ? `${result.findings.length} policy risks found.` : 'Policy compiled with no findings.');
    return result;
  } catch (error) {
    showError(error);
    return null;
  } finally {
    setButtonBusy(byId('compile'), false);
  }
}

function renderFindings(result) {
  const container = byId('findings');
  container.replaceChildren();
  if (!result.findings.length) {
    container.className = 'empty';
    const icon = create('div', { text: '✓', className: 'success-icon' });
    const title = create('h2', { text: 'Publishable policy' });
    const copy = create('p', { text: 'No structural, typing, explanation, or coverage findings remain.' });
    container.append(icon, title, copy);
    return;
  }
  container.className = 'findings-list';
  result.findings.forEach((finding) => {
    const article = create('article', { className: `finding ${finding.severity}` });
    article.append(
      create('code', { text: finding.code }),
      create('h2', { text: finding.message }),
      create('p', { text: finding.remediation || 'Review the highlighted policy path.' }),
    );
    if (finding.path) article.append(create('small', { text: `Path: ${finding.path}` }));
    if (finding.code === 'ATTRIBUTE_COVERAGE_MISMATCH' || finding.code === 'UNSCOPED_GEOGRAPHIC_CONSTRAINT') {
      const button = create('button', { text: 'Scope to Nigeria', className: 'secondary full' });
      button.type = 'button';
      button.addEventListener('click', applyCorrectScope);
      article.append(button);
    }
    container.append(article);
  });
}

function populateDatasets() {
  const select = byId('datasetSelect');
  select.replaceChildren();
  state.bootstrap.datasets.forEach((dataset) => {
    const option = create('option', { text: `${dataset.name} · ${dataset.row_count} rows` });
    option.value = dataset.id;
    select.append(option);
  });
}

async function uploadDataset(event) {
  const file = event.target.files?.[0];
  if (!file) return;
  try {
    byId('datasetMessage').textContent = `Validating ${file.name}…`;
    const csv = await file.text();
    const dataset = await request('/api/datasets', {
      method: 'POST',
      raw: csv,
      headers: { 'content-type': 'text/csv', 'x-file-name': file.name },
    });
    const existing = state.bootstrap.datasets.find((item) => item.id === dataset.id);
    if (!existing) state.bootstrap.datasets.unshift(dataset);
    populateDatasets();
    byId('datasetSelect').value = dataset.id;
    byId('datasetMessage').textContent = `${dataset.name}: ${dataset.row_count} validated rows · ${dataset.checksum.slice(0, 10)}…`;
    toast(dataset.duplicate ? 'Existing immutable dataset snapshot selected.' : 'Dataset snapshot uploaded and locked.');
  } catch (error) {
    byId('datasetMessage').textContent = error.message;
    showError(error);
  } finally {
    event.target.value = '';
  }
}

async function startSimulation() {
  try {
    showView('simulation');
    closeRealtime();
    resetRunUi();
    const datasetId = byId('datasetSelect').value;
    const idempotencyKey = `demo-${state.policyDoc.version}-${datasetId}-${crypto.randomUUID()}`;
    setButtonBusy(byId('startRun'), true, 'Queueing…');
    const run = await request('/api/simulations', {
      method: 'POST',
      body: {
        version: state.policyDoc.version,
        datasetId,
        idempotencyKey,
        injectFailure: true,
      },
    });
    state.activeRunId = run.id;
    state.activeRunToken = run.realtimeToken;
    byId('runId').textContent = run.id;
    createShardCards(run.shard_count || 4);
    connectRealtime(run.id, run.realtimeToken);
  } catch (error) {
    byId('runStatus').textContent = 'Failed to start';
    showError(error);
  } finally {
    setButtonBusy(byId('startRun'), false);
  }
}

function resetRunUi() {
  byId('runStatus').textContent = 'Queueing';
  byId('runId').textContent = 'Creating run…';
  byId('events').textContent = 'Waiting for the durable worker queue.';
  byId('eligible').textContent = '—';
  byId('rate').textContent = 'Processing has not started';
  byId('retries').textContent = '0';
  byId('duplicates').textContent = '0';
  byId('realtime').textContent = 'Connecting';
  updateProgress(0, 300, 0);
}

function createShardCards(count) {
  const container = byId('shards');
  container.replaceChildren();
  for (let index = 0; index < count; index += 1) {
    const card = create('div', { className: 'shard' });
    card.id = `shard-${index}`;
    card.append(create('b', { text: `Shard ${index + 1}` }), create('span', { text: 'queued' }));
    container.append(card);
  }
}

function connectRealtime(runId, token) {
  const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const origin = websocketBase || `${protocol}//${location.host}`;
  const url = `${origin.replace(/\/$/, '')}/ws?runId=${encodeURIComponent(runId)}&token=${encodeURIComponent(token)}`;
  state.socket = new WebSocket(url);
  state.socket.addEventListener('open', () => {
    state.reconnectAttempts = 0;
    byId('realtime').textContent = 'Connected';
    stopPolling();
  });
  state.socket.addEventListener('message', (message) => {
    try {
      handleRunEvent(JSON.parse(message.data));
    } catch (error) {
      appendRunEvent('realtime.invalid-message', error.message);
    }
  });
  state.socket.addEventListener('error', () => {
    byId('realtime').textContent = 'Fallback polling';
  });
  state.socket.addEventListener('close', () => {
    if (!state.activeRunId || byId('runStatus').textContent === 'Completed') return;
    byId('realtime').textContent = 'Reconnecting';
    startPolling();
    if (state.reconnectAttempts < 2) {
      state.reconnectAttempts += 1;
      setTimeout(() => connectRealtime(runId, token), 600 * state.reconnectAttempts);
    }
  });
}

function handleRunEvent(event) {
  if (event.type === 'run.snapshot') {
    renderRunSnapshot(event.run);
    return;
  }
  appendRunEvent(event.type, event.reason || event.error || '');
  if (event.type === 'run.started') byId('runStatus').textContent = 'Running';
  if (event.type === 'shard.started') updateShard(event.shard, 'active', 'running');
  if (event.type === 'shard.retrying') {
    updateShard(event.shard, 'retry', 'retrying safely');
    byId('retries').textContent = String(event.retryCount || Number(byId('retries').textContent) + 1);
  }
  if (event.type === 'shard.progress') updateProgress(event.processed, event.total, event.eligible);
  if (event.type === 'shard.completed') updateShard(event.shard, 'complete', 'complete');
  if (event.type === 'run.aggregating') byId('runStatus').textContent = 'Aggregating';
  if (event.type === 'run.failed') {
    byId('runStatus').textContent = 'Failed';
    showError(new Error(event.message || 'Simulation failed.'));
  }
  if (event.type === 'run.completed') {
    renderRunSnapshot(event.summary);
    byId('runStatus').textContent = 'Completed';
    byId('realtime').textContent = 'Complete';
    stopPolling();
    toast(`Simulation complete: ${event.summary.eligible_count} eligible.`);
  }
}

function renderRunSnapshot(run) {
  const total = Number(run.total_rows || 300);
  updateProgress(Number(run.processed_rows || 0), total, Number(run.eligible_count || 0));
  byId('runStatus').textContent = titleCase(run.status || 'queued');
  byId('retries').textContent = String(run.retry_count || 0);
  byId('duplicates').textContent = String(run.duplicate_results || 0);
  (run.jobs || []).forEach((job) => updateShard(job.shard_index, shardClass(job.status), job.status));
}

function startPolling() {
  stopPolling();
  state.pollingTimer = setInterval(async () => {
    try {
      const run = await request(`/api/simulations/${encodeURIComponent(state.activeRunId)}`);
      renderRunSnapshot(run);
      if (['completed', 'failed', 'cancelled'].includes(run.status)) stopPolling();
    } catch (error) {
      appendRunEvent('poll.failed', error.message);
    }
  }, 800);
}

function stopPolling() {
  if (state.pollingTimer) clearInterval(state.pollingTimer);
  state.pollingTimer = null;
}

function closeRealtime() {
  stopPolling();
  state.socket?.close();
  state.socket = null;
}

function appendRunEvent(type, detail = '') {
  const line = create('div');
  line.append(
    create('time', { text: new Date().toLocaleTimeString() }),
    create('span', { text: type.replaceAll('.', ' · ') }),
  );
  if (detail) line.append(create('small', { text: detail }));
  byId('events').prepend(line);
}

function updateProgress(processed, total, eligible) {
  const safeTotal = Math.max(1, Number(total || 1));
  const percentage = clamp(Math.round((Number(processed || 0) / safeTotal) * 100), 0, 100);
  byId('pct').textContent = `${percentage}%`;
  byId('rows').textContent = `${processed} / ${total}`;
  byId('progressRing').style.strokeDashoffset = String(314 - (314 * percentage) / 100);
  byId('eligible').textContent = String(eligible);
  byId('rate').textContent = processed
    ? `${((Number(eligible) / Number(processed)) * 100).toFixed(1)}% of processed applicants`
    : 'Processing has not started';
}

function updateShard(index, statusClass, text) {
  const card = byId(`shard-${index}`);
  if (!card) return;
  card.className = `shard ${statusClass}`.trim();
  card.querySelector('span').textContent = text;
}

function shardClass(status) {
  if (status === 'completed') return 'complete';
  if (status === 'retrying') return 'retry';
  if (status === 'running') return 'active';
  if (status === 'failed') return 'failed';
  return '';
}

function renderCountryComparison() {
  const brokenCountries = state.bootstrap.benchmark.broken.countries;
  const fixedMap = new Map(state.bootstrap.benchmark.fixed.countries.map((row) => [row.country, row]));
  const container = byId('countries');
  container.replaceChildren();
  brokenCountries.forEach((left) => {
    const right = fixedMap.get(left.country);
    const leftRate = left.population ? (left.eligible / left.population) * 100 : 0;
    const rightRate = right.population ? (right.eligible / right.population) * 100 : 0;
    const row = create('div', { className: 'country-row' });
    row.append(create('span', { text: left.country }));
    const bar = create('div', { className: 'bar', attributes: { 'aria-label': `${left.country}: ${left.eligible} before, ${right.eligible} after` } });
    const before = create('i', { className: 'before' });
    before.style.width = `${leftRate}%`;
    const after = create('i', { className: 'after' });
    after.style.width = `${rightRate}%`;
    bar.append(before, after);
    row.append(bar, create('b', { text: `${left.eligible} → ${right.eligible}` }));
    container.append(row);
  });
}

function renderChangedApplicants() {
  const changed = state.compare.changed.slice(0, 14);
  const container = byId('changed');
  container.replaceChildren();
  changed.forEach((item, index) => {
    const button = create('button', { text: item.applicantId, className: index === 0 ? 'active' : '' });
    button.type = 'button';
    button.addEventListener('click', () => loadTrace(item.applicantId, button));
    container.append(button);
  });
  if (changed[0]) loadTrace(changed[0].applicantId, container.firstElementChild);
}

async function loadTrace(applicantId, button) {
  try {
    all('#changed button').forEach((item) => item.classList.remove('active'));
    button?.classList.add('active');
    byId('traceId').textContent = applicantId;
    const [left, right] = await Promise.all([
      request(`/api/traces/seed-broken/${encodeURIComponent(applicantId)}`),
      request(`/api/traces/seed-fixed/${encodeURIComponent(applicantId)}`),
    ]);
    const grid = create('div', { className: 'trace-columns' });
    grid.append(renderTraceColumn('v1 · Broken', left), renderTraceColumn('v2 · Corrected', right));
    byId('trace').replaceChildren(grid);
  } catch (error) {
    showError(error);
  }
}

function renderTraceColumn(label, trace) {
  const column = create('section', { className: 'trace-column' });
  column.append(create('h3', { text: `${label} · ${trace.decision}` }));
  trace.trace
    .filter((step) => ['condition', 'branch-condition'].includes(step.type))
    .slice(0, 14)
    .forEach((step) => {
      const failed = step.pass === false;
      const text = step.type === 'branch-condition'
        ? `${step.field}: ${step.matched ? 'Nigeria' : 'not Nigeria'} → branch selected`
        : `${step.field}: ${failed ? 'fail' : 'pass'}${step.reason ? ` · ${step.reason}` : ''}`;
      column.append(create('div', { className: `trace-step ${failed ? 'fail' : ''}`.trim(), text }));
    });
  const meta = create('small', { text: `Trace ${trace.traceHash.slice(0, 12)}… · ${trace.referenceSnapshot}` });
  column.append(meta);
  return column;
}

async function publishCorrectedPolicy() {
  if (state.policyDoc.version !== '2-fixed' || !isCorrectedScope(state.policyDoc)) {
    showView('builder');
    toast('Correct the region scope before publishing.');
    await compileCurrentPolicy();
    return;
  }
  try {
    setButtonBusy(byId('publish'), true, 'Publishing…');
    let record = state.bootstrap.published.find((policy) => policy.version === '2-fixed');
    if (!record || record.status !== 'published') {
      const saved = await saveCurrentDraft().catch((error) => {
        if (error.code === 'POLICY_REVISION_CONFLICT') throw error;
        throw error;
      });
      state.revision = saved.revision;
      state.bootstrap.policies.fixed.hash = saved.hash;
      const published = await request('/api/publish', {
        method: 'POST',
        body: { version: '2-fixed', hash: saved.hash },
      });
      record = { version: '2-fixed', status: published.status, hash: published.hash };
      state.bootstrap.published = state.bootstrap.published.filter((item) => item.version !== '2-fixed');
      state.bootstrap.published.push(record);
    }
    updatePolicyHeader();
    toast(`Published immutable ${record.hash.slice(0, 10)}…`);
  } catch (error) {
    if (error.code === 'POLICY_REVISION_CONFLICT') {
      toast('The draft changed. Reload the workspace before publishing.');
    } else {
      showError(error);
    }
  } finally {
    setButtonBusy(byId('publish'), false);
  }
}

async function evaluateSample() {
  try {
    setButtonBusy(byId('evaluate'), true, 'Evaluating…');
    const result = await request('/api/demo/evaluate', { method: 'POST', body: { applicant: sampleApplicant } });
    byId('responseStatus').textContent = `200 · ${result.decision}`;
    byId('response').textContent = JSON.stringify(
      {
        decision: result.decision,
        reasons: result.reasons,
        policyVersion: result.policyVersion,
        policyHash: result.policyHash,
        traceHash: result.traceHash,
      },
      null,
      2,
    );
  } catch (error) {
    if (error.code === 'POLICY_NOT_PUBLISHED') toast('Publish the corrected policy first.');
    showApiError(error);
  } finally {
    setButtonBusy(byId('evaluate'), false);
  }
}

async function replayWebhook() {
  try {
    setButtonBusy(byId('webhook'), true, 'Replaying…');
    const result = await request('/api/demo/webhook-replay', {
      method: 'POST',
      body: { applicant: sampleApplicant },
    });
    byId('responseStatus').textContent = '200 · duplicate suppressed';
    byId('response').textContent = JSON.stringify(result, null, 2);
  } catch (error) {
    if (error.code === 'POLICY_NOT_PUBLISHED') toast('Publish the corrected policy first.');
    showApiError(error);
  } finally {
    setButtonBusy(byId('webhook'), false);
  }
}

async function testImmutability() {
  try {
    await request('/api/published/2-fixed/edit', { method: 'POST', body: {} });
    byId('reliabilityText').textContent = 'Unexpected: mutation was accepted.';
  } catch (error) {
    byId('reliabilityText').textContent = `${error.code}: ${error.message}`;
    toast('Published-version immutability enforced by the backend.');
  }
}

async function resetDemo() {
  if (!window.confirm('Reset the seeded policies, runs, datasets, and audit log?')) return;
  try {
    setButtonBusy(byId('reset'), true, 'Resetting…');
    await request('/api/reset', { method: 'POST', body: {} });
    closeRealtime();
    location.reload();
  } catch (error) {
    showError(error);
    setButtonBusy(byId('reset'), false);
  }
}

function renderExecutionEvidence() {
  const architecture = state.bootstrap.architecture;
  const compliance = byId('compliance');
  compliance.replaceChildren();
  const cards = [
    {
      title: 'Runnable local reference',
      status: architecture.compliance.localReferenceImplemented ? 'implemented' : 'missing',
      detail: 'Compiler, persistence, jobs, WebSocket, API, webhook, audit and UI run locally.',
    },
    {
      title: 'Sub0 backend',
      status: architecture.compliance.sub0BackendDeployed ? 'verified' : 'integration required',
      detail: 'Account-specific Sub0 model/policy/API deployment is not included or claimed.',
    },
    {
      title: 'LingoQL deployment',
      status: architecture.compliance.lingoqlDeploymentVerified ? 'verified' : 'integration required',
      detail: 'The target topology is documented; account deployment must be completed and evidenced.',
    },
  ];
  cards.forEach((item) => {
    const card = create('article', { className: `compliance-card ${item.status.includes('required') ? 'pending' : 'complete'}` });
    card.append(create('span', { text: item.status }), create('h2', { text: item.title }), create('p', { text: item.detail }));
    compliance.append(card);
  });

  const services = byId('services');
  services.replaceChildren();
  architecture.services.forEach((service) => {
    const card = create('article', { className: 'service-card' });
    card.append(
      create('small', { text: service.status }),
      create('h2', { text: service.name }),
      create('p', { text: service.role }),
    );
    services.append(card);
  });
}

function renderAudit(events) {
  const container = byId('audit');
  container.replaceChildren();
  events.slice(0, 12).forEach((event) => {
    const row = create('div', { className: 'audit-row' });
    row.append(
      create('code', { text: event.type }),
      create('span', { text: `${event.resource} · ${event.resource_id}` }),
      create('time', { text: new Date(event.created_at).toLocaleTimeString() }),
    );
    container.append(row);
  });
  if (!events.length) container.append(create('p', { text: 'No audit events yet.', className: 'muted' }));
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.auth !== false && state.sessionToken) headers.set('authorization', `Bearer ${state.sessionToken}`);
  let body;
  if (Object.hasOwn(options, 'raw')) {
    body = options.raw;
  } else if (Object.hasOwn(options, 'body')) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.body);
  }
  const response = await fetch(`${apiBase}${path}`, {
    method: options.method || 'GET',
    headers,
    body,
  });
  const contentType = response.headers.get('content-type') || '';
  const payload = contentType.includes('application/json') ? await response.json() : await response.text();
  if (!response.ok) {
    const error = new Error(payload?.error?.message || payload?.message || `Request failed with ${response.status}.`);
    error.code = payload?.error?.code || `HTTP_${response.status}`;
    error.details = payload?.error?.details;
    error.correlationId = payload?.correlationId;
    throw error;
  }
  return payload;
}

function create(tag, { text = '', className = '', attributes = {} } = {}) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text !== '') element.textContent = String(text);
  Object.entries(attributes).forEach(([key, value]) => element.setAttribute(key, String(value)));
  return element;
}

function setButtonBusy(button, busy, busyLabel = 'Working…') {
  if (!button) return;
  if (busy) {
    button.dataset.originalLabel = button.textContent;
    button.textContent = busyLabel;
    button.disabled = true;
  } else {
    button.textContent = button.dataset.originalLabel || button.textContent;
    button.disabled = false;
  }
}

function setBusy(busy, message = '') {
  document.body.classList.toggle('loading', busy);
  if (message) byId('toast').textContent = message;
}

function showApiError(error) {
  byId('responseStatus').textContent = error.code || 'Request failed';
  byId('response').textContent = JSON.stringify(
    { error: error.message, code: error.code, correlationId: error.correlationId },
    null,
    2,
  );
  showError(error);
}

function showError(error) {
  toast(`${error.code ? `${error.code}: ` : ''}${error.message}`);
}

function showFatal(error) {
  const main = byId('main-content');
  const section = create('section', { className: 'fatal-error' });
  section.append(
    create('p', { text: 'WORKSPACE ERROR', className: 'eyebrow' }),
    create('h1', { text: 'RuleTwin could not load.' }),
    create('p', { text: error.message }),
  );
  const retry = create('button', { text: 'Reload application', className: 'primary' });
  retry.addEventListener('click', () => location.reload());
  section.append(retry);
  main.replaceChildren(section);
}

function toast(message) {
  const toastElement = byId('toast');
  toastElement.textContent = message;
  toastElement.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => toastElement.classList.remove('show'), 3600);
}

function isCorrectedScope(policy) {
  return Boolean(policy.logic?.all?.some((expression) => expression?.if?.field === 'country' && expression?.then?.field === 'region'));
}

function countExpressions(expression) {
  if (!expression || typeof expression !== 'object') return 0;
  if (Array.isArray(expression.all)) return 1 + expression.all.reduce((sum, child) => sum + countExpressions(child), 0);
  if (Array.isArray(expression.any)) return 1 + expression.any.reduce((sum, child) => sum + countExpressions(child), 0);
  if ('if' in expression) return 1 + countExpressions(expression.if) + countExpressions(expression.then) + countExpressions(expression.else);
  return 1;
}

function titleCase(value) {
  return String(value).replaceAll('_', ' ').replace(/\b\w/g, (character) => character.toUpperCase());
}

function clamp(value, minimum, maximum) {
  return Math.min(maximum, Math.max(minimum, value));
}
