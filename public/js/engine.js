// 群算台 · AI 引擎（浏览器内置 WebLLM / OpenAI 兼容 API / 本机 Ollama）
import { $, esc, store } from './common.js';

export const WEBLLM_MODELS = [
  { id: 'Qwen2.5-0.5B-Instruct-q4f16_1-MLC', label: 'Qwen2.5 0.5B · 约1GB显存 · 手机可用' },
  { id: 'Qwen2.5-1.5B-Instruct-q4f16_1-MLC', label: 'Qwen2.5 1.5B · 约1.6GB · 新手机/电脑' },
  { id: 'Qwen3-1.7B-q4f16_1-MLC', label: 'Qwen3 1.7B · 约2GB · 新手机/电脑' },
  { id: 'Qwen2.5-3B-Instruct-q4f16_1-MLC', label: 'Qwen2.5 3B · 约2.5GB · 电脑' },
  { id: 'Qwen3-4B-q4f16_1-MLC', label: 'Qwen3 4B · 约3.4GB · 电脑独显' },
  { id: 'Qwen2.5-7B-Instruct-q4f16_1-MLC', label: 'Qwen2.5 7B · 约5GB · 电脑独显' },
];

export const API_PRESETS = [
  { id: 'deepseek', label: 'DeepSeek', base: 'https://api.deepseek.com/v1', model: 'deepseek-chat', proxy: true },
  { id: 'siliconflow', label: '硅基流动', base: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct', proxy: true },
  { id: 'ollama', label: '本机 Ollama', base: 'http://localhost:11434/v1', model: 'qwen2.5:7b', proxy: false },
  { id: 'custom', label: '自定义（OpenAI 兼容接口）', base: '', model: '', proxy: true },
];

const WEBLLM_URL = 'https://esm.run/@mlc-ai/web-llm@0.2.89';
let webllmMod = null;

function cleanText(s) {
  return String(s || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
}

export class Engine {
  constructor(cfg) {
    this.cfg = { ...cfg };
    this.ready = false;
    this.llm = null;
  }
  get type() { return this.cfg.type; }
  get maxConcurrency() { return this.type === 'webllm' ? 1 : 8; }
  // 一次能塞进去的大约字数（浏览器小模型上下文短）
  get maxInputChars() { return this.type === 'webllm' ? 5000 : 60000; }

  label() {
    const c = this.cfg;
    if (c.type === 'webllm') return '浏览器·' + (c.model || '').replace(/-q4f16_1-MLC$/, '').replace('-Instruct', '');
    if (c.type === 'api') {
      const p = API_PRESETS.find((x) => x.id === c.preset);
      return (p ? p.label : 'API') + '·' + (c.apiModel || '');
    }
    return '';
  }

  async init(onProgress) {
    const c = this.cfg;
    if (c.type === 'webllm') {
      if (!navigator.gpu) {
        throw new Error('此浏览器不支持 WebGPU。电脑请用新版 Chrome/Edge；iPhone 需要 iOS 26 以上的 Safari；安卓用新版 Chrome。也可以改用“在线 API”。');
      }
      onProgress && onProgress('正在加载 WebLLM 程序库…', 0);
      if (!webllmMod) {
        try { webllmMod = await import(WEBLLM_URL); }
        catch (e) { throw new Error('加载 WebLLM 程序库失败（需要能访问 esm.run / cdn.jsdelivr.net）：' + e.message); }
      }
      const base = webllmMod.prebuiltAppConfig;
      const cfgFor = (mirror) => !mirror ? base : {
        ...base,
        model_list: base.model_list.map((m) => ({
          ...m,
          model: m.model.replace('https://huggingface.co/', 'https://hf-mirror.com/'),
          model_lib: m.model_lib.replace(
            'https://raw.githubusercontent.com/mlc-ai/binary-mlc-llm-libs/main/',
            'https://cdn.jsdelivr.net/gh/mlc-ai/binary-mlc-llm-libs@main/'
          ),
        })),
      };
      const load = (mirror) => webllmMod.CreateMLCEngine(c.model, {
        appConfig: cfgFor(mirror),
        initProgressCallback: (r) => onProgress && onProgress((mirror ? '[镜像] ' : '[原站] ') + r.text, r.progress),
      });
      const isNet = (e) => /fetch|network|load failed|cors|404|403|timed? ?out/i.test(String((e && e.message) || e));
      try {
        this.llm = await load(!!c.mirror);
      } catch (e1) {
        if (!isNet(e1)) throw new Error('模型加载失败：' + ((e1 && e1.message) || e1));
        onProgress && onProgress(`下载失败（${e1.message}），改用${c.mirror ? ' huggingface 原站' : '国内镜像'}重试…`, 0);
        try {
          this.llm = await load(!c.mirror);
        } catch (e2) {
          throw new Error(`模型下载失败：国内镜像和 huggingface 原站都连不上（${e2.message}）。可以开代理后重试，或者改用“在线 API”。`);
        }
      }
    } else if (c.type === 'api') {
      if (!c.base) throw new Error('请填写接口地址');
      if (!c.apiModel) throw new Error('请填写模型名');
    } else {
      throw new Error('未选择 AI 引擎');
    }
    this.ready = true;
  }

  async chat(system, user, { temperature = 0.7, maxTokens = 1024, signal } = {}) {
    if (!this.ready) throw new Error('AI 引擎还没加载');
    const messages = [];
    if (system) messages.push({ role: 'system', content: system });
    messages.push({ role: 'user', content: user });

    if (this.type === 'webllm') {
      const onAbort = () => { try { this.llm.interruptGenerate(); } catch {} };
      if (signal) {
        if (signal.aborted) throw new Error('已取消');
        signal.addEventListener('abort', onAbort);
      }
      try {
        let r;
        try {
          r = await this.llm.chat.completions.create({ messages, temperature, max_tokens: maxTokens });
        } catch (e) {
          if (/context|window|exceed|prompt.*long/i.test(String(e && e.message))) throw new Error('输入内容太长，超出浏览器小模型的上下文长度：' + e.message);
          throw e;
        }
        if (signal && signal.aborted) throw new Error('已取消');
        return cleanText(r.choices[0].message.content);
      } finally {
        if (signal) signal.removeEventListener('abort', onAbort);
      }
    }

    const c = this.cfg;
    const url = c.base.replace(/\/+$/, '') + '/chat/completions';
    const headers = { 'Content-Type': 'application/json' };
    if (c.key) headers.Authorization = 'Bearer ' + c.key;
    let fetchUrl = url;
    if (c.proxy) { fetchUrl = '/api/proxy'; headers['x-target'] = url; }
    let r;
    try {
      r = await fetch(fetchUrl, {
        method: 'POST', headers, signal,
        body: JSON.stringify({ model: c.apiModel, messages, temperature, max_tokens: maxTokens, stream: false }),
      });
    } catch (e) {
      if (signal && signal.aborted) throw new Error('已取消');
      throw new Error('网络请求失败（' + e.message + '）。' + (c.proxy ? '' : '如果是跨域问题，请勾选“通过本站中转”；Ollama 需设置 OLLAMA_ORIGINS=*'));
    }
    const text = await r.text();
    let data;
    try { data = JSON.parse(text); } catch { throw new Error(`接口返回的不是 JSON（${r.status}）：${text.slice(0, 200)}`); }
    if (!r.ok) throw new Error((data.error && (data.error.message || data.error)) || `接口错误 ${r.status}`);
    const msg = data.choices && data.choices[0] && data.choices[0].message;
    return cleanText(msg && msg.content);
  }
}

// 引擎设置面板（主控和节点共用）
export function mountEngineConfig(root, { storeKey, title = 'AI 引擎' }) {
  const def = { type: 'none', model: WEBLLM_MODELS[0].id, mirror: /^zh/i.test(navigator.language), preset: 'deepseek', base: API_PRESETS[0].base, key: '', apiModel: API_PRESETS[0].model, proxy: true };
  const cfg = { ...def, ...(store.get(storeKey) || {}) };
  root.innerHTML = `
    <label>${esc(title)}
      <select data-k="type">
        <option value="none">不使用 AI（只跑程序检验）</option>
        <option value="webllm">浏览器内置模型（WebGPU，免费，离线可用）</option>
        <option value="api">在线 API / 本机 Ollama</option>
      </select>
    </label>
    <div data-show="webllm">
      <label>模型
        <select data-k="model">${WEBLLM_MODELS.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join('')}</select>
      </label>
      <label class="chk"><input type="checkbox" data-k="mirror"> 用国内镜像下载模型（hf-mirror.com）</label>
      <p class="hint">第一次需要下载模型（几百MB到几GB），之后浏览器会缓存。手机选 0.5B 或 1.5B。</p>
    </div>
    <div data-show="api">
      <label>预设
        <select data-k="preset">${API_PRESETS.map((p) => `<option value="${p.id}">${esc(p.label)}</option>`).join('')}</select>
      </label>
      <label>接口地址 <input data-k="base" placeholder="https://xxx/v1"></label>
      <label>API Key <input data-k="key" type="password" placeholder="Ollama 可留空" autocomplete="off"></label>
      <label>模型名 <input data-k="apiModel" placeholder="例如 deepseek-chat"></label>
      <label class="chk"><input type="checkbox" data-k="proxy"> 通过本站中转（解决跨域；Ollama 不要勾）</label>
      <p class="hint">Key 只保存在这台设备的浏览器里。勾选中转时，请求会经过你自己部署的 Worker 转发，服务器不保存。</p>
    </div>`;

  const listeners = [];
  const els = {};
  root.querySelectorAll('[data-k]').forEach((el) => (els[el.dataset.k] = el));

  function show() {
    root.querySelectorAll('[data-show]').forEach((d) => (d.style.display = d.dataset.show === cfg.type ? '' : 'none'));
  }
  function fill() {
    for (const [k, el] of Object.entries(els)) {
      if (el.type === 'checkbox') el.checked = !!cfg[k];
      else el.value = cfg[k] ?? '';
    }
    show();
  }
  fill();

  root.addEventListener('change', (e) => {
    const el = e.target.closest('[data-k]');
    if (!el) return;
    const k = el.dataset.k;
    cfg[k] = el.type === 'checkbox' ? el.checked : el.value.trim();
    if (k === 'preset') {
      const p = API_PRESETS.find((x) => x.id === cfg.preset);
      if (p && p.id !== 'custom') { cfg.base = p.base; cfg.apiModel = p.model; cfg.proxy = p.proxy; }
      fill();
    }
    show();
    store.set(storeKey, cfg);
    listeners.forEach((f) => f({ ...cfg }));
  });

  return {
    get: () => ({ ...cfg }),
    onChange: (f) => listeners.push(f),
  };
}
