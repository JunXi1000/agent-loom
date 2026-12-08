import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, dirname, normalize, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  KINDS,
  listResources,
  getResource,
  createResource,
  updateResource,
  removeResource,
  referencesOf,
  testResource,
  testAll,
  resolved
} from './lib/resources.mjs';
import { secretsState } from './lib/secrets.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const DIST = join(ROOT, 'dist');
const RUNS = join(ROOT, 'runs');
const GRAPH_FILE = join(ROOT, 'graph.json');
const PORT = Number(process.env.PORT || 7792);

const DEV_DB = join(ROOT, 'dev.db');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2'
};

const uid = () => Math.random().toString(36).slice(2, 9);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (s) => createHash('sha1').update(s).digest('hex').slice(0, 12);

/* ---------------------------------------------------------------- 端口类型 */

const PORT_TYPES = {
  text: { label: '文本', series: 1 },
  spec: { label: '规范', series: 6 },
  artifact: { label: '产物', series: 4 },
  verdict: { label: '判定', series: 2 }
};

const PORTS = {
  entry: {
    in: [],
    out: [{ id: 'prompt', type: 'text' }]
  },
  spec: {
    in: [],
    out: [{ id: 'spec', type: 'spec' }]
  },
  coordinator: {
    in: [{ id: 'prompt', type: 'text' }],
    out: [
      { id: 'task1', type: 'text' },
      { id: 'task2', type: 'text' }
    ]
  },
  agent: {
    in: [
      { id: 'prompt', type: 'text' },
      { id: 'spec', type: 'spec', optional: true }
    ],
    out: [{ id: 'artifact', type: 'artifact' }]
  },
  verify: {
    in: [
      { id: 'artifact', type: 'artifact' },
      { id: 'artifact2', type: 'artifact', optional: true },
      { id: 'artifact3', type: 'artifact', optional: true },
      { id: 'spec', type: 'spec', optional: true }
    ],
    out: [{ id: 'verdict', type: 'verdict' }]
  },
  /* 环境窗口：既是能用的工具面板，也是数据流里的节点 */
  browser: {
    in: [],
    out: [{ id: 'artifact', type: 'artifact' }]
  },
  db: {
    in: [],
    out: [{ id: 'artifact', type: 'artifact' }]
  },
  api: {
    in: [],
    out: [{ id: 'artifact', type: 'artifact' }]
  },
  /* CLI 型 Agent 的入口：在服务端 spawn 一条本地命令 */
  cli: {
    in: [
      { id: 'prompt', type: 'text', optional: true },
      { id: 'spec', type: 'spec', optional: true }
    ],
    out: [{ id: 'artifact', type: 'artifact' }]
  }
};

/* ------------------------------------------------------------------ 策略层 */

const TOOLS = {
  dispatch: { label: '派发', hint: '把子任务交给下游节点' },
  plan: { label: '拆解', hint: '把目标拆成子任务' },
  read: { label: '读文件', hint: '读工作区文件' },
  write: { label: '写文件', hint: '产出交付物' },
  shell: { label: '执行命令', hint: '跑任意命令' },
  build: { label: '构建', hint: '跑构建与测试' },
  verify: { label: '验收', hint: '按规则判定产物' }
};

const MAX_DEPTH = Number(process.env.MAX_DEPTH || 3);
const MAX_FANOUT = 3;

/* 新建节点时的默认配置 */
const DEFAULTS = {
  entry: { name: '目标输入', role: '任务起点', prompt: '' },
  spec: { name: 'design.md', role: '规范 · 只读', text: '- ' },
  coordinator: { name: '总控', role: '拆解 · 派发', tools: ['plan', 'dispatch', 'read'] },
  agent: { name: '新 Agent', role: '待配置 · 点击右侧填', adapter: 'openai', tools: ['read', 'write'], strict: true },
  verify: { name: '验收', role: '机器判定', tools: ['verify'] },
  browser: { name: '前端页面', role: '预览 · 真渲染', url: 'http://127.0.0.1:7792/demo/' },
  db: { name: '数据库', role: '只读 · SQLite', dbPath: './dev.db', sql: 'SELECT id, user_id, amount_cents, status FROM orders ORDER BY id DESC LIMIT 12' },
  api: { name: '接口', role: '请求 · 响应', method: 'GET', url: 'http://127.0.0.1:7792/api/graph', body: '' },
  cli: {
    name: 'CLI Agent',
    role: '本地命令行 · claude / codex',
    command: '',
    cwd: '.',
    prompt: '',
    timeout: 180,
    tools: ['shell', 'write']
  }
};

// 每个类型都有一个起始尺寸。给了尺寸，节点才能被拖动改大小：
// 大小写在 node.width/height 上，节点内部用 100% 撑满，CSS 不再钉死像素。
const DEFAULT_SIZE = {
  entry: { width: 244, height: 134 },
  spec: { width: 252, height: 172 },
  coordinator: { width: 232, height: 128 },
  agent: { width: 252, height: 128 },
  verify: { width: 254, height: 138 },
  browser: { width: 460, height: 320 },
  db: { width: 500, height: 360 },
  api: { width: 440, height: 320 },
  cli: { width: 560, height: 360 }
};

/* ------------------------------------------------------------------ 状态层 */

let graph = JSON.parse(await readFile(GRAPH_FILE, 'utf8'));
const cache = new Map();
const runs = [];
const clients = new Set();
let running = null;

function emit(evt) {
  const payload = `data: ${JSON.stringify(evt)}\n\n`;
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {
      clients.delete(res);
    }
  }
}

const nodeOf = (id) => graph.nodes.find((n) => n.id === id);
const nodeOfByName = (name) => graph.nodes.find((n) => n.data?.name === name || n.id === name);

/** 节点引用了资源，就用资源的真实配置（含凭证）；没引用才看节点自己填的字段。
 *  这条规则只活在服务端——前端永远拿不到解密后的值。 */
function nodeResource(data) {
  if (!data?.resourceId) return null;
  const raw = getResource(data.resourceId);
  if (!raw) return null;
  return { raw, cfg: resolved(raw) };
}

/** 资源指纹：绑了资源的节点，资源一改缓存就得失效。
 *  否则把库文件从 A 换到 B，节点 data 一个字没变，缓存照样命中，跑出来还是旧结果。 */
function resourceFingerprint(data) {
  if (!data?.resourceId) return '';
  const r = getResource(data.resourceId);
  if (!r) return 'missing';
  return sha(JSON.stringify({ k: r.kind, c: r.config }));
}

/** 绑了资源就把节点上跟它重复的字段删掉。
 *  否则节点里躺着一个 dbPath、执行时却用资源的，改了半天没反应，是最难查的那类 bug。 */
function dropResourceOwnedFields(data) {
  if (!data?.resourceId) return data;
  const r = getResource(data.resourceId);
  if (!r) return data;
  const owned = r.kind === 'db' ? ['dbPath'] : r.kind === 'repo' ? ['cwd'] : [];
  if (!owned.length) return data;
  const out = { ...data };
  for (const k of owned) delete out[k];
  return out;
}

function portsOf(node) {
  return PORTS[node.type] || { in: [], out: [] };
}

function portDef(node, handle, dir) {
  return portsOf(node)[dir].find((p) => p.id === handle);
}

/* -------------------------------------------------------------- 图校验 */

function hasCycle(nodes, edges, extra) {
  const all = extra ? [...edges, extra] : edges;
  const adj = new Map();
  for (const e of all) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    adj.get(e.source).push(e.target);
  }
  const state = new Map();
  const walk = (id) => {
    if (state.get(id) === 1) return true;
    if (state.get(id) === 2) return false;
    state.set(id, 1);
    for (const next of adj.get(id) || []) if (walk(next)) return true;
    state.set(id, 2);
    return false;
  };
  for (const n of nodes) if (walk(n.id)) return true;
  return false;
}

function checkEdge({ source, sourceHandle, target, targetHandle }) {
  const s = nodeOf(source);
  const t = nodeOf(target);
  if (!s || !t) return { ok: false, code: 'NODE_MISSING', message: '节点不存在' };
  if (source === target) return { ok: false, code: 'SELF', message: '不能连自己' };
  const sp = portDef(s, sourceHandle, 'out');
  const tp = portDef(t, targetHandle, 'in');
  if (!sp) return { ok: false, code: 'PORT_MISSING', message: `输出端口 ${sourceHandle} 不存在` };
  if (!tp) return { ok: false, code: 'PORT_MISSING', message: `输入端口 ${targetHandle} 不存在` };
  if (sp.type !== tp.type) {
    return {
      ok: false,
      code: 'TYPE_MISMATCH',
      message: `类型不匹配：${PORT_TYPES[sp.type].label} 接不进 ${PORT_TYPES[tp.type].label}`
    };
  }
  if (hasCycle(graph.nodes, graph.edges, { source, target })) {
    return { ok: false, code: 'CYCLE', message: '这条边会成环，图必须是 DAG' };
  }
  return { ok: true, type: sp.type };
}

function inputsOf(node, edges = graph.edges) {
  return edges
    .filter((e) => e.target === node.id)
    .map((e) => ({ targetHandle: e.targetHandle, source: e.source, sourceHandle: e.sourceHandle }));
}

function missingInputs(node) {
  const incoming = inputsOf(node);
  return portsOf(node)
    .in.filter((p) => !p.optional && !incoming.some((i) => i.targetHandle === p.id))
    .map((p) => PORT_TYPES[p.type].label);
}

/* ------------------------------------------------------------ 执行集合 */

function reachableFrom(rootId) {
  const forward = new Set([rootId]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of graph.edges) {
      if (forward.has(e.source) && !forward.has(e.target)) {
        forward.add(e.target);
        changed = true;
      }
    }
  }
  const set = new Set(forward);
  const stack = [...forward];
  while (stack.length) {
    const id = stack.pop();
    for (const e of graph.edges) {
      if (e.target === id && !set.has(e.source)) {
        set.add(e.source);
        stack.push(e.source);
      }
    }
  }
  return set;
}

function topoOrder(ids) {
  const inDeg = new Map([...ids].map((id) => [id, 0]));
  const adj = new Map([...ids].map((id) => [id, []]));
  for (const e of graph.edges) {
    if (!ids.has(e.source) || !ids.has(e.target)) continue;
    adj.get(e.source).push(e.target);
    inDeg.set(e.target, (inDeg.get(e.target) || 0) + 1);
  }
  const queue = [...ids].filter((id) => (inDeg.get(id) || 0) === 0);
  const order = [];
  while (queue.length) {
    const id = queue.shift();
    order.push(id);
    for (const next of adj.get(id) || []) {
      inDeg.set(next, inDeg.get(next) - 1);
      if (inDeg.get(next) === 0) queue.push(next);
    }
  }
  return order;
}

/* -------------------------------------------------------------- 节点执行 */

function nowLabel() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function makeArtifact(node, task, spec) {
  const strict = !!node.data.strict;
  const violations = strict
    ? []
    : [
        'pages/home.css: 间距 10px，不在 4 / 8 / 12 / 24 四档',
        'components/Card.css: 标题字重 600，只允许 400 / 500'
      ];
  const files = 6;
  const lines = [];
  lines.push(`# ${node.data.name || '执行节点'} 交付物`);
  lines.push('');
  lines.push('## 任务');
  lines.push(task.split('\n')[0].slice(0, 120));
  lines.push('');
  lines.push('## 产物');
  lines.push(`- 改动文件：${files}`);
  lines.push('- 间距映射：10px → 8px，14px → 12px，18px → 24px');
  lines.push('- 颜色：14 处硬编码 hex 已抽成变量');
  lines.push('- patch：runs/ 下留档，未直接提交');
  if (spec) {
    lines.push('');
    lines.push('## 遵循的规范');
    lines.push(spec.trim());
  }
  lines.push('');
  lines.push('## 违规');
  if (violations.length) for (const v of violations) lines.push(`- ${v}`);
  else lines.push('- 无');
  return { text: lines.join('\n'), violations };
}

/* ------------------------------------------- 模型适配（OpenAI 兼容协议） */

const MODEL_TIMEOUT = Number(process.env.MODEL_TIMEOUT || 120000);
const MAX_TOOL_ROUNDS = Number(process.env.MAX_TOOL_ROUNDS || 4);

// apiKey 支持写 ${ENV_NAME}，避免把密钥写进 graph.json 被提交
function envExpand(s) {
  return String(s || '').replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, k) => process.env[k] || '');
}

function chatUrl(baseUrl) {
  const b = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!b) return '';
  return /\/chat\/completions$/.test(b) ? b : `${b}/chat/completions`;
}

/**
 * 一次对话调用。优先用流式；端点若返回整包 JSON 也能吃。
 * onDelta 收到增量文本，用于在画布上显示"正在输出"。
 */
async function chat({ baseUrl, apiKey, model, messages, tools, temperature, onDelta }) {
  const url = chatUrl(baseUrl);
  if (!url) throw Object.assign(new Error('没有配置 baseUrl'), { code: 'CONFIG' });
  if (!model) throw Object.assign(new Error('没有配置 model'), { code: 'CONFIG' });

  const body = { model, messages, stream: true };
  if (tools?.length) body.tools = tools;
  if (typeof temperature === 'number') body.temperature = temperature;

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), MODEL_TIMEOUT);
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {})
      },
      body: JSON.stringify(body),
      signal: ac.signal
    });
  } catch (err) {
    clearTimeout(timer);
    if (err.name === 'AbortError') {
      throw Object.assign(new Error(`模型响应超时（${MODEL_TIMEOUT / 1000}s）`), { code: 'TIMEOUT' });
    }
    throw Object.assign(new Error(`连不上模型端点 ${url}：${err.message}`), { code: 'NETWORK' });
  }

  if (!res.ok) {
    clearTimeout(timer);
    const text = await res.text().catch(() => '');
    throw Object.assign(new Error(`模型端点返回 ${res.status}：${text.slice(0, 200)}`), { code: 'HTTP' });
  }

  if (!(res.headers.get('content-type') || '').includes('event-stream')) {
    const j = await res.json();
    clearTimeout(timer);
    const msg = j.choices?.[0]?.message || {};
    if (msg.content) onDelta?.(msg.content);
    return { content: msg.content || '', toolCalls: msg.tool_calls || [], usage: j.usage };
  }

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  let content = '';
  const calls = [];

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === '[DONE]') continue;
        let j;
        try {
          j = JSON.parse(payload);
        } catch {
          continue;
        }
        const delta = j.choices?.[0]?.delta;
        if (!delta) continue;
        if (delta.content) {
          content += delta.content;
          onDelta?.(delta.content);
        }
        for (const tc of delta.tool_calls || []) {
          const i = tc.index ?? 0;
          calls[i] = calls[i] || { id: '', type: 'function', function: { name: '', arguments: '' } };
          if (tc.id) calls[i].id = tc.id;
          if (tc.function?.name) calls[i].function.name += tc.function.name;
          if (tc.function?.arguments) calls[i].function.arguments += tc.function.arguments;
        }
      }
    }
  } finally {
    clearTimeout(timer);
    reader.cancel().catch(() => {});
  }

  return { content, toolCalls: calls.filter(Boolean) };
}

/* ------------------------------------- 工具：让 agent 自己决定找谁帮忙 */

function agentNodes() {
  return graph.nodes.filter((n) => n.type === 'agent');
}

function toolsFor(node) {
  const d = node.data || {};
  const has = (t) => (d.tools || []).includes(t);
  const defs = [];

  if (has('dispatch')) {
    const peers = agentNodes()
      .filter((n) => n.id !== node.id)
      .map((n) => (n.data.role ? `${n.data.name}（${n.data.role}）` : n.data.name));
    defs.push({
      type: 'function',
      function: {
        name: 'ask_agent',
        description:
          '把一段任务交给画布里的另一个 Agent，同步等它做完并把结论拿回来。' +
          '遇到不属于自己职责的活，用它交出去，不要自己硬干。',
        parameters: {
          type: 'object',
          properties: {
            agent: {
              type: 'string',
              description: `目标 Agent 的名字。可选：${peers.join('、') || '（当前没有其他 Agent）'}`
            },
            task: { type: 'string', description: '要它做什么，写清楚输入和期望产出' }
          },
          required: ['agent', 'task']
        }
      }
    });
  }

  if (has('read')) {
    defs.push({
      type: 'function',
      function: {
        name: 'read_artifact',
        description: '读取本轮运行中某个节点已经产出的交付物全文。',
        parameters: {
          type: 'object',
          properties: { node: { type: 'string', description: '节点名字' } },
          required: ['node']
        }
      }
    });
  }

  defs.push({
    type: 'function',
    function: {
      name: 'list_agents',
      description: '列出画布上所有 Agent 的名字、职责和可用工具。',
      parameters: { type: 'object', properties: {} }
    }
  });

  return defs;
}

function systemPrompt(node) {
  const d = node.data || {};
  const lines = [`你是「${d.name || 'Agent'}」，在一条多 Agent 协作流水线里工作。`];
  if (d.role) lines.push(`职责边界：${d.role}。`);
  lines.push('');
  lines.push('工作规则：');
  lines.push('1. 只做职责范围内的事。范围外的活，用 ask_agent 交给合适的节点，不要越权自己做。');
  lines.push('2. 产出要具体：改了什么、改在哪、怎么验证。禁止写「已完成」「已优化」这类没有信息的结论。');
  lines.push('3. 如果任务与给定规范冲突，直接指出冲突条目，不要擅自变通。');
  if (d.system) {
    lines.push('');
    lines.push(d.system);
  }
  return lines.join('\n');
}

function userPrompt(node, inputs) {
  const parts = ['## 任务', inputs.prompt || ''];
  if (inputs.spec) parts.push('', '## 必须遵循的规范', inputs.spec);
  if (inputs.artifact) parts.push('', '## 上游产物（供参考）', String(inputs.artifact).slice(0, 4000));
  return parts.join('\n');
}

/** 按名字找 agent 节点 */
function findAgent(name) {
  const key = String(name || '').trim();
  return (
    agentNodes().find((n) => n.data.name === key) ||
    agentNodes().find((n) => n.id === key) ||
    agentNodes().find((n) => (n.data.name || '').includes(key) && key.length >= 2) ||
    null
  );
}

/**
 * 跑一个 agent 节点的模型对话（含工具循环）。
 * 供图执行与 ask_agent 递归共用。
 */
async function runAgentNode(node, run, inputs, ctx, log) {
  const d = node.data || {};
  const task = inputs.prompt || '';
  if (!task) throw Object.assign(new Error('没有收到 prompt'), { code: 'INPUT' });

  const adapter = d.adapter || 'openai';
  // baseUrl 优先：填了端点就按 OpenAI 兼容协议真跑，adapter 字段只作标记
  if (d.baseUrl && adapter !== 'mock') {
    // fallthrough 到下面的模型调用
  } else {
    // 没有端点就走模拟，保证演示图开箱能跑
    if (adapter === 'acp') log('adapter=acp 尚未实现，本次按模拟产出（想真跑就填 baseUrl）');
    await sleep(320 + Math.random() * 380);
    const art = makeArtifact(node, task, inputs.spec);
    run.artifacts[node.id] = art.text;
    return { text: art.text, violations: art.violations, simulated: true };
  }

  const messages = [
    { role: 'system', content: systemPrompt(node) },
    { role: 'user', content: userPrompt(node, inputs) }
  ];
  const tools = toolsFor(node);

  let text = '';
  let rounds = 0;
  let toolCount = 0;

  while (rounds < MAX_TOOL_ROUNDS) {
    rounds += 1;

    let received = 0;
    let tail = '';
    let lastFlush = 0;
    const res = await chat({
      baseUrl: d.baseUrl,
      apiKey: envExpand(d.apiKey),
      model: d.model,
      messages,
      tools,
      temperature: typeof d.temperature === 'number' ? d.temperature : undefined,
      onDelta: (delta) => {
        received += delta.length;
        tail = (tail + delta).slice(-48).replace(/\s+/g, ' ');
        const now = Date.now();
        if (now - lastFlush > 700) {
          lastFlush = now;
          log(`▍ ${received} 字 · …${tail}`);
        }
      }
    });

    text += res.content || '';

    if (!res.toolCalls.length) break;

    messages.push({
      role: 'assistant',
      content: res.content || null,
      tool_calls: res.toolCalls
    });

    for (const tc of res.toolCalls) {
      toolCount += 1;
      const name = tc.function?.name || '';
      let args = {};
      try {
        args = JSON.parse(tc.function?.arguments || '{}');
      } catch {
        args = {};
      }

      let output = '';
      try {
        if (name === 'ask_agent') {
          output = await callPeer({ from: node, run, ctx, log, ...args });
        } else if (name === 'read_artifact') {
          const target = findAgent(args.node) || nodeOfByName(args.node);
          if (!target) throw new Error(`找不到节点「${args.node}」`);
          output = run.artifacts[target.id] || `「${target.data?.name}」本轮还没有产出`;
        } else if (name === 'list_agents') {
          output = agentNodes()
            .map((n) => `- ${n.data.name}：${n.data.role || '无说明'}｜工具 ${(n.data.tools || []).join('/') || '无'}`)
            .join('\n');
        } else {
          output = `未知工具 ${name}`;
        }
      } catch (err) {
        // 工具失败不打断整轮，把原因交回给模型，让它自己换策略
        output = `调用失败：${err.message}`;
        log(`✗ ${name} 失败：${err.message}`);
      }

      messages.push({
        role: 'tool',
        tool_call_id: tc.id || `call_${toolCount}`,
        content: String(output).slice(0, 8000)
      });
    }
  }

  if (rounds >= MAX_TOOL_ROUNDS) {
    log(`工具轮次已达上限 ${MAX_TOOL_ROUNDS}，停止继续调用`);
  }

  text = (text || '').trim();
  if (!text) throw Object.assign(new Error('模型没有返回任何内容'), { code: 'EMPTY' });

  run.artifacts[node.id] = text;
  return { text, toolCount, rounds };
}

/** ask_agent 的实际执行：带链重入与深度护栏 */
async function callPeer({ from, run, ctx, log, agent, task }) {
  const target = findAgent(agent);
  if (!target) throw new Error(`画布上没有名为「${agent}」的 Agent`);
  if (target.id === from.id) throw new Error('不能把任务派给自己');
  if (ctx.chain.includes(target.id)) {
    throw new Error(`调用链里已经出现过「${target.data.name}」，拒绝重入（防止 A→B→A 死循环）`);
  }
  if (ctx.depth >= MAX_DEPTH) {
    throw new Error(`调用深度已达上限 ${MAX_DEPTH} 层，请自己完成或交回给上游`);
  }

  const t0 = Date.now();
  emit({
    type: 'node-call',
    runId: run.id,
    nodeId: target.id,
    from: from.id,
    fromName: from.data.name,
    depth: ctx.depth + 1,
    at: nowLabel()
  });
  log(`→ 交给 ${target.data.name}：${String(task).slice(0, 48)}`);

  try {
    const out = await runAgentNode(
      target,
      run,
      { prompt: task },
      { depth: ctx.depth + 1, chain: [...ctx.chain, from.id] },
      (t) => log(`  [${target.data.name}] ${t}`)
    );
    emit({
      type: 'node-call-done',
      runId: run.id,
      nodeId: target.id,
      from: from.id,
      fromName: from.data.name,
      ms: Date.now() - t0,
      ok: true,
      at: nowLabel()
    });
    log(`← ${target.data.name} 回来了（${out.text.length} 字）`);
    return out.text;
  } catch (err) {
    emit({
      type: 'node-call-done',
      runId: run.id,
      nodeId: target.id,
      from: from.id,
      fromName: from.data.name,
      ms: Date.now() - t0,
      ok: false,
      reason: err.message,
      at: nowLabel()
    });
    throw err;
  }
}

/* ---------------------------------------------------- 环境窗口（真跑，不是模拟） */

let sqliteMod = null;
async function sqlite() {
  if (!sqliteMod) sqliteMod = await import('node:sqlite');
  return sqliteMod;
}

function dbFile(p) {
  const f = p && String(p).trim() ? String(p).trim() : './dev.db';
  if (/^([a-zA-Z]:[\\/]|[\\/])/.test(f)) return f;
  return join(ROOT, f);
}

async function withDb(fn, file) {
  const { DatabaseSync } = await sqlite();
  const db = new DatabaseSync(dbFile(file), { readOnly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

export async function dbTables(file) {
  return withDb((db) => {
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);
    return names.map((name) => {
      const n = db.prepare(`SELECT count(*) AS n FROM "${name}"`).get().n;
      const cols = db.prepare(`PRAGMA table_info("${name}")`).all().map((c) => ({ name: c.name, type: c.type }));
      return { name, rows: n, columns: cols };
    });
  }, file);
}

const MAX_ROWS = 300;

export async function dbQuery(sql, file) {
  const trimmed = String(sql || '').trim();
  if (!trimmed) throw Object.assign(new Error('SQL 是空的'), { code: 'INPUT' });
  if (/;\s*\S/.test(trimmed)) throw Object.assign(new Error('一次只能跑一条语句'), { code: 'SQLLITE' });
  if (/^\s*(attach|detach|pragma|vacuum|insert|update|delete|drop|alter|create)/i.test(trimmed)) {
    throw Object.assign(new Error('只读窗口：只允许 SELECT / WITH'), { code: 'READONLY' });
  }
  return withDb((db) => {
    const t0 = Date.now();
    const stmt = db.prepare(trimmed);
    const columns = stmt.columns().map((c) => c.name);
    const rows = stmt.all().slice(0, MAX_ROWS).map((r) => columns.map((c) => (r[c] === null ? null : r[c])));
    return { columns, rows, ms: Date.now() - t0, truncated: rows.length >= MAX_ROWS };
  }, file);
}

export async function probeHttp({ method = 'GET', url, headers, body } = {}) {
  if (!url) throw Object.assign(new Error('没有填 URL'), { code: 'INPUT' });
  let target;
  try {
    target = new URL(url);
  } catch {
    throw Object.assign(new Error(`URL 不合法：${url}`), { code: 'INPUT' });
  }
  const t0 = Date.now();
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(target, {
      method,
      headers: headers && Object.keys(headers).length ? headers : body ? { 'content-type': 'application/json' } : undefined,
      body: method === 'GET' || method === 'HEAD' ? undefined : body || undefined,
      signal: ctl.signal
    });
    const text = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* 不是 JSON 就按文本回去 */
    }
    return {
      ok: res.ok,
      status: res.status,
      ms: Date.now() - t0,
      bytes: Buffer.byteLength(text),
      headers: Object.fromEntries(res.headers.entries()),
      body: text.slice(0, 20000),
      json: parsed
    };
  } catch (err) {
    return {
      ok: false,
      status: 0,
      ms: Date.now() - t0,
      error: err.name === 'AbortError' ? '请求超时（8s）' : err.message,
      body: '',
      headers: {}
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function probePage(url) {
  if (!url) throw Object.assign(new Error('没有填页面地址'), { code: 'INPUT' });
  const r = await probeHttp({ method: 'GET', url });
  const html = r.body || '';
  const title = (html.match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [, ''])[1].trim();
  const scripts = (html.match(/<script/gi) || []).length;
  const brokenAssets = [];
  for (const m of html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/gi)) {
    const p = m[1];
    if (/^(https?:)?\/\//.test(p) || p.startsWith('data:')) continue;
    try {
      const abs = new URL(p, url).toString();
      const head = await probeHttp({ method: 'GET', url: abs });
      if (!head.ok) brokenAssets.push(`${p} → ${head.status || head.error}`);
    } catch {
      /* 忽略单个资源失败 */
    }
    if (brokenAssets.length >= 4) break;
  }
  return { ...r, title, scripts, brokenAssets };
}

/* --------------------------------------------------- CLI 进程（没有 PTY） */

const CLI_TIMEOUT = Number(process.env.CLI_TIMEOUT || 180);
const CLI_MAX_OUTPUT = 200000;
const cliActive = new Map();
const whichCache = new Map();

const CLI_PRESETS = [
  { name: 'Claude Code', bin: 'claude', command: 'claude -p', note: '提示词走 stdin' },
  { name: 'Codex', bin: 'codex', command: 'codex exec "{{prompt}}"' },
  { name: 'Gemini CLI', bin: 'gemini', command: 'gemini -p "{{prompt}}"' },
  { name: 'Ollama', bin: 'ollama', command: 'ollama run qwen3 "{{prompt}}"' }
];

// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]|\u001b\][^\u0007]*\u0007/g;
const stripAnsi = (s) => String(s).replace(ANSI, '');

function fillTpl(tpl, vars) {
  return String(tpl || '').replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k])));
}

/** 树状杀进程：Windows 上 shell:true 起的是 cmd，孙进程要一起带走 */
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    try {
      spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      return;
    } catch {
      /* 落到下面的 kill */
    }
  }
  try {
    child.kill('SIGKILL');
  } catch {
    /* noop */
  }
}

/**
 * 跑一条本地命令，边跑边把输出吐出来。
 * 没有 PTY —— 交互式 TUI（直接敲 claude 进 REPL）跑不了，
 * 能吃的是 claude -p / codex exec / gemini -p 这类一次性命令。
 */
function runCli({ command, cwd, prompt, timeout = CLI_TIMEOUT, onChunk, onStart }) {
  return new Promise((done, fail) => {
    const line = String(command || '').trim();
    if (!line) {
      fail(Object.assign(new Error('没有填命令'), { code: 'CONFIG' }));
      return;
    }
    const dir = resolve(ROOT, cwd || '.');
    const id = uid();
    const started = Date.now();
    const limitSec = Math.max(5, Math.min(Number(timeout) || CLI_TIMEOUT, 600));

    let child;
    try {
      child = spawn(line, [], {
        cwd: dir,
        shell: true,
        windowsHide: true,
        env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0', TERM: 'dumb', CI: '1' }
      });
    } catch (err) {
      fail(Object.assign(new Error(`命令起不来：${err.message}`), { code: 'SPAWN' }));
      return;
    }

    cliActive.set(id, child);
    onStart?.({ id, command: line, cwd: dir });

    let out = '';
    let err = '';
    let timedOut = false;
    let settled = false;

    const take = (stream) => (buf) => {
      const text = stripAnsi(buf.toString('utf8'));
      if (stream === 'out') {
        if (out.length < CLI_MAX_OUTPUT) out += text;
      } else if (err.length < CLI_MAX_OUTPUT) {
        err += text;
      }
      onChunk?.({ stream, text, total: out.length + err.length });
    };
    child.stdout?.on('data', take('out'));
    child.stderr?.on('data', take('err'));

    // 模板里没有 {{prompt}} 时把提示词喂 stdin，省掉一层 shell 引号转义
    if (prompt && !/\{\{\s*prompt\s*\}\}/.test(line)) {
      try {
        child.stdin.write(prompt.endsWith('\n') ? prompt : `${prompt}\n`);
        child.stdin.end();
      } catch {
        /* 有些命令不吃 stdin，忽略 */
      }
    }
    try {
      child.stdin?.end();
    } catch {
      /* already closed */
    }

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child);
    }, limitSec * 1000);

    const finish = (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      cliActive.delete(id);
      done({ id, command: line, cwd: dir, code, signal, timedOut, ms: Date.now() - started, out, err });
    };

    child.on('error', (e) => {
      err += `\n[spawn 失败] ${e.message}`;
      finish(null, 'ERROR');
    });
    child.on('close', (code, signal) => finish(code, signal));
  });
}

async function whichOne(name) {
  const hit = whichCache.get(name);
  if (hit && Date.now() - hit.at < 60000) return hit.value;
  const value = await new Promise((done) => {
    const cmd = process.platform === 'win32' ? `where ${name}` : `command -v ${name}`;
    let buf = '';
    let c;
    try {
      c = spawn(cmd, [], { shell: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    } catch {
      done({ ok: false, path: '' });
      return;
    }
    c.stdout.on('data', (b) => (buf += b.toString()));
    c.on('error', () => done({ ok: false, path: '' }));
    c.on('close', (code) => done({ ok: code === 0, path: code === 0 ? buf.split(/\r?\n/)[0].trim() : '' }));
  });
  whichCache.set(name, { at: Date.now(), value });
  return value;
}

/** CLI 节点的执行：模板填充 → spawn → 把输出整理成产物 */
async function execCliNode(node, run, inputs, log) {
  const d = node.data || {};
  if (!(d.tools || []).includes('shell')) {
    throw Object.assign(new Error(`${d.name} 没有 shell 权限，不能起本地进程`), { code: 'POLICY', tool: 'shell' });
  }

  const prompt = inputs.prompt || d.prompt || '';
  const command = fillTpl(d.command, { prompt, spec: inputs.spec || '' });

  // 没填命令就走模拟，保持「开箱能跑」的约定
  if (!command.trim()) {
    await sleep(240);
    const text = envArtifact(node, '（未配置命令）', ['命令为空，本次按模拟产出', '在右侧填一条命令，例如 claude -p'], []);
    run.artifacts[node.id] = text;
    return { outputs: { artifact: text }, summary: '未配置命令，模拟产出' };
  }

  log(`$ ${command.slice(0, 120)}`);
  if (!prompt && !/\{\{\s*prompt\s*\}\}/.test(command)) log('没有提示词可喂，命令自己去拿上下文');

  let tail = '';
  let lastFlush = 0;
  let chars = 0;
  // 绑了仓库资源就在仓库目录里跑；这比让用户手填 cwd 靠谱得多
  const res = nodeResource(d);
  const cwd = (res?.raw.kind === 'repo' && res.cfg.path) || d.cwd || '.';
  if (res?.raw.kind === 'repo') log(`工作目录来自资源「${res.raw.name}」：${cwd}`);
  const r = await runCli({
    command,
    cwd,
    prompt,
    timeout: d.timeout,
    onChunk: ({ stream, text, total }) => {
      chars = total;
      const push = (text || '').trim();
      if (push) tail = push.slice(-60).replace(/\s+/g, ' ');
      const now = Date.now();
      if (now - lastFlush > 900) {
        lastFlush = now;
        log(`▍ ${stream === 'err' ? 'stderr' : 'stdout'} ${chars} 字 · …${tail}`);
      }
    }
  });

  const codeText = r.code === 0 ? '0' : (r.code ?? r.signal ?? '未知');
  const raw = (r.out || '').trim();
  const rawTail = raw.length > 1800 ? raw.slice(-1800) : raw;

  const lines = [
    `命令：${command.slice(0, 160)}`,
    `目录：${r.cwd}`,
    `退出码：${codeText} · ${r.ms}ms${r.timedOut ? `（超时 ${Math.min(Number(d.timeout) || CLI_TIMEOUT, 600)}s 被杀）` : ''}`,
    `输出：${raw ? `${raw.split('\n').length} 行 / ${raw.length} 字` : '空'}${r.err ? ` · stderr ${r.err.length} 字` : ''}`
  ];
  const violations = [];
  if (r.timedOut) violations.push('命令超时，被强制终止');
  if (r.code !== 0 && !r.timedOut) violations.push(`退出码非零（${codeText}）`);
  if (!raw) violations.push('命令没有往 stdout 输出任何内容');
  if (r.err.trim()) violations.push(`stderr 有内容：${r.err.trim().split('\n')[0].slice(0, 60)}`);

  const text = [
    envArtifact(node, `跑命令：${command.slice(0, 80)}`, lines, violations),
    '',
    '## 原始输出',
    ...(rawTail ? rawTail.split('\n').map((l) => `  ${l}`) : ['  （无）'])
  ].join('\n');

  run.artifacts[node.id] = text;
  return {
    outputs: { artifact: text },
    summary: r.code === 0
      ? `退出码 0 · ${r.ms}ms · ${raw.length} 字输出`
      : `退出码 ${codeText}${r.timedOut ? ' · 超时' : ''} · ${raw.length} 字输出`
  };
}

/* ---------------------------------------------------- 环境窗口的产物格式 */

function envArtifact(node, task, lines, violations) {
  return [
    `# ${node.data.name} 采集报告`,
    '',
    '## 任务',
    task,
    '',
    '## 产物',
    ...lines.map((l) => `- ${l}`),
    '',
    '## 违规',
    ...(violations.length ? violations.map((v) => `- ${v}`) : ['- 无'])
  ].join('\n');
}

async function execEnvNode(node, run, inputs, log) {
  const d = node.data || {};

  if (node.type === 'browser') {
    const url = d.url || 'http://127.0.0.1:7792/';
    log(`抓取 ${url}`);
    const r = await probePage(url);
    const lines = [
      `地址：${url}`,
      `状态：${r.status || r.error || '无响应'}`,
      `耗时：${r.ms}ms`,
      `标题：${r.title || '（没有 title）'}`,
      `外链脚本与样式：${r.scripts} 个`
    ];
    const violations = [];
    if (!r.ok) violations.push(`页面没起来：${r.status || r.error}`);
    if (!r.title) violations.push('缺少 <title>，页面结构不完整');
    for (const b of r.brokenAssets || []) violations.push(`资源 404：${b}`);
    const text = envArtifact(node, `检查前端页面 ${url}`, lines, violations);
    return { outputs: { artifact: text }, summary: r.ok ? `页面 ${r.status} · ${r.ms}ms` : `页面异常：${r.status || r.error}` };
  }

  if (node.type === 'db') {
    // 绑了资源就听资源的（库文件、驱动都在资源里），没绑才用节点自己那格
    const res = nodeResource(d);
    const file = res?.cfg?.file || d.dbPath || './dev.db';
    const sql = (d.sql || '').trim() || 'SELECT * FROM orders ORDER BY id LIMIT 10';
    log(`在 ${res ? `资源「${res.raw.name}」的 ` : ''}${file} 上执行：${sql.slice(0, 60)}`);
    const tables = await dbTables(file);
    const q = await dbQuery(sql, file);
    const violations = [];
    if (!tables.length) violations.push(`${file} 里没有任何表`);
    if (!q.rows.length) violations.push('查询没有返回行，可能过滤条件写错了');
    const lines = [
      `库文件：${file}${res ? `（来自资源「${res.raw.name}」）` : ''}`,
      `表：${tables.map((t) => `${t.name}(${t.rows})`).join('、') || '无'}`,
      `语句：${sql.split('\n')[0].slice(0, 80)}`,
      `返回：${q.rows.length} 行 · ${q.columns.length} 列 · ${q.ms}ms`,
      `列：${q.columns.join(', ')}`
    ];
    const text = envArtifact(node, `核对数据库 ${file}`, lines, violations);
    return { outputs: { artifact: text }, summary: `${q.rows.length} 行 · ${tables.length} 张表` };
  }

  if (node.type === 'api') {
    const url = d.url || 'http://127.0.0.1:7792/api/graph';
    const method = d.method || 'GET';
    log(`${method} ${url}`);
    const r = await probeHttp({ method, url, body: d.body });
    const lines = [
      `${method} ${url}`,
      `状态：${r.status || r.error || '无响应'}`,
      `耗时：${r.ms}ms`,
      `大小：${r.bytes} B`,
      `content-type：${r.headers['content-type'] || '未声明'}`
    ];
    const violations = [];
    if (!r.ok) violations.push(`接口异常：${r.status || r.error}`);
    if (r.ok && r.body && !r.json) violations.push('返回不是合法 JSON');
    if (r.ms > 1200) violations.push(`响应偏慢：${r.ms}ms`);
    const text = envArtifact(node, `验证接口 ${method} ${url}`, lines, violations);
    return {
      outputs: { artifact: text },
      summary: r.ok ? `${r.status} · ${r.ms}ms` : `接口异常：${r.status || r.error}`
    };
  }

  throw Object.assign(new Error(`未知环境节点 ${node.type}`), { code: 'TYPE' });
}

async function execNode(node, run, inputs, log, ctx = { depth: 0, chain: [] }) {
  const data = node.data || {};
  const tools = data.tools || [];

  if (node.type === 'browser' || node.type === 'db' || node.type === 'api') {
    return execEnvNode(node, run, inputs, log);
  }

  if (node.type === 'cli') {
    return execCliNode(node, run, inputs, log);
  }

  if (node.type === 'entry') {
    return { outputs: { prompt: data.prompt || '' }, summary: '目标已注入' };
  }

  if (node.type === 'spec') {
    return { outputs: { spec: data.text || '' }, summary: '规范已注入' };
  }

  if (node.type === 'coordinator') {
    if (!tools.includes('dispatch')) {
      throw Object.assign(new Error(`${data.name} 没有 dispatch 权限，不能拆解派发`), {
        code: 'POLICY',
        tool: 'dispatch'
      });
    }
    const goal = inputs.prompt || '';
    const targets = graph.nodes.filter((n) => n.type === 'agent');
    if (targets.length > MAX_FANOUT) log(`派发上限 ${MAX_FANOUT}，已截断`);
    const task1 = `子任务 A：按 design.md 处理「${goal.slice(0, 40)}」的规范与样式层`;
    const task2 = `子任务 B：批量执行「${goal.slice(0, 40)}」，留 patch 不提交`;
    return {
      outputs: { task1, task2 },
      summary: `拆成 2 个子任务，派给 ${targets.map((t) => t.data.name).join('、')}`
    };
  }

  if (node.type === 'agent') {
    const task = inputs.prompt || '';
    if (!task) throw Object.assign(new Error('没有收到 prompt'), { code: 'INPUT' });
    if (!tools.includes('write')) {
      throw Object.assign(new Error(`${data.name} 没有 write 权限，无法产出交付物`), {
        code: 'POLICY',
        tool: 'write'
      });
    }
    log(`接到任务：${task.slice(0, 60)}`);
    if (data.baseUrl && data.adapter !== 'mock') {
      log(`模型：${data.model || '(未填 model)'} @ ${data.baseUrl}`);
    } else {
      if (tools.includes('shell')) log('使用 shell：扫描 pages 目录');
      if (tools.includes('build')) log('使用 build：跑一次构建校验');
    }
    const out = await runAgentNode(node, run, inputs, ctx, log);
    return {
      outputs: { artifact: out.text },
      summary: out.simulated
        ? `模拟产出（未配 baseUrl），${out.text.length} 字`
        : `产出 ${out.text.length} 字${out.toolCount ? `，调用工具 ${out.toolCount} 次` : ''}`
    };
  }

  if (node.type === 'verify') {
    if (!tools.includes('verify')) {
      throw Object.assign(new Error(`${data.name} 没有 verify 权限`), { code: 'POLICY', tool: 'verify' });
    }
    const incoming = inputsOf(node);
    const labelFor = (handle) => {
      const e = incoming.find((i) => i.targetHandle === handle);
      return e ? nodeOf(e.source)?.data?.name || e.source : handle;
    };
    const items = [
      ['artifact', inputs.artifact],
      ['artifact2', inputs.artifact2],
      ['artifact3', inputs.artifact3]
    ].filter(([, v]) => v);
    if (!items.length) throw Object.assign(new Error('没有可验收的产物'), { code: 'INPUT' });

    const spec = inputs.spec || '';
    const reasons = [];
    const allText = items.map(([, v]) => v).join('\n');

    for (const [handle, text] of items) {
      const who = labelFor(handle);
      const structured = text.includes('## 产物');
      // 有结构就按段落取；真模型写的自由文本整篇当产物
      const body = structured
        ? (text.split('## 产物')[1] || '').split(/\n## /)[0].trim()
        : text.trim();

      if (!body) reasons.push(`${who}：产物为空`);
      else if (!structured && body.length < 40) {
        reasons.push(`${who}：产物只有 ${body.length} 字，看不出实际做了什么`);
      }

      // 只在它自己声明了违规段时才读，没声明不等于通过
      if (structured) {
        const section = (text.split('## 违规')[1] || '').split(/\n## /)[0];
        const bad = section.split('\n').filter((l) => l.trim().startsWith('- ') && !/无/.test(l));
        for (const b of bad) reasons.push(`${who}：${b.replace(/^-\s*/, '').slice(0, 58)}`);
      }
    }

    const required = (spec.match(/^[-·]\s*(.+)$/gm) || []).map((s) => s.replace(/^[-·]\s*/, '').trim());
    for (const rule of required) {
      if (!allText.includes(rule.slice(0, 10))) reasons.push(`规范未落实：${rule.slice(0, 42)}`);
    }

    await sleep(260);
    const unique = [...new Set(reasons)];
    return {
      outputs: { verdict: unique.length ? `不通过（${unique.length} 条）` : '通过' },
      summary: unique.length ? `不通过，${unique.length} 条待修` : '全部规则通过',
      verdictPass: unique.length === 0,
      reasons: unique
    };
  }

  throw Object.assign(new Error(`未知节点类型 ${node.type}`), { code: 'TYPE' });
}

async function runGraph(rootId) {
  if (running) return { ok: false, message: '已有一次运行在进行' };
  const root = nodeOf(rootId);
  if (!root) return { ok: false, message: '入口节点不存在' };

  const run = {
    id: uid(),
    root: rootId,
    startedAt: Date.now(),
    status: 'running',
    steps: {},
    artifacts: {},
    verdict: null
  };
  running = run;
  runs.unshift(run);
  if (runs.length > 20) runs.pop();
  await mkdir(join(RUNS, run.id), { recursive: true }).catch(() => {});

  emit({ type: 'run-start', runId: run.id, root: rootId, at: nowLabel() });

  const execSet = reachableFrom(rootId);
  const order = topoOrder(execSet);
  const blocked = new Set();
  const values = {};
  let cachedCount = 0;

  for (const id of order) {
    const node = nodeOf(id);
    const incoming = inputsOf(node);
    const inputs = {};
    let inputHash = '';
    let blockedReason = null;

    for (const edge of incoming) {
      if (blocked.has(edge.source)) {
        blockedReason = `上游 ${nodeOf(edge.source)?.data?.name || edge.source} 未产出`;
        break;
      }
      const v = values[edge.source]?.[edge.sourceHandle];
      if (v !== undefined) inputs[edge.targetHandle] = v;
      inputHash += `${edge.source}:${edge.sourceHandle}:${v ?? ''}|`;
    }

    if (!blockedReason) {
      const miss = missingInputs(node);
      if (miss.length) blockedReason = `缺少输入：${miss.join('、')}`;
    }

    if (blockedReason) {
      blocked.add(id);
      run.steps[id] = { status: 'blocked', reason: blockedReason };
      emit({ type: 'node-blocked', runId: run.id, nodeId: id, reason: blockedReason, at: nowLabel() });
      continue;
    }

    const key = sha(
      JSON.stringify({ id, type: node.type, data: node.data, inputHash, res: resourceFingerprint(node.data) })
    );
    if (cache.has(key)) {
      const hit = cache.get(key);
      values[id] = hit.values;
      run.steps[id] = { status: 'cached', summary: hit.summary };
      cachedCount += 1;
      emit({ type: 'node-cached', runId: run.id, nodeId: id, summary: hit.summary, at: nowLabel() });
      continue;
    }

    run.steps[id] = { status: 'running' };
    emit({ type: 'node-start', runId: run.id, nodeId: id, at: nowLabel() });

    const log = (text) => emit({ type: 'node-log', runId: run.id, nodeId: id, text, at: nowLabel() });

    try {
      const result = await execNode(node, run, inputs, log, { depth: 0, chain: [] });
      values[id] = result.outputs;
      cache.set(key, { values: result.outputs, summary: result.summary });
      run.steps[id] = {
        status: 'ok',
        summary: result.summary,
        reasons: result.reasons,
        pass: result.verdictPass
      };
      if (node.type === 'verify') run.verdict = result.verdictPass ? 'pass' : 'fail';
      emit({
        type: 'node-done',
        runId: run.id,
        nodeId: id,
        summary: result.summary,
        reasons: result.reasons,
        pass: result.verdictPass,
        artifact: result.outputs?.artifact,
        at: nowLabel()
      });
    } catch (err) {
      blocked.add(id);
      run.steps[id] = { status: 'fail', reason: err.message, code: err.code, tool: err.tool };
      emit({
        type: err.code === 'POLICY' ? 'node-denied' : 'node-fail',
        runId: run.id,
        nodeId: id,
        reason: err.message,
        tool: err.tool,
        at: nowLabel()
      });
    }
  }

  run.status = blocked.size ? 'failed' : 'done';
  run.endedAt = Date.now();
  running = null;
  emit({
    type: 'run-done',
    runId: run.id,
    status: run.status,
    verdict: run.verdict,
    cached: cachedCount,
    total: order.length,
    ms: run.endedAt - run.startedAt,
    at: nowLabel()
  });
  return { ok: true, runId: run.id };
}

/* ------------------------------------------------------------------ HTTP */

function json(res, obj, code = 200) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return {};
  }
}

async function saveGraph() {
  // 固定键顺序：同一份图反复写回时不产生无意义的 diff
  const ordered = {
    entry: graph.entry,
    nodes: graph.nodes.map((n) => {
      const { id, type, position, width, height, data, ...rest } = n;
      const out = { id, type, position };
      if (width != null) out.width = width;
      if (height != null) out.height = height;
      out.data = data;
      return { ...out, ...rest };
    }),
    edges: graph.edges.map((e) => {
      const { id, source, sourceHandle, target, targetHandle, ...rest } = e;
      return { id, source, sourceHandle, target, targetHandle, ...rest };
    })
  };
  await writeFile(GRAPH_FILE, JSON.stringify(ordered, null, 2) + '\n', 'utf8');
}

async function serveFrom(res, base, rel) {
  const file = join(base, normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  try {
    const buf = await readFile(file);
    res.writeHead(200, { 'content-type': MIME[extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('404');
  }
}

async function serveStatic(res, pathname) {
  if (pathname === '/' || pathname === '/index.html') return serveFrom(res, DIST, 'index.html');
  try {
    await readFile(join(DIST, normalize(pathname).replace(/^(\.\.[/\\])+/, '')));
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('前端还没构建：先在 agent-graph 目录跑 npm run build');
    return;
  }
  return serveFrom(res, DIST, pathname);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  const p = url.pathname;

  if (p === '/api/events') {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no'
    });
    res.write(': connected\n\n');
    clients.add(res);
    const ping = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        /* noop */
      }
    }, 25000);
    req.on('close', () => {
      clearInterval(ping);
      clients.delete(res);
    });
    return;
  }

  if (p === '/api/graph') {
    if (req.method === 'GET') {
      return json(res, {
        graph,
        ports: PORTS,
        portTypes: PORT_TYPES,
        tools: TOOLS,
        cliPresets: CLI_PRESETS,
        cacheSize: cache.size,
        running: running ? running.id : null
      });
    }
    const body = await readBody(req);
    if (body.nodes) graph.nodes = body.nodes;
    if (body.edges) graph.edges = body.edges;
    if (body.entry) graph.entry = body.entry;
    // 全量写回时最容易出的错：节点被删了，边还留着，图上就飘着指向空气的线。
    // 这里统一收口——节点不存在，挂在上面的边一起走；入口没了就回落到第一个。
    if (body.nodes) {
      const alive = new Set(graph.nodes.map((n) => n.id));
      const before = graph.edges.length;
      graph.edges = graph.edges.filter((e) => alive.has(e.source) && alive.has(e.target));
      if (!alive.has(graph.entry)) graph.entry = graph.nodes[0]?.id || null;
      if (graph.edges.length !== before) {
        console.log(`[graph] 清理 ${before - graph.edges.length} 条悬空连线`);
      }
    }
    await saveGraph();
    return json(res, { ok: true });
  }

  // 批量改：对齐、统一尺寸、批量锁、批量改配置都走这一个口子，只落一次盘
  if (p === '/api/bulk' && req.method === 'POST') {
    const body = await readBody(req);
    const done = [];
    for (const item of body.nodes || []) {
      const node = nodeOf(item.id);
      if (!node) continue;
      if (item.position) {
        node.position = { x: Math.round(item.position.x), y: Math.round(item.position.y) };
      }
      if (Number.isFinite(item.width)) node.width = Math.max(120, Math.round(item.width));
      if (Number.isFinite(item.height)) node.height = Math.max(120, Math.round(item.height));
      if (item.data) {
        const d = { ...item.data };
        for (const k of ['status', 'summary', 'verdict', 'depth']) delete d[k];
        node.data = dropResourceOwnedFields({ ...node.data, ...d });
      }
      done.push(node.id);
    }
    for (const id of body.remove || []) {
      graph.nodes = graph.nodes.filter((n) => n.id !== id);
      graph.edges = graph.edges.filter((e) => e.source !== id && e.target !== id);
      done.push(id);
    }
    if (graph.nodes.length && !nodeOf(graph.entry)) graph.entry = graph.nodes[0].id;
    await saveGraph();
    return json(res, { ok: true, changed: done });
  }

  if (p === '/api/connect' && req.method === 'POST') {
    const body = await readBody(req);
    const verdict = checkEdge(body);
    if (!verdict.ok) return json(res, verdict, 400);
    const target = nodeOf(body.target);
    const tp = portDef(target, body.targetHandle, 'in');
    const existing = graph.edges.find((e) => e.target === body.target && e.targetHandle === body.targetHandle);
    if (existing && !tp.optional) {
      return json(res, { ok: false, code: 'OCCUPIED', message: '这个输入端口已经被占用' }, 400);
    }
    if (existing) graph.edges = graph.edges.filter((e) => e.id !== existing.id);
    // 只留四个字段：前端有时会把配对用的临时信息（type/score/fromHandle）一起送过来，
    // 那些是界面内部的东西，不该沉淀到图定义里
    const edge = {
      id: `e${uid()}`,
      source: body.source,
      sourceHandle: body.sourceHandle,
      target: body.target,
      targetHandle: body.targetHandle
    };
    graph.edges.push(edge);
    await saveGraph();
    return json(res, { ok: true, edge });
  }

  if (p === '/api/edge' && req.method === 'DELETE') {
    const id = url.searchParams.get('id');
    graph.edges = graph.edges.filter((e) => e.id !== id);
    await saveGraph();
    return json(res, { ok: true });
  }

  if (p === '/api/node' && req.method === 'PATCH') {
    const body = await readBody(req);
    const node = nodeOf(body.id);
    if (!node) return json(res, { ok: false, message: '节点不存在' }, 404);
    node.data = dropResourceOwnedFields({ ...node.data, ...(body.data || {}) });
    await saveGraph();
    return json(res, { ok: true, node });
  }

  if (p === '/api/add' && req.method === 'POST') {
    const body = await readBody(req);
    const type = body.type;
    if (!PORTS[type]) return json(res, { ok: false, message: `未知节点类型 ${type}` }, 400);
    // 复制节点时会把原节点的配置带过来；运行态字段不能落盘
    const data = dropResourceOwnedFields({ ...(DEFAULTS[type] || {}), ...(body.data || {}) });
    for (const k of ['status', 'summary', 'verdict', 'isEntry', 'depth']) delete data[k];
    const node = {
      id: `n_${uid()}`,
      type,
      position: { x: Math.round(body.x ?? 200), y: Math.round(body.y ?? 200) },
      ...(DEFAULT_SIZE[type] ? DEFAULT_SIZE[type] : {}),
      data
    };
    if (Number.isFinite(body.width)) node.width = Math.round(body.width);
    if (Number.isFinite(body.height)) node.height = Math.round(body.height);
    graph.nodes.push(node);
    await saveGraph();
    return json(res, { ok: true, node });
  }

  if (p === '/api/node' && req.method === 'DELETE') {
    const id = url.searchParams.get('id');
    graph.nodes = graph.nodes.filter((n) => n.id !== id);
    graph.edges = graph.edges.filter((e) => e.source !== id && e.target !== id);
    if (graph.entry === id) graph.entry = graph.nodes[0]?.id || null;
    await saveGraph();
    return json(res, { ok: true });
  }

  if (p === '/api/entry' && req.method === 'POST') {
    const body = await readBody(req);
    if (!nodeOf(body.id)) return json(res, { ok: false }, 404);
    graph.entry = body.id;
    await saveGraph();
    return json(res, { ok: true });
  }

  if (p === '/api/validate') {
    const issues = [];
    for (const n of graph.nodes) {
      const miss = missingInputs(n);
      if (miss.length) issues.push({ nodeId: n.id, code: 'MISSING_INPUT', message: `缺少输入：${miss.join('、')}` });
      // 资源被删了但节点还指着它——执行时才发现就太晚了，校验时就该看见
      if (n.data?.resourceId && !getResource(n.data.resourceId)) {
        issues.push({
          nodeId: n.id,
          code: 'MISSING_RESOURCE',
          message: `引用的资源已不存在（${n.data.resourceName || n.data.resourceId}）`
        });
      }
    }
    if (hasCycle(graph.nodes, graph.edges)) issues.push({ code: 'CYCLE', message: '图里有环' });
    return json(res, { ok: issues.length === 0, issues });
  }

  if (p === '/api/run' && req.method === 'POST') {
    const body = await readBody(req);
    const from = body.from || graph.entry;
    const result = await runGraph(from);
    return json(res, result, result.ok ? 200 : 400);
  }

  if (p === '/api/db/tables') {
    try {
      const tables = await dbTables(url.searchParams.get('file'));
      return json(res, { ok: true, file: dbFile(url.searchParams.get('file')), tables });
    } catch (err) {
      return json(res, { ok: false, message: `打不开库：${err.message}` }, 400);
    }
  }

  if (p === '/api/db/query' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const result = await dbQuery(body.sql, body.file);
      return json(res, { ok: true, ...result });
    } catch (err) {
      return json(res, { ok: false, message: err.message, code: err.code }, 400);
    }
  }

  if (p === '/api/probe' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const result = await probeHttp(body);
      return json(res, { ok: true, ...result });
    } catch (err) {
      return json(res, { ok: false, message: err.message }, 400);
    }
  }

  /* ------------------------------------------------------------ 资源层
   * 服务器 / 仓库 / 容器 / 数据库 / 云账号。
   * 列表接口绝不回传凭证，只回传「有没有」和字段名。
   */
  if (p === '/api/resources' && req.method === 'GET') {
    return json(res, { ok: true, resources: listResources(), kinds: KINDS, secrets: secretsState() });
  }

  if (p === '/api/resources' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      const r = createResource(body);
      return json(res, { ok: true, resource: r });
    } catch (err) {
      return json(res, { ok: false, message: err.message, code: err.code }, 400);
    }
  }

  if (p === '/api/resources' && req.method === 'PATCH') {
    const body = await readBody(req);
    const id = url.searchParams.get('id') || body.id;
    try {
      const r = updateResource(id, body);
      return json(res, { ok: true, resource: r });
    } catch (err) {
      return json(res, { ok: false, message: err.message, code: err.code }, err.code === 'NOT_FOUND' ? 404 : 400);
    }
  }

  if (p === '/api/resources' && req.method === 'DELETE') {
    const id = url.searchParams.get('id');
    const force = url.searchParams.get('force') === '1';
    const used = referencesOf(id, graph.nodes);
    if (used.length && !force) {
      return json(
        res,
        { ok: false, code: 'IN_USE', message: `还有 ${used.length} 个节点在用这个资源`, used },
        409
      );
    }
    const gone = removeResource(id);
    return json(res, gone ? { ok: true } : { ok: false, message: '资源不存在' }, gone ? 200 : 404);
  }

  if (p === '/api/resources/test' && req.method === 'POST') {
    const body = await readBody(req);
    try {
      if (body.all) {
        const results = await testAll({ dbTables });
        return json(res, { ok: true, results });
      }
      const health = await testResource(body.id, { dbTables });
      return json(res, { ok: true, health });
    } catch (err) {
      return json(res, { ok: false, message: err.message }, err.code === 'NOT_FOUND' ? 404 : 400);
    }
  }

  /** 执行器要用真实配置时从这里取（含凭证），前端不需要也拿不到 */
  if (p === '/api/resources/resolve' && req.method === 'POST') {
    const body = await readBody(req);
    const r = getResource(body.id);
    if (!r) return json(res, { ok: false, message: '资源不存在' }, 404);
    const cfg = resolved(r);
    // 只回字段名与长度，值仍然不出服务端
    return json(res, { ok: true, keys: Object.keys(cfg), kind: r.kind, name: r.name });
  }

  if (p === '/api/cache' && req.method === 'DELETE') {
    cache.clear();
    return json(res, { ok: true });
  }

  if (p === '/api/cli/which') {
    const names = (url.searchParams.get('names') || CLI_PRESETS.map((x) => x.bin).join(','))
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const found = {};
    await Promise.all(names.map(async (n) => (found[n] = await whichOne(n))));
    return json(res, { ok: true, found, presets: CLI_PRESETS });
  }

  if (p === '/api/cli/kill' && req.method === 'POST') {
    const body = await readBody(req);
    const child = cliActive.get(body.id);
    if (!child) return json(res, { ok: false, message: '这个进程已经结束了' }, 404);
    killTree(child);
    return json(res, { ok: true });
  }

  /* 手动跑一条命令：NDJSON 流，一行一个事件，前端边收边贴到终端窗口 */
  if (p === '/api/cli/run' && req.method === 'POST') {
    const body = await readBody(req);
    res.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-store, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no'
    });
    let closed = false;
    let lastId = null;
    const write = (obj) => {
      if (closed) return;
      try {
        res.write(`${JSON.stringify(obj)}\n`);
      } catch {
        closed = true;
      }
    };
    res.on('close', () => {
      closed = true;
      // 客户端断开就把进程带走，别留孤儿
      if (!res.writableEnded) {
        const child = cliActive.get(lastId);
        if (child) killTree(child);
      }
    });
    try {
      const r = await runCli({
        command: body.command,
        cwd: body.cwd || '.',
        prompt: body.prompt,
        timeout: body.timeout,
        onStart: (info) => {
          lastId = info.id;
          write({ t: 'start', ...info });
        },
        onChunk: ({ stream, text }) => write({ t: stream, d: text })
      });
      write({
        t: 'end',
        code: r.code,
        signal: r.signal,
        ms: r.ms,
        timedOut: r.timedOut,
        chars: r.out.length + r.err.length
      });
    } catch (err) {
      write({ t: 'err', d: `\n[启动失败] ${err.message}` });
      write({ t: 'end', code: null, ms: 0, timedOut: false, error: err.message });
    }
    if (!closed) {
      try {
        res.end();
      } catch {
        /* noop */
      }
    }
    return;
  }

  if (p.startsWith('/api/')) return json(res, { error: 'not found' }, 404);
  if (p === '/demo' || p.startsWith('/demo/')) {
    const rel = p.replace(/^\/demo\/?/, '') || 'index.html';
    return serveFrom(res, join(ROOT, 'demo'), rel);
  }
  return serveStatic(res, p);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Agent Graph 服务已启动  http://127.0.0.1:${PORT}`);
});
