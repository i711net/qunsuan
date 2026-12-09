// 群算台 · 任务模板
// 程序检验：每台设备运行 check(input)，返回值建议带 pass: true/false
// 汇总函数 summarize(outputs, tasks) 在主控端运行，outputs 是所有成功结果

export const JS_TEMPLATES = [
  {
    id: 'goldbach',
    name: '哥德巴赫猜想检验（每个大偶数 = 两个素数之和）',
    title: '哥德巴赫猜想 4~200万',
    mode: 'range', from: 4, to: 2000000, chunk: 50000, timeout: 120,
    code: `// 输入：{from, to}。检验区间内每个 ≥4 的偶数能否写成两个素数之和
function check(input) {
  const from = input.from, to = input.to;
  const isPrime = (n) => {
    if (n < 2) return false;
    if (n % 2 === 0) return n === 2;
    for (let d = 3; d * d <= n; d += 2) if (n % d === 0) return false;
    return true;
  };
  const bad = [];
  let checked = 0;
  for (let n = Math.max(4, from + (from % 2)); n <= to; n += 2) {
    let ok = false;
    for (let p = 2; p <= n / 2; p++) {
      if (isPrime(p) && isPrime(n - p)) { ok = true; break; }
    }
    if (!ok) bad.push(n);
    checked++;
  }
  return { pass: bad.length === 0, checked: checked, counterexamples: bad };
}`,
    summarize: `function summarize(outputs) {
  let checked = 0;
  const bad = [];
  for (const o of outputs) { checked += o.checked || 0; bad.push(...(o.counterexamples || [])); }
  if (bad.length) return '发现反例：' + bad.slice(0, 50).join(', ');
  return '共检验 ' + checked + ' 个偶数，全部能写成两个素数之和，未发现反例。';
}`,
  },
  {
    id: 'collatz',
    name: '考拉兹猜想检验（3n+1 最终都回到 1）',
    title: '考拉兹猜想 1~1000万',
    mode: 'range', from: 1, to: 10000000, chunk: 200000, timeout: 120,
    code: `// 输入：{from, to}。检验每个数按 3n+1 规则最终回到 1，并记录最长步数
function check(input) {
  let maxSteps = 0, maxAt = input.from;
  const bad = [];
  for (let n = Math.max(1, input.from); n <= input.to; n++) {
    let x = n, steps = 0;
    while (x !== 1) {
      x = (x % 2) ? 3 * x + 1 : x / 2;
      if (++steps > 10000) { bad.push(n); break; }
    }
    if (steps > maxSteps) { maxSteps = steps; maxAt = n; }
  }
  return { pass: bad.length === 0, maxSteps: maxSteps, maxAt: maxAt, counterexamples: bad };
}`,
    summarize: `function summarize(outputs) {
  let best = { maxSteps: 0 };
  const bad = [];
  for (const o of outputs) {
    if (o.maxSteps > best.maxSteps) best = o;
    bad.push(...(o.counterexamples || []));
  }
  return (bad.length ? '超过 10000 步未回到 1 的数：' + bad.slice(0, 50).join(', ') : '全部回到 1，未发现反例。')
    + '\\n步数最长的是 ' + best.maxAt + '，共 ' + best.maxSteps + ' 步。';
}`,
  },
  {
    id: 'pi',
    name: '蒙特卡洛估算 π（多设备一起撒点）',
    title: '蒙特卡洛估算圆周率',
    mode: 'repeat', count: 40, timeout: 120,
    code: `// 输入：{i}（第几份）。每份随机撒 500 万个点，统计落在 1/4 圆内的数量
function check(input) {
  let s = (Math.imul(input.i + 1, 2654435761) ^ Date.now()) >>> 0;
  const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  const N = 5000000;
  let inside = 0;
  for (let k = 0; k < N; k++) {
    const x = rnd(), y = rnd();
    if (x * x + y * y <= 1) inside++;
  }
  return { pass: true, inside: inside, samples: N };
}`,
    summarize: `function summarize(outputs) {
  let inside = 0, n = 0;
  for (const o of outputs) { inside += o.inside; n += o.samples; }
  const pi = 4 * inside / n;
  return '总点数 ' + n.toLocaleString() + '，估算 π ≈ ' + pi.toFixed(6) + '（误差 ' + Math.abs(pi - Math.PI).toExponential(2) + '）';
}`,
  },
  {
    id: 'europepmc',
    name: '📚 文献检索（Europe PMC 医学文献库，所有设备都能做）',
    title: '文献检索',
    mode: 'lines',
    lines: 'smoking lung cancer absolute risk\nlifelong smokers lung cancer cumulative incidence\nnever smokers lung cancer risk factors\nsmoking lung cancer genetic susceptibility',
    timeout: 60,
    code: `// 输入：一行英文检索词。到 Europe PMC（收录 PubMed / PMC）检索两轮：一般文献 + 综述/荟萃分析
// 每篇带回：作者、期刊、年卷期页、DOI/PMID/PMCID 链接、文献类型与证据等级、被引次数、MeSH 主题词、完整摘要
async function check(input) {
  const q = String(input).trim();
  const base = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search?format=json&resultType=core';
  async function search(query, size) {
    const api = base + '&pageSize=' + size + '&query=' + encodeURIComponent(query);
    const r = await fetch(ORIGIN + '/api/fetch?url=' + encodeURIComponent(api));
    if (!r.ok) throw new Error('检索失败（' + r.status + '）');
    const d = await r.json();
    return { total: d.hitCount || 0, list: (d.resultList && d.resultList.result) || [] };
  }
  function level(types, title) {
    const t = (types.join(' ') + ' ' + (title || '')).toLowerCase();
    if (t.includes('meta-analysis')) return '荟萃分析（证据等级：高）';
    if (t.includes('systematic review')) return '系统综述（证据等级：高）';
    if (t.includes('randomized controlled trial')) return '随机对照试验（证据等级：较高）';
    if (t.includes('cohort') || t.includes('prospective')) return '队列研究（证据等级：中）';
    if (t.includes('case-control') || t.includes('case control')) return '病例对照研究（证据等级：中）';
    if (t.includes('clinical trial')) return '临床试验（证据等级：中）';
    if (t.includes('guideline')) return '指南 / 共识';
    if (t.includes('review')) return '综述（证据等级：参考）';
    if (t.includes('case report')) return '病例报告（证据等级：低）';
    return '研究论文';
  }
  function pick(x) {
    const ji = x.journalInfo || {};
    const journal = (ji.journal && (ji.journal.title || ji.journal.medlineAbbreviation)) || x.journalTitle || '';
    const types = (x.pubTypeList && x.pubTypeList.pubType) || [];
    const authors = x.authorString || '';
    const short = authors.split(',').length > 3 ? authors.split(',').slice(0, 3).join(',') + ', et al.' : authors;
    const vol = ji.volume ? ';' + ji.volume + (ji.issue ? '(' + ji.issue + ')' : '') : '';
    const pages = x.pageInfo ? ':' + x.pageInfo : '';
    const links = [];
    if (x.pmid) links.push('https://pubmed.ncbi.nlm.nih.gov/' + x.pmid + '/');
    if (x.doi) links.push('https://doi.org/' + x.doi);
    if (x.pmcid) links.push('https://www.ncbi.nlm.nih.gov/pmc/articles/' + x.pmcid + '/');
    if (!links.length && x.id) links.push('https://europepmc.org/article/' + (x.source || 'MED') + '/' + x.id);
    const affs = ((x.authorList && x.authorList.author) || []).map(function (a) { return a.affiliation || (a.authorAffiliationDetailsList && a.authorAffiliationDetailsList.authorAffiliation && a.authorAffiliationDetailsList.authorAffiliation[0] && a.authorAffiliationDetailsList.authorAffiliation[0].affiliation); }).filter(Boolean);
    return {
      title: String(x.title || '').replace(/<[^>]+>/g, ''),
      authors: authors,
      journal: journal,
      year: x.pubYear || '',
      volume: ji.volume || '', issue: ji.issue || '', pages: x.pageInfo || '',
      pmid: x.pmid || '', pmcid: x.pmcid || '', doi: x.doi || '',
      citation: short + ' ' + String(x.title || '').replace(/<[^>]+>/g, '') + ' ' + journal + '. ' + (x.pubYear || '') + vol + pages + '.' + (x.doi ? ' doi:' + x.doi : '') + (x.pmid ? ' PMID: ' + x.pmid : ''),
      types: types,
      level: level(types, x.title),
      cited: x.citedByCount || 0,
      openAccess: x.isOpenAccess === 'Y',
      language: x.language || '',
      affiliation: affs[0] || '',
      mesh: ((x.meshHeadingList && x.meshHeadingList.meshHeading) || []).map(function (m) { return m.descriptorName; }).slice(0, 10),
      keywords: ((x.keywordList && x.keywordList.keyword) || []).slice(0, 10),
      links: links,
      abstract: String(x.abstractText || '').replace(/<[^>]+>/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 5000),
      database: 'Europe PMC（' + (x.source || 'MED') + '）',
    };
  }
  const a = await search(q, 8);
  let b = { total: 0, list: [] };
  try { b = await search('(' + q + ') AND (PUB_TYPE:"review" OR PUB_TYPE:"meta-analysis" OR PUB_TYPE:"systematic-review")', 5); } catch (e) {}
  const seen = {};
  const papers = [];
  for (const x of b.list.concat(a.list)) {
    const k = x.pmid || x.doi || x.id || x.title;
    if (seen[k]) continue;
    seen[k] = 1;
    papers.push(pick(x));
  }
  return { pass: papers.length > 0, query: q, total: a.total, reviewTotal: b.total, searchedAt: new Date().toISOString().slice(0, 10), papers: papers };
}`,
    summarize: `function summarize(outputs) {
  const seen = {};
  const lines = [];
  let n = 0;
  for (const o of outputs) for (const p of (o.papers || [])) {
    const k = p.pmid || p.doi || p.title;
    if (seen[k]) continue;
    seen[k] = 1;
    n++;
    lines.push(n + '. ' + (p.citation || p.title) + '\\n   类型：' + (p.level || '') + '｜被引 ' + (p.cited || 0) + ' 次' + (p.openAccess ? '｜可免费阅读全文' : '') + '\\n   链接：' + (p.links || []).join('  '));
  }
  return '共检索 ' + outputs.length + ' 组关键词，得到 ' + n + ' 篇不重复的文献（含综述 / 荟萃分析优先检索）：\\n\\n' + lines.join('\\n\\n');
}`,
  },
  {
    id: 'custom',
    name: '自定义（每行一个输入）',
    title: '自定义检验',
    mode: 'lines',
    lines: '1\n2\n3\n49\n50\n343',
    timeout: 60,
    code: `// 每行是一个输入（如果是 JSON 会自动解析成对象）
// 必须定义 check(input)，可以是 async。返回值建议包含 pass: true/false
function check(input) {
  const n = Number(input);
  return { pass: n % 7 !== 0, value: n, note: n % 7 === 0 ? '能被 7 整除' : '' };
}`,
    summarize: '',
  },
];

const SYS_MED = '你是严谨的医学与科学评审专家。用简体中文回答，条理清晰；不确定的地方直接说明，不编造文献和数据。';

// props: true = 需要逐条判断命题（自动加判断格式 + 质检）；tier: strong = 只派给在线 API / 较大模型
export const AI_TEMPLATES = [
  {
    id: 'smart',
    name: '★ 智能拆题检验（推荐：先 AI 拆题，再分发）',
    title: '智能检验',
    split: 'lines',
    topic: '长期抽烟与肺癌的必然性有没有关系',
    items: '',
    props: true, tier: 'strong', autoSplit: true,
    system: SYS_MED,
    prompt: '【提问者的问题】\n{{topic}}\n\n【你只负责这个角度】\n{{item}}\n\n要求：只围绕这个角度分析，开头先用一句话直接回答这个角度的问题；引用具体事实、数据或机制；不确定的地方直接说明，不编造研究和数字。',
    summaryPrompt: '下面是多台设备从不同角度对同一问题的分析，以及各命题的判断统计。请：\n1) 先直接回答提问者的问题；\n2) 对每个命题给出最终判断和把握度，说明理由；\n3) 指出各角度之间的矛盾或互相支持之处；\n4) 列出仍需验证的关键问题。',
    maxTokens: 1000,
  },
  {
    id: 'theory',
    name: '多角度检验一个理论 / 假说',
    title: '理论检验',
    split: 'lines',
    topic: '长期每天少量饮酒能降低心血管疾病风险',
    items: '支持该理论的证据与机制\n反对证据、反例与混杂因素\n研究方法上的漏洞（偏倚、因果倒置、选择性报告等）\n适用人群与边界条件\n如果该理论成立，可以推出哪些可检验的预测\n临床实践中应如何对待这一说法',
    system: SYS_MED,
    props: true, tier: 'strong',
    prompt: '【待检验的理论 / 问题】\n{{topic}}\n\n【你只负责这个角度】{{item}}\n\n请只从这个角度分析，不要面面俱到。先写一句核心结论，再写 3~5 条依据。',
    summaryPrompt: '下面是多台设备分别从不同角度对同一理论的分析。请：\n1) 综合给出最终结论和把握度；\n2) 指出各角度之间的矛盾或互相支持之处；\n3) 列出仍需验证的关键问题。',
    maxTokens: 900,
  },
  {
    id: 'multi-solve',
    tier: 'strong',
    name: '同一问题多次独立求解（多路探索，取共识）',
    title: '多路求解',
    split: 'repeat', count: 6,
    topic: '一位 65 岁男性，突发胸痛 2 小时，心电图 II、III、aVF 导联 ST 段抬高，血压 85/50 mmHg。最可能的诊断与首要处理是什么？',
    items: '',
    system: SYS_MED,
    prompt: '{{topic}}\n\n（这是第 {{index}} 次独立尝试。请独立思考，必要时换一种思路，给出完整推理和最终答案。最后一行写：最终答案：……）',
    summaryPrompt: '下面是同一问题的多份独立解答。请：\n1) 找出多数一致的答案；\n2) 列出分歧点，判断哪种更可能正确及理由；\n3) 给出最终答案。',
    maxTokens: 1000,
  },
  {
    id: 'make-questions',
    tier: 'strong',
    name: '批量出题（每行一个知识点）',
    title: '批量出题',
    split: 'lines',
    topic: '内科学，执业医师考试难度，A1 型单选题，5 个选项',
    items: '急性 ST 段抬高型心肌梗死的心电图演变\n2 型糖尿病的一线降糖药\n社区获得性肺炎的常见病原体\n肝硬化腹水的治疗原则\n缺铁性贫血的实验室检查特点',
    system: '你是资深医学命题专家，出题严谨、答案唯一、解析简洁。用简体中文。',
    prompt: '出题要求：{{topic}}\n知识点：{{item}}\n\n请出 1 道题，严格按以下格式：\n题干：……\nA. ……\nB. ……\nC. ……\nD. ……\nE. ……\n答案：X\n解析：……',
    summaryPrompt: '把下面这些题目整理成统一格式的题库。检查每题答案是否正确、选项是否有多个可选；有问题的题目在末尾标注【需复核】并说明原因。',
    maxTokens: 700,
  },
  {
    id: 'review-questions',
    tier: 'strong',
    name: '批量审核题目（每道题之间空一行）',
    title: '题目审核',
    split: 'blank',
    topic: '审核标准：执业医师考试，答案必须唯一且符合最新指南',
    items: '题干：治疗急性心肌梗死溶栓的最佳时间窗是发病后\nA. 1 小时内\nB. 3 小时内\nC. 6 小时内\nD. 12 小时内\nE. 24 小时内\n答案：D\n\n题干：缺铁性贫血最早出现的实验室改变是\nA. 血清铁降低\nB. 血清铁蛋白降低\nC. 转铁蛋白饱和度降低\nD. 小细胞低色素性贫血\nE. 骨髓铁粒幼细胞减少\n答案：A',
    system: '你是严格的医学试题审核专家。用简体中文。',
    prompt: '{{topic}}\n\n【待审核题目】\n{{item}}\n\n请判断：\n1) 标准答案是否正确（如有误给出正确答案）；\n2) 题干是否有歧义；\n3) 是否存在多个可选答案；\n最后一行写：审核结果：通过 / 需修改 / 错误',
    summaryPrompt: '下面是各题的审核意见。请列出：需要修改或答案错误的题（附简要理由和修改建议），以及通过的题目数量。',
    maxTokens: 700,
  },
  {
    id: 'organize',
    name: '📝 资料整理（小模型也能做：逐篇提取要点）',
    title: '资料整理',
    split: 'blank',
    tier: 'any', qcLight: true,
    topic: '',
    items: '（点下方“导入资料”，把文献检索结果逐篇导入到这里；也可以直接粘贴资料，每段之间空一行）',
    system: '你是资料整理助手。只根据给出的资料内容整理，不添加资料里没有的信息。用简体中文。',
    prompt: '【研究的问题】\n{{topic}}\n\n【资料】\n{{item}}\n\n请把这份资料整理成：\n1. 一句话概括（中文）\n2. 要点（最多 5 条）\n3. 关键数字（没有就写“无”）\n4. 与研究问题的关系：支持 / 反对 / 中性 / 无关（选一个），并用一句话说明',
    summaryPrompt: '下面是逐篇整理好的资料。请合并成一份资料综述：按“支持 / 反对 / 中性”分组，列出关键数字和来源。',
    maxTokens: 600,
  },
  {
    id: 'custom-ai',
    name: '自定义（每行一个子问题）',
    title: 'AI 分析',
    split: 'lines',
    topic: '',
    items: '',
    system: SYS_MED,
    prompt: '{{topic}}\n\n本次处理：{{item}}',
    summaryPrompt: '请汇总下面所有设备的分析结果，给出结论。',
    maxTokens: 1024,
  },
];
