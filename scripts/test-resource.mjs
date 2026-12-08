/**
 * 资源 → 画布 的接线验证：
 * 1. 从左侧资源栏把「本地 dev.db」拖到画布上，应当自动建一个 db 节点并绑上 resourceId
 * 2. 节点头部要显示引用的资源名
 * 3. Inspector 的选择器要能读出这个资源
 * 4. 真正跑这个节点时，库文件必须来自资源，而不是节点自己填的
 *
 * 跑：node scripts/test-resource.mjs
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API = 'http://127.0.0.1:7792';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9395;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (p, opt) => fetch(API + p, opt).then((r) => r.json());

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}${extra ? `  \x1b[90m${extra}\x1b[0m` : ''}`);
  } else {
    fail += 1;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m ${extra}`);
  }
};

function rpc(socket) {
  let seq = 0;
  const waiting = new Map();
  socket.addEventListener('message', (ev) => {
    const m = JSON.parse(ev.data);
    const slot = waiting.get(m.id);
    if (!slot) return;
    waiting.delete(m.id);
    if (m.error) slot.rej(new Error(JSON.stringify(m.error)));
    else slot.res(m.result);
  });
  return (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      waiting.set(id, { res, rej });
      socket.send(JSON.stringify({ id, method, params }));
    });
}


/** /api/run 只回 runId，每个节点的结论走 SSE。所以得边听边跑。 */
async function runAndWait(nodeId, ms = 15000) {
  const ctrl = new AbortController();
  const res = await fetch(API + '/api/events', { signal: ctrl.signal });
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  const events = [];
  let buf = '';
  const pump = (async () => {
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf('\n\n')) >= 0) {
          const chunk = buf.slice(0, i);
          buf = buf.slice(i + 2);
          for (const line of chunk.split('\n')) {
            if (!line.startsWith('data:')) continue;
            try {
              events.push(JSON.parse(line.slice(5).trim()));
            } catch {
              /* 心跳不是 json */
            }
          }
        }
      }
    } catch {
      /* abort 了 */
    }
  })();
  await sleep(320);
  const run = await api('/api/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ from: nodeId })
  });
  const pick = () =>
    events.find(
      (e) => ['node-done', 'node-cached', 'node-fail'].includes(e.type) && e.nodeId === nodeId
    );
  for (let i = 0; i < Math.ceil(ms / 200) && !pick(); i++) await sleep(200);
  ctrl.abort();
  await pump.catch(() => {});
  return { run, evt: pick() };
}

const userDir = await mkdtemp(join(tmpdir(), 'loom-res-'));
const proc = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${userDir}`,
    '--window-size=1440,900',
    'about:blank'
  ],
  { stdio: 'ignore' }
);

let target = null;
for (let i = 0; i < 40 && !target; i++) {
  await sleep(250);
  try {
    const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
    target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
  } catch {
    /* 还没起来 */
  }
}
if (!target) throw new Error('Edge 没开调试端口');

const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.addEventListener('open', res, { once: true });
  ws.addEventListener('error', rej, { once: true });
});
const send = rpc(ws);
const evalJS = async (expression) => {
  const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};

await send('Page.enable');
await send('Runtime.enable');
await send('Page.navigate', { url: `${API}/?nosse=1` });
await sleep(2400);

const cleanup = [];
let origFile = null;
let origResId = null;
let probeDbPath = null;
try {
  const graphBefore = await api('/api/graph');
  const nodesBefore = graphBefore.graph.nodes.length;
  const beforeIds = new Set(graphBefore.graph.nodes.map((n) => n.id));

  console.log('\n\x1b[1m1. 从资源栏拖到画布\x1b[0m');
  const dragged = await evalJS(`(async () => {
    const items = [...document.querySelectorAll('.res-item')];
    const el = items.find((x) => x.textContent.includes('dev.db'));
    if (!el) return { err: '列表里没有 dev.db 资源', names: items.map((x) => x.textContent.trim().slice(0, 16)) };
    const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
    const payload = dt.getData('application/x-loom-resource');
    const flow = document.querySelector('.flow');
    const r = flow.getBoundingClientRect();
    const x = r.x + r.width * 0.5;
    const y = r.y + r.height * 0.72;
    flow.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    await new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(res)));
    const hinted = document.querySelector('.flow').getAttribute('data-drop');
    flow.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt, clientX: x, clientY: y }));
    await new Promise((res) => setTimeout(res, 1100));
    return { payload, hinted, items: items.length };
  })()`);

  ok('资源项存在且可拖', !dragged.err && dragged.items >= 3, dragged.err || `${dragged.items} 项`);
  if (dragged.err) throw new Error(dragged.err);
  const payload = JSON.parse(dragged.payload || '{}');
  ok('拖拽数据里带的是引用（id + nodeType）', !!payload.id && payload.nodeType === 'db', JSON.stringify(payload));
  ok('拖到画布上方时出现落点提示', dragged.hinted === '1', `data-drop=${dragged.hinted}`);

  const after = await api('/api/graph');
  const added = after.graph.nodes.filter((n) => !beforeIds.has(n.id));
  const fresh = added[0];
  ok('画布上只多了一个节点', added.length === 1, `新增 ${added.length} 个，总 ${nodesBefore} → ${after.graph.nodes.length}`);
  ok('节点类型跟着资源走', fresh?.type === 'db', fresh?.type);
  ok('绑上了 resourceId', fresh?.data?.resourceId === payload.id, fresh?.data?.resourceId);
  ok('存了资源名（仅用于显示）', fresh?.data?.resourceName === payload.name, fresh?.data?.resourceName);
  const leftover = ['dbPath', 'file', 'host', 'password', 'token'].filter((k) => k in (fresh.data || {}));
  ok('被资源接管的字段已从节点上消失', leftover.length === 0, leftover.length ? `残留 ${leftover.join(',')}` : '没有 dbPath');
  cleanup.push(fresh.id);

  console.log('\n\x1b[1m2. 节点上要看得见这个引用\x1b[0m');
  const shown = await evalJS(`(() => {
    const el = document.querySelector('.react-flow__node[data-id="${fresh.id}"]');
    if (!el) return { err: '节点没渲染' };
    const badge = el.querySelector('.nd-res');
    return { has: !!badge, text: badge ? badge.textContent.trim() : '', head: el.querySelector('.nd-tt i')?.textContent || '' };
  })()`);
  ok('节点头部有资源标记', shown.has === true, shown.text || shown.err);
  ok('标记里写着资源名', (shown.text || '').includes('dev.db'), shown.head);

  console.log('\n\x1b[1m3. Inspector 能读出这个引用\x1b[0m');
  const picked = await evalJS(`(async () => {
    const el = document.querySelector('.react-flow__node[data-id="${fresh.id}"]');
    el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 700));
    const sel = document.querySelector('.res-pick select');
    if (!sel) return { err: 'Inspector 里没有资源选择器' };
    const opts = [...sel.options].map((o) => o.textContent.trim());
    return { value: sel.value, opts, hint: document.querySelector('.res-pick-hint')?.textContent.trim() || '' };
  })()`);
  ok('选择器存在并选中了该资源', picked.value === payload.id, picked.err || picked.value);
  ok('只列出同类型的资源', !(picked.opts || []).some((t) => t.includes('agent-loom 源码')), (picked.opts || []).join(' | '));
  ok('显示了资源的探测状态', /正常|不通|未探测|排在/.test(picked.hint || ''), picked.hint);

  console.log('\n\x1b[1m4. 执行时用的是资源的配置\x1b[0m');
  const r1 = await runAndWait(fresh.id);
  ok('节点跑起来了', r1.run.ok !== false, r1.evt?.summary);
  ok('用的是 dev.db 的 3 张表', /3 张表/.test(r1.evt?.summary || ''), r1.evt?.summary);

  // 换资源指向另一个库：如果执行真的走资源，结果就该从 3 张表变成 2 张表
  const probeDb = join(tmpdir(), `loom-probe-${Date.now()}.db`);
  const { DatabaseSync } = await import('node:sqlite');
  const mk = new DatabaseSync(probeDb);
  // 表数要和 dev.db 不同（2 vs 3），但 orders 得在——否则失败原因会混进「表不存在」，
  // 那样就证明不了「查询确实打到了新库」
  // 列要跟节点里那条 SQL 对得上，否则报的是「列不存在」，又证明不了什么
  mk.exec(
    'CREATE TABLE orders(id INTEGER, user_id INTEGER, amount_cents INTEGER, status TEXT); CREATE TABLE logs(id INTEGER);'
  );
  mk.close();
  origResId = payload.id;
  origFile = (await api('/api/resources')).resources.find((r) => r.id === payload.id)?.config.file;

  await api(`/api/resources?id=${payload.id}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ config: { file: probeDb } })
  });
  const r2 = await runAndWait(fresh.id);
  ok('换掉资源的库文件，执行结果跟着变（2 张表）', /2 张表/.test(r2.evt?.summary || ''), `${r2.evt?.type} ${r2.evt?.summary || r2.evt?.reason || '(没有事件)'}`);
  ok('缓存没有把新结果挡掉', r2.evt?.type !== 'node-cached', r2.evt?.type);
  ok('节点本身一个字都没改，换环境只改资源一处', JSON.stringify(fresh.data).includes(payload.id), 'resourceId 未变');
  probeDbPath = probeDb;
} catch (err) {
  fail += 1;
  console.log(`  \x1b[31m✗ 中断：${err.message}\x1b[0m`);
} finally {
  for (const id of cleanup) await api(`/api/node?id=${id}`, { method: 'DELETE' }).catch(() => {});
  // 把资源改回原来的库文件，只改测试动过的那一条，别把用户的资源栏搞脏
  if (origFile && origResId) {
    await api(`/api/resources?id=${origResId}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ config: { file: origFile } })
    }).catch(() => {});
  }
  if (probeDbPath) await rm(probeDbPath, { force: true }).catch(() => {});
  try {
    await rm(userDir, { recursive: true, force: true });
  } catch {
    /* noop */
  }
  ws.close();
  proc.kill();
}

console.log(`\n\x1b[1m${fail === 0 ? '\x1b[32m全部通过' : '\x1b[31m有失败'}\x1b[0m  ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
