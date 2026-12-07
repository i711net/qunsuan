// 群算台 · 公共工具
export const $ = (s, el = document) => el.querySelector(s);
export const $$ = (s, el = document) => [...el.querySelectorAll(s)];

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function short(v, n = 80) {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  if (s == null) return '';
  return s.length > n ? s.slice(0, n) + '…' : s;
}

export function fmtMs(ms) {
  if (ms == null) return '';
  if (ms < 1000) return ms + 'ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + 's';
  return Math.floor(ms / 60000) + '分' + Math.round((ms % 60000) / 1000) + '秒';
}

export const store = {
  get(k, d = null) {
    try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; }
  },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

let toastTimer;
export function toast(msg, ms = 2600) {
  let el = document.getElementById('toast');
  if (!el) { el = document.createElement('div'); el.id = 'toast'; document.body.appendChild(el); }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), ms);
}

export function download(name, text, type = 'text/plain') {
  const blob = new Blob([text], { type: type + ';charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('已复制'); }
  catch {
    const ta = document.createElement('textarea');
    ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('已复制'); } catch { toast('复制失败，请手动复制'); }
    ta.remove();
  }
}

export function guessDevice() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return { dev: 'phone', label: 'iPhone' };
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return { dev: 'tablet', label: 'iPad' };
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? { dev: 'phone', label: '安卓手机' } : { dev: 'tablet', label: '安卓平板' };
  if (/Windows/.test(ua)) return { dev: 'pc', label: 'Windows电脑' };
  if (/Macintosh/.test(ua)) return { dev: 'pc', label: 'Mac' };
  return { dev: 'pc', label: '电脑' };
}

export const DEV_ICON = { phone: '📱', tablet: '📟', pc: '💻' };

// 自动重连的 WebSocket
export class Conn {
  constructor(params, { onMsg, onStatus, onOpen } = {}) {
    this.params = params;
    this.onMsg = onMsg || (() => {});
    this.onStatus = onStatus || (() => {});
    this.onOpen = onOpen || (() => {});
    this.closed = false;
    this.retry = 0;
    this.timer = null;
    this._vis = () => {
      if (document.visibilityState === 'visible' && !this.closed && (!this.ws || this.ws.readyState > 1)) {
        clearTimeout(this.timer);
        this.connect();
      }
    };
    document.addEventListener('visibilitychange', this._vis);
    this.connect();
  }
  connect() {
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws?${new URLSearchParams(this.params())}`);
    this.ws = ws;
    this.onStatus('connecting');
    ws.onopen = () => {
      if (ws !== this.ws) return;
      this.retry = 0;
      this.onStatus('open');
      this.onOpen();
      clearInterval(this.ping);
      this.ping = setInterval(() => { try { ws.send('ping'); } catch {} }, 25000);
    };
    ws.onmessage = (e) => {
      if (e.data === 'pong') return;
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      this.onMsg(m);
    };
    ws.onclose = (e) => {
      if (ws !== this.ws) return;
      clearInterval(this.ping);
      if (this.closed) return this.onStatus('closed');
      if (e.code === 4003 || e.code === 4004 || e.code === 4001 || e.code === 4002) {
        this.closed = true;
        return this.onStatus('fatal', e.code);
      }
      this.onStatus('retry');
      const d = Math.min(15000, 1000 * 2 ** this.retry++);
      this.timer = setTimeout(() => !this.closed && this.connect(), d);
    };
  }
  get open() { return this.ws && this.ws.readyState === 1; }
  send(o) {
    if (this.open) { this.ws.send(JSON.stringify(o)); return true; }
    return false;
  }
  close() {
    this.closed = true;
    clearTimeout(this.timer);
    clearInterval(this.ping);
    document.removeEventListener('visibilitychange', this._vis);
    try { this.ws.close(1000); } catch {}
  }
}

export const CLOSE_REASON = {
  4001: '同一设备在另一个页面重新加入了，本页面已断开',
  4002: '已被主控移出房间',
  4003: '主控密钥不对，无法以主控身份进入',
  4004: '房间不存在（房间码错误，或者服务端被重新部署时清空了）',
};
