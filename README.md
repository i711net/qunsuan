# 群算台 · 多设备协同检验

你的几部手机和几台电脑打开同一个网页加入房间，主控页把一个大问题拆成很多份，自动分给所有设备一起算，结果实时汇总回主控页，再进一步处理。

- **程序检验**：数学猜想、公式、规则、大批量数据的检验。每台设备在浏览器里运行 `check(input)`，速度基本随设备数量线性增加。
- **AI 分析**：一个理论从多个角度检验、同一问题多路独立求解、批量出题或审题。每台设备用自己的 AI 引擎处理一部分，主控 AI 最后汇总。
- **交叉验证**：每份可以交给 2~5 台不同的设备，结果不一致的会被标出来。
- **掉线自动重派**：手机掉线、锁屏、关页面后，它手上的任务会自动交给别的设备。

## 部署（GitHub + Cloudflare）

> ⚠ 要部署成 **Worker**，不能用 Pages，因为用到了 Durable Objects（任务中心）。免费计划可以用。

1. 在 GitHub 新建一个仓库（例如 `qunsuan`），把本文件夹里的**全部文件按原目录结构**上传：
   ```
   wrangler.jsonc
   README.md
   src/worker.js
   public/index.html
   public/node.html
   public/css/style.css
   public/js/*.js
   ```
2. 打开 Cloudflare 控制台 →「Workers 和 Pages」→「创建」→ 选 **Workers** →「导入存储库 / Import a repository」→ 选这个仓库。
3. 构建设置保持默认：构建命令留空，部署命令 `npx wrangler deploy`，根目录 `/`。点「部署」。
4. 部署完成后会得到地址 `https://qunsuan.<你的子域>.workers.dev`。想用自己的域名：Worker →「设置」→「域和路由」→ 添加自定义域，例如 `qs.991828.xyz`。

以后改代码推送到 GitHub，Cloudflare 会自动重新部署。房间和任务数据保存在 Durable Object 里，重新部署不会清空。

## 使用

1. 电脑打开 `https://你的地址/`，这是**主控页**，点「创建新房间」。
2. 手机扫二维码，或打开 `https://你的地址/node.html?room=房间码`，这是**节点页**，会自动加入。
   主控电脑自己也想出力：点「本机也加入算力」。
3. 在主控页选一个模板，点「发布任务」，看进度条，最后点「汇总」。

### 节点的 AI 引擎（只有 AI 任务需要）

| 引擎 | 适合 | 说明 |
|---|---|---|
| 浏览器内置模型（WebGPU） | 有显卡的电脑、新手机 | 免费离线，第一次下载模型，之后有缓存。手机选 0.5B 或 1.5B。国内可勾“镜像下载”。iPhone 需要 iOS 26 以上的 Safari |
| 在线 API（DeepSeek / 硅基流动 / 自定义） | 所有设备，包括老手机 | 填自己的 Key，只存在该设备浏览器里。勾选“通过本站中转”可以解决跨域问题 |
| 本机 Ollama | 装了 Ollama 的电脑 | 地址 `http://localhost:11434/v1`，不要勾中转；需先设置环境变量 `OLLAMA_ORIGINS=*` 再启动 Ollama。浏览器可能会询问是否允许访问本地网络，选允许 |

主控页底部的「主控 AI」用来汇总 AI 任务的结果，设置方法相同。

### 自己写检验程序

```js
// 每台设备运行；input 来自“数字区间 / 每行一个 / 重复 N 份”
function check(input) {
  // ……计算……
  return { pass: true, 其它信息: 123 };   // pass:false 会在主控页标成“不通过”
}

// 可选：在主控页汇总，outputs 是所有成功结果组成的数组
function summarize(outputs, tasks) {
  return '共 ' + outputs.length + ' 份';
}
```

## 手机注意事项

- 让节点页保持在**前台**，勾选“保持屏幕常亮”。锁屏或切到后台时，浏览器会暂停计算。暂停后任务会在超时后自动改派。
- 手机发热时可以把“程序并发数”调低。

## 文件说明

- `src/worker.js`：Worker 入口，包括创建房间、WebSocket 转发、API 中转，以及 `Room`（Durable Object：任务队列、派发、超时回收、结果存储）
- `public/index.html` + `js/host.js`：主控页
- `public/node.html` + `js/node.js`：节点页
- `public/js/engine.js`：AI 引擎（WebLLM / OpenAI 兼容 API / Ollama）
- `public/js/templates.js`：任务模板，可以自己加
- `public/js/qrcode.js`：二维码库（qrcode-generator，MIT）

## 限制

- 一个任务最多 5000 份，一次发布的内容不超过约 900KB。
- 程序检验在 Web Worker 里运行，不能操作页面，但可以联网。只把房间码给你自己的设备。
- 主控密钥保存在主控浏览器里。换浏览器时用「复制主控密钥」，到新浏览器里输入房间码和密钥进入。
