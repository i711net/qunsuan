// 群算台 · Cloudflare Worker
// - /api/room   POST 创建房间，返回 {code, hostKey}
// - /ws         WebSocket（主控 role=host&key=...；节点 role=node&nid=...）
// - /api/proxy  POST 转发 OpenAI 兼容的 /chat/completions（解决浏览器跨域）
// - 其它路径    静态网页（public/）
import { DurableObject } from 'cloudflare:workers';

const ALPHA = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ALPHA_KEY = ALPHA + 'abcdefghijkmnpqrstuvwxyz';
const MAX_TASKS_PER_JOB = 5000;
const MAX_OUTPUT_CHARS = 30000;

function rand(n, alpha = ALPHA) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  let s = '';
  for (const x of a) s += alpha[x % alpha.length];
  return s;
}
function json(o, status = 200) {
  return new Response(JSON.stringify(o), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}
function clampInt(v, lo, hi, def) {
  const n = Math.floor(Number(v));
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, n));
}
function clampNum(v, lo, hi, def) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(hi, Math.max(lo, n));
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const p = url.pathname;

    if (p === '/api/room' && request.method === 'POST') {
      for (let i = 0; i < 5; i++) {
        const code = rand(6);
        const hostKey = rand(24, ALPHA_KEY);
        const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
        const r = await stub.fetch('https://room/init', { method: 'POST', body: JSON.stringify({ hostKey }) });
        if (r.ok) return json({ code, hostKey });
      }
      return json({ error: '创建房间失败，请重试' }, 500);
    }

    if (p === '/ws') {
      if ((request.headers.get('Upgrade') || '').toLowerCase() !== 'websocket') {
        return new Response('需要 WebSocket 连接', { status: 426 });
      }
      const code = (url.searchParams.get('room') || '').toUpperCase();
      if (!/^[A-Z0-9]{4,10}$/.test(code)) return new Response('房间码无效', { status: 400 });
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
    }

    if (p === '/api/proxy' && (request.method === 'POST' || request.method === 'GET')) return proxy(request);
    if (p === '/api/fetch' && request.method === 'GET') return fetchData(request, url);
    if (p === '/api/health') return json({ ok: true, time: Date.now() });

    return env.ASSETS.fetch(request);
  },
};

// 资料检索中转：只允许公开的学术数据库（解决浏览器跨域），GET，限 2MB
const FETCH_ALLOW = ['www.ebi.ac.uk', 'eutils.ncbi.nlm.nih.gov', 'api.crossref.org'];
async function fetchData(request, url) {
  let target;
  try { target = new URL(url.searchParams.get('url') || ''); } catch { return json({ error: '地址无效' }, 400); }
  const local = ['127.0.0.1', 'localhost'].includes(url.hostname) && target.hostname === '127.0.0.1'; // 本地测试用
  if (!local && (target.protocol !== 'https:' || !FETCH_ALLOW.includes(target.hostname))) {
    return json({ error: '只允许检索这些资料库：' + FETCH_ALLOW.join('、') }, 400);
  }
  try {
    const r = await fetch(target.toString(), { headers: { accept: 'application/json', 'user-agent': 'qunsuan/1.0' } });
    const body = await r.text();
    return new Response(body.slice(0, 2_000_000), {
      status: r.status,
      headers: { 'content-type': r.headers.get('content-type') || 'application/json', 'cache-control': 'public, max-age=3600' },
    });
  } catch (e) {
    return json({ error: '检索请求失败：' + (e && e.message) }, 502);
  }
}

// 只转发 https 的 OpenAI 兼容 /chat/completions 请求，Key 由浏览器带来，不在服务器保存
async function proxy(request) {
  let target;
  try {
    target = new URL(request.headers.get('x-target') || '');
  } catch {
    return json({ error: { message: 'x-target 地址无效' } }, 400);
  }
  const isChat = /\/chat\/completions$/.test(target.pathname);
  const isModels = /\/models$/.test(target.pathname);
  if (target.protocol !== 'https:' || !(isChat || isModels)) {
    return json({ error: { message: '中转只允许 https 的 /chat/completions 和 /models 地址' } }, 400);
  }
  const headers = new Headers({ 'content-type': 'application/json' });
  const auth = request.headers.get('authorization');
  if (auth) headers.set('authorization', auth);
  try {
    const r = isChat
      ? await fetch(target.toString(), { method: 'POST', headers, body: request.body })
      : await fetch(target.toString(), { method: 'GET', headers });
    return new Response(r.body, {
      status: r.status,
      headers: { 'content-type': r.headers.get('content-type') || 'application/json' },
    });
  } catch (e) {
    return json({ error: { message: '中转请求失败：' + (e && e.message) } }, 502);
  }
}

function askForHost(a) {
  const { reportMd, ...rest } = a;
  return { ...rest, hasReport: !!reportMd, reportLen: reportMd ? reportMd.length : 0 };
}

// ───────────────────────── 质检 ─────────────────────────
function isGood(r) { return r.ok && (!r.qc || r.qc.pass); }

const VERDICTS = ['部分成立', '不成立', '证据不足', '成立'];

function bigrams(s) {
  const cjk = String(s || '').replace(/[^\u4e00-\u9fa5A-Za-z0-9]/g, ' ');
  const set = new Set();
  for (const part of cjk.split(/\s+/)) for (let i = 0; i + 1 < part.length; i++) set.add(part.slice(i, i + 2));
  return set;
}

// 检查 AI 结果：命题是否逐条给出唯一判断 + 把握度；是否回应了本角度
function qcCheck(job, t, out) {
  const text = typeof out === 'string' ? out : JSON.stringify(out || '');
  const reasons = [];
  const verdicts = {};
  if (text.replace(/\s/g, '').length < 60) reasons.push('内容太短');
  const n = job.qc.props;
  if (n > 0) {
    const idx = text.lastIndexOf('【判断】');
    const seg = idx >= 0 ? text.slice(idx) : text;
    for (let k = 0; k < n; k++) {
      const L = String.fromCharCode(65 + k);
      const re = new RegExp('(?:^|\\n)[\\s*>#-]*(?:命题)?' + L + '\\s*[：:．.、)]\\s*([^\\n]*)', 'g');
      const all = [...seg.matchAll(re)];
      if (!all.length) { reasons.push(`命题${L}没有给出判断`); continue; }
      const line = all[all.length - 1][1];
      const found = [];
      let rest = line;
      for (const w of VERDICTS) if (rest.includes(w)) { found.push(w); rest = rest.split(w).join(''); }
      if (found.length !== 1) {
        reasons.push(found.length ? `命题${L}的判断不唯一（${found.join('/')}）` : `命题${L}的判断不是四个选项之一`);
        continue;
      }
      const c = line.match(/把握度\s*[：:]?\s*(\d{1,3})/);
      if (!c || +c[1] > 100) { reasons.push(`命题${L}缺少 0~100 的把握度`); continue; }
      verdicts[L] = { v: found[0], c: +c[1] };
    }
  }
  if (job.qc.angle && typeof t.input === 'string' && t.input.trim()) {
    const topic = bigrams((job.meta && job.meta.topic) || '');
    const own = [...bigrams(t.input)].filter((b) => !topic.has(b));
    if (own.length >= 3) {
      const hit = own.filter((b) => text.includes(b)).length;
      if (hit < 2) reasons.push('没有围绕自己负责的角度回答');
    }
  }
  return { pass: reasons.length === 0, reasons, verdicts };
}

// ───────────────────────── 房间（任务中心） ─────────────────────────
export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.loaded = false;
    this.meta = null;
    this.jobs = new Map();
    this.tasks = new Map();
    this.asks = new Map(); // 手机向主控的提问
    this.dirty = new Set();
    this.devDirty = false;
    this.needAlarm = false;
    // 心跳不唤醒对象
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async load() {
    if (this.loaded) return;
    const all = await this.ctx.storage.list();
    for (const [k, v] of all) {
      if (k === 'meta') this.meta = v;
      else if (k.startsWith('j:')) this.jobs.set(v.id, v);
      else if (k.startsWith('t:')) this.tasks.set(v.id, v);
      else if (k.startsWith('a:')) this.asks.set(v.id, v);
    }
    this.loaded = true;
  }

  async fetch(request) {
    await this.load();
    const url = new URL(request.url);

    if (url.pathname === '/init') {
      if (this.meta) return new Response('exists', { status: 409 });
      const { hostKey } = await request.json();
      this.meta = { hostKey, created: Date.now() };
      await this.ctx.storage.put('meta', this.meta);
      return new Response('ok');
    }

    const role = url.searchParams.get('role') === 'host' ? 'host' : 'node';
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    // 拒绝：普通 accept 后立即用自定义代码关闭，让浏览器知道原因
    const reject = (code, reason) => {
      server.accept();
      server.close(code, reason);
      return new Response(null, { status: 101, webSocket: client });
    };
    if (!this.meta) return reject(4004, 'room not found');
    if (role === 'host' && url.searchParams.get('key') !== this.meta.hostKey) return reject(4003, 'bad key');

    this.ctx.acceptWebSocket(server, [role]);

    const id = role === 'host' ? 'host-' + rand(6) : (url.searchParams.get('nid') || '').slice(0, 40) || 'n' + rand(8);
    server.serializeAttachment({
      role, id, name: '', dev: '', engine: '', paused: false,
      caps: { js: false, ai: false }, credit: { js: 0, ai: 0 },
      done: 0, fail: 0, joined: Date.now(),
    });

    if (role === 'host') this.sendSnapshot(server);
    else server.send(JSON.stringify({ type: 'welcome', nodeId: id }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    await this.load();
    if (typeof raw !== 'string') return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    const att = ws.deserializeAttachment();
    if (!att) return;
    try {
      if (att.role === 'host') await this.onHost(ws, att, m);
      else await this.onNode(ws, att, m);
    } catch (e) {
      try { ws.send(JSON.stringify({ type: 'error', message: String(e && e.message || e) })); } catch {}
    }
    await this.flush();
  }

  async webSocketClose(ws) {
    await this.load();
    try { ws.close(1000, 'bye'); } catch {}
    this.onGone(ws);
    await this.flush();
  }

  async webSocketError(ws) {
    await this.load();
    this.onGone(ws);
    await this.flush();
  }

  onGone(ws) {
    const att = ws.deserializeAttachment();
    if (!att || att.role !== 'node') return;
    const still = this.openNodes(false).some((s) => s.ws !== ws && s.att.id === att.id);
    if (!still) {
      for (const t of this.tasks.values()) {
        if (t.assigned[att.id]) { delete t.assigned[att.id]; this.markDirty(t); }
      }
    }
    this.devDirty = true;
    this.dispatch();
  }

  async alarm() {
    await this.load();
    const now = Date.now();
    let running = false;
    for (const t of this.tasks.values()) {
      const job = this.jobs.get(t.jobId);
      if (!job) continue;
      for (const [nid, at] of Object.entries(t.assigned)) {
        if (now - at > (job.timeout + 30) * 1000) {
          delete t.assigned[nid];
          this.markDirty(t);
          this.sendToNode(nid, { type: 'cancel', ids: [t.id] });
        } else running = true;
      }
    }
    this.dispatch();
    if (running) this.needAlarm = true;
    await this.flush();
  }

  // ───────── 主控消息 ─────────
  async onHost(ws, att, m) {
    switch (m.type) {
      case 'addJob': {
        const j = m.job || {};
        const kind = j.kind === 'ai' ? 'ai' : 'js';
        const inputs = Array.isArray(m.inputs) ? m.inputs.slice(0, MAX_TASKS_PER_JOB) : [];
        if (!inputs.length) throw new Error('任务没有任何输入');
        if (kind === 'js' && !String(j.code || '').includes('check')) throw new Error('程序里需要定义 check(input) 函数');
        const id = Date.now().toString(36) + rand(3).toLowerCase();
        this.meta.seq = (this.meta.seq || 0) + 1;
        await this.ctx.storage.put('meta', this.meta);
        const job = {
          id, kind, no: this.meta.seq,
          title: String(j.title || '未命名任务').slice(0, 80),
          code: kind === 'js' ? String(j.code || '').slice(0, 60000) : '',
          summarize: String(j.summarize || '').slice(0, 20000),
          system: String(j.system || '').slice(0, 8000),
          prompt: String(j.prompt || '').slice(0, 20000),
          meta: j.meta && typeof j.meta === 'object' && JSON.stringify(j.meta).length < 20000 ? j.meta : {},
          timeout: clampInt(j.timeout, 5, 3600, kind === 'ai' ? 600 : 60),
          redundancy: clampInt(j.redundancy, 1, 5, 1),
          temperature: clampNum(j.temperature, 0, 2, 0.7),
          maxTokens: clampInt(j.maxTokens, 64, 8192, 1024),
          // 质检：props = 需要逐条判断的命题数；angle = 是否检查回应了本角度
          qc: kind === 'ai' && j.qc ? { props: clampInt(j.qc.props, 0, 6, 0), angle: !!j.qc.angle } : null,
          // 能力要求：strong = 只派给在线 API / 较大模型的设备
          tier: j.tier === 'strong' ? 'strong' : 'any',
          // 指定设备：只派给这些设备（不受能力要求限制）
          targets: Array.isArray(j.targets) ? j.targets.map(String).slice(0, 30) : [],
          paused: false,
          created: Date.now(),
          total: inputs.length,
        };
        this.jobs.set(id, job);
        await this.ctx.storage.put('j:' + id, job);
        inputs.forEach((input, i) => {
          const t = { id: `${id}-${String(i).padStart(5, '0')}`, jobId: id, i, input, assigned: {}, results: [], done: false };
          this.tasks.set(t.id, t);
          this.dirty.add(t.id);
        });
        this.toHosts({ type: 'job', job });
        this.dispatch();
        break;
      }
      case 'pauseJob': {
        const job = this.jobs.get(m.jobId);
        if (!job) return;
        job.paused = !!m.paused;
        await this.ctx.storage.put('j:' + job.id, job);
        this.toHosts({ type: 'job', job });
        if (!job.paused) this.dispatch();
        break;
      }
      case 'askClaim': {
        // 多个主控页同时打开时，只让一个处理
        const a = this.asks.get(m.askId);
        if (!a || a.done) { this.send(ws, { type: 'askClaimed', askId: m.askId, ok: false }); break; }
        const hostIds = this.ctx.getWebSockets('host').filter((w) => w.readyState === 1).map((w) => (w.deserializeAttachment() || {}).id);
        const ok = !a.claimedBy || a.claimedBy === att.id || !hostIds.includes(a.claimedBy);
        if (ok) { a.claimedBy = att.id; a.status = '主控已接手，准备开始…'; await this.saveAsk(a); }
        this.send(ws, { type: 'askClaimed', askId: a.id, ok });
        break;
      }
      case 'askUpdate': {
        const a = this.asks.get(m.askId);
        if (!a) break;
        a.status = String(m.status || '').slice(0, 300);
        if (m.done) {
          a.done = true;
          a.ok = !m.error;
          a.error = m.error ? String(m.error).slice(0, 800) : '';
          a.reportMd = m.report ? String(m.report).slice(0, 400000) : '';
          a.title = String(m.title || '').slice(0, 120);
          a.finished = Date.now();
        }
        await this.saveAsk(a);
        break;
      }
      case 'askDelete': {
        const a = this.asks.get(m.askId);
        if (!a) break;
        this.asks.delete(a.id);
        await this.ctx.storage.delete('a:' + a.id);
        this.toHosts({ type: 'askDeleted', askId: a.id });
        break;
      }
      case 'retarget': {
        // 把已发布的任务改派给指定设备（空数组 = 恢复自动分配）
        const job = this.jobs.get(m.jobId);
        if (!job) return;
        job.targets = Array.isArray(m.targets) ? m.targets.map(String).slice(0, 30) : [];
        await this.ctx.storage.put('j:' + job.id, job);
        // 正在别的设备上跑的份不打断；还没开始的份按新规则派发
        this.toHosts({ type: 'job', job });
        this.lastPending = '';
        this.dispatch();
        break;
      }
      case 'retryFailed': {
        const job = this.jobs.get(m.jobId);
        if (!job) return;
        for (const t of this.tasks.values()) {
          if (t.jobId !== job.id) continue;
          const before = t.results.length;
          t.results = t.results.filter((r) => isGood(r));
          if (t.results.length !== before) {
            t.done = t.results.length >= job.redundancy;
            this.markDirty(t);
          }
        }
        this.dispatch();
        break;
      }
      case 'deleteJob': {
        const job = this.jobs.get(m.jobId);
        if (!job) return;
        const byNode = {};
        const keys = ['j:' + job.id];
        for (const t of [...this.tasks.values()]) {
          if (t.jobId !== job.id) continue;
          for (const nid of Object.keys(t.assigned)) (byNode[nid] = byNode[nid] || []).push(t.id);
          this.tasks.delete(t.id);
          this.dirty.delete(t.id);
          keys.push('t:' + t.id);
        }
        this.jobs.delete(job.id);
        for (const [nid, ids] of Object.entries(byNode)) this.sendToNode(nid, { type: 'cancel', ids });
        for (let i = 0; i < keys.length; i += 128) await this.ctx.storage.delete(keys.slice(i, i + 128));
        this.toHosts({ type: 'jobDeleted', jobId: job.id });
        this.devDirty = true;
        break;
      }
      case 'kick': {
        for (const s of this.openNodes(false)) if (s.att.id === m.nodeId) { try { s.ws.close(4002, 'kicked'); } catch {} this.onGone(s.ws); }
        break;
      }
    }
  }

  // ───────── 节点消息 ─────────
  async onNode(ws, att, m) {
    switch (m.type) {
      case 'hello': {
        // 同一设备的旧连接（掉线重连留下的）直接关掉
        for (const s of this.openNodes(false)) {
          if (s.ws !== ws && s.att.id === att.id) { try { s.ws.close(4001, 'replaced'); } catch {} }
        }
        att.name = String(m.name || '设备').slice(0, 30);
        att.dev = String(m.dev || '').slice(0, 20);
        att.engine = String(m.engine || '').slice(0, 80);
        att.paused = !!m.paused;
        att.caps = { js: !!(m.caps && m.caps.js), ai: !!(m.caps && m.caps.ai), big: !!(m.caps && m.caps.big), strong: !!(m.caps && m.caps.strong) };
        att.credit = { js: clampInt(m.credit && m.credit.js, 0, 64, 0), ai: clampInt(m.credit && m.credit.ai, 0, 16, 0) };
        ws.serializeAttachment(att);

        // 对账：节点手上真正在跑的任务
        const running = new Set(Array.isArray(m.running) ? m.running : []);
        const cancel = [];
        for (const t of this.tasks.values()) {
          if (t.assigned[att.id] && !running.has(t.id)) { delete t.assigned[att.id]; this.markDirty(t); }
        }
        for (const tid of running) {
          const t = this.tasks.get(tid);
          if (!t || t.done || t.results.some((r) => r.node === att.id)) { cancel.push(tid); continue; }
          if (!t.assigned[att.id]) {
            if (this.slotsLeft(t) > 0) { t.assigned[att.id] = Date.now(); this.markDirty(t); }
            else cancel.push(tid);
          }
        }
        if (cancel.length) ws.send(JSON.stringify({ type: 'cancel', ids: cancel }));
        this.pushPending(true, ws);
        att.owner = String(m.owner || '').slice(0, 40);
        ws.serializeAttachment(att);
        if (att.owner) this.send(ws, { type: 'asks', list: [...this.asks.values()].filter((a) => a.owner === att.owner) });
        this.devDirty = true;
        this.dispatch();
        break;
      }
      case 'ask': {
        const q = String(m.question || '').trim().slice(0, 3000);
        if (!q) break;
        const a = {
          id: 'q' + Date.now().toString(36) + rand(3).toLowerCase(),
          owner: String(m.owner || att.id).slice(0, 40), nodeId: att.id, name: att.name || '手机',
          question: q, collect: !!m.collect, wantReport: m.report !== false,
          status: '', done: false, created: Date.now(),
        };
        const hosts = this.ctx.getWebSockets('host').filter((w) => w.readyState === 1).length;
        a.status = hosts ? '已发给主控，排队中…' : '主控页现在没有打开，打开后会自动处理';
        this.asks.set(a.id, a);
        await this.saveAsk(a);
        break;
      }
      case 'askDelete': {
        const a = this.asks.get(m.askId);
        if (!a || a.owner !== String(m.owner || '')) break;
        this.asks.delete(a.id);
        await this.ctx.storage.delete('a:' + a.id);
        this.toHosts({ type: 'askDeleted', askId: a.id });
        break;
      }
      case 'credit': {
        att.credit.js = Math.min(64, att.credit.js + clampInt(m.js, 0, 64, 0));
        att.credit.ai = Math.min(16, att.credit.ai + clampInt(m.ai, 0, 16, 0));
        ws.serializeAttachment(att);
        this.dispatch();
        break;
      }
      case 'result': {
        const t = this.tasks.get(m.taskId);
        if (m.ok) att.done++; else att.fail++;
        ws.serializeAttachment(att);
        this.devDirty = true;
        if (!t) break;
        const job = this.jobs.get(t.jobId);
        if (!job) break;
        delete t.assigned[att.id];
        if (!t.done && !t.results.some((r) => r.node === att.id)) {
          let out = m.output === undefined ? null : m.output;
          const s = JSON.stringify(out);
          if (s && s.length > MAX_OUTPUT_CHARS) out = s.slice(0, MAX_OUTPUT_CHARS) + '…（已截断）';
          const r = {
            node: att.id, name: att.name, ok: !!m.ok, out,
            err: m.error ? String(m.error).slice(0, 800) : '',
            ms: clampInt(m.ms, 0, 1e9, 0), at: Date.now(),
          };
          if (r.ok && job.qc) r.qc = qcCheck(job, t, out);
          t.results.push(r);
          if (this.isFinished(t, job)) this.finish(t);
          else if (r.qc && !r.qc.pass) {
            // 质检不合格：通知节点，任务自动改派给别的设备
            this.send(ws, { type: 'qcFail', taskId: t.id, reasons: r.qc.reasons });
          }
        }
        this.markDirty(t);
        this.dispatch();
        break;
      }
    }
  }

  // ───────── 派发任务 ─────────
  // 每份最多尝试次数：出错的自动换设备重试 1 次；有质检的任务允许额外 2 次重做
  maxAttempts(job) { return job.redundancy + (job.qc ? 2 : 1); }

  isFinished(t, job) {
    const good = t.results.filter(isGood).length;
    return good >= job.redundancy || t.results.length >= this.maxAttempts(job);
  }

  finish(t) {
    t.done = true;
    for (const nid of Object.keys(t.assigned)) this.sendToNode(nid, { type: 'cancel', ids: [t.id] });
    t.assigned = {};
    this.markDirty(t);
  }

  slotsLeft(t) {
    const job = this.jobs.get(t.jobId);
    if (!job) return 0;
    const good = t.results.filter(isGood).length;
    const assigned = Object.keys(t.assigned).length;
    return Math.min(job.redundancy - good, this.maxAttempts(job) - t.results.length) - assigned;
  }

  // 这台设备能不能做这个任务
  canTake(att, job, hasBig) {
    if (!att.caps[job.kind]) return false;
    if (job.targets && job.targets.length) return job.targets.includes(att.id);
    if (job.kind === 'ai' && job.tier === 'strong' && !att.caps.strong) return false;
    if (hasBig && job.meta && job.meta.bigctx && !att.caps.big) return false;
    return true;
  }

  openNodes(needHello = true) {
    const out = [];
    for (const ws of this.ctx.getWebSockets('node')) {
      if (ws.readyState !== 1) continue;
      const att = ws.deserializeAttachment();
      if (!att || (needHello && !att.name)) continue;
      out.push({ ws, att });
    }
    return out;
  }

  dispatch() {
    const socks = this.openNodes(true).filter((s) => !s.att.paused);
    if (!socks.length) return;
    const pending = { js: [], ai: [] };
    for (const t of this.tasks.values()) {
      if (t.done) continue;
      const job = this.jobs.get(t.jobId);
      if (!job || job.paused) continue;
      if (this.slotsLeft(t) > 0) pending[job.kind].push(t);
    }
    if (!pending.js.length && !pending.ai.length) return;

    // 需要长上下文的任务（例如汇总），有在线 API 设备时只派给它们
    const hasBig = socks.some((s) => s.att.caps.ai && s.att.caps.big);
    const now = Date.now();
    let progress = true;
    while (progress) {
      progress = false;
      for (const s of socks) {
        for (const kind of ['js', 'ai']) {
          if (s.att.credit[kind] <= 0 || !s.att.caps[kind]) continue;
          const list = pending[kind];
          const idx = list.findIndex((t) => {
            if (t.assigned[s.att.id] || t.results.some((r) => r.node === s.att.id)) return false;
            return this.canTake(s.att, this.jobs.get(t.jobId), hasBig);
          });
          if (idx < 0) continue;
          const t = list[idx];
          t.assigned[s.att.id] = now;
          s.att.credit[kind]--;
          s.changed = true;
          if (this.slotsLeft(t) <= 0) list.splice(idx, 1);
          this.markDirty(t);
          s.ws.send(JSON.stringify({ type: 'task', task: this.taskForNode(t) }));
          progress = true;
        }
      }
    }
    for (const s of socks) if (s.changed) s.ws.serializeAttachment(s.att);

    // 在线的合格设备都试过了还是不合格：收尾（保留结果，标为低质量），避免一直卡住
    for (const t of [...pending.js, ...pending.ai]) {
      if (t.done || Object.keys(t.assigned).length || !t.results.length) continue;
      const job = this.jobs.get(t.jobId);
      const able = socks.filter((s) => this.canTake(s.att, job, hasBig));
      if (able.length && able.every((s) => t.results.some((r) => r.node === s.att.id))) this.finish(t);
    }
    this.devDirty = true;
    this.needAlarm = true;
  }

  taskForNode(t) {
    const j = this.jobs.get(t.jobId);
    return {
      id: t.id, jobId: t.jobId, i: t.i, kind: j.kind, input: t.input,
      title: j.title, no: j.no || 0, total: j.total, assigned: !!(j.targets && j.targets.length),
      code: j.code, system: j.system, prompt: j.prompt,
      timeout: j.timeout, temperature: j.temperature, maxTokens: j.maxTokens,
    };
  }

  // ───────── 推送 ─────────
  markDirty(t) { this.dirty.add(t.id); }

  send(ws, obj) { try { ws.send(JSON.stringify(obj)); } catch {} }

  toHosts(obj) {
    const s = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets('host')) if (ws.readyState === 1) { try { ws.send(s); } catch {} }
  }

  sendToNode(nid, obj) {
    for (const s of this.openNodes(false)) if (s.att.id === nid) this.send(s.ws, obj);
  }

  deviceList() {
    const runningBy = {};
    const curBy = {};
    for (const t of this.tasks.values()) {
      for (const [nid, at] of Object.entries(t.assigned)) {
        runningBy[nid] = (runningBy[nid] || 0) + 1;
        const j = this.jobs.get(t.jobId);
        const arr = (curBy[nid] = curBy[nid] || []);
        if (arr.length < 3 && j) arr.push({ no: j.no || 0, title: j.title, i: t.i, at });
      }
    }
    return this.openNodes(true).map(({ att }) => ({
      id: att.id, name: att.name, dev: att.dev, engine: att.engine, caps: att.caps, paused: att.paused,
      done: att.done, fail: att.fail, running: runningBy[att.id] || 0, cur: curBy[att.id] || [], joined: att.joined,
    }));
  }

  sendSnapshot(ws) {
    this.send(ws, { type: 'snapshot', jobs: [...this.jobs.values()] });
    const list = [...this.tasks.values()];
    for (let i = 0; i < list.length; i += 300) this.send(ws, { type: 'tasks', list: list.slice(i, i + 300) });
    this.send(ws, { type: 'devices', list: this.deviceList() });
    this.send(ws, { type: 'asks', list: [...this.asks.values()].map(askForHost) });
  }

  // 保存提问并通知：主控收到不含报告全文的版本；提问的手机收到完整版本
  async saveAsk(a) {
    await this.ctx.storage.put('a:' + a.id, a);
    this.toHosts({ type: 'ask', ask: askForHost(a) });
    for (const s of this.openNodes(false)) if (s.att.owner === a.owner || s.att.id === a.nodeId) this.send(s.ws, { type: 'ask', ask: a });
  }

  // 告诉所有节点：房间里还有多少任务在等（节点据此提示“需要加载 AI 引擎”等）
  pendingInfo() {
    const p = { js: 0, ai: 0, aiStrong: 0, jobs: [] };
    const seen = new Set();
    for (const t of this.tasks.values()) {
      if (t.done) continue;
      const j = this.jobs.get(t.jobId);
      if (!j || j.paused) continue;
      p[j.kind]++;
      if (j.kind === 'ai' && j.tier === 'strong' && !(j.targets && j.targets.length)) p.aiStrong++;
      if (!seen.has(j.id) && p.jobs.length < 5) { seen.add(j.id); p.jobs.push({ no: j.no || 0, title: j.title, kind: j.kind }); }
    }
    return p;
  }
  pushPending(force = false, ws = null) {
    const p = this.pendingInfo();
    const key = JSON.stringify(p);
    if (!force && key === this.lastPending) return;
    this.lastPending = key;
    const msg = JSON.stringify({ type: 'room', pending: p });
    const targets = ws ? [ws] : this.openNodes(false).map((s) => s.ws);
    for (const w of targets) { try { w.send(msg); } catch {} }
  }

  async flush() {
    if (this.dirty.size) {
      const list = [];
      for (const id of this.dirty) { const t = this.tasks.get(id); if (t) list.push(t); }
      this.dirty.clear();
      for (let i = 0; i < list.length; i += 128) {
        const o = {};
        for (const t of list.slice(i, i + 128)) o['t:' + t.id] = t;
        await this.ctx.storage.put(o);
      }
      for (let i = 0; i < list.length; i += 300) this.toHosts({ type: 'tasks', list: list.slice(i, i + 300) });
    }
    this.pushPending();
    if (this.devDirty) {
      this.devDirty = false;
      this.toHosts({ type: 'devices', list: this.deviceList() });
    }
    if (this.needAlarm) {
      this.needAlarm = false;
      const a = await this.ctx.storage.getAlarm();
      if (a == null) await this.ctx.storage.setAlarm(Date.now() + 30000);
    }
  }
}
