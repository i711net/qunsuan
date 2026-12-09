// 群算台 · 主控页
import { $, $$, esc, short, fmtMs, store, toast, download, copyText, Conn, CLOSE_REASON, DEV_ICON } from './common.js';
import { JS_TEMPLATES, AI_TEMPLATES } from './templates.js';
import { Engine, mountEngineConfig, removeRepeats } from './engine.js';
import { REPORT_SECTIONS as RS_JUDGE, SUMMARY_SECTION as SUM_JUDGE, REPORT_SECTIONS_DESC, SUMMARY_SECTION_DESC, REPORT_SYSTEM_SUFFIX, sectionPrompt, summaryPrompt, mdToHtml, reportHtmlDoc } from './report.js';

const S = {
  targets: new Set(), // 主控指派的设备 id
  asks: new Map(), // 手机提问
  code: null, key: null, conn: null,
  jobs: new Map(), tasks: new Map(), devices: [],
  modal: null, // {kind:'results'|'summary', jobId, filter}
};

// ───────── 房间管理 ─────────
function recentRooms() { return store.get('qs.rooms', []); }
function saveRoom(code, key) {
  const list = recentRooms().filter((r) => r.code !== code);
  list.unshift({ code, key, at: Date.now() });
  store.set('qs.rooms', list.slice(0, 8));
  store.set('qs.current', { code, key });
}
function forgetRoom(code) {
  store.set('qs.rooms', recentRooms().filter((r) => r.code !== code));
  const cur = store.get('qs.current');
  if (cur && cur.code === code) store.del('qs.current');
}

function showSetup() {
  if (S.conn) { S.conn.close(); S.conn = null; }
  $('#setup').classList.remove('hidden');
  $('#dash').classList.add('hidden');
  $('#room-badge').classList.add('hidden');
  $('#btn-leave').classList.add('hidden');
  setDot('off');
  const list = recentRooms();
  $('#recent-wrap').classList.toggle('hidden', !list.length);
  $('#recent').innerHTML = list.map((r) => `
    <div class="recent-item">
      <button class="ghost" data-enter="${esc(r.code)}">进入 <b>${esc(r.code)}</b></button>
      <span class="muted">${new Date(r.at).toLocaleString()}</span>
      <button class="ghost sm" data-forget="${esc(r.code)}">移除</button>
    </div>`).join('');
}

$('#recent').addEventListener('click', (e) => {
  const en = e.target.closest('[data-enter]');
  const fg = e.target.closest('[data-forget]');
  if (en) { const r = recentRooms().find((x) => x.code === en.dataset.enter); if (r) enterRoom(r.code, r.key); }
  if (fg) { forgetRoom(fg.dataset.forget); showSetup(); }
});

$('#btn-create').onclick = async () => {
  $('#btn-create').disabled = true;
  try {
    const r = await fetch('/api/room', { method: 'POST' });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error || '创建失败');
    enterRoom(d.code, d.hostKey);
  } catch (e) {
    toast('创建房间失败：' + e.message);
  } finally {
    $('#btn-create').disabled = false;
  }
};

$('#btn-enter').onclick = () => {
  const code = $('#in-code').value.trim().toUpperCase();
  const key = $('#in-key').value.trim();
  if (!code || !key) return toast('请填写房间码和主控密钥');
  enterRoom(code, key);
};

$('#btn-leave').onclick = () => { store.del('qs.current'); showSetup(); };

function setDot(state) {
  const d = $('#conn-dot');
  d.className = 'dot ' + (state === 'open' ? 'on' : state === 'off' ? 'off' : 'wait');
  d.title = { open: '已连接', off: '未连接', connecting: '连接中…', retry: '重连中…' }[state] || state;
}

function enterRoom(code, key) {
  S.code = code; S.key = key;
  S.jobs.clear(); S.tasks.clear(); S.devices = [];
  saveRoom(code, key);
  $('#setup').classList.add('hidden');
  $('#dash').classList.remove('hidden');
  $('#room-badge').textContent = '房间 ' + code;
  $('#room-badge').classList.remove('hidden');
  $('#btn-leave').classList.remove('hidden');

  const link = `${location.origin}/node.html?room=${code}`;
  $('#room-code').textContent = code;
  $('#join-link').value = link;
  $('#btn-self-node').href = link;
  const qrBox = $('#qr');
  try {
    const qr = window.qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    qrBox.innerHTML = qr.createSvgTag(4, 2);
  } catch {
    qrBox.innerHTML = '<p class="muted">二维码加载失败，请用链接</p>';
  }

  if (store.get('qs.localNode') === code) setTimeout(startLocal, 300);
  else stopLocal();

  if (S.conn) S.conn.close();
  S.conn = new Conn(() => ({ room: code, role: 'host', key }), {
    onMsg,
    onStatus: (st, codeNum) => {
      setDot(st === 'fatal' ? 'off' : st);
      if (st === 'fatal') {
        toast(CLOSE_REASON[codeNum] || '连接被关闭', 5000);
        if (codeNum === 4004 || codeNum === 4003) { forgetRoom(code); showSetup(); }
      }
    },
  });
  render();
}

// 主控页内嵌一个节点，让本机也参与计算
function startLocal(scroll) {
  $('#local-card').classList.remove('hidden');
  $('#local-frame').src = `/node.html?room=${S.code}&embed=1`;
  $('#btn-local').classList.add('hidden');
  store.set('qs.localNode', S.code);
  if (scroll === true) $('#local-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function stopLocal() {
  $('#local-frame').src = 'about:blank';
  $('#local-card').classList.add('hidden');
  $('#btn-local').classList.remove('hidden');
  store.del('qs.localNode');
}
$('#btn-local').onclick = () => startLocal(true);
$('#btn-local-stop').onclick = stopLocal;

$('#btn-copy-link').onclick = () => copyText($('#join-link').value);
$('#btn-copy-key').onclick = () => copyText(`房间码：${S.code}\n主控密钥：${S.key}`);

// ───────── 消息 ─────────
function onMsg(m) {
  switch (m.type) {
    case 'snapshot':
      S.jobs.clear(); S.tasks.clear();
      for (const j of m.jobs) S.jobs.set(j.id, j);
      break;
    case 'job': S.jobs.set(m.job.id, m.job); break;
    case 'tasks': for (const t of m.list) S.tasks.set(t.id, t); break;
    case 'jobDeleted':
      S.jobs.delete(m.jobId);
      for (const id of [...S.tasks.keys()]) if (S.tasks.get(id).jobId === m.jobId) S.tasks.delete(id);
      if (S.modal && S.modal.jobId === m.jobId) closeModal();
      break;
    case 'devices': S.devices = m.list; break;
    case 'asks': S.asks.clear(); for (const a of m.list) S.asks.set(a.id, a); setTimeout(processAsks, 800); break;
    case 'ask': S.asks.set(m.ask.id, m.ask); setTimeout(processAsks, 300); break;
    case 'askDeleted': S.asks.delete(m.askId); break;
    case 'askClaimed': { const f = claimWait.get(m.askId); if (f) { claimWait.delete(m.askId); f(m.ok); } break; }
    case 'error': toast('服务端：' + m.message, 4000); break;
  }
  scheduleRender();
}

let renderPending = false;
function scheduleRender() {
  if (renderPending) return;
  renderPending = true;
  setTimeout(() => { renderPending = false; render(); }, 250);
}

// ───────── 质检与命题判断 ─────────
// 合格结果：执行成功，且没有被质检判为不合格
const isGood = (r) => r.ok && (!r.qc || r.qc.pass);
const VERDICT_WORDS = ['成立', '部分成立', '不成立', '证据不足'];

function verdictStats(job) {
  const props = (job.meta && job.meta.props) || [];
  if (!props.length) return null;
  const rows = props.map((p, k) => ({ L: String.fromCharCode(65 + k), p, cnt: Object.fromEntries(VERDICT_WORDS.map((w) => [w, 0])), cs: [] }));
  for (const t of tasksOf(job.id)) {
    for (const r of t.results) {
      if (!isGood(r) || !r.qc || !r.qc.verdicts) continue;
      for (const row of rows) {
        const v = r.qc.verdicts[row.L];
        if (v) { row.cnt[v.v]++; row.cs.push(v.c); }
      }
    }
  }
  for (const row of rows) {
    row.n = row.cs.length;
    row.avg = row.n ? Math.round(row.cs.reduce((a, b) => a + b, 0) / row.n) : 0;
    row.top = row.n ? VERDICT_WORDS.reduce((a, b) => (row.cnt[b] > row.cnt[a] ? b : a)) : '';
  }
  return rows;
}
function verdictText(rows) {
  return rows.map((r) => `命题${r.L}：${r.p}\n  → ${VERDICT_WORDS.map((w) => `${w} ${r.cnt[w]}`).join(' / ')}；平均把握度 ${r.avg}（${r.n} 份合格结果）`).join('\n');
}
function verdictHtml(rows) {
  return `<table class="vtable"><thead><tr><th>命题</th>${VERDICT_WORDS.map((w) => `<th>${w}</th>`).join('')}<th>平均把握度</th><th>多数意见</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td><b>${r.L}</b> ${esc(r.p)}</td>${VERDICT_WORDS.map((w) => `<td>${r.cnt[w] || ''}</td>`).join('')}<td>${r.n ? r.avg : '-'}</td><td><b>${r.top || '-'}</b></td></tr>`).join('')}
  </tbody></table>`;
}

// ───────── 渲染 ─────────
const jobName = (j) => `#${j.no || '?'} ${j.title}`;
const fileName = (j, suffix = '') => (`任务${j.no || ''}-${j.title}`.replace(/[^\p{L}\p{N} ._-]+/gu, '_').slice(0, 60) + suffix);
function tasksOf(jobId) {
  const out = [];
  for (const t of S.tasks.values()) if (t.jobId === jobId) out.push(t);
  return out.sort((a, b) => a.i - b.i);
}

function jobStats(job) {
  const st = { total: 0, done: 0, ok: 0, fail: 0, running: 0, counter: 0, lowq: 0, ms: 0, msN: 0 };
  for (const t of S.tasks.values()) {
    if (t.jobId !== job.id) continue;
    st.total++;
    if (t.done) {
      st.done++;
      const good = t.results.find(isGood);
      if (good) {
        st.ok++;
        if (good.out && typeof good.out === 'object' && good.out.pass === false) st.counter++;
      } else st.fail++;
    } else if (Object.keys(t.assigned).length) st.running++;
    for (const r of t.results) {
      if (r.ok) { st.ms += r.ms; st.msN++; }
      if (r.qc && !r.qc.pass) st.lowq++;
    }
  }
  return st;
}

function renderAiHints() {
  const w = $('#split-who');
  if (!w) return;
  let txt;
  try { txt = splitWho(); } catch { return; } // 页面初始化未完成时跳过
  w.textContent = txt;
  w.className = 'small ' + (txt.startsWith('⚠') ? 'bad' : 'muted');
  const c = hostEngineUI.get();
  const note = $('#host-engine-note');
  const small = c.type === 'webllm' && !isStrongCfg(c);
  note.classList.toggle('hidden', !small && c.type !== 'none');
  note.innerHTML = small
    ? '⚠ 现在主控 AI 是<b>浏览器小模型</b>：它做不好拆题、汇总和报告（会复述题目、内容错误），“本机算力”也会接不到分析任务。建议改成<b>在线 API → ChatAnywhere（不勾中转）或 DeepSeek</b>。'
    : c.type === 'none' ? '还没有设置主控 AI。拆题、一键全流程、汇总、报告都需要它（或者一台用在线 API 的设备）。' : '';
}

function render() {
  refreshImportList();
  renderAiHints();
  renderAsks();
  renderDevices();
  renderJobs();
  if (S.modal && S.modal.kind === 'results') renderResults();
  checkSummaryWait();
  checkWaiters();
}

function renderDevices() {
  $('#dev-count').textContent = S.devices.length;
  if (!S.devices.length) { $('#devices').innerHTML = '<p class="muted">还没有设备加入。用手机扫左边的二维码试试。</p>'; return; }
  for (const id of [...S.targets]) if (!S.devices.some((d) => d.id === id)) S.targets.delete(id);
  renderTargetNote();
  $('#devices').innerHTML = S.devices.map((d) => `
    <div class="device ${d.paused ? 'paused' : ''} ${S.targets.has(d.id) ? 'picked' : ''}">
      <div class="dev-icon">${DEV_ICON[d.dev] || '💻'}</div>
      <div class="dev-main">
        <div><b>${esc(d.name)}</b> ${d.paused ? '<span class="pill warn">已暂停</span>' : ''}</div>
        <div class="muted small">
          ${d.caps.js ? '<span class="pill">程序</span>' : ''}
          ${d.caps.ai ? `<span class="pill ai">AI · ${esc(d.engine)}</span>${d.caps.strong ? '<span class="pill ok">强模型</span>' : '<span class="pill">小模型</span>'}` : ''}
          ${!d.caps.js && !d.caps.ai ? '<span class="pill warn">无可用能力</span>' : ''}
        </div>
        <div class="dev-can">可接：${deviceCan(d)}</div>
        ${d.cur && d.cur.length ? `<div class="dev-cur">⚙ ${d.cur.map((c) => `#${c.no} ${esc(short(c.title, 18))} 第${c.i + 1}份`).join('；')}${d.running > d.cur.length ? ' …' : ''}</div>`
          : `<div class="muted small">${d.paused ? '已暂停' : '空闲，等待任务'}</div>`}
      </div>
      <div class="dev-stats">
        <div><span class="${d.running ? 'spin' : ''}">⚙</span> ${d.running}</div>
        <div class="ok">✓ ${d.done}</div>
        ${d.fail ? `<div class="bad">✗ ${d.fail}</div>` : ''}
      </div>
      <label class="dev-pick"><input type="checkbox" data-pick="${esc(d.id)}" ${S.targets.has(d.id) ? 'checked' : ''}> 指派</label>
      <button class="ghost sm" data-kick="${esc(d.id)}" title="移出">✕</button>
    </div>`).join('');
}

function deviceCan(d) {
  const can = [];
  if (d.caps.js) can.push('程序检验', '文献检索');
  if (d.caps.ai) can.push(d.caps.strong ? 'AI 分析 / 拆题 / 汇总 / 报告（强模型）' : '资料整理等简单 AI 任务');
  else can.push('（加载 AI 引擎后可做 AI 任务）');
  return can.join('、');
}
function renderTargetNote() {
  const names = S.devices.filter((d) => S.targets.has(d.id)).map((d) => d.name);
  $$('[data-target-note]').forEach((el) => {
    el.classList.toggle('hidden', !names.length);
    el.innerHTML = names.length ? `📌 下一个发布的任务只派给：<b>${names.map(esc).join('、')}</b>（不受能力要求限制）<button type="button" class="sm ghost" data-clear-targets style="margin:0 0 0 8px">取消指派</button>` : '';
  });
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-clear-targets]')) { S.targets.clear(); render(); } });
$('#devices').addEventListener('change', (e) => {
  const c = e.target.closest('[data-pick]');
  if (!c) return;
  if (c.checked) S.targets.add(c.dataset.pick); else S.targets.delete(c.dataset.pick);
  render();
});

$('#devices').addEventListener('click', (e) => {
  const k = e.target.closest('[data-kick]');
  if (k && confirm('把这台设备移出房间？')) S.conn.send({ type: 'kick', nodeId: k.dataset.kick });
});

function renderJobs() {
  const jobs = [...S.jobs.values()].sort((a, b) => b.created - a.created);
  if (!jobs.length) { $('#jobs').innerHTML = '<p class="muted">还没有任务。在上面选一个模板发布试试。</p>'; return; }
  const capJs = S.devices.filter((d) => d.caps.js && !d.paused).length;
  const capAi = S.devices.filter((d) => d.caps.ai && !d.paused).length;
  const capStrong = S.devices.filter((d) => d.caps.ai && d.caps.strong && !d.paused).length;
  $('#jobs').innerHTML = jobs.map((j) => {
    const st = jobStats(j);
    const pct = st.total ? Math.round((st.done / st.total) * 100) : 0;
    const finished = st.total && st.done === st.total;
    const capable = j.targets && j.targets.length
      ? S.devices.filter((d) => j.targets.includes(d.id) && d.caps[j.kind] && !d.paused).length
      : j.kind === 'ai' ? (j.tier === 'strong' ? capStrong : capAi) : capJs;
    let warn = '';
    if (!finished && !j.paused && capable === 0 && j.targets && j.targets.length) warn = '指派的设备不在线或没有相应能力，任务在等待';
    else if (!finished && !j.paused && capable === 0) warn = j.kind === 'ai'
      ? (j.tier === 'strong' && capAi ? '这个任务要求强模型，但在线设备都只有小模型。办法：① 让一台设备改用在线 API；② 在“在线设备”里勾选手机的「指派」，再点本卡的「📌 改派给勾选的设备」（小模型的结果可能过不了质检）' : '没有可运行 AI 的设备（节点需要先加载 AI 引擎）')
      : '没有在线设备';
    else if (!finished && j.redundancy > capable) warn = `每份要 ${j.redundancy} 台设备，但只有 ${capable} 台能做，部分任务会一直等待`;
    return `
    <div class="job ${finished ? 'finished' : ''}">
      <div class="job-head">
        <span class="pill ${j.kind === 'ai' ? 'ai' : ''}">${j.kind === 'ai' ? 'AI' : '程序'}</span>
        <b><span class="jobno">#${j.no || '?'}</span> ${esc(j.title)}</b>
        ${j.paused ? '<span class="pill warn">已暂停</span>' : ''}
        ${finished ? '<span class="pill ok">完成</span>' : ''}
        <span class="muted small">${new Date(j.created).toLocaleString()}</span>
      </div>
      ${j.meta && j.meta.desc ? `<div class="job-desc" title="${esc(j.meta.desc)}">${esc(j.meta.desc)}</div>` : ''}
      <div class="bar"><div style="width:${pct}%"></div></div>
      <div class="job-stats small">
        <span>${st.done}/${st.total}（${pct}%）</span>
        <span>进行中 ${st.running}</span>
        <span class="ok">成功 ${st.ok}</span>
        ${st.counter ? `<span class="bad">不通过 ${st.counter}</span>` : ''}
        ${st.lowq ? `<span class="warn">质检打回 ${st.lowq} 次</span>` : ''}
        ${j.targets && j.targets.length ? '<span class="warn">📌 指定设备</span>' : j.tier === 'strong' ? '<span class="muted">仅强模型</span>' : ''}
        ${st.fail ? `<span class="bad">出错 ${st.fail}</span>` : ''}
        ${st.msN ? `<span class="muted">平均 ${fmtMs(Math.round(st.ms / st.msN))}/份</span>` : ''}
        ${j.redundancy > 1 ? `<span class="muted">×${j.redundancy} 交叉验证</span>` : ''}
      </div>
      ${warn ? `<div class="warnline">⚠ ${esc(warn)}</div>` : ''}
      ${(() => { const vr = verdictStats(j); return vr && vr.some((r) => r.n) ? `<div class="vline">${vr.map((r) => `<span><b>${r.L}</b> ${esc(short(r.p, 22))}：<b>${r.top}</b>（${r.cnt[r.top]}/${r.n}，把握度 ${r.avg}）</span>`).join('')}</div>` : ''; })()}
      <div class="btns">
        <button class="sm" data-act="results" data-id="${j.id}">查看结果</button>
        <button class="sm primary" data-act="summary" data-id="${j.id}">汇总</button>
        ${j.meta && (j.meta.summaryOf || j.meta.reportOf) ? '' : `<button class="sm ${store.get('qs.report.' + j.id) ? 'primary' : ''}" data-act="report" data-id="${j.id}">📑 分析报告${REP[j.id] && REP[j.id].running ? '（生成中）' : store.get('qs.report.' + j.id) ? '（已生成）' : ''}</button>`}
        <button class="sm ghost" data-act="pause" data-id="${j.id}">${j.paused ? '继续' : '暂停'}</button>
        ${st.fail ? `<button class="sm ghost" data-act="retry" data-id="${j.id}">重试出错的</button>` : ''}
        ${!finished && S.targets.size ? `<button class="sm primary" data-act="retarget" data-id="${j.id}">📌 改派给勾选的设备</button>` : ''}
        ${!finished && j.targets && j.targets.length ? `<button class="sm ghost" data-act="untarget" data-id="${j.id}">恢复自动分配</button>` : ''}
        <button class="sm ghost" data-act="md" data-id="${j.id}">导出 Markdown</button>
        <button class="sm ghost" data-act="json" data-id="${j.id}">导出 JSON</button>
        <button class="sm ghost danger" data-act="del" data-id="${j.id}">删除</button>
      </div>
    </div>`;
  }).join('');
}

$('#jobs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const job = S.jobs.get(b.dataset.id);
  if (!job) return;
  switch (b.dataset.act) {
    case 'results': S.modal = { kind: 'results', jobId: job.id, filter: 'all' }; openModal('结果 · ' + jobName(job)); renderResults(); break;
    case 'summary': summarize(job); break;
    case 'report': openReport(job); break;
    case 'pause': S.conn.send({ type: 'pauseJob', jobId: job.id, paused: !job.paused }); break;
    case 'retry': S.conn.send({ type: 'retryFailed', jobId: job.id }); break;
    case 'retarget': {
      const ds = S.devices.filter((d) => S.targets.has(d.id));
      const able = ds.filter((d) => d.caps[job.kind] && !d.paused);
      if (!able.length) {
        const why = job.kind === 'ai'
          ? `勾选的设备（${ds.map((d) => d.name).join('、')}）没有加载 AI 引擎，做不了 AI 任务。请在手机“本机能力”里加载 AI 引擎，或给它派程序检验 / 文献检索任务。`
          : `勾选的设备（${ds.map((d) => d.name).join('、')}）没有开启“允许运行检验程序”或已暂停。`;
        toast(why, 7000);
        break;
      }
      S.conn.send({ type: 'retarget', jobId: job.id, targets: [...S.targets] });
      toast(`已把 ${jobName(job)} 改派给：${able.map((d) => d.name).join('、')}${able.length < ds.length ? '（其余勾选的设备能力不够，不会接）' : ''}`, 5000);
      S.targets.clear();
      render();
      break;
    }
    case 'untarget': S.conn.send({ type: 'retarget', jobId: job.id, targets: [] }); toast('已恢复自动分配'); break;
    case 'md': download(fileName(job, '.md'), toMarkdown(job), 'text/markdown'); break;
    case 'json': download(fileName(job, '.json'), JSON.stringify({ job, tasks: tasksOf(job.id) }, null, 2), 'application/json'); break;
    case 'del': if (confirm(`删除任务“${jobName(job)}”及其全部结果？`)) S.conn.send({ type: 'deleteJob', jobId: job.id }); break;
  }
});

// ───────── 弹窗 ─────────
function openModal(title) { $('#m-title').textContent = title; $('#modal').classList.remove('hidden'); document.body.style.overflow = 'hidden'; }
function closeModal() { S.modal = null; $('#modal').classList.add('hidden'); document.body.style.overflow = ''; }
$('#m-close').onclick = closeModal;
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') closeModal(); });

function itemText(job, t) {
  if (job.kind === 'ai') return typeof t.input === 'string' && t.input ? t.input : `第 ${t.i + 1} 次`;
  return typeof t.input === 'string' ? t.input : JSON.stringify(t.input);
}

function outText(v) {
  if (v && typeof v === 'object' && Array.isArray(v.papers)) {
    return `检索词：${v.query}（Europe PMC 共 ${v.total || 0} 条，综述/荟萃 ${v.reviewTotal || 0} 条；检索日期 ${v.searchedAt || ''}）\n\n`
      + v.papers.map((p, i) => `${i + 1}. ` + paperText({ ...p, _q: v.query }, 800).replace(/\n/g, '\n   ')).join('\n\n');
  }
  return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
}

function consistent(t) {
  const oks = t.results.filter(isGood);
  if (oks.length < 2) return null;
  const a = JSON.stringify(oks[0].out);
  return oks.every((r) => JSON.stringify(r.out) === a);
}

function renderResults() {
  const job = S.jobs.get(S.modal.jobId);
  if (!job) return closeModal();
  const all = tasksOf(job.id);
  const f = S.modal.filter;
  const list = all.filter((t) => {
    const good = t.results.find(isGood);
    if (f === 'fail') return t.done && !good;
    if (f === 'counter') return good && good.out && good.out.pass === false;
    if (f === 'diff') return consistent(t) === false;
    if (f === 'lowq') return t.results.some((r) => r.qc && !r.qc.pass);
    if (f === 'pending') return !t.done;
    return true;
  });
  const body = $('#m-body');
  const keepScroll = body.scrollTop;
  const openSet = new Set($$('details[open][data-k]', body).map((d) => d.dataset.k));
  const filters = [['all', '全部'], ['pending', '未完成'], ['lowq', '质检不合格'], ['counter', '不通过(pass=false)'], ['fail', '出错'], ['diff', '交叉结果不一致']];
  const vr = verdictStats(job);
  body.innerHTML = `
    <div class="filters">${filters.map(([k, n]) => `<button class="sm ${k === f ? 'primary' : 'ghost'}" data-filter="${k}">${n}</button>`).join('')}
      <span class="muted small">共 ${list.length} 项${list.length > 500 ? '，只显示前 500 项' : ''}</span></div>
    ${vr ? verdictHtml(vr) : ''}
    <div class="results">
    ${list.slice(0, 500).map((t) => {
      const c = consistent(t);
      const status = t.done ? (t.results.some(isGood) ? '<span class="pill ok">完成</span>' : '<span class="pill bad">出错</span>')
        : Object.keys(t.assigned).length ? '<span class="pill wait">进行中</span>' : '<span class="pill">等待</span>';
      return `<div class="res-row">
        <div class="res-head"><b>#${t.i + 1}</b> ${status} ${c === false ? '<span class="pill bad">结果不一致</span>' : c ? '<span class="pill ok">一致</span>' : ''}
          <span class="muted small res-input">${esc(short(itemText(job, t), 120))}</span></div>
        ${t.results.map((r, k) => {
          const passBad = r.ok && r.out && r.out.pass === false;
          const qcBad = r.qc && !r.qc.pass;
          const preview = r.ok ? (r.out && Array.isArray(r.out.papers) ? `检索“${r.out.query}”：带回 ${r.out.papers.length} 篇（${r.out.papers.filter((p) => /荟萃|系统综述/.test(p.level)).length} 篇高等级证据）` : short(r.out, 140)) : r.err;
          const vchips = r.qc && r.qc.verdicts ? Object.entries(r.qc.verdicts).map(([L, v]) => `<span class="pill">${L} ${v.v} ${v.c}</span>`).join(' ') : '';
          return `<details class="res ${qcBad ? 'lowq' : r.ok ? (passBad ? 'counter' : '') : 'bad'}" data-k="${t.id}-${k}" ${openSet.has(t.id + '-' + k) ? 'open' : ''}>
            <summary><span class="who">${esc(r.name)} · ${fmtMs(r.ms)}</span> ${qcBad ? `<span class="pill bad">质检不合格：${esc(r.qc.reasons.join('；'))}</span> ` : vchips} ${esc(preview)}</summary>
            <pre>${esc(r.ok ? outText(r.out) : r.err)}</pre></details>`;
        }).join('')}
      </div>`;
    }).join('')}
    </div>`;
  body.scrollTop = keepScroll;
}

$('#m-body').addEventListener('click', (e) => {
  const b = e.target.closest('[data-filter]');
  if (b && S.modal) { S.modal.filter = b.dataset.filter; renderResults(); }
});

// ───────── 汇总 ─────────
function goodOutputs(job) {
  const tasks = tasksOf(job.id);
  const outputs = [];
  for (const t of tasks) { const g = t.results.find(isGood); if (g) outputs.push(g.out); }
  return { tasks, outputs };
}

function showSummary(job, html) {
  S.modal = { kind: 'summary', jobId: job.id };
  openModal('汇总 · ' + jobName(job));
  $('#m-body').innerHTML = html;
}

let hostEngine = null, hostEngineKey = '';
async function getHostEngine(onProgress) {
  const cfg = hostEngineUI.get();
  if (cfg.type === 'none') throw new Error('请先在页面底部“主控 AI”里选择一个 AI 引擎');
  const key = JSON.stringify(cfg);
  if (hostEngine && hostEngineKey === key && hostEngine.ready) return hostEngine;
  hostEngine = new Engine(cfg);
  hostEngineKey = key;
  await hostEngine.init(onProgress);
  return hostEngine;
}

async function summarize(job) {
  const { tasks, outputs } = goodOutputs(job);
  const st = jobStats(job);
  const vr0 = verdictStats(job);
  const head = `<p class="muted">已完成 ${st.done}/${st.total}，合格 ${st.ok}${st.fail ? '，失败/不合格 ' + st.fail : ''}${st.lowq ? '，质检打回 ' + st.lowq + ' 次（不合格结果不参与汇总）' : ''}${st.done < st.total ? '（任务还没全部完成，以下是目前的汇总）' : ''}</p>${vr0 ? verdictHtml(vr0) : ''}`;

  if (job.kind === 'js') {
    const text = jsSummaryText(job, tasks, outputs);
    showSummary(job, head + `<pre class="summary">${esc(text)}</pre>
      <div class="btns"><button class="sm" id="sum-copy">复制</button><button class="sm primary" id="sum-report">📑 生成完整分析报告</button></div>`);
    $('#sum-copy').onclick = () => copyText(text);
    $('#sum-report').onclick = () => openReport(job);
    return;
  }
  return summarizeAi(job, tasks, head);
}

function jsSummaryText(job, tasks, outputs) {
    let text;
    try {
      if (job.summarize && job.summarize.includes('summarize')) {
        const fn = new Function('outputs', 'tasks', job.summarize + '\nreturn summarize(outputs, tasks);');
        const r = fn(outputs, tasks);
        text = typeof r === 'string' ? r : JSON.stringify(r, null, 2);
      } else {
        const bad = tasks.filter((t) => { const g = t.results.find(isGood); return g && g.out && g.out.pass === false; });
        text = `成功执行 ${outputs.length} 份。\n通过(pass≠false)：${outputs.length - bad.length} 份\n不通过(pass=false)：${bad.length} 份`;
        if (bad.length) text += '\n\n不通过的输入：\n' + bad.slice(0, 100).map((t) => `#${t.i + 1}  ${short(t.input, 200)}  →  ${short(t.results.find(isGood).out, 200)}`).join('\n');
      }
    } catch (e) {
      text = '汇总函数出错：' + e.message;
    }
    return text;
}

// 文献检索结果：去重后的论文列表
function collectPapers(job) {
  const seen = new Set();
  const out = [];
  for (const t of tasksOf(job.id)) {
    const g = t.results.find(isGood);
    if (!g || !g.out || !Array.isArray(g.out.papers)) continue;
    for (const p of g.out.papers) {
      const k = p.pmid || p.doi || p.title;
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push({ ...p, _q: g.out.query, _by: g.name });
    }
  }
  // 证据等级高、被引多的排前面（附加参考资料有长度限制时优先保留）
  const rank = (p) => /荟萃|系统综述/.test(p.level || '') ? 0 : /指南/.test(p.level || '') ? 1 : /随机/.test(p.level || '') ? 2 : /队列|病例对照/.test(p.level || '') ? 3 : 4;
  return out.sort((a, b) => rank(a) - rank(b) || (b.cited || 0) - (a.cited || 0));
}
function paperText(p, absMax = 2500) {
  const abs = String(p.abstract || '');
  return [
    `标题：${p.title}`,
    `引用：${p.citation || `${p.journal || ''}，${p.year || ''}`}`,
    `类型：${p.level || '研究论文'}${p.cited ? `｜被引 ${p.cited} 次` : ''}${p.openAccess ? '｜可免费阅读全文' : ''}`,
    p.mesh && p.mesh.length ? `主题词：${p.mesh.join('; ')}` : '',
    `出处：${p.database || 'Europe PMC'}${p.pmid ? '｜PMID ' + p.pmid : ''}${p.pmcid ? '｜' + p.pmcid : ''}${p.doi ? '｜DOI ' + p.doi : ''}`,
    p.links && p.links.length ? `链接：${p.links.join('  ')}` : '',
    `检索词：${p._q || ''}`,
    `摘要：${abs ? (abs.length > absMax ? abs.slice(0, absMax) + '…' : abs) : '（无摘要）'}`,
  ].filter(Boolean).join('\n');
}

// 把所有成功结果整理成给 AI 看的材料
function buildMaterial(job) {
  const { tasks, outputs } = goodOutputs(job);
  const devs = new Set();
  let items = 0;
  let material;
  if (job.kind === 'js') {
    if (outputs.some((o) => o && Array.isArray(o.papers))) {
      const ps = collectPapers(job);
      ps.forEach((p) => devs.add(p._by));
      items = ps.length;
      material = '【文献检索结果】共 ' + ps.length + ' 篇\n\n' + ps.map(paperText).join('\n\n-----\n\n');
      return { material: items ? material : '', items, devices: devs.size };
    }
    material = '【程序汇总】\n' + jsSummaryText(job, tasks, outputs) + '\n\n【各份结果】\n' + tasks.map((t) => {
      const g = t.results.find(isGood);
      if (!g) return '';
      items++; devs.add(g.name);
      return `#${t.i + 1} 输入 ${short(t.input, 120)} → ${short(g.out, 300)}（${g.name}）`;
    }).filter(Boolean).join('\n');
  } else {
    const vr = verdictStats(job);
    material = (vr ? '【各命题的判断统计（来自合格结果）】\n' + verdictText(vr) + '\n\n=====\n\n' : '') + tasks.map((t) => {
      const oks = t.results.filter(isGood);
      if (!oks.length) return '';
      items++; oks.forEach((r) => devs.add(r.name));
      return `【第 ${t.i + 1} 项：${itemText(job, t)}】\n` + oks.map((r) => `（${r.name}）\n${r.out}`).join('\n\n');
    }).filter(Boolean).join('\n\n-----\n\n');
  }
  return { material: items ? material : '', items, devices: devs.size };
}

async function summarizeAi(job, tasks, head) {
  // AI 任务：主控 AI 汇总，或交给在线设备的 AI 汇总
  const { material } = buildMaterial(job);
  if (!material) return showSummary(job, head + '<p>还没有成功的结果可以汇总。</p>');

  showSummary(job, head + `
    <div class="btns" style="margin-top:0">
      <button class="sm" id="sum-host">用主控 AI 汇总</button>
      <button class="sm" id="sum-dev">交给在线设备的 AI 汇总</button>
      <button class="sm primary" id="sum-report">📑 生成完整分析报告</button>
      <button class="sm ghost" id="sum-raw">只导出原始结果</button>
    </div>
    <div id="sum-status" class="muted mt"></div><pre id="sum-out" class="summary hidden"></pre>
    <div class="btns"><button class="sm hidden" id="sum-copy">复制</button><button class="sm ghost hidden" id="sum-dl">下载 Markdown</button></div>`);
  $('#sum-raw').onclick = () => download(fileName(job, '-原始结果.md'), toMarkdown(job), 'text/markdown');
  $('#sum-report').onclick = () => openReport(job);
  $('#sum-host').onclick = () => summaryByHost(job, material);
  $('#sum-dev').onclick = () => summaryByDevice(job, material);

  if (hostEngineUI.get().type !== 'none') summaryByHost(job, material);
  else if (S.devices.some((d) => d.caps.ai && !d.paused)) summaryByDevice(job, material);
  else sumStatus('主控页没有设置 AI，也没有能运行 AI 的在线设备。请在页面底部“主控 AI”里选择引擎，或让一台设备加载 AI 引擎。', 'bad');
}

function sumStatus(text, cls = 'muted') {
  const s = $('#sum-status');
  if (s) { s.className = cls + ' mt'; s.textContent = text; }
}

function summaryMessage(job, material, maxChars) {
  const clipped = material.length > maxChars ? material.slice(0, maxChars) + '\n…（内容过长，后面部分已截断）' : material;
  const sumPrompt = (job.meta && job.meta.summaryPrompt) || '请汇总下面所有设备的分析结果。';
  const topic = (job.meta && job.meta.topic) || '';
  return `${sumPrompt}\n\n${topic ? '【原始问题】\n' + topic + '\n\n' : ''}【各设备结果】\n${clipped}`;
}

function showSummaryText(job, text, by) {
  if (!S.modal || S.modal.jobId !== job.id) return;
  S.modal.waitFor = null;
  sumStatus('由 ' + by + ' 汇总', 'ok');
  const out = $('#sum-out'); out.textContent = text; out.classList.remove('hidden');
  $('#sum-copy').classList.remove('hidden'); $('#sum-dl').classList.remove('hidden');
  $('#sum-copy').onclick = () => copyText(text);
  $('#sum-dl').onclick = () => download(fileName(job, '-汇总.md'), `# ${jobName(job)} · 汇总\n\n${text}\n\n---\n\n${toMarkdown(job)}`, 'text/markdown');
}

async function summaryByHost(job, material) {
  if (hostEngineUI.get().type === 'none') return sumStatus('请先在页面底部“主控 AI”里选择一个引擎，或点“交给在线设备的 AI 汇总”。', 'bad');
  $('#sum-out').classList.add('hidden');
  sumStatus('正在准备主控 AI…');
  try {
    const eng = await getHostEngine((txt, p) => sumStatus(`加载模型 ${Math.round((p || 0) * 100)}%：${txt}`));
    sumStatus(`主控 AI（${eng.label()}）正在汇总…`);
    const text = await eng.chat(job.system, summaryMessage(job, material, eng.maxInputChars), { temperature: 0.3, maxTokens: 2048 });
    showSummaryText(job, text, '主控 AI · ' + eng.label());
  } catch (e) {
    hostEngine = null;
    const canDev = S.devices.some((d) => d.caps.ai && !d.paused);
    sumStatus('主控 AI 汇总失败：' + e.message + (canDev ? '\n→ 可以点上面的“交给在线设备的 AI 汇总”。' : ''), 'bad');
  }
}

function summaryByDevice(job, material) {
  const aiDevs = S.devices.filter((d) => d.caps.ai && !d.paused);
  if (!aiDevs.length) return sumStatus('没有能运行 AI 的在线设备。请让一台设备在节点页加载 AI 引擎。', 'bad');
  if (!S.conn || !S.conn.open) return sumStatus('还没连上服务器', 'bad');
  const hasApi = aiDevs.some((d) => d.caps.big);
  const msg = summaryMessage(job, material, hasApi ? 60000 : 5000);
  $('#sum-out').classList.add('hidden');
  S.modal.waitFor = { since: Date.now() };
  S.conn.send({
    type: 'addJob',
    job: {
      title: `汇总#${job.no} ${job.title}`, kind: 'ai', system: job.system, prompt: msg,
      temperature: 0.3, maxTokens: 2048, redundancy: 1, timeout: 900,
      meta: { summaryOf: job.id, bigctx: true, topic: (job.meta && job.meta.topic) || '', desc: '汇总任务 ' + jobName(job) + ' 的结果' },
    },
    inputs: [''],
  });
  sumStatus(`已交给在线设备处理${hasApi ? '（优先用在线 API 的设备）' : '（只有浏览器小模型设备，内容已截短）'}，请稍候…`);
}

// 等设备汇总结果回来
function checkSummaryWait() {
  const m = S.modal;
  if (!m || m.kind !== 'summary' || !m.waitFor) return;
  const sj = [...S.jobs.values()].filter((j) => j.meta && j.meta.summaryOf === m.jobId && j.created >= m.waitFor.since - 10000).sort((a, b) => b.created - a.created)[0];
  if (!sj) return;
  const t = tasksOf(sj.id)[0];
  if (!t) return;
  const job = S.jobs.get(m.jobId);
  if (t.done) {
    const g = t.results.find(isGood);
    if (g) showSummaryText(job, g.out, '设备 ' + g.name);
    else { m.waitFor = null; sumStatus('设备汇总失败：' + (t.results[0] && t.results[0].err), 'bad'); }
  } else if (Object.keys(t.assigned).length) sumStatus('设备正在汇总…');
}

// ───────── 完整分析报告 ─────────
const REP = {}; // jobId -> {running, log:[], steps}
const waiters = [];

function waitForJob(match, onProgress) {
  return new Promise((resolve) => { waiters.push({ match, resolve, onProgress }); checkWaiters(); });
}
function checkWaiters() {
  for (const w of [...waiters]) {
    const j = [...S.jobs.values()].find(w.match);
    if (!j) continue;
    const ts = tasksOf(j.id);
    if (!ts.length) continue;
    const done = ts.filter((t) => t.done).length;
    w.onProgress && w.onProgress(done, ts.length, ts);
    if (done === ts.length) { waiters.splice(waiters.indexOf(w), 1); w.resolve(ts); }
  }
}

function repLog(job, text, cls = '') {
  const r = REP[job.id];
  if (!r) return;
  r.status = { text, cls };
  if (S.modal && S.modal.kind === 'report' && S.modal.jobId === job.id) {
    const el = $('#rep-status');
    if (el) { el.className = 'rep-status ' + cls; el.textContent = text; }
  }
}

function openReport(job) {
  useReportKind(job);
  S.modal = { kind: 'report', jobId: job.id };
  openModal('分析报告 · ' + jobName(job));
  let saved = store.get('qs.report.' + job.id);
  if (saved && !saved.cleaned) {
    // 旧报告：按章节清理 AI 复读内容后重新保存
    saved = { ...saved, md: saved.md.split(/(?=\n## )/).map((part) => removeRepeats(part)).join('\n\n'), cleaned: true };
    store.set('qs.report.' + job.id, saved);
  }
  const running = REP[job.id] && REP[job.id].running;
  const aiDevs = S.devices.filter((d) => d.caps.ai && !d.paused);
  const hostOk = hostEngineUI.get().type !== 'none';
  const { items, devices } = buildMaterial(job);
  $('#m-body').innerHTML = `
    <div class="rep-intro">
      <p>根据本任务收集到的 <b>${items}</b> 项结果（来自 ${devices} 台设备），按以下结构写一份完整报告：</p>
      <ol class="small">${REPORT_SECTIONS.map((x) => `<li>${esc(x.title.replace(/^.、/, ''))}</li>`).join('')}<li><b>总结报告</b>：目前分析结果、可能情况、具体怎么安排、具体怎么解决、风险与应对、待验证问题</li></ol>
      <div class="btns">
        <button class="sm ${aiDevs.length >= 2 || !hostOk ? 'primary' : ''}" id="rep-dev" ${running || !items ? 'disabled' : ''}>交给在线设备并行生成（${aiDevs.length} 台可用）</button>
        <button class="sm ${hostOk && aiDevs.length < 2 ? 'primary' : ''}" id="rep-host" ${running || !items ? 'disabled' : ''}>用主控 AI 生成${hostOk ? '' : '（未设置）'}</button>
      </div>
      <p class="hint">设备并行：前五章分给多台设备同时写，再由一台设备写总结，较快。浏览器小模型写长报告质量有限，建议至少一台设备或主控用在线 API。生成过程中可以关掉这个窗口，完成后任务卡上会显示“已生成”。</p>
    </div>
    <div id="rep-status" class="rep-status ${running && REP[job.id].status ? REP[job.id].status.cls : ''}">${running && REP[job.id].status ? esc(REP[job.id].status.text) : ''}</div>
    <div id="rep-view"></div>`;
  $('#rep-dev').onclick = () => generateReport(job, 'device');
  $('#rep-host').onclick = () => generateReport(job, 'host');
  if (saved) showReport(job, saved);
  if (!items) repStatusText('还没有成功的结果，无法生成报告。', 'bad');
}
function repStatusText(text, cls) { const el = $('#rep-status'); if (el) { el.className = 'rep-status ' + cls; el.textContent = text; } }

function showReport(job, rep) {
  if (!S.modal || S.modal.kind !== 'report' || S.modal.jobId !== job.id) return;
  const title = '分析报告：' + jobName(job);
  $('#rep-view').innerHTML = `
    <div class="btns">
      <button class="sm" id="rep-copy">复制 Markdown</button>
      <button class="sm" id="rep-md">下载 Markdown</button>
      <button class="sm" id="rep-doc">下载 Word</button>
      <button class="sm" id="rep-print">打印 / 另存为 PDF</button>
      <button class="sm ghost" id="rep-full">下载（含原始材料附录）</button>
      <span class="muted small">生成于 ${new Date(rep.at).toLocaleString()} · ${esc(rep.by)}</span>
    </div>
    <article class="report">${reportHtmlDoc(title, rep.md).replace(/^[\s\S]*<body>|<\/body>[\s\S]*$/g, '')}</article>`;
  $('#rep-copy').onclick = () => copyText(rep.md);
  $('#rep-md').onclick = () => download(fileName(job, '-分析报告.md'), rep.md, 'text/markdown');
  $('#rep-full').onclick = () => download(fileName(job, '-分析报告-含附录.md'), rep.md + '\n\n---\n\n# 附录：原始材料\n\n' + toMarkdown(job), 'text/markdown');
  $('#rep-doc').onclick = () => download(fileName(job, '-分析报告.doc'), reportHtmlDoc(title, rep.md), 'application/msword');
  $('#rep-print').onclick = () => {
    const w = window.open('', '_blank');
    if (!w) return toast('浏览器拦截了弹出窗口，请允许后重试');
    w.document.write(reportHtmlDoc(title, rep.md));
    w.document.close();
    setTimeout(() => w.print(), 400);
  };
}

// 判断型问题用“正反资料”结构；梳理 / 比较 / 方案型问题用“分方面梳理 + 总览表”结构
let REPORT_SECTIONS = RS_JUDGE, SUMMARY_SECTION = SUM_JUDGE;
function useReportKind(job) {
  const m = job.meta || {};
  const judge = job.kind === 'js' || (m.props && m.props.length > 0) || !m.qtype || m.qtype === '判断';
  REPORT_SECTIONS = judge ? RS_JUDGE : REPORT_SECTIONS_DESC;
  SUMMARY_SECTION = judge ? SUM_JUDGE : SUMMARY_SECTION_DESC;
}

async function generateReport(job, via) {
  useReportKind(job);
  const { material, items, devices } = buildMaterial(job);
  if (!items) return;
  const topic = (job.meta && job.meta.topic) || '';
  const system = (job.system || '你是严谨的分析专家，用简体中文写作。') + REPORT_SYSTEM_SUFFIX;
  const aiDevs = S.devices.filter((d) => d.caps.ai && !d.paused);
  if (via === 'device' && !aiDevs.length) return repStatusText('没有能运行 AI 的在线设备。请让设备在节点页加载 AI 引擎，或改用主控 AI。', 'bad');
  if (via === 'host' && hostEngineUI.get().type === 'none') return repStatusText('请先在页面底部“主控 AI”里选择引擎。', 'bad');
  if (via === 'device' && (!S.conn || !S.conn.open)) return repStatusText('还没连上服务器', 'bad');

  REP[job.id] = { running: true };
  $$('#rep-dev, #rep-host').forEach((b) => (b.disabled = true));
  scheduleRender();
  const sections = {};
  let by = '';
  try {
    if (via === 'host') {
      const eng = await getHostEngine((txt, p) => repLog(job, `加载主控模型 ${Math.round((p || 0) * 100)}%：${txt}`));
      by = '主控 AI · ' + eng.label();
      const clip = eng.maxInputChars;
      const mat = material.length > clip ? material.slice(0, clip) + '\n…（材料过长已截断）' : material;
      const ctx = { title: job.title, topic, material: mat, deviceCount: devices, itemCount: items };
      for (let k = 0; k < REPORT_SECTIONS.length; k++) {
        const sec = REPORT_SECTIONS[k];
        repLog(job, `第 ${k + 1}/6 步：正在写「${sec.title}」…`);
        sections[sec.key] = await eng.chat(system, sectionPrompt(ctx, sec.task), { temperature: 0.4, maxTokens: 2000 });
      }
      repLog(job, '第 6/6 步：正在写「六、总结报告」…');
      const prev = REPORT_SECTIONS.map((x) => `## ${x.title}\n\n${sections[x.key]}`).join('\n\n');
      sections.final = await eng.chat(system, summaryPrompt({ title: job.title, topic }, prev.length > clip ? prev.slice(0, clip) : prev, SUMMARY_SECTION.task), { temperature: 0.3, maxTokens: 3000 });
    } else {
      const hasApi = aiDevs.some((d) => d.caps.big);
      const clip = hasApi ? 50000 : 4000;
      const mat = material.length > clip ? material.slice(0, clip) + '\n…（材料过长已截断）' : material;
      const ctx = { title: job.title, topic, material: mat, deviceCount: devices, itemCount: items };
      const rid = Date.now().toString(36);
      // 第一步：五个分析章节，分给多台设备并行
      S.conn.send({
        type: 'addJob',
        job: {
          title: `报告#${job.no} ${job.title} · 分析章节`, kind: 'ai', system,
          prompt: sectionPrompt(ctx, '{{item}}'),
          temperature: 0.4, maxTokens: 2000, redundancy: 1, timeout: 900,
          meta: { reportOf: job.id, rid, phase: 1, bigctx: true, desc: `为 ${jobName(job)} 生成报告的前五章（多台设备并行）` },
        },
        inputs: REPORT_SECTIONS.map((x) => `【${x.title}】\n${x.task}`),
      });
      repLog(job, '第 1 步：前五章已分给在线设备并行撰写…');
      const ts = await waitForJob((j) => j.meta && j.meta.rid === rid && j.meta.phase === 1, (d, n, list) => {
        const who = list.map((t) => Object.keys(t.assigned).length ? `第${t.i + 1}章进行中` : t.done ? `第${t.i + 1}章✓` : `第${t.i + 1}章等待`).join(' · ');
        repLog(job, `第 1 步：分析章节 ${d}/${n} 完成（${who}）`);
      });
      const names = new Set();
      ts.forEach((t, k) => {
        const g = t.results.find(isGood);
        if (g) names.add(g.name);
        sections[REPORT_SECTIONS[k].key] = g ? g.out : `（本章生成失败：${t.results[0] ? t.results[0].err : '未知原因'}）`;
      });
      // 第二步：总结报告
      const prev = REPORT_SECTIONS.map((x) => `## ${x.title}\n\n${sections[x.key]}`).join('\n\n');
      S.conn.send({
        type: 'addJob',
        job: {
          title: `报告#${job.no} ${job.title} · 总结报告`, kind: 'ai', system,
          prompt: summaryPrompt({ title: job.title, topic }, prev.length > clip ? prev.slice(0, clip) : prev, SUMMARY_SECTION.task),
          temperature: 0.3, maxTokens: 3000, redundancy: 1, timeout: 900,
          meta: { reportOf: job.id, rid, phase: 2, bigctx: true, desc: `为 ${jobName(job)} 写总结报告` },
        },
        inputs: [''],
      });
      repLog(job, '第 2 步：正在写「六、总结报告」…');
      const fs = await waitForJob((j) => j.meta && j.meta.rid === rid && j.meta.phase === 2, () => {});
      const g = fs[0].results.find((r) => r.ok);
      if (g) names.add(g.name);
      sections.final = g ? g.out : `（总结报告生成失败：${fs[0].results[0] ? fs[0].results[0].err : '未知原因'}）`;
      by = '设备并行 · ' + [...names].join('、');
    }

    const now = new Date();
    const md = [
      `# 分析报告：${jobName(job)}`,
      '',
      `> 生成时间：${now.toLocaleString()} ｜ 材料：${items} 项结果，来自 ${devices} 台设备 ｜ 撰写：${by}`,
      topic ? `>\n> 原始问题：${topic.replace(/\s+/g, ' ')}` : '',
      '',
      ...REPORT_SECTIONS.map((x) => `## ${x.title}\n\n${sections[x.key]}\n`),
      `## ${SUMMARY_SECTION.title}\n\n${sections.final}\n`,
    ].join('\n');
    const rep = { md, at: Date.now(), by, cleaned: true };
    store.set('qs.report.' + job.id, rep);
    REP[job.id] = { running: false };
    repLog(job, '');
    toast(`报告已生成：${jobName(job)}`, 4000);
    if (S.modal && S.modal.kind === 'report' && S.modal.jobId === job.id) { openReport(job); }
    scheduleRender();
    return rep;
  } catch (e) {
    REP[job.id] = { running: false, error: e.message };
    repStatusText('生成报告失败：' + e.message, 'bad');
    $$('#rep-dev, #rep-host').forEach((b) => (b.disabled = false));
    if (via === 'host') hostEngine = null;
    scheduleRender();
    return null;
  }
}

function toMarkdown(job) {
  const tasks = tasksOf(job.id);
  let md = `# ${jobName(job)}\n\n- 类型：${job.kind === 'ai' ? 'AI 分析' : '程序检验'}\n- 创建：${new Date(job.created).toLocaleString()}\n- 份数：${tasks.length}\n${job.meta && job.meta.desc ? '- 说明：' + job.meta.desc + '\n' : ''}`;
  if (job.meta && job.meta.topic) md += `\n## 问题\n\n${job.meta.topic}\n`;
  md += '\n## 结果\n';
  for (const t of tasks) {
    md += `\n### #${t.i + 1} ${short(itemText(job, t), 100)}\n`;
    if (!t.results.length) md += '\n（未完成）\n';
    for (const r of t.results) {
      md += `\n**${r.name}**（${fmtMs(r.ms)}）${r.ok ? '' : ' ❌'}\n\n`;
      md += r.ok ? (typeof r.out === 'string' ? r.out : '```json\n' + JSON.stringify(r.out, null, 2) + '\n```') : '错误：' + r.err;
      md += '\n';
    }
  }
  return md;
}

// ───────── 发布任务表单 ─────────
$$('.tab').forEach((b) => b.onclick = () => {
  $$('.tab').forEach((x) => x.classList.toggle('active', x === b));
  $('#form-js').classList.toggle('hidden', b.dataset.tab !== 'js');
  $('#form-ai').classList.toggle('hidden', b.dataset.tab !== 'ai');
});

// 程序检验
$('#js-tpl').innerHTML = JS_TEMPLATES.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
function applyJsTpl(id) {
  const t = JS_TEMPLATES.find((x) => x.id === id);
  $('#js-title').value = t.title;
  $('#js-code').value = t.code;
  $('#js-sum').value = t.summarize || '';
  $('#js-mode').value = t.mode;
  $('#js-from').value = t.from ?? 1;
  $('#js-to').value = t.to ?? 100000;
  $('#js-chunk').value = t.chunk ?? 10000;
  $('#js-lines').value = t.lines ?? '';
  $('#js-count').value = t.count ?? 20;
  $('#js-timeout').value = t.timeout ?? 60;
  jsModeShow();
}
function jsModeShow() {
  const m = $('#js-mode').value;
  $$('[data-mode]').forEach((d) => d.classList.toggle('hidden', d.dataset.mode !== m));
  jsPreview();
}
function jsInputs() {
  const m = $('#js-mode').value;
  if (m === 'range') {
    const from = Math.floor(+$('#js-from').value), to = Math.floor(+$('#js-to').value), chunk = Math.max(1, Math.floor(+$('#js-chunk').value));
    if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return [];
    const out = [];
    for (let a = from; a <= to && out.length <= 5000; a += chunk) out.push({ from: a, to: Math.min(to, a + chunk - 1) });
    return out;
  }
  if (m === 'lines') {
    return $('#js-lines').value.split('\n').map((s) => s.trim()).filter(Boolean).map((s) => { try { return JSON.parse(s); } catch { return s; } });
  }
  const n = Math.min(5000, Math.max(1, Math.floor(+$('#js-count').value || 1)));
  return Array.from({ length: n }, (_, i) => ({ i }));
}
function jsDesc(n) {
  const m = $('#js-mode').value;
  const tpl = $('#js-tpl').selectedOptions[0].text;
  if (m === 'range') return `${tpl} · 区间 ${(+$('#js-from').value).toLocaleString()} ~ ${(+$('#js-to').value).toLocaleString()} · 每份 ${(+$('#js-chunk').value).toLocaleString()} · 共 ${n} 份`;
  if (m === 'lines') return `${tpl} · ${n} 个输入：${short($('#js-lines').value.split('\n').filter(Boolean).slice(0, 5).join(', '), 60)}`;
  return `${tpl} · 重复 ${n} 份`;
}
function jsPreview() {
  const n = jsInputs().length;
  $('#js-preview').textContent = n > 5000 ? '超过 5000 份，请把“每份大小”调大' : `将拆成 ${n} 份`;
}
$('#js-tpl').onchange = (e) => applyJsTpl(e.target.value);
$('#js-mode').onchange = jsModeShow;
['#js-from', '#js-to', '#js-chunk', '#js-lines', '#js-count'].forEach((s) => $(s).addEventListener('input', jsPreview));
applyJsTpl(JS_TEMPLATES[0].id);

$('#form-js').onsubmit = (e) => {
  e.preventDefault();
  const inputs = jsInputs();
  if (!inputs.length) return toast('没有输入');
  if (inputs.length > 5000) return toast('一个任务最多 5000 份');
  const code = $('#js-code').value;
  try { new Function(code); } catch (err) { return toast('程序有语法错误：' + err.message, 5000); }
  publish({
    title: $('#js-title').value.trim() || '程序检验', kind: 'js', code,
    summarize: $('#js-sum').value,
    meta: { desc: jsDesc(inputs.length) },
    redundancy: +$('#js-red').value || 1,
    timeout: +$('#js-timeout').value || 60,
  }, inputs);
};

// AI 分析
$('#ai-tpl').innerHTML = AI_TEMPLATES.map((t) => `<option value="${t.id}">${esc(t.name)}</option>`).join('');
let aiTitleTouched = false;
let aiTplTitle = '';
function autoAiTitle() {
  if (aiTitleTouched) return;
  const topic = $('#ai-topic').value.trim().replace(/\s+/g, ' ');
  $('#ai-title').value = aiTplTitle + (topic ? '：' + (topic.length > 20 ? topic.slice(0, 20) + '…' : topic) : '');
}
$('#ai-title').addEventListener('input', () => (aiTitleTouched = $('#ai-title').value.trim() !== ''));
$('#ai-topic').addEventListener('input', autoAiTitle);
function applyAiTpl(id) {
  const t = AI_TEMPLATES.find((x) => x.id === id);
  aiTplTitle = t.title; aiTitleTouched = false;
  $('#ai-topic').value = t.topic;
  $('#ai-split').value = t.split;
  $('#ai-count').value = t.count ?? 5;
  $('#ai-items').value = t.items;
  $('#ai-system').value = t.system;
  $('#ai-prompt').value = t.prompt;
  $('#ai-sumprompt').value = t.summaryPrompt;
  $('#ai-maxtok').value = t.maxTokens ?? 1024;
  $('#ai-tier').value = t.tier || 'any';
  $('#ai-props').value = t.id === 'theory' ? t.topic : '';
  $('#split-result').classList.add('hidden');
  $('#split-status').textContent = '';
  autoAiTitle();
  aiSplitShow();
}
function aiSplitShow() {
  const sp = $('#ai-split').value;
  $$('[data-split]').forEach((d) => d.classList.toggle('hidden', (d.dataset.split === 'repeat') !== (sp === 'repeat')));
  aiPreview();
}
function aiInputs() {
  const sp = $('#ai-split').value;
  if (sp === 'repeat') return Array.from({ length: Math.min(500, Math.max(1, Math.floor(+$('#ai-count').value || 1))) }, () => '');
  const raw = $('#ai-items').value.replace(/\r/g, '');
  const parts = sp === 'blank' ? raw.split(/\n\s*\n/) : raw.split('\n');
  return parts.map((s) => s.trim()).filter(Boolean);
}
function aiPreview() { $('#ai-preview').textContent = `将拆成 ${aiInputs().length} 项`; }
$('#ai-tpl').onchange = (e) => applyAiTpl(e.target.value);
$('#ai-split').onchange = aiSplitShow;
['#ai-items', '#ai-count'].forEach((s) => $(s).addEventListener('input', aiPreview));
applyAiTpl(AI_TEMPLATES[0].id);

const SPLIT_SYS = '你是严谨的科研方法学和医学专家，擅长分析提问者的真实意图，把问题拆解成可以判断真假的命题和互不重复的分析角度。用简体中文。';
function splitPrompt(topic, strict = false) {
  return `【提问者的问题】
${topic}

请完成以下几件事：
1. 判断问题类型，只能是以下四种之一：判断型（判断某个说法对不对、是否成立）、梳理型（梳理事实、经过、时间线、介绍某个事物）、比较型（比较几个对象的异同优劣）、方案型（问怎么做、怎么解决）。
2. 找出问题里最关键的概念，说明提问者真正想知道什么。注意区分容易混淆的意思，例如“有关系”和“必然导致”是两回事。
3. 只有判断型问题才写命题：把问题改写成 1~3 个可以判断真假的陈述句。其他类型的问题，命题写“无”。
4. 围绕提问者真正关心的内容，设计 4~8 个分析角度，每个角度写清楚要回答的具体问题，角度之间不要重复。梳理型问题可以按时期、方面或线索来分角度。
5. 只有医学、生命科学、健康类问题才写 3~6 组英文文献检索词（每组 2~5 个英文单词）；其他问题检索词写“无”。

严格按下面的格式输出，每项单独一行，行首的标签照写，不要加编号、不要加粗、不要输出其他内容：
问题类型：判断型 / 梳理型 / 比较型 / 方案型（选一个）
关键概念：……
真正想知道：……
命题：……（判断型写 1~3 行；其他类型只写一行“命题：无”）
角度：角度名称｜这个角度要回答的具体问题（4~8 行，每个角度一行）
检索词：……（医学问题写 3~6 行英文；其他问题写一行“检索词：无”）${strict ? '\n\n注意：上一次的输出不符合要求。这次只输出上面这些带标签的行，第一行必须以“问题类型：”开头，角度至少写 4 行，不要复述题目要求。' : ''}`;
}

// 解析拆题结果：优先读逐行格式；AI 仍输出 JSON 时自动修复常见错误再读
function parseSplit(text) {
  const raw = String(text || '');
  const d = { type: '', core: '', intent: '', props: [], angles: [], keywords: [] };
  for (let line of raw.split('\n')) {
    line = line.trim().replace(/^[-*#>\d.、)\s]+/, '').replace(/\*\*/g, '').trim();
    const m = line.match(/^(问题类型|关键概念|真正想知道|提问者真正想知道|命题|角度|分析角度|检索词|关键词)\s*[A-Za-z0-9]*\s*[：:]\s*(.+)$/);
    if (!m) continue;
    const v = m[2].trim();
    if (m[1] === '问题类型') d.type = (v.match(/判断|梳理|比较|方案/) || [''])[0];
    else if (m[1] === '关键概念') d.core = v;
    else if (/想知道/.test(m[1])) d.intent = v;
    else if (m[1] === '命题') { if (!/^无[。.]?$/.test(v)) d.props.push(v); }
    else if (/角度/.test(m[1])) d.angles.push(v.replace(/\s*[|｜]\s*/, '：'));
    else if (!/^无[。.]?$/.test(v)) d.keywords.push(v);
  }
  if (splitOk(d)) return finishSplit(d);

  // 兜底：JSON 格式（自动修复中文引号、代码块、多余逗号）
  let j = null;
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    let t = raw.slice(start, end + 1)
      .replace(/[“”]/g, '"').replace(/[‘’]/g, "'")
      .replace(/,\s*([}\]])/g, '$1');
    try { j = JSON.parse(t); } catch {
      try { j = JSON.parse(fixInnerQuotes(t)); } catch { j = null; }
    }
  }
  if (j) {
    d.core = String(j.core || '');
    d.intent = String(j.intent || '');
    d.props = Array.isArray(j.propositions) ? j.propositions.map(String) : [];
    d.angles = (Array.isArray(j.angles) ? j.angles : []).map((a) => typeof a === 'string' ? a : `${a.title || ''}：${a.focus || ''}`);
    d.keywords = Array.isArray(j.keywords) ? j.keywords.map(String) : [];
    if (splitOk(d)) return finishSplit(d);
  }
  const echo = /最关键的概念是什么|关键点是什么|问题是关于什么/.test(raw);
  const err = new Error(echo
    ? '这个 AI 没看懂拆题要求，只是在复述题目（这是小模型的典型表现）。请把主控 AI 换成在线 API（ChatAnywhere / DeepSeek）再拆题'
    : `AI 的输出不完整：找到 ${d.angles.length} 个角度、${d.props.length} 个命题（至少需要 3 个角度）`);
  err.raw = raw;
  throw err;
}

// 字符串里夹着没转义的英文双引号：逐字判断，后面紧跟 , : } ] 的才算字符串结束，其余换成中文引号
function fixInnerQuotes(t) {
  let out = '';
  let inStr = false;
  let open = true;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '\\' && inStr) { out += c + (t[i + 1] || ''); i++; continue; }
    if (c !== '"') { out += c; continue; }
    if (!inStr) { inStr = true; out += c; continue; }
    const rest = t.slice(i + 1).match(/^\s*(.)/);
    if (!rest || /[,:}\]]/.test(rest[1])) { inStr = false; out += c; continue; }
    out += open ? '“' : '”';
    open = !open;
  }
  return out;
}

function splitOk(d) {
  if (d.angles.length < 3) return false;
  if (d.type === '判断' || (!d.type && d.props.length)) return d.props.length > 0;
  return true; // 梳理型 / 比较型 / 方案型：不需要命题
}

function finishSplit(d) {
  const props = d.props.map((x) => x.trim()).filter(Boolean).slice(0, 6);
  const angles = d.angles.map((x) => x.replace(/^：|：$/g, '').trim()).filter(Boolean).slice(0, 12);
  const keywords = d.keywords.map((x) => x.trim()).filter((x) => /[a-z]/i.test(x)).slice(0, 8);
  return { type: d.type || (props.length ? '判断' : '梳理'), core: d.core, intent: d.intent, props, angles, keywords };
}

const isStrongCfg = (c) => c.type === 'api' || (c.type === 'webllm' && /(4B|7B|8B)/.test(c.model || ''));

// 拆题按钮旁边提示：这次会用哪个 AI 拆题
function splitWho() {
  const c = hostEngineUI.get();
  const sd = S.devices.filter((d) => d.caps.ai && d.caps.strong && !d.paused);
  if (isStrongCfg(c)) return `将由主控 AI（${c.type === 'api' ? (c.apiModel || '在线 API') : c.model}）拆题`;
  if (sd.length) return `将由强模型设备（${sd.map((d) => d.name).join('、')}）拆题`;
  return '⚠ 现在没有强模型，无法拆题：请把底部“主控 AI”改成在线 API，或让用在线 API 的设备加入';
}

// 拆题：优先主控强模型，其次在线的强模型设备
async function splitQuestion(topic, st) {
  const hostCfg = hostEngineUI.get();
  const strongDevs = S.devices.filter((d) => d.caps.ai && d.caps.strong && !d.paused);
  const anyDevs = S.devices.filter((d) => d.caps.ai && !d.paused);
  const hostStrong = isStrongCfg(hostCfg);
  let text, by;
  if (!hostStrong && !strongDevs.length) {
    throw new Error(hostCfg.type === 'webllm'
      ? `拆题需要强模型。现在主控 AI 是浏览器小模型（${hostCfg.model.replace(/-q4f16_1-MLC$/, '')}），在线设备里也没有强模型。请在页面底部“主控 AI”改成“在线 API”（ChatAnywhere 直连 / DeepSeek），或让一台用在线 API 的手机加入`
      : '拆题需要强模型：请在页面底部“主控 AI”设置在线 API（ChatAnywhere 直连 / DeepSeek），或让一台用在线 API 的设备加入');
  }
  if (hostStrong) {
    st('主控 AI 正在拆题…');
    const eng = await getHostEngine((txt, p) => st(`加载主控模型 ${Math.round((p || 0) * 100)}%：${txt}`));
    text = await eng.chat(SPLIT_SYS, splitPrompt(topic), { temperature: 0.3, maxTokens: 1500 });
    by = '主控 AI · ' + eng.label();
    try { return { d: parseSplit(text), by }; } catch (e1) {
      st('拆题格式不对，自动重试一次…');
      const text2 = await eng.chat(SPLIT_SYS, splitPrompt(topic, true), { temperature: 0.1, maxTokens: 1500 });
      try { return { d: parseSplit(text2), by }; } catch (e2) { e2.raw = text2 || text; throw e2; }
    }
  } else {
    if (!S.conn || !S.conn.open) throw new Error('还没连上服务器');
    const sid = 'sp' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
    S.conn.send({ type: 'addJob', job: {
      title: '拆题：' + short(topic, 24), kind: 'ai', system: SPLIT_SYS, prompt: splitPrompt(topic),
      temperature: 0.3, maxTokens: 1500, redundancy: 1, timeout: 600, tier: 'strong',
      meta: { splitId: sid, bigctx: true, desc: '分析问题、生成命题和分析角度' },
    }, inputs: [''] });
    st(`已交给${strongDevs.length ? '强模型' : ''}设备拆题，请稍候…`);
    const ts = await waitForJob((j) => j.meta && j.meta.splitId === sid, () => {});
    const g = ts[0].results.find((r) => r.ok);
    if (!g) throw new Error(ts[0].results[0] ? ts[0].results[0].err : '设备拆题失败');
    text = g.out; by = '设备 ' + g.name;
  }
  return { d: parseSplit(text), by }; // 设备拆题（失败时 parseSplit 会带上原始输出）
}

let lastSplit = null;
async function doSplit() {
  const topic = $('#ai-topic').value.trim();
  if (!topic) return toast('请先填写问题');
  const st = (t, cls = '') => { $('#split-status').className = 'rep-status ' + cls; $('#split-status').textContent = t; };
  const btn = $('#btn-split');
  btn.disabled = true;
  try {
    const { d, by } = await splitQuestion(topic, st);
    lastSplit = { topic, type: d.type };
    $('#ai-props').value = d.props.join('\n');
    $('#ai-items').value = d.angles.join('\n');
    $('#ai-split').value = 'lines';
    aiSplitShow();
    $('#split-result').innerHTML = `
      <div><b>关键概念：</b>${esc(d.core)}</div>
      <div><b>提问者真正想知道：</b>${esc(d.intent)}</div>
      <div><b>问题类型：</b>${esc(d.type)}型${d.props.length ? '' : '（不需要判断对错，直接按角度分析整理）'}</div>
      ${d.props.length ? `<div><b>要判断的命题：</b>${d.props.map((p, k) => `<span class="pill">${String.fromCharCode(65 + k)}</span> ${esc(p)}`).join('　')}</div>` : ''}
      <div><b>分析角度：</b>${d.angles.length} 个，已填入下面的“拆分项”</div>
      ${d.keywords.length ? `<div class="kw-row"><b>文献检索词：</b>${d.keywords.map((k) => `<span class="pill">${esc(k)}</span>`).join(' ')}
        <button type="button" class="sm" id="btn-collect">📚 先派设备检索文献（手机也能做）</button></div>` : ''}
      <div class="small muted">由 ${esc(by)} 拆题。请检查命题和角度是否符合你的意思，可以直接修改，然后点“发布任务”。</div>`;
    $('#split-result').classList.remove('hidden');
    const bc = $('#btn-collect');
    if (bc) bc.onclick = () => collectLiterature(d.keywords, topic);
    st('');
  } catch (e) {
    st('拆题失败：' + e.message, 'bad');
    if (e.raw) {
      $('#split-result').innerHTML = `<details open><summary>AI 的原始输出（可以看看它写了什么）</summary><pre>${esc(String(e.raw).slice(0, 3000))}</pre></details>
        <div class="small muted">可以再点一次“AI 拆题”，或者手动在下面填写“要判断的命题”和“拆分项”后发布。</div>`;
      $('#split-result').classList.remove('hidden');
    }
  } finally {
    btn.disabled = false;
  }
}
$('#btn-split').onclick = doSplit;

// 导入资料：把已完成任务的结果作为拆分项或参考资料
function refreshImportList() {
  const sel = $('#ai-import');
  if (!sel) return;
  const cur = sel.value;
  const jobs = [...S.jobs.values()].filter((j) => !(j.meta && (j.meta.splitId || j.meta.reportOf || j.meta.summaryOf)))
    .filter((j) => tasksOf(j.id).some((t) => t.results.some(isGood))).sort((a, b) => b.created - a.created);
  const html = '<option value="">（选择一个已完成的任务）</option>' + jobs.map((j) => `<option value="${j.id}">${esc(jobName(j))}</option>`).join('');
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; sel.value = cur; }
}
function importItems(job) {
  if (job.kind === 'js') {
    const ps = collectPapers(job);
    if (ps.length) return ps.map(paperText);
    return tasksOf(job.id).map((t) => { const g = t.results.find(isGood); return g ? `输入：${short(t.input, 200)}\n结果：${short(g.out, 800)}` : ''; }).filter(Boolean);
  }
  return tasksOf(job.id).map((t) => { const g = t.results.find(isGood); return g ? `【${itemText(job, t)}】\n${g.out}` : ''; }).filter(Boolean);
}
$('#btn-import-items').onclick = () => {
  const job = S.jobs.get($('#ai-import').value);
  if (!job) return toast('请先选择一个任务');
  const items = importItems(job).map((x) => x.replace(/\n\s*\n/g, '\n'));
  $('#ai-split').value = 'blank';
  $('#ai-items').value = items.join('\n\n');
  aiSplitShow();
  toast(`已导入 ${items.length} 项（每项之间空一行）`);
};
$('#btn-import-ref').onclick = () => {
  const job = S.jobs.get($('#ai-import').value);
  if (!job) return toast('请先选择一个任务');
  const { material } = buildMaterial(job);
  const text = material.length > 15000 ? material.slice(0, 15000) + '\n…（资料过长，已截断）' : material;
  $('#ai-ref').value = ($('#ai-ref').value.trim() ? $('#ai-ref').value.trim() + '\n\n' : '') + `（来自任务 ${jobName(job)}）\n` + text;
  toast('已作为参考资料附加');
};

// 用文献检索模板派一个“资料收集”任务（所有能跑程序的设备都能接，包括手机）
function collectLiterature(keywords, topic) {
  const tpl = JS_TEMPLATES.find((x) => x.id === 'europepmc');
  if (!S.devices.some((d) => d.caps.js && !d.paused)) return toast('没有在线设备能做检索');
  publish({
    title: '文献检索：' + short(topic, 20), kind: 'js', code: tpl.code, summarize: tpl.summarize,
    redundancy: 1, timeout: 60,
    meta: { desc: `为“${short(topic, 40)}”检索文献 · ${keywords.length} 组检索词：${keywords.join('；')}`, topic },
  }, keywords);
  toast('已派设备检索文献。完成后在“导入资料”里选它，作为参考资料附加，再发布分析任务', 6000);
}

// 自动附加在提示词后面的“逐条判断”要求
function verdictBlock(props) {
  return `

【需要你判断的命题】
${props.map((p, k) => `${String.fromCharCode(65 + k)}. ${p}`).join('\n')}

【输出要求】先写分析正文。最后单独一行写“【判断】”，下面每个命题写一行，格式为“字母：结论｜把握度：数字”。
结论只能从“成立”“部分成立”“不成立”“证据不足”这四个词里选一个，只写一个词，不要把几个选项都写上；把握度写 0 到 100 之间的整数。
格式示意（X 是示意字母，请换成 ${props.map((_, k) => String.fromCharCode(65 + k)).join('、')}，结论按你的分析填写）：
X：不成立｜把握度：35`;
}

$('#form-ai').onsubmit = (e) => {
  e.preventDefault();
  const inputs = aiInputs();
  const tplId = $('#ai-tpl').value;
  const topic = $('#ai-topic').value.trim();
  let props = $('#ai-props').value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 6);
  if (tplId === 'smart' && !inputs.length) return toast('请先点“🧠 AI 拆题”，或自己在“拆分项”里填写分析角度', 4000);
  if (!inputs.length) return toast('没有拆分项');
  if (tplId === 'theory' && !props.length && topic) props = [topic];
  const split = $('#ai-split').value;
  const tpl = $('#ai-prompt').value;
  if (!tpl.includes('{{item}}') && split !== 'repeat') toast('提示：提示词模板里没有 {{item}}，各项内容不会传给 AI', 4000);
  let prompt = tpl.split('{{topic}}').join(topic);
  const ref = $('#ai-ref').value.trim();
  if (ref) prompt += '\n\n【参考资料（请优先依据这些资料，引用时注明标题或 PMID）】\n' + (ref.length > 15000 ? ref.slice(0, 15000) + '\n…' : ref);
  if (props.length) prompt += verdictBlock(props);
  const tplObj = AI_TEMPLATES.find((x) => x.id === tplId) || {};
  const qc = tplObj.qcLight ? { props: props.length, angle: false }
    : props.length || split !== 'repeat' ? { props: props.length, angle: split !== 'repeat' } : null;
  publish({
    title: $('#ai-title').value.trim() || 'AI 分析', kind: 'ai',
    system: $('#ai-system').value,
    prompt, qc, tier: $('#ai-tier').value,
    temperature: +$('#ai-temp').value,
    maxTokens: +$('#ai-maxtok').value || 1024,
    redundancy: +$('#ai-red').value || 1,
    timeout: +$('#ai-timeout').value || 600,
    meta: {
      topic, props, summaryPrompt: $('#ai-sumprompt').value,
      qtype: props.length ? '判断' : (lastSplit && lastSplit.topic === topic ? lastSplit.type : ''),
      desc: `${$('#ai-tpl').selectedOptions[0].text.replace(/^★\s*/, '')} · ${inputs.length} 项${props.length ? ' · ' + props.length + ' 个命题' : ''}${topic ? ' · 问题：' + topic.replace(/\s+/g, ' ').slice(0, 80) : ''}`,
    },
  }, inputs);
};

function publish(job, inputs, opts = {}) {
  if (S.targets.size && !opts.auto) {
    job.targets = [...S.targets];
    const ds = S.devices.filter((d) => S.targets.has(d.id));
    if (job.kind === 'ai' && !ds.some((d) => d.caps.ai)) return toast('指派的设备都没有加载 AI 引擎，不能做 AI 任务', 5000);
    if (job.kind === 'js' && !ds.some((d) => d.caps.js)) return toast('指派的设备都没有开启程序检验', 5000);
    job.meta = { ...(job.meta || {}), desc: ((job.meta && job.meta.desc) || '') + ' · 指派给 ' + ds.map((d) => d.name).join('、') };
  }
  if (!S.conn || !S.conn.open) return toast('还没连上服务器，请稍候');
  const msg = { type: 'addJob', job, inputs };
  if (JSON.stringify(msg).length > 900000) return toast('任务内容太大（超过 900KB），请减少份数或输入内容', 5000);
  S.conn.send(msg);
  if (opts.auto) return true;
  if (S.targets.size) { S.targets.clear(); render(); }
  toast(`已发布：${job.title}（${inputs.length} 份）`);
  if (job.kind === 'ai') { aiTitleTouched = false; }
  return true;
}

// ───────── 一键全流程：拆题 → 检索文献 → 多角度分析 → 完整报告 ─────────
// 分析用的强模型：在线的强模型设备；没有的话自动开启“本机算力”（用主控 AI 的设置，并发跑多个角度）
async function ensureStrongCompute(st) {
  const strong = () => S.devices.some((d) => d.caps.ai && d.caps.strong && !d.paused);
  if (strong()) return;
  const cfg = hostEngineUI.get();
  if (cfg.type === 'none') throw new Error('没有强模型可用：请在页面底部“主控 AI”里设置在线 API，或让一台设备用在线 API');
  st('没有在线的强模型设备，正在开启“本机算力”（使用主控 AI）…');
  if ($('#local-card').classList.contains('hidden')) startLocal();
  for (let i = 0; i < 60 && !strong(); i++) await new Promise((r) => setTimeout(r, 500));
  if (!strong()) throw new Error('本机算力没能用上主控 AI（主控 AI 需要是在线 API 或 4B 以上模型）');
}

function buildSmartJob(topic, d, ref, extraMeta = {}) {
  const t = AI_TEMPLATES.find((x) => x.id === 'smart');
  let prompt = t.prompt.split('{{topic}}').join(topic);
  if (ref) prompt += '\n\n【参考资料（请优先依据这些资料，引用时注明标题或 PMID）】\n' + (ref.length > 15000 ? ref.slice(0, 15000) + '\n…' : ref);
  if (d.props.length) prompt += verdictBlock(d.props);
  return {
    title: (d.props.length ? '智能检验：' : '智能分析：') + short(topic, 24), kind: 'ai', system: t.system, prompt,
    qc: { props: d.props.length, angle: true }, tier: 'strong',
    temperature: 0.5, maxTokens: t.maxTokens || 1000, redundancy: 1, timeout: 900,
    meta: { topic, qtype: d.type, props: d.props, summaryPrompt: d.props.length ? t.summaryPrompt : '下面是多台设备从不同角度对同一问题的分析。请整合成一份完整、准确、条理清楚的回答：先直接回答提问者的问题，再按角度归纳要点，指出各角度之间矛盾或需要核实的地方。', desc: `一键全流程 · ${d.type}型 · ${d.angles.length} 个角度${d.props.length ? ' · ' + d.props.length + ' 个命题' : ''}${ref ? ' · 附文献资料' : ''} · 问题：${short(topic, 60)}`, ...extraMeta },
  };
}

async function autoPipeline(topic, { collect = true, report = true } = {}, st = () => {}) {
  if (!S.conn || !S.conn.open) throw new Error('还没连上服务器');
  const pid = 'pl' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  await ensureStrongCompute(st);
  st('① 拆题：分析问题、生成命题和角度…');
  const { d } = await splitQuestion(topic, (x) => st('① ' + x));
  let ref = '';
  if (collect && d.keywords.length && S.devices.some((x) => x.caps.js && !x.paused)) {
    const tpl = JS_TEMPLATES.find((x) => x.id === 'europepmc');
    publish({
      title: '文献检索：' + short(topic, 20), kind: 'js', code: tpl.code, summarize: tpl.summarize, redundancy: 1, timeout: 90,
      meta: { pipeId: pid, stage: 'collect', topic, desc: `一键全流程 · 检索文献 · ${d.keywords.join('；')}` },
    }, d.keywords, { auto: true });
    st(`② 检索文献：${d.keywords.length} 组检索词已分给设备…`);
    const ts = await waitForJob((j) => j.meta && j.meta.pipeId === pid && j.meta.stage === 'collect', (n, m) => st(`② 检索文献：${n}/${m} 组完成`));
    const cj = S.jobs.get(ts[0].jobId);
    const papers = collectPapers(cj);
    if (papers.length) ref = `（共 ${papers.length} 篇，按证据等级排序）\n\n` + papers.map((p) => paperText(p, 1200)).join('\n\n-----\n\n');
    st(`② 检索文献完成：${papers.length} 篇`);
  }
  await ensureStrongCompute(st);
  publish(buildSmartJob(topic, d, ref, { pipeId: pid, stage: 'analysis' }), d.angles, { auto: true });
  st(`③ 多角度分析：${d.angles.length} 个角度已分给强模型…`);
  const ats = await waitForJob((j) => j.meta && j.meta.pipeId === pid && j.meta.stage === 'analysis', (n, m) => st(`③ 多角度分析：${n}/${m} 个角度完成`));
  const job = S.jobs.get(ats[0].jobId);
  const vr = verdictStats(job);
  let md = '';
  if (report) {
    st('④ 撰写完整报告（多方面分析、正反资料、总结报告）…');
    const via = hostEngineUI.get().type !== 'none' ? 'host' : 'device';
    const rep = await generateReport(job, via);
    if (!rep) throw new Error('报告生成失败：' + ((REP[job.id] && REP[job.id].error) || '未知原因'));
    md = rep.md;
  } else {
    md = `# ${jobName(job)}\n\n` + (vr ? verdictText(vr) + '\n\n' : '') + toMarkdown(job);
  }
  if (ref) md += '\n\n---\n\n## 附录：检索到的文献\n\n' + ref;
  st('✅ 全部完成');
  return { job, md, d };
}

$('#btn-pipeline').onclick = async () => {
  const topic = $('#ai-topic').value.trim();
  if (!topic) return toast('请先填写问题');
  const st = (t, cls = '') => { $('#split-status').className = 'rep-status ' + cls; $('#split-status').textContent = t; };
  const btn = $('#btn-pipeline');
  btn.disabled = true;
  try {
    const { job, md } = await autoPipeline(topic, { collect: $('#pl-collect').checked, report: $('#pl-report').checked }, st);
    store.set('qs.report.' + job.id, { md, at: Date.now(), by: '一键全流程', cleaned: true });
    openReport(job);
  } catch (e) {
    st('一键全流程失败：' + e.message, 'bad');
  } finally {
    btn.disabled = false;
  }
};

// ───────── 手机提问：主控自动处理 ─────────
const claimWait = new Map();
let askBusy = null;
$('#auto-ask').checked = store.get('qs.autoAsk', true);
$('#auto-ask').onchange = () => { store.set('qs.autoAsk', $('#auto-ask').checked); processAsks(); };

function claimAsk(id) {
  return new Promise((resolve) => {
    claimWait.set(id, resolve);
    S.conn.send({ type: 'askClaim', askId: id });
    setTimeout(() => { if (claimWait.has(id)) { claimWait.delete(id); resolve(false); } }, 6000);
  });
}

async function processAsks() {
  if (askBusy || !$('#auto-ask').checked || !S.conn || !S.conn.open) return;
  const hostIdsOpen = true;
  const a = [...S.asks.values()].filter((x) => !x.done).sort((x, y) => x.created - y.created)[0];
  if (!a || !hostIdsOpen) return;
  askBusy = a.id;
  renderAsks();
  let last = '', lastAt = 0;
  const upd = (status, extra = {}) => {
    const now = Date.now();
    if (!extra.done && (status === last || now - lastAt < 1200)) return;
    last = status; lastAt = now;
    S.conn.send({ type: 'askUpdate', askId: a.id, status, ...extra });
  };
  try {
    if (!(await claimAsk(a.id))) return;
    toast(`开始处理 ${a.name} 的提问`, 3000);
    try {
      const { job, md } = await autoPipeline(a.question, { collect: a.collect, report: a.wantReport !== false }, (t) => upd(t));
      store.set('qs.report.' + job.id, { md, at: Date.now(), by: '手机提问 · ' + a.name, cleaned: true });
      upd('✅ 完成，报告已发回手机', { done: true, report: md, title: jobName(job) });
    } catch (e) {
      upd('❌ 失败：' + e.message, { done: true, error: e.message });
    }
  } finally {
    askBusy = null;
    renderAsks();
    setTimeout(processAsks, 1000);
  }
}

function renderAsks() {
  const list = [...S.asks.values()].sort((x, y) => y.created - x.created);
  $('#ask-count').textContent = list.filter((a) => !a.done).length;
  if (!list.length) { $('#asks').innerHTML = '<p class="muted small">还没有手机提问</p>'; return; }
  $('#asks').innerHTML = list.slice(0, 20).map((a) => `
    <div class="ask-item ${a.done ? (a.ok ? 'ok' : 'bad') : ''}">
      <div><b>${esc(a.name)}</b> <span class="muted small">${new Date(a.created).toLocaleString()}</span>
        ${a.collect ? '<span class="pill">检索文献</span>' : ''}${a.wantReport ? '<span class="pill">完整报告</span>' : ''}
        ${askBusy === a.id ? '<span class="pill wait">本页正在处理</span>' : ''}</div>
      <div class="ask-q">${esc(a.question)}</div>
      <div class="small ${a.done ? (a.ok ? 'ok' : 'bad') : 'muted'}">${esc(a.status || '')}${a.hasReport ? `（报告 ${Math.round(a.reportLen / 100) / 10} 千字）` : ''}</div>
      <button class="sm ghost" data-del-ask="${esc(a.id)}">删除</button>
    </div>`).join('');
}
$('#asks').addEventListener('click', (e) => {
  const b = e.target.closest('[data-del-ask]');
  if (b && confirm('删除这条手机提问？')) S.conn.send({ type: 'askDelete', askId: b.dataset.delAsk });
});

// ───────── 主控 AI ─────────
const hostEngineUI = mountEngineConfig($('#host-engine'), { storeKey: 'qs.hostEngine', title: '主控用的 AI' });
hostEngineUI.onChange(() => { hostEngine = null; renderAiHints(); });

// ───────── 启动 ─────────
const qp = new URLSearchParams(location.search);
if (qp.get('room') && qp.get('key')) {
  enterRoom(qp.get('room').toUpperCase(), qp.get('key'));
  history.replaceState(null, '', location.pathname);
} else {
  const cur = store.get('qs.current');
  if (cur && cur.code && cur.key) enterRoom(cur.code, cur.key);
  else showSetup();
}
