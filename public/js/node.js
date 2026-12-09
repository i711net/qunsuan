// 群算台 · 节点页（手机 / 电脑通用）
import { $, esc, store, toast, guessDevice, fmtMs, short, Conn, CLOSE_REASON, download } from './common.js';
import { Engine, mountEngineConfig } from './engine.js';
import { mdToHtml, reportHtmlDoc } from './report.js';

const dev = guessDevice();
const qp = new URLSearchParams(location.search);
const EMBED = qp.get('embed') === '1';
if (EMBED) document.body.classList.add('embed');
// 嵌在主控页里的“本机算力”：配置单独保存，AI 引擎直接用主控 AI 的设置
const CFG_KEY = EMBED ? 'qs.nodeEmbed' : 'qs.node';

// 每个标签页一个节点 ID（刷新不变；同一台电脑开两个标签页就是两个节点）
// 本设备的长期 ID：用来找回自己提过的问题（换标签页也能找回）
let owner = store.get('qs.owner');
if (!owner) { owner = 'o' + Math.random().toString(36).slice(2, 12); store.set('qs.owner', owner); }

let nid = sessionStorage.getItem('qs.nid');
if (!nid) { nid = 'n' + Math.random().toString(36).slice(2, 10); sessionStorage.setItem('qs.nid', nid); }

const cfg = store.get(CFG_KEY, {});
$('#room').value = (qp.get('room') || cfg.room || '').toUpperCase();
$('#name').value = EMBED ? (cfg.hostName || '主控电脑') : (cfg.name || dev.label + '-' + Math.floor(Math.random() * 90 + 10));
const cores = navigator.hardwareConcurrency || 2;
$('#js-conc').value = cfg.jsConc || Math.max(1, Math.min(dev.dev === 'pc' ? 8 : 4, cores - 1));
$('#ai-conc').value = cfg.aiConc || (EMBED ? 3 : 1);
$('#allow-js').checked = cfg.allowJs !== false;
$('#wake').checked = !!cfg.wake;

function saveCfg() {
  const old = store.get(CFG_KEY, {});
  store.set(CFG_KEY, {
    ...old,
    room: $('#room').value.trim().toUpperCase(),
    [EMBED ? 'hostName' : 'name']: $('#name').value.trim(),
    jsConc: +$('#js-conc').value, aiConc: +$('#ai-conc').value,
    allowJs: $('#allow-js').checked, wake: $('#wake').checked,
  });
}

// ───────── 状态 ─────────
let conn = null;
let engine = null;
let paused = false;
const running = new Map(); // id -> {task, ctl}
const queue = [];
const outbox = [];
const stats = { done: 0, fail: 0 };
let pending = { js: 0, ai: 0, jobs: [] };
let joined = false;

const jsConc = () => Math.max(1, Math.min(32, Math.floor(+$('#js-conc').value || 1)));
const aiConc = () => engine && engine.ready ? Math.max(1, Math.min(engine.maxConcurrency, Math.floor(+$('#ai-conc').value || 1))) : 0;
const conc = (kind) => (kind === 'js' ? ($('#allow-js').checked ? jsConc() : 0) : aiConc());
const countKind = (kind) => [...running.values()].filter((r) => r.task.kind === kind).length + queue.filter((t) => t.kind === kind).length;

function log(msg, cls = '') {
  const el = $('#log');
  const line = document.createElement('div');
  line.className = cls;
  line.innerHTML = `<span class="muted">${new Date().toLocaleTimeString()}</span> ${esc(msg)}`;
  el.prepend(line);
  while (el.childNodes.length > 200) el.lastChild.remove();
}

function setBanner(cls, html) {
  const b = $('#banner');
  b.className = 'banner ' + cls;
  b.innerHTML = html;
}

function refreshBanner() {
  const aiReady = !!(engine && engine.ready);
  const jsOn = $('#allow-js').checked;
  const can = `可接：程序检验 ${jsOn ? '✅' : '❌'} · 文献检索 ${jsOn ? '✅' : '❌'} · `
    + (aiReady ? (engine.isStrong ? 'AI 分析（强模型）✅' : '简单 AI 任务（资料整理等）✅ · 深度分析 ❌') : 'AI 任务 ❌（未加载 AI 引擎）');
  if (!joined || !conn) return setBanner('idle', '输入房间码，点“加入”');
  if (!conn.open) return setBanner('warn', '⏳ 正在连接服务器…');
  if (paused) return setBanner('warn', `⏸ 已暂停接任务<br><small>${can}</small>`);
  if (running.size) {
    const r = [...running.values()][0].task;
    return setBanner('busy', `⚙ 正在处理 ${running.size} 个任务${queue.length ? '，排队 ' + queue.length : ''}<br><small>#${r.no} ${esc(r.title || '')}${r.assigned ? '（主控指派给本机）' : ''}</small>`);
  }
  if (pending.ai > 0 && aiReady && !engine.isStrong && pending.aiStrong >= pending.ai) {
    return setBanner('ready', `✅ 已就绪。房间里的 ${pending.ai} 项 AI 分析要求强模型，本机是小模型不接；程序检验、文献检索、资料整理照常可接，主控也可以直接指派任务给本机<br><small>${can}</small><br><small>想接深度分析：在“本机能力”里改用在线 API（DeepSeek / ChatAnywhere），手机也会变成强模型</small>`);
  }
  if (pending.ai > 0 && !aiReady) {
    return setBanner('warn', `⚠ 房间里有 ${pending.ai} 项 <b>AI 任务</b>在等，本机还没加载 AI 引擎<br><small>在下面“本机能力”里选好 AI 引擎，点“加载 AI 引擎”</small>`);
  }
  if (pending.js > 0 && !jsOn) return setBanner('warn', `⚠ 房间里有 ${pending.js} 项程序检验在等，本机没有勾选“允许运行检验程序”`);
  const jobs = pending.jobs.length ? '<br><small>房间里的任务：' + pending.jobs.map((j) => `#${j.no} ${esc(j.title)}`).join('、') + '</small>' : '';
  setBanner('ready', `✅ 已就绪，等待主控分配任务<br><small>${can}</small>${jobs}`);
}

function renderCurrent() {
  const list = [...running.values()].map((r) => r.task);
  const now = performance.now();
  $('#current').innerHTML = list.length ? list.map((t) => `
    <div class="cur-item">
      <span class="pill ${t.kind === 'ai' ? 'ai' : ''}">${t.kind === 'ai' ? 'AI' : '程序'}</span>
      <b>#${t.no} ${esc(t.title || '')}</b>
      <span class="muted small">第 ${t.i + 1}/${t.total || '?'} 份 · ${fmtMs(Math.round(now - (t._t0 || now)))}</span>
    </div>`).join('') + (queue.length ? `<p class="muted small">排队：${queue.length} 个</p>` : '')
    : '<p class="muted small">暂无</p>';
}
setInterval(() => { if (running.size) renderCurrent(); }, 1000);

function updateUI() {
  refreshBanner();
  renderCurrent();
  $('#st-running').textContent = running.size;
  $('#st-queue').textContent = queue.length;
  $('#st-done').textContent = stats.done;
  $('#st-fail').textContent = stats.fail;
  $('#btn-pause').textContent = paused ? '▶ 继续接任务' : '⏸ 暂停接任务';
  $('#btn-pause').classList.toggle('primary', paused);
}

function setConn(state, code) {
  const map = { open: ['on', '已连接'], connecting: ['wait', '连接中…'], retry: ['wait', '重连中…'], closed: ['off', '已断开'], fatal: ['off', '已断开'] };
  const [cls, text] = map[state] || ['off', state];
  $('#conn-dot').className = 'dot ' + cls;
  $('#conn-text').textContent = text;
  if (state === 'fatal') {
    const why = CLOSE_REASON[code] || '连接被关闭';
    log(why, 'bad');
    toast(why, 5000);
    leave();
  }
}

// ───────── 连接 ─────────
function sendHello() {
  if (!conn) return;
  const free = (k) => (paused ? 0 : Math.max(0, conc(k) - countKind(k)));
  conn.send({
    type: 'hello',
    name: $('#name').value.trim() || dev.label,
    dev: dev.dev,
    engine: engine && engine.ready ? engine.label() : '',
    paused,
    caps: { js: $('#allow-js').checked, ai: !!(engine && engine.ready), big: !!(engine && engine.ready && engine.type === 'api'), strong: !!(engine && engine.ready && engine.isStrong) },
    credit: { js: free('js'), ai: free('ai') },
    running: [...running.keys(), ...queue.map((t) => t.id)],
    owner,
  });
}

function join() {
  const room = $('#room').value.trim().toUpperCase();
  if (!/^[A-Z0-9]{4,10}$/.test(room)) return toast('请输入正确的房间码');
  saveCfg();
  if (conn) conn.close();
  conn = new Conn(() => ({ room, role: 'node', nid }), {
    onMsg,
    onStatus: (st, code) => { setConn(st, code); updateUI(); },
    onOpen: () => {
      log('已加入房间 ' + room, 'ok');
      toast('已加入房间 ' + room + '，等待主控分配任务');
      sendHello();
      while (outbox.length) conn.send(outbox.shift());
    },
  });
  joined = true;
  $('#btn-join').classList.add('hidden');
  $('#btn-leave').classList.remove('hidden');
  $('#room').disabled = true;
  applyWake();
  updateUI();
}

function leave() {
  if (conn) { conn.close(); conn = null; }
  for (const r of running.values()) { r.ctl.aborted = true; r.ctl.abort && r.ctl.abort(); }
  queue.length = 0;
  joined = false;
  $('#btn-join').classList.remove('hidden');
  $('#btn-leave').classList.add('hidden');
  $('#room').disabled = false;
  setConn('closed');
  updateUI();
}

$('#btn-join').onclick = join;
$('#btn-leave').onclick = () => { leave(); log('已断开'); };

function onMsg(m) {
  if (m.type === 'task') onTask(m.task);
  else if (m.type === 'cancel') onCancel(m.ids || []);
  else if (m.type === 'error') log('服务端：' + m.message, 'bad');
  else if (m.type === 'asks') { myAsks.clear(); for (const a of m.list) myAsks.set(a.id, a); renderAsks(); }
  else if (m.type === 'ask') {
    const old = myAsks.get(m.ask.id);
    myAsks.set(m.ask.id, m.ask);
    if (m.ask.done && !(old && old.done)) {
      toast(m.ask.ok ? '主控已完成你的提问，报告已发回' : '提问处理失败：' + m.ask.error, 6000);
      log(m.ask.ok ? '收到主控的报告：' + short(m.ask.question, 30) : '提问失败：' + m.ask.error, m.ask.ok ? 'ok' : 'bad');
      if (m.ask.ok) showReport(m.ask);
    }
    renderAsks();
  }
  else if (m.type === 'qcFail') {
    log(`质检不合格，已改派给其他设备：${(m.reasons || []).join('；')}`, 'warn');
  }
  else if (m.type === 'room') {
    const hadAiWaiting = pending.ai > 0;
    pending = m.pending;
    if (!hadAiWaiting && pending.ai > 0 && !(engine && engine.ready)) {
      log(`房间里有 AI 任务，本机还没加载 AI 引擎`, 'warn');
      if (!EMBED) toast('房间里有 AI 任务：请在“本机能力”里加载 AI 引擎', 5000);
    }
    updateUI();
  }
}

// ───────── 任务执行 ─────────
function onTask(task) {
  if (running.has(task.id) || queue.some((t) => t.id === task.id)) return;
  if (conc(task.kind) === 0) {
    sendResult(task, { ok: false, error: '本设备没有启用这项能力' }, 0);
    return;
  }
  if (paused || running.size && [...running.values()].filter((r) => r.task.kind === task.kind).length >= conc(task.kind)) {
    queue.push(task);
    updateUI();
    return;
  }
  start(task);
}

function onCancel(ids) {
  for (const id of ids) {
    const qi = queue.findIndex((t) => t.id === id);
    if (qi >= 0) {
      const [t] = queue.splice(qi, 1);
      if (!paused && conn) conn.send({ type: 'credit', [t.kind]: 1 });
    }
    const r = running.get(id);
    if (r) { r.ctl.aborted = true; r.ctl.abort && r.ctl.abort(); log(`#${r.task.i + 1} 已被取消`); }
  }
  updateUI();
}

function sendResult(task, res, ms) {
  const msg = { type: 'result', taskId: task.id, ok: !!res.ok, output: res.output, error: res.error, ms };
  if (!conn || !conn.send(msg)) outbox.push(msg);
}

async function start(task) {
  task._t0 = performance.now();
  const ctl = { aborted: false, abort: null };
  running.set(task.id, { task, ctl });
  updateUI();
  const t0 = performance.now();
  let res;
  try {
    res = task.kind === 'js' ? await runJs(task, ctl) : await runAi(task, ctl);
  } catch (e) {
    res = { ok: false, error: String((e && e.message) || e) };
  }
  const ms = Math.round(performance.now() - t0);
  running.delete(task.id);
  if (!ctl.aborted) {
    sendResult(task, res, ms);
    if (res.ok) {
      stats.done++;
      const flag = res.output && res.output.pass === false ? '（不通过）' : '';
      const brief = res.output && Array.isArray(res.output.papers) ? `检索“${res.output.query}”带回 ${res.output.papers.length} 篇文献` : null;
      log(`✓ 任务#${task.no} 第${task.i + 1}份 ${fmtMs(ms)} ${flag} ${brief || short(res.output, 60)}`, flag ? 'warn' : 'ok');
    } else {
      stats.fail++;
      log(`✗ 任务#${task.no} 第${task.i + 1}份 ${res.error}`, 'bad');
    }
  }
  next(task.kind);
}

function next(kind) {
  if (!paused) {
    const qi = queue.findIndex((t) => t.kind === kind);
    if (qi >= 0) { start(queue.splice(qi, 1)[0]); updateUI(); return; }
    if (conn && countKind(kind) < conc(kind)) conn.send({ type: 'credit', [kind]: 1 });
  }
  updateUI();
}

// 检验程序在独立 Web Worker 中运行，可超时强制结束
const WORKER_SRC = `
self.onmessage = async (e) => {
  self.ORIGIN = e.data.origin; // 检验程序里可以用 ORIGIN + '/api/fetch?url=...' 检索公开资料库
  try {
    const fn = new Function('input', e.data.code + '\\n;if (typeof check !== "function") throw new Error("程序里没有定义 check(input) 函数");\\nreturn check(input);');
    const out = await fn(e.data.input);
    self.postMessage({ ok: true, output: out === undefined ? null : JSON.parse(JSON.stringify(out)) });
  } catch (err) {
    self.postMessage({ ok: false, error: String((err && err.message) || err) });
  }
};`;
const workerUrl = URL.createObjectURL(new Blob([WORKER_SRC], { type: 'text/javascript' }));

function runJs(task, ctl) {
  return new Promise((resolve) => {
    const w = new Worker(workerUrl);
    let finished = false;
    const done = (r) => { if (finished) return; finished = true; clearTimeout(timer); w.terminate(); resolve(r); };
    const timer = setTimeout(() => done({ ok: false, error: `超时（${task.timeout} 秒）` }), task.timeout * 1000);
    ctl.abort = () => done({ ok: false, error: '已取消' });
    w.onmessage = (e) => done(e.data);
    w.onerror = (e) => { e.preventDefault(); done({ ok: false, error: e.message || '程序运行出错' }); };
    w.postMessage({ code: task.code, input: task.input, origin: location.origin });
  });
}

async function runAi(task, ctl) {
  if (!engine || !engine.ready) return { ok: false, error: 'AI 引擎未加载' };
  const ac = new AbortController();
  let timedOut = false;
  ctl.abort = () => ac.abort();
  const timer = setTimeout(() => { timedOut = true; ac.abort(); }, task.timeout * 1000);
  const item = typeof task.input === 'string' ? task.input : JSON.stringify(task.input);
  const prompt = String(task.prompt || '{{item}}').split('{{item}}').join(item).split('{{index}}').join(String(task.i + 1));
  log(`→ 任务#${task.no} 第${task.i + 1}份 AI 开始：${short(item || task.title, 40)}`);
  try {
    const text = await engine.chat(task.system, prompt, { temperature: task.temperature, maxTokens: task.maxTokens, signal: ac.signal });
    return { ok: true, output: text };
  } catch (e) {
    return { ok: false, error: timedOut ? `超时（${task.timeout} 秒）` : String((e && e.message) || e) };
  } finally {
    clearTimeout(timer);
  }
}

// ───────── 暂停 / 常亮 ─────────
$('#btn-pause').onclick = () => {
  paused = !paused;
  log(paused ? '已暂停接新任务（进行中的会做完）' : '继续接任务');
  if (!paused) {
    for (const kind of ['js', 'ai']) {
      while (queue.some((t) => t.kind === kind) && [...running.values()].filter((r) => r.task.kind === kind).length < conc(kind)) {
        const qi = queue.findIndex((t) => t.kind === kind);
        start(queue.splice(qi, 1)[0]);
      }
    }
  }
  sendHello();
  updateUI();
};

let wakeLock = null;
async function applyWake() {
  saveCfg();
  if (!$('#wake').checked) { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } return; }
  if (!('wakeLock' in navigator)) { log('此浏览器不支持“屏幕常亮”，请在系统设置里延长锁屏时间', 'warn'); return; }
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { log('屏幕常亮失败：' + e.message, 'warn'); }
}
$('#wake').onchange = applyWake;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { if ($('#wake').checked && conn) applyWake(); }
  else if (running.size) log('页面进入后台，计算可能被浏览器暂停', 'warn');
});

['#js-conc', '#ai-conc', '#allow-js', '#name'].forEach((s) => $(s).addEventListener('change', () => { saveCfg(); sendHello(); }));

// ───────── AI 引擎 ─────────
const engineUI = mountEngineConfig($('#engine'), { storeKey: EMBED ? 'qs.hostEngine' : 'qs.nodeEngine', title: EMBED ? 'AI 引擎（与主控 AI 设置相同）' : 'AI 引擎' });

function engineState() {
  refreshBanner();
  const s = $('#engine-state');
  if (engine && engine.ready) { s.className = 'small ok'; s.textContent = 'AI：已就绪 · ' + engine.label() + (engine.isStrong ? '（强模型，可接分析任务）' : '（小模型，只接“任意设备”的 AI 任务）'); }
  else { s.className = 'small muted'; s.textContent = 'AI：未启用'; }
}

async function loadEngine() {
  const c = engineUI.get();
  engine = null;
  engineState();
  sendHello();
  if (c.type === 'none') { log('不使用 AI'); return; }
  const e = new Engine(c);
  $('#btn-load').disabled = true;
  $('#load-wrap').classList.remove('hidden');
  try {
    await e.init((text, p) => {
      $('#load-bar').style.width = Math.round((p || 0) * 100) + '%';
      $('#load-text').textContent = text;
    });
    engine = e;
    store.set('qs.nodeEngineOk', JSON.stringify(c));
    if (e.type === 'webllm') $('#ai-conc').value = 1;
    log('AI 引擎已就绪：' + e.label(), 'ok');
  } catch (err) {
    log('AI 引擎加载失败：' + err.message, 'bad');
    toast('AI 引擎加载失败：' + err.message, 6000);
  } finally {
    $('#btn-load').disabled = false;
    $('#load-wrap').classList.add('hidden');
    engineState();
    sendHello();
  }
}

$('#btn-load').onclick = loadEngine;
engineUI.onChange(() => { if (engine) { engine = null; engineState(); sendHello(); log('AI 设置已修改，请重新点“加载 AI 引擎”'); } });

$('#btn-test').onclick = async () => {
  if (!engine || !engine.ready) return toast('请先加载 AI 引擎');
  $('#btn-test').disabled = true;
  const t0 = performance.now();
  try {
    const r = await engine.chat('', '用一句话介绍你自己。', { maxTokens: 80 });
    log(`测试（${fmtMs(Math.round(performance.now() - t0))}）：${r}`, 'ok');
  } catch (e) {
    log('测试失败：' + e.message, 'bad');
  } finally {
    $('#btn-test').disabled = false;
  }
};

// ───────── 启动 ─────────
engineState();
updateUI();
if (!navigator.gpu) log('提示：本浏览器不支持 WebGPU，不能用“浏览器内置模型”，可以用在线 API 或只做程序检验');
(async () => {
  // 先加入房间（程序检验马上能接），再自动加载 AI 引擎：
  // 在线 API 直接启用；浏览器内置模型只要以前在本设备加载成功过（已缓存）也自动加载
  if (qp.get('room')) join();
  const ec = engineUI.get();
  if (ec.type === 'api') await loadEngine();
  else if (ec.type === 'webllm' && store.get('qs.nodeEngineOk') === JSON.stringify(ec)) {
    log('自动加载上次用过的浏览器模型…');
    await loadEngine();
  } else if (ec.type === 'none') log('提示：只会接程序检验任务。要接 AI 任务，请在“本机能力”里选择 AI 引擎并加载');
})();


// ───────── 向主控提问（借用主控的 AI） ─────────
const myAsks = new Map();
let shownAsk = null;

$('#btn-ask').onclick = () => {
  const q = $('#ask-q').value.trim();
  if (!q) return toast('请先写问题');
  if (!conn || !conn.open) return toast('请先加入房间');
  conn.send({ type: 'ask', question: q, collect: $('#ask-collect').checked, report: $('#ask-report').checked, owner });
  $('#ask-q').value = '';
  toast('已提交给主控');
};

function renderAsks() {
  const list = [...myAsks.values()].sort((a, b) => b.created - a.created);
  $('#my-asks').innerHTML = list.map((a) => `
    <div class="ask-item ${a.done ? (a.ok ? 'ok' : 'bad') : ''}">
      <div class="ask-q">${esc(a.question)}</div>
      <div class="small ${a.done ? (a.ok ? 'ok' : 'bad') : 'muted'}">${a.done ? '' : '⏳ '}${esc(a.status || '')}</div>
      <div class="btns" style="margin-top:4px">
        ${a.done && a.ok && a.reportMd ? `<button class="sm primary" data-show="${a.id}">查看报告</button>` : ''}
        <button class="sm ghost" data-del="${a.id}">删除</button>
      </div>
    </div>`).join('');
  refreshBanner();
}

$('#my-asks').addEventListener('click', (e) => {
  const sh = e.target.closest('[data-show]');
  const del = e.target.closest('[data-del]');
  if (sh) showReport(myAsks.get(sh.dataset.show));
  if (del && confirm('删除这条提问和报告？')) { conn && conn.send({ type: 'askDelete', askId: del.dataset.del, owner }); myAsks.delete(del.dataset.del); renderAsks(); }
});

function showReport(a) {
  if (!a || !a.reportMd) return;
  shownAsk = a;
  $('#rep-title').textContent = a.title || '报告';
  $('#rep-body').innerHTML = mdToHtml(a.reportMd);
  $('#report-card').classList.remove('hidden');
  $('#report-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
const fileBase = () => ('报告-' + (shownAsk.title || shownAsk.question)).replace(/[^\p{L}\p{N} ._-]+/gu, '_').slice(0, 50);
$('#rep-close').onclick = () => $('#report-card').classList.add('hidden');
$('#rep-md').onclick = () => shownAsk && download(fileBase() + '.md', shownAsk.reportMd, 'text/markdown');
$('#rep-doc').onclick = () => shownAsk && download(fileBase() + '.doc', reportHtmlDoc(shownAsk.title || '报告', shownAsk.reportMd), 'application/msword');
$('#rep-print').onclick = () => {
  if (!shownAsk) return;
  const w = window.open('', '_blank');
  if (!w) return toast('浏览器拦截了弹出窗口');
  w.document.write(reportHtmlDoc(shownAsk.title || '报告', shownAsk.reportMd));
  w.document.close();
  setTimeout(() => w.print(), 400);
};
if (EMBED) $('#ask-card').classList.add('hidden');
