// 群算台 · 完整分析报告：多方面分析 + 正反资料 + 总结报告（结论/可能情况/安排/解决办法）
import { esc } from './common.js';

export const REPORT_SECTIONS = [
  {
    key: 'overview',
    title: '一、问题与材料概述',
    task: '概括本次要解决的问题；说明材料来源（多少个角度/多少台设备）、材料整体质量和覆盖范围；指出材料中明显的缺口或薄弱处。约 300~500 字。',
  },
  {
    key: 'aspects',
    title: '二、多方面分析',
    task: '根据问题本身选择最合适的分析维度，至少 4 个方面（例如：原理/机制、证据强度、适用人群与条件、实际操作与可行性、成本与风险、时间因素、相关方影响等）。每个方面用一个 ### 小标题，写出：要点、依据（引用材料中的具体内容）、本方面的小结。要详细。',
  },
  {
    key: 'pro',
    title: '三、正面资料与支持观点',
    task: '系统整理所有支持性的资料、证据和观点。逐条列出，每条标明：内容、来源（来自哪个角度/哪台设备）、可信度（高/中/低）及理由。最后评价这些正面资料整体的强度和局限。',
  },
  {
    key: 'con',
    title: '四、反面资料与质疑观点',
    task: '系统整理所有反对、质疑、反例、风险、副作用方面的资料和观点。逐条列出，每条标明：内容、来源、可信度（高/中/低）及理由。最后评价反面资料整体的说服力。',
  },
  {
    key: 'compare',
    title: '五、正反对比与分歧焦点',
    task: '先用一个 Markdown 表格对比正反双方的关键论点（列：议题 | 正方观点与最强证据 | 反方观点与最强证据 | 目前倾向）。然后说明：真正的分歧点是什么、哪些不确定性最影响结论、哪些分歧可以通过进一步检验或收集资料来解决。',
  },
];

// 梳理型 / 比较型 / 方案型问题用的报告结构（不需要判断对错）
export const REPORT_SECTIONS_DESC = [
  { key: 'overview', title: '一、问题与材料概述', task: '概括本次要回答的问题、提问者真正想知道什么；说明材料覆盖了哪些方面、还缺什么。约 300 字。' },
  { key: 'aspects', title: '二、分方面详细梳理', task: '按材料中的各个角度逐一详细梳理，每个角度用一个 ### 小标题，写清楚具体的事实、时间、人物、数据和来源。要详细、准确。' },
  { key: 'table', title: '三、总览表', task: '用 Markdown 表格把最重要的信息整理成一张总览表（例如：时间线、对照表或比较表，列名按问题选择）。表格之后用几句话说明表格反映出的规律。' },
  { key: 'doubt', title: '四、不同说法与需要核实之处', task: '列出各材料之间说法不一致、时间或数据有出入、或明显缺少依据的地方，逐条说明哪种说法更可信及理由，并指出需要查哪类资料核实。' },
  { key: 'insight', title: '五、关联与解读', task: '分析各方面之间的联系（例如经历与作品、原因与结果、各方案之间的关系），给出有依据的解读，避免空泛评价。' },
];

export const SUMMARY_SECTION_DESC = {
  key: 'final',
  title: '六、总结报告',
  task: `基于前面全部内容，写出总结报告，依次包含以下小节（用 ### 小标题）：
### 1. 直接回答
用一段话直接、完整地回答提问者的问题。
### 2. 关键要点
最重要的 5~8 条结论（每条一句话，带具体时间或数据）。
### 3. 具体怎么安排 / 怎么用
如果问题涉及行动或学习，给出分步骤的安排（可用表格）；如果是知识梳理，给出记忆或理解的主线。
### 4. 仍需核实的问题
列出不确定、需要进一步查证的地方，以及建议查哪类资料。
要求：内容具体准确，不说空话套话。`,
};

export const SUMMARY_SECTION = {
  key: 'final',
  title: '六、总结报告',
  task: `基于前面全部分析，写出总结报告，必须依次包含以下小节（用 ### 小标题）：
### 1. 目前分析结果
明确的结论 + 把握度（0~100）+ 三句以内的核心理由。
### 2. 可能情况
列出 2~4 种可能的情景，每种写明：可能性（高/中/低）、出现的条件、可以观察到的信号。
### 3. 具体怎么安排
分阶段的行动计划，用 Markdown 表格（列：阶段 | 时间 | 具体事项 | 需要的资源/人员 | 完成标志）。
### 4. 具体怎么解决
针对主要问题逐条给出可操作的解决办法，写到“谁、做什么、怎么做”的程度。
### 5. 风险与应对
主要风险及对应措施（可用表格）。
### 6. 还需要进一步验证的问题
列出仍不确定、需要继续收集资料或检验的问题，并说明建议的验证方法。
要求：结论明确，安排具体可执行，不说空话套话。`,
};

export const REPORT_SYSTEM_SUFFIX = '\n\n你正在撰写一份正式分析报告中的一个章节。只依据提供的材料和公认的专业知识，不编造数据、文献和来源；材料不足时明确说明。使用 Markdown 输出，不要重复写章节大标题，小标题用 ###。每条内容只写一次，不要重复相同或相似的句子；列表一般不超过 8 条，写完就停。';

export function sectionPrompt({ title, topic, material, deviceCount, itemCount }, task) {
  return `【原任务】${title}
${topic ? '【原始问题】\n' + topic + '\n' : ''}【材料说明】共 ${itemCount} 项结果，来自 ${deviceCount} 台设备
【各设备收集的材料】
${material}

【你的写作任务】
${task}`;
}

export function summaryPrompt({ title, topic }, sectionsMd, task) {
  return `【原任务】${title}
${topic ? '【原始问题】\n' + topic + '\n' : ''}
【前面各章节的分析】
${sectionsMd}

【你的写作任务】
${task}`;
}

// ───────── 简易 Markdown → HTML ─────────
function inline(s) {
  return esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
    .replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>');
}

export function mdToHtml(md) {
  const lines = String(md || '').replace(/\r/g, '').split('\n');
  let html = '';
  let i = 0;
  let para = [];
  const flush = () => { if (para.length) { html += '<p>' + para.map(inline).join('<br>') + '</p>'; para = []; } };
  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();
    if (!t) { flush(); i++; continue; }
    let m;
    if ((m = t.match(/^(#{1,4})\s+(.*)$/))) { flush(); const n = m[1].length; html += `<h${n}>${inline(m[2])}</h${n}>`; i++; continue; }
    if (/^(-{3,}|\*{3,})$/.test(t)) { flush(); html += '<hr>'; i++; continue; }
    if (t.startsWith('|') && i + 1 < lines.length && /^\|?\s*:?-{2,}/.test(lines[i + 1].trim())) {
      flush();
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      html += '<table><thead><tr>' + cells(t).map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead><tbody>';
      i += 2;
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        html += '<tr>' + cells(lines[i]).map((c) => `<td>${inline(c)}</td>`).join('') + '</tr>';
        i++;
      }
      html += '</tbody></table>';
      continue;
    }
    if (/^([-*+]|\d+[.、)])\s+/.test(t)) {
      flush();
      const ordered = /^\d/.test(t);
      html += ordered ? '<ol>' : '<ul>';
      while (i < lines.length && /^\s*([-*+]|\d+[.、)])\s+/.test(lines[i])) {
        html += '<li>' + inline(lines[i].trim().replace(/^([-*+]|\d+[.、)])\s+/, '')) + '</li>';
        i++;
      }
      html += ordered ? '</ol>' : '</ul>';
      continue;
    }
    if (t.startsWith('>')) {
      flush();
      const q = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        const v = lines[i].trim().replace(/^>\s?/, '');
        if (v) q.push(inline(v));
        i++;
      }
      if (q.length) html += '<blockquote>' + q.join('<br>') + '</blockquote>';
      continue;
    }
    para.push(t);
    i++;
  }
  flush();
  return html;
}

export const REPORT_CSS = `
body{font-family:"PingFang SC","Microsoft YaHei",SimSun,serif;line-height:1.8;color:#111;max-width:860px;margin:30px auto;padding:0 24px;font-size:15px}
h1{font-size:24px;text-align:center;margin-bottom:6px}h2{font-size:19px;border-bottom:2px solid #333;padding-bottom:4px;margin-top:32px}
h3{font-size:16px;margin-top:20px}table{border-collapse:collapse;width:100%;margin:10px 0;font-size:14px}
th,td{border:1px solid #999;padding:6px 8px;vertical-align:top;text-align:left}th{background:#eee}
blockquote{border-left:4px solid #ccc;margin:8px 0;padding:4px 12px;color:#444}code{background:#f2f2f2;padding:0 4px}
.meta{color:#555;font-size:13px;text-align:center;margin-bottom:20px}.final{background:#f7fbff;border:1px solid #bcd;padding:4px 18px 14px;border-radius:6px}
@media print{body{margin:0}.final{break-before:page}}`;

export function reportHtmlDoc(title, md) {
  let body = mdToHtml(md);
  // 总结报告加底色
  body = body.replace(/<h2>(六、总结报告)<\/h2>([\s\S]*?)(?=<h2>|$)/, '<div class="final"><h2>$1</h2>$2</div>');
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><title>${esc(title)}</title><style>${REPORT_CSS}</style></head><body>${body}</body></html>`;
}
