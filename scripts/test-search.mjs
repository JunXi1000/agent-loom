/**
 * 验证 ComfyUI 式连线交互：
 *   [1] 拖线到空白处 → 就地搜索面板，且按手上这条线的类型筛过
 *   [2] 输入名字回车 → 新建节点并自动接上
 *   [3] 从输入口往回拖到空白 → 断开那条线
 * 顺便截一张「拖拽中端口放大」的图。
 *
 * 跑：node scripts/test-search.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API = 'http://127.0.0.1:7792';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9395;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (p, opt) => fetch(API + p, opt).then((r) => r.json());
const post = (p, body) =>
  api(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

let ws;
let proc;
let userDir;
let pass = 0;
let fail = 0;
const check = (name, ok, extra) => {
  if (ok) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${extra !== undefined ? ' → ' + JSON.stringify(extra) : ''}`);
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
    m.error ? slot.rej(new Error(JSON.stringify(m.error))) : slot.res(m.result);
  });
  return (method, params = {}) =>
    new Promise((res, rej) => {
      const id = ++seq;
      waiting.set(id, { res, rej });
      socket.send(JSON.stringify({ id, method, params }));
    });
}

async function main() {
  const g0 = (await api('/api/graph')).graph;
  const specEdge = g0.edges.find((e) => e.source === 'n_spec' && e.target === 'n_wb');
  const dshSpec = g0.edges.find((e) => e.source === 'n_spec' && e.target === 'n_dsh');
  if (!specEdge || !dshSpec) throw new Error('图里没有需要的那两条 spec 边');

  userDir = await mkdtemp(join(tmpdir(), 'loom-ns-'));
  proc = spawn(
    EDGE,
    ['--headless=new', '--disable-gpu', '--no-first-run', `--remote-debugging-port=${PORT}`, `--user-data-dir=${userDir}`, 'about:blank'],
    { stdio: 'ignore' }
  );
  let target = null;
  for (let i = 0; i < 40 && !target; i++) {
    await sleep(250);
    try {
      const list = await fetch(`http://127.0.0.1:${PORT}/json/list`).then((r) => r.json());
      target = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
    } catch {}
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
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 2, mobile: false });
  await send('Page.navigate', { url: `${API}/?nosse=1` });
  await sleep(2300);

  const geo = await evalJS(`(() => {
    const node = (id) => document.querySelector('.react-flow__node[data-id="' + id + '"]');
    const port = (id, h) => {
      const el = node(id)?.querySelector('.react-flow__handle[data-handleid="' + h + '"]');
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    };
    const box = (id) => {
      const r = node(id)?.getBoundingClientRect();
      return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null;
    };
    return { specOut: port('n_spec', 'spec'), wb: box('n_wb'), dshSpecIn: port('n_dsh', 'spec') };
  })()`);
  if (!geo.specOut || !geo.dshSpecIn) throw new Error('坐标没找齐：' + JSON.stringify(geo));

  const findBlank = () =>
    evalJS(`(() => {
      const pane = document.querySelector('.react-flow__pane').getBoundingClientRect();
      for (let y = Math.round(pane.bottom - 70); y > pane.top + 40; y -= 22) {
        for (let x = Math.round(pane.right - 70); x > pane.left + 40; x -= 22) {
          const el = document.elementFromPoint(x, y);
          if (el && el.closest('.react-flow__pane') && !el.closest('.react-flow__node') && !el.closest('.react-flow__minimap') && !el.closest('.react-flow__controls')) {
            return { x, y };
          }
        }
      }
      return null;
    })()`);

  const mouse = (type, x, y, buttons, clickCount) =>
    send('Input.dispatchMouseEvent', {
      type,
      x: Math.round(x),
      y: Math.round(y),
      button: 'left',
      buttons,
      clickCount: clickCount ?? (type === 'mousePressed' ? 1 : 0),
      pointerType: 'mouse'
    });

  const drag = async (from, to, shotAt) => {
    await mouse('mousePressed', from.x, from.y, 1);
    const steps = 12;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      await mouse('mouseMoved', from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t, 1);
      await sleep(22);
    }
    if (shotAt) {
      await sleep(350);
      const live = await evalJS(`document.querySelectorAll('.ph.ph-live').length`);
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      await writeFile(shotAt, Buffer.from(shot.data, 'base64'));
      console.log(`  拖拽中放大的端口：${live} 个 → 截图 ${shotAt}`);
    }
    await mouse('mouseReleased', to.x, to.y, 0);
    await sleep(650);
  };

  console.log('\n[1] 拖到空白处 → 就地搜索，按类型筛');
  const blankA = await findBlank();
  if (!blankA) throw new Error('找不到空白处');
  await drag(geo.specOut, blankA, '.drag-live.png');
  const panel = await evalJS(`(() => {
    const box = document.querySelector('.ns');
    if (!box) return null;
    return {
      placeholder: box.querySelector('.ns-input')?.placeholder || '',
      groups: [...box.querySelectorAll('.ns-group')].map((g) => g.textContent),
      rows: [...box.querySelectorAll('.ns-row')].map((r) => r.querySelector('.ns-name').textContent),
      focused: document.activeElement === box.querySelector('.ns-input')
    };
  })()`);
  check('弹出搜索面板', !!panel, panel);
  check('占位写着「接这条「规范」线」', panel?.placeholder.includes('规范'), panel?.placeholder);
  check('输入框自动聚焦', panel?.focused === true, panel?.focused);
  const catalogNames = panel?.rows || [];
  check('只列吃「规范」的：Agent / 验收 / 终端', ['Agent', '验收', '终端'].every((x) => catalogNames.includes(x)), catalogNames);
  check('总控不吃规范，不该出现', !catalogNames.includes('总控'), catalogNames);
  check('不含接不上的（数据库 / 页面）', !catalogNames.includes('数据库') && !catalogNames.includes('页面'), catalogNames);

  console.log('\n[2] 搜「Agent」回车 → 新建并接上');
  const before = { n: (await api('/api/graph')).graph.nodes.length, e: (await api('/api/graph')).graph.edges.length };
  await send('Input.insertText', { text: 'Agent' });
  await sleep(300);
  const filtered = await evalJS(`[...document.querySelectorAll('.ns-row .ns-name')].map(e => e.textContent)`);
  console.log(`  输入后剩：${JSON.stringify(filtered)}`);
  await send('Input.dispatchKeyEvent', { type: 'rawKeyDown', windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter' });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', windowsVirtualKeyCode: 13, key: 'Enter', code: 'Enter' });
  await sleep(900);

  const g2 = (await api('/api/graph')).graph;
  const newNode = g2.nodes.find((n) => n.type === 'agent' && !g0.nodes.some((o) => o.id === n.id));
  const newEdge = g2.edges.find((e) => e.source === 'n_spec' && e.target === newNode?.id);
  check('面板已关闭', !(await evalJS(`!!document.querySelector('.ns')`)));
  check('新节点落在图里', !!newNode, newNode?.id);
  check('自动连上了（规范 → spec）', newEdge?.targetHandle === 'spec', newEdge);
  check(`边数 ${before.e} → ${before.e + 1}`, g2.edges.length === before.e + 1, g2.edges.length);
  if (newNode) await api(`/api/node?id=${newNode.id}`, { method: 'DELETE' });
  await sleep(300);

  console.log('\n[3] 从输入口拖到空白 → 断开这条线');
  const beforeDrop = (await api('/api/graph')).graph.edges.length;
  const blankB = await findBlank();
  console.log(`  新空白点 (${blankB.x}, ${blankB.y})，避开刚建的那个节点`);
  await drag(geo.dshSpecIn, blankB);
  const g3 = (await api('/api/graph')).graph;
  const stillThere = g3.edges.some((e) => e.source === 'n_spec' && e.target === 'n_dsh');
  check(`边数 ${beforeDrop} → ${beforeDrop - 1}`, g3.edges.length === beforeDrop - 1, g3.edges.length);
  check('那条 spec 边没了', !stillThere);
  console.log(`  提示条：${(await evalJS(`document.querySelector('.toast')?.textContent || ''`)) || '（无）'}`);
  await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  if (!stillThere) await post('/api/connect', { source: 'n_spec', sourceHandle: 'spec', target: 'n_dsh', targetHandle: 'spec' });
  await sleep(300);

  console.log('\n[4] 双击空白 → 搜索面板');
  const blankC = await findBlank();
  await mouse('mousePressed', blankC.x, blankC.y, 1, 1);
  await mouse('mouseReleased', blankC.x, blankC.y, 0, 1);
  await sleep(70);
  await mouse('mousePressed', blankC.x, blankC.y, 1, 2);
  await mouse('mouseReleased', blankC.x, blankC.y, 0, 2);
  await sleep(520);
  const ph = await evalJS(`document.querySelector('.ns-input')?.placeholder || ''`);
  check('双击空白弹出搜索', !!ph, ph);
  check('空手打开是新建语义', ph.includes('回车新建'), ph);
  await evalJS(`window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
  await sleep(200);

  const g4 = (await api('/api/graph')).graph;
  check('图恢复原状（节点/边数）', g4.nodes.length === g0.nodes.length && g4.edges.length === g0.edges.length, {
    nodes: g4.nodes.length,
    edges: g4.edges.length
  });

  console.log(`\n${pass} 通过 · ${fail} 失败\n`);
  if (fail) throw new Error('有用例没过');
}

try {
  await main();
} catch (e) {
  console.error('失败：', e.message);
  process.exitCode = 1;
} finally {
  try { ws?.close(); } catch {}
  proc?.kill();
  await sleep(400);
  if (userDir) await rm(userDir, { recursive: true, force: true }).catch(() => {});
}
