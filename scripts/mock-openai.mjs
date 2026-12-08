/**
 * 假的 OpenAI 兼容端点，专门用来验证 Loom 的模型适配层。
 *
 *   node scripts/mock-openai.mjs            # 默认 7800
 *   PORT=7801 node scripts/mock-openai.mjs
 *
 * 它会模拟两种行为：
 *   1. 带 tools 且还没有 tool 结果时，先返回一个 ask_agent 的 tool_call —— 用来验证 agent 互派
 *   2. 拿到 tool 结果后，输出一段符合验收要求的正文，流式吐出 —— 用来验证流式解析
 *
 * MOCK_MODE=reenter 时，被调用的那个 Agent 会反过来再派回去，用来验证「链重入拒绝」。
 */
import { createServer } from 'node:http';

const PORT = Number(process.env.PORT || 7800);
const MODE = process.env.MOCK_MODE || 'normal';
// 非 WorkBuddy 的节点会派给谁：默认回头找 WorkBuddy（构成 A→B→A，用来测重入）
const PEER = process.env.MOCK_PEER || (MODE === 'reenter' ? 'WorkBuddy' : 'DeepSeek Harness');

const SPEC_LINES = [
  '- 间距只允许 4 / 8 / 12 / 24 四档',
  '- 标题层级 15 / 14 / 13，正文 13',
  '- 颜色只走 CSS 变量，不写 hex',
  '- 字重只有 400 / 500'
].join('\n');

function whoami(messages) {
  const sys = messages.find((m) => m.role === 'system')?.content || '';
  const m = sys.match(/你是「([^」]+)」/);
  return m ? m[1] : '未知 Agent';
}

function textFor(name, messages) {
  const toolMsgs = messages.filter((m) => m.role === 'tool');
  const user = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
  const task = user.split('\n').filter((l) => l && !l.startsWith('#')).pop() || '';

  if (toolMsgs.length) {
    const got = String(toolMsgs.at(-1).content).slice(0, 120).replace(/\s+/g, ' ');
    return [
      `我是 ${name}。这次任务我先把批量那部分交给了同伴，下面是汇总。`,
      '',
      '## 产物',
      `- 任务：${task.slice(0, 60)}`,
      `- 同伴回话：${got}`,
      '- 改动文件：pages/home.css、components/Card.css、styles/tokens.css',
      '- 间距映射：10px → 8px，14px → 12px，18px → 24px',
      '- 颜色：14 处硬编码 hex 已全部换成 var(--color-*)',
      '- 字重：600 统一降到 500，标题层级 15 / 14 / 13 已对齐',
      '',
      '## 遵循的规范',
      SPEC_LINES,
      '',
      '## 违规',
      '- 无'
    ].join('\n');
  }

  return [
    `我是 ${name}，已按职责处理「${task.slice(0, 50)}」。`,
    '',
    '## 产物',
    '- 间距只允许 4 / 8 / 12 / 24 四档，本次全部对齐',
    '- 标题层级 15 / 14 / 13，正文 13',
    '- 颜色只走 CSS 变量，不写 hex',
    '- 字重只有 400 / 500',
    '',
    '## 违规',
    '- 无'
  ].join('\n');
}

function sendStream(res, { content, toolCall }) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache',
    connection: 'keep-alive'
  });
  const push = (obj) => res.write(`data: ${JSON.stringify(obj)}\n\n`);

  if (toolCall) {
    push({
      choices: [
        { delta: { tool_calls: [{ index: 0, id: 'call_mock_1', type: 'function', function: { name: toolCall.name, arguments: '' } }] } }
      ]
    });
    push({
      choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: JSON.stringify(toolCall.args) } }] } }]
    });
  } else {
    const step = Math.max(8, Math.ceil(content.length / 14));
    for (let i = 0; i < content.length; i += step) {
      push({ choices: [{ delta: { content: content.slice(i, i + step) } }] });
    }
  }

  res.write('data: [DONE]\n\n');
  res.end();
}

const server = createServer(async (req, res) => {
  if (req.method !== 'POST' || !req.url.includes('/chat/completions')) {
    res.writeHead(404, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'only POST /v1/chat/completions' }));
    return;
  }

  let raw = '';
  for await (const chunk of req) raw += chunk;
  let body = {};
  try {
    body = JSON.parse(raw);
  } catch {
    res.writeHead(400).end('bad json');
    return;
  }

  const messages = body.messages || [];
  const tools = body.tools || [];
  const name = whoami(messages);
  const hasToolResult = messages.some((m) => m.role === 'tool');
  const hasAskAgent = tools.some((t) => t.function?.name === 'ask_agent');
  const user = [...messages].reverse().find((m) => m.role === 'user')?.content || '';

  // 第一轮：还没用过工具，且有派发权限 → 演一次 agent 互派
  const shouldCallPeer = hasAskAgent && !hasToolResult;

  if (shouldCallPeer) {
    // WorkBuddy 派给 DSH；其余节点派给 MOCK_PEER（默认回头找 WorkBuddy，用来测重入）
    const peer = name === 'WorkBuddy' ? 'DeepSeek Harness' : PEER;
    console.log(`[mock] ${name} → ask_agent(${peer})`);
    sendStream(res, {
      toolCall: {
        name: 'ask_agent',
        args: { agent: peer, task: `请把「${user.slice(0, 40).replace(/\s+/g, ' ')}」的批量部分跑掉` }
      }
    });
    return;
  }

  console.log(`[mock] ${name} 出正文（${hasToolResult ? '带工具结果' : '无工具'}）`);
  sendStream(res, { content: textFor(name, messages) });
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`mock OpenAI 端点在 http://127.0.0.1:${PORT}/v1（mode=${MODE}）`);
});
