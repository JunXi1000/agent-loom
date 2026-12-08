/**
 * 真拖拽验证：用 CDP 发鼠标事件，从「总控 · task1」拖到「WorkBuddy」节点身上松手，
 * 看它能不能自己挑对端口（prompt）连上——这条路径绕开了端口小圆点。
 *
 * 跑：node scripts/test-drag.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API = 'http://127.0.0.1:7792';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9391;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (p, opt) => fetch(API + p, opt).then((r) => r.json());

let ws;
let proc;
let userDir;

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

async function main() {
  const before = await api('/api/graph');
  if (!before.ok && !before.graph) throw new Error('服务没起来？');
  const graph0 = before.graph;
  const victim = graph0.edges.find((e) => e.source === 'n_orch' && e.sourceHandle === 'task1');
  if (!victim) throw new Error('找不到总控 task1 那条线，图可能被改过');
  console.log(`准备：先摘掉 ${victim.id}（${victim.source}.${victim.sourceHandle} → ${victim.target}.${victim.targetHandle}），再用拖拽连回去`);
  await api(`/api/edge?id=${victim.id}`, { method: 'DELETE' });

  userDir = await mkdtemp(join(tmpdir(), 'loom-drag-'));
  proc = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${userDir}`,
      '--window-size=1280,900',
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

  ws = new WebSocket(target.webSocketDebuggerUrl);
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
  await sleep(2200);

  const geo = await evalJS(`(() => {
    const node = (id) => document.querySelector('.react-flow__node[data-id="' + id + '"]');
    const src = node('n_orch');
    const dst = node('n_wb');
    if (!src || !dst) return null;
    const pick = [...src.querySelectorAll('.react-flow__handle')]
      .map((h) => { const r = h.getBoundingClientRect(); return { id: h.getAttribute('data-handleid'), cls: h.className, x: r.x + r.width / 2, y: r.y + r.height / 2 }; })
      .find((h) => h.id === 'task1') || null;
    const r = dst.getBoundingClientRect();
    return { from: pick, to: { x: r.x + r.width / 2, y: r.y + r.height * 0.5, w: r.width, h: r.height } };
  })()`);

  if (!geo || !geo.from) throw new Error('页面上没找到总控 task1 端口或 WorkBuddy 节点');
  console.log(`画布坐标：从 (${geo.from.x.toFixed(0)}, ${geo.from.y.toFixed(0)}) 拖到节点中心 (${geo.to.x.toFixed(0)}, ${geo.to.y.toFixed(0)})`);

  const mouse = (type, x, y, buttons) =>
    send('Input.dispatchMouseEvent', {
      type,
      x: Math.round(x),
      y: Math.round(y),
      button: 'left',
      buttons,
      clickCount: type === 'mousePressed' || type === 'mouseReleased' ? 1 : 0,
      pointerType: 'mouse'
    });

  const dragTo = async (from, to) => {
    await mouse('mousePressed', from.x, from.y, 1);
    const steps = 14;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      await mouse('mouseMoved', from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, 1);
      await sleep(22);
    }
    await sleep(120);
    await mouse('mouseReleased', to.x, to.y, 0);
    await sleep(650);
  };

  const handleAt = (nodeId, handleId) =>
    evalJS(`(() => {
      const h = document.querySelector('.react-flow__node[data-id="${nodeId}"] .react-flow__handle[data-handleid="${handleId}"]');
      if (!h) return null;
      const r = h.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);

  const centerAt = (nodeId, ry = 0.5) =>
    evalJS(`(() => {
      const n = document.querySelector('.react-flow__node[data-id="${nodeId}"]');
      if (!n) return null;
      const r = n.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height * ${ry} };
    })()`);

  const emptySpot = () =>
    evalJS(`(() => {
      const pane = document.querySelector('.react-flow__pane')?.getBoundingClientRect();
      if (!pane) return null;
      for (let y = Math.round(pane.top + 40); y < pane.bottom - 40; y += 28) {
        for (let x = Math.round(pane.left + 40); x < pane.right - 40; x += 28) {
          const el = document.elementFromPoint(x, y);
          if (el && el.closest('.react-flow__pane') && !el.closest('.react-flow__node') && !el.closest('.react-flow__minimap') && !el.closest('.react-flow__controls')) {
            return { x, y };
          }
        }
      }
      return null;
    })()`);

  const edgeCount = async () => (await api('/api/graph')).graph.edges.length;
  const toastText = () => evalJS(`document.querySelector('.toast')?.textContent || ''`);
  const menuOpen = () => evalJS(`document.querySelector('.menu') ? document.querySelector('.menu-title')?.textContent || '（无标题）' : ''`);
  const closeMenu = () => evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);

  /* 用例 1：从端口拖到目标节点身上松手 → 自己挑端口 */
  console.log('\n[1] 拖到目标节点身上');
  await dragTo(geo.from, geo.to);
  let made = (await api('/api/graph')).graph.edges.find((e) => e.source === 'n_orch' && e.target === 'n_wb');
  const ok1 = made && made.sourceHandle === 'task1' && made.targetHandle === 'prompt';
  console.log(`  ${ok1 ? 'ok  ' : 'FAIL'} 新边 ${made ? made.source + '.' + made.sourceHandle + ' → ' + made.target + '.' + made.targetHandle : '无'}`);
  console.log(`  提示条：${(await toastText()) || '（无）'}`);
  const painted = await evalJS(`document.querySelectorAll('.react-flow__node.lk-ok, .react-flow__node.lk-no, .react-flow__node.lk-hit').length`);
  const okPaint = painted === 0;
  if (!okPaint) console.log(`  FAIL 残留高亮 ${painted} 个`);

  /* 用例 2：拖到空白处松手 → 弹「连到哪个节点」 */
  console.log('\n[2] 拖到空白处');
  const blank = await emptySpot();
  const fromArt = await handleAt('n_dsh', 'artifact');
  const before2 = await edgeCount();
  if (!blank) throw new Error('找不到空白处');
  if (!fromArt) throw new Error('找不到 DeepSeek Harness 的产物口');
  await dragTo(fromArt, blank);
  const title = await menuOpen();
  const ok2 = !!title && title.includes('连到');
  console.log(`  ${ok2 ? 'ok  ' : 'FAIL'} 弹出选择面板：${title || '（没弹）'}`);
  const ok2b = (await edgeCount()) === before2;
  console.log(`  ${ok2b ? 'ok  ' : 'FAIL'} 没有擅自连线（边数 ${before2} → ${await edgeCount()}）`);
  await closeMenu();
  await sleep(200);

  /* 用例 3：拖到类型完全对不上的节点 → 明说，不硬连 */
  console.log('\n[3] 拖到类型对不上的节点（产物 → 总控）');
  const orchCenter = await centerAt('n_orch', 0.35);
  const before3 = await edgeCount();
  await dragTo(fromArt, orchCenter);
  const t3 = await toastText();
  const ok3 = t3.includes('没有类型对得上的端口') && (await edgeCount()) === before3;
  console.log(`  ${ok3 ? 'ok  ' : 'FAIL'} 提示条：${t3 || '（无）'}，边数仍为 ${await edgeCount()}`);

  /* 用例 4：精确落在不匹配的端口上 → 报类型不匹配，不改连别的口 */
  console.log('\n[4] 精确落到不匹配的端口（产物 → 总控的 prompt 口）');
  const orchPrompt = await handleAt('n_orch', 'prompt');
  const before4 = (await api('/api/graph')).graph.edges.filter((e) => e.source === 'n_dsh').length;
  await dragTo(fromArt, orchPrompt);
  const t4 = await toastText();
  const after4 = (await api('/api/graph')).graph.edges.filter((e) => e.source === 'n_dsh').length;
  const ok4 = t4.includes('类型不匹配') && after4 === before4;
  console.log(`  ${ok4 ? 'ok  ' : 'FAIL'} 提示条：${t4 || '（无）'}，DeepSeek Harness 出线仍 ${after4} 条`);

  const allOk = ok1 && okPaint && ok2 && ok2b && ok3 && ok4;
  if (!allOk) {
    if (!ok1) {
      console.log('\n用例 1 失败，把原来那条线补回去');
      await api('/api/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          source: victim.source,
          sourceHandle: victim.sourceHandle,
          target: victim.target,
          targetHandle: victim.targetHandle
        })
      });
    }
    throw new Error('有用例没过');
  }
}

try {
  await main();
  console.log('\n拖拽连线：通过\n');
  process.exitCode = 0;
} catch (err) {
  console.error('\n拖拽连线：失败 →', err.message, '\n');
  process.exitCode = 1;
} finally {
  try {
    ws?.close();
  } catch {}
  proc?.kill();
  await sleep(400);
  if (userDir) await rm(userDir, { recursive: true, force: true }).catch(() => {});
}
