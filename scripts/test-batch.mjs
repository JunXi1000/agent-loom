/**
 * 三种编辑动作的真实验证（CDP 发真鼠标）：
 *   1. 拖角改大小 —— 选中节点后应该有 8 个手柄，拖右下角能把尺寸改掉并落盘
 *   2. 固定节点 —— 固定后节点拖不动，尺寸也拉不动，头顶出现「固定」徽章
 *   3. Alt + 框选 —— 圈住几个节点，右侧换成批量面板，对齐 / 统一宽度真的改位置和尺寸
 *
 * 跑：node scripts/test-batch.mjs
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API = 'http://127.0.0.1:7792';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9394;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const api = (p, opt) => fetch(API + p, opt).then((r) => r.json());

let ws;
let proc;
let userDir;
let fails = 0;
const check = (label, ok, extra) => {
  if (!ok) fails++;
  console.log(`  ${ok ? 'ok  ' : 'FAIL'} ${label}${extra === undefined ? '' : `  ${typeof extra === 'string' ? extra : JSON.stringify(extra)}`}`);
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

async function main() {
  const boot = await api('/api/graph');
  const snapshot = boot.graph;
  console.log(`快照：${snapshot.nodes.length} 节点 / ${snapshot.edges.length} 连线（跑完原样恢复）`);

  userDir = await mkdtemp(join(tmpdir(), 'loom-batch-'));
  proc = spawn(
    EDGE,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${userDir}`,
      '--window-size=1400,960',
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
  await sleep(2300);
  await evalJS(`(() => {
    window.__keys = [];
    window.addEventListener('keydown', (e) => window.__keys.push(['down', e.key, e.code, e.altKey]), true);
    window.addEventListener('keyup', (e) => window.__keys.push(['up', e.key, e.code, e.altKey]), true);
    window.addEventListener('blur', () => window.__keys.push(['blur']));
    return true;
  })()`);

  const mouse = (type, x, y, buttons, modifiers = 0, clickCount) =>
    send('Input.dispatchMouseEvent', {
      type,
      x: Math.round(x),
      y: Math.round(y),
      button: 'left',
      buttons,
      modifiers,
      clickCount: clickCount ?? (type === 'mousePressed' ? 1 : 0),
      pointerType: 'mouse'
    });

  const alt = (type) =>
    send('Input.dispatchKeyEvent', {
      type: type === 'keyDown' ? 'rawKeyDown' : 'keyUp',
      key: 'Alt',
      code: 'AltLeft',
      windowsVirtualKeyCode: 18,
      nativeVirtualKeyCode: 18,
      modifiers: type === 'keyDown' ? 1 : 0
    });

  const rectOf = (id) =>
    evalJS(`(() => {
      const n = document.querySelector('.react-flow__node[data-id="${id}"]');
      if (!n) return null;
      const r = n.getBoundingClientRect();
      return { x: r.x, y: r.y, w: r.width, h: r.height };
    })()`);

  // 合成 KeyboardEvent 只有 keydown，会让 React Flow 里残留一个永远等不到 keyup 的键，
  // 之后再按别的组合就匹配不上了。所以一律发成对的真实按键。
  const pressKey = async (key, code, vk) => {
    await send('Input.dispatchKeyEvent', {
      type: 'rawKeyDown',
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk
    });
    await sleep(80);
    await send('Input.dispatchKeyEvent', {
      type: 'keyUp',
      key,
      code,
      windowsVirtualKeyCode: vk,
      nativeVirtualKeyCode: vk
    });
    await sleep(120);
  };

  const clickAt = async (x, y, modifiers = 0) => {
    await mouse('mousePressed', x, y, 1, modifiers);
    await mouse('mouseReleased', x, y, 0, modifiers);
    await sleep(320);
  };

  /* ------------------------------------------------- 1. 拖角改大小 */
  console.log('\n[1] 选中节点 → 拖右下角改大小');

  const wb0 = await rectOf('n_wb');
  await clickAt(wb0.x + wb0.w / 2, wb0.y + 14);
  const handles = await evalJS(`document.querySelectorAll('.react-flow__node[data-id="n_wb"] .rz-hd').length`);
  check('选中后出现缩放手柄', handles >= 4, `${handles} 个角`);

  const corner = await evalJS(`(() => {
    const hs = [...document.querySelectorAll('.react-flow__node[data-id="n_wb"] .rz-hd')];
    const pick = hs.map((h) => {
      const r = h.getBoundingClientRect();
      return { cls: h.className, x: r.x + r.width / 2, y: r.y + r.height / 2 };
    }).filter((h) => h.cls.includes('bottom') && h.cls.includes('right'))[0];
    return pick || null;
  })()`);
  check('找到右下角手柄', !!corner, corner ? '' : '没找到');

  if (corner) {
    const target = { x: corner.x + 90, y: corner.y + 46 };
    await mouse('mousePressed', corner.x, corner.y, 1);
    for (let i = 1; i <= 12; i++) {
      await mouse('mouseMoved', corner.x + ((target.x - corner.x) * i) / 12, corner.y + ((target.y - corner.y) * i) / 12, 1);
      await sleep(20);
    }
    await mouse('mouseReleased', target.x, target.y, 0);
    await sleep(900);

    const after = (await api('/api/graph')).graph.nodes.find((n) => n.id === 'n_wb');
    const wb1 = await rectOf('n_wb');
    check('宽度变大', after.width > wb0.w + 40, `${Math.round(wb0.w)} → ${after.width}`);
    check('高度变大', after.height > wb0.h + 20, `${Math.round(wb0.h)} → ${after.height}`);
    check('画布上跟着变了', wb1.w > wb0.w + 40, `${Math.round(wb1.w)}`);
  }

  /* ------------------------------------------------- 2. 固定节点 */
  console.log('\n[2] 右键固定 → 拖不动');

  const wbBefore = (await api('/api/graph')).graph.nodes.find((n) => n.id === 'n_wb');
  // 先左键点一下选中它，再在标题处右键
  const r0 = await rectOf('n_wb');
  await clickAt(r0.x + r0.w / 2, r0.y + 14);
  await send('Input.dispatchMouseEvent', {
    type: 'mousePressed',
    x: Math.round(r0.x + r0.w / 2),
    y: Math.round(r0.y + 14),
    button: 'right',
    buttons: 2,
    clickCount: 1
  });
  await send('Input.dispatchMouseEvent', {
    type: 'mouseReleased',
    x: Math.round(r0.x + r0.w / 2),
    y: Math.round(r0.y + 14),
    button: 'right',
    buttons: 0,
    clickCount: 1
  });

  await sleep(400);
  const menuTexts = await evalJS(
    `[...document.querySelectorAll('.menu-item')].map((b) => b.textContent.trim())`
  );
  check('右键菜单里有固定项', menuTexts.some((t) => t.includes('固定')), menuTexts.join(' | '));

  const clicked = await evalJS(`(() => {
    const b = [...document.querySelectorAll('.menu-item')].find((x) => x.textContent.includes('固定位置'));
    if (!b) return false;
    b.click();
    return true;
  })()`);
  check('点了「固定位置与尺寸」', clicked === true);
  await sleep(600);

  const lockedNow = (await api('/api/graph')).graph.nodes.find((n) => n.id === 'n_wb');
  check('locked 写进图定义', lockedNow.data?.locked === true, JSON.stringify(lockedNow.data?.locked));
  const badge = await evalJS(`document.querySelector('.react-flow__node[data-id="n_wb"] .nd-lock')?.textContent || ''`);
  check('节点头上出现「固定」徽章', badge === '固定', badge);
  const noHandles = await evalJS(`(() => {
    const n = document.querySelector('.react-flow__node[data-id="n_wb"]');
    if (!n) return -1;
    const hit = [...n.querySelectorAll('.react-flow__handle')].length;
    return document.querySelectorAll('.react-flow__node[data-id="n_wb"] .rz-hd').length + (hit > 0 ? 0 : 100);
  })()`);
  check('锁住后不给缩放手柄', noHandles === 0, `${noHandles}`);

  // 试着拖它：位置不应该动
  const r2 = await rectOf('n_wb');
  await mouse('mousePressed', r2.x + r2.w / 2, r2.y + 14, 1);
  for (let i = 1; i <= 10; i++) {
    await mouse('mouseMoved', r2.x + r2.w / 2 + i * 12, r2.y + 14 + i * 8, 1);
    await sleep(18);
  }
  await mouse('mouseReleased', r2.x + r2.w / 2 + 120, r2.y + 14 + 80, 0);
  await sleep(700);

  const dragged = (await api('/api/graph')).graph.nodes.find((n) => n.id === 'n_wb');
  check(
    '固定后拖不动',
    dragged.position.x === wbBefore.position.x && dragged.position.y === wbBefore.position.y,
    `${JSON.stringify(wbBefore.position)} → ${JSON.stringify(dragged.position)}`
  );

  // 解锁，后面框选要能正常工作
  await evalJS(`(() => {
    const n = document.querySelector('.react-flow__node[data-id="n_wb"]');
    n && n.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, clientX: ${Math.round(r2.x + r2.w / 2)}, clientY: ${Math.round(r2.y + 14)} }));
    return true;
  })()`);
  await sleep(400);
  await evalJS(`(() => {
    const b = [...document.querySelectorAll('.menu-item')].find((x) => x.textContent.includes('解除固定'));
    if (b) b.click();
    return !!b;
  })()`);
  await sleep(600);
  const unlocked = (await api('/api/graph')).graph.nodes.find((n) => n.id === 'n_wb');
  check('能解除固定', !unlocked.data?.locked);

  /* ------------------------------------------------- 3. Alt 框选 */
  console.log('\n[3] Alt + 拖动框选一批节点');

  // 关掉可能还开着的菜单
  await pressKey('Escape', 'Escape', 27);

  const boxInfo = await evalJS(`(() => {
    const ids = ['n_entry', 'n_orch', 'n_spec'];
    const vw = window.innerWidth, vh = window.innerHeight - 190;
    const rects = ids.map((id) => {
      const n = document.querySelector('.react-flow__node[data-id="' + id + '"]');
      if (!n) return null;
      const r = n.getBoundingClientRect();
      return { id, x: r.x, y: r.y, w: r.width, h: r.height };
    }).filter(Boolean).filter((r) => r.x > 4 && r.y > 60 && r.x + r.w < vw - 340 && r.y + r.h < vh);
    if (rects.length < 2) return { ok: false, rects };
    const minX = Math.min(...rects.map((r) => r.x)) - 14;
    const minY = Math.min(...rects.map((r) => r.y)) - 14;
    const maxX = Math.max(...rects.map((r) => r.x + r.w)) + 14;
    const maxY = Math.max(...rects.map((r) => r.y + r.h)) + 14;
    const el = document.elementFromPoint(minX, minY);
    const pane = !!(el && el.closest('.react-flow__pane') && !el.closest('.react-flow__node'));
    return { ok: pane, rects, from: { x: minX, y: minY }, to: { x: maxX, y: maxY } };
  })()`);
  if (!boxInfo?.ok) throw new Error('找不到可起手的空白点：' + JSON.stringify(boxInfo));
  console.log(`  框选 ${boxInfo.rects.length} 个：${boxInfo.rects.map((r) => r.id).join(', ')}`);

  await alt('keyDown');
  await sleep(220);
  const paneCls = await evalJS(`document.querySelector('.react-flow__pane')?.className || ''`);
  console.log(`  Alt 后 pane 类名：${paneCls}`);
  console.log(`  键盘事件：${JSON.stringify(await evalJS('window.__keys'))}`);
  await mouse('mousePressed', boxInfo.from.x, boxInfo.from.y, 1, 1);
  for (let i = 1; i <= 14; i++) {
    await mouse(
      'mouseMoved',
      boxInfo.from.x + ((boxInfo.to.x - boxInfo.from.x) * i) / 14,
      boxInfo.from.y + ((boxInfo.to.y - boxInfo.from.y) * i) / 14,
      1,
      1
    );
    await sleep(22);
  }
  await sleep(150);
  const boxW = await evalJS(
    `document.querySelector('.react-flow__selection')?.getBoundingClientRect().width || 0`
  );
  console.log(`  选择框宽 ${Math.round(boxW)}px`);
  await mouse('mouseReleased', boxInfo.to.x, boxInfo.to.y, 0, 1);
  await sleep(220);
  await alt('keyUp');
  await sleep(500);

  const selCount = await evalJS(`document.querySelectorAll('.react-flow__node.selected').length`);
  const selIds = await evalJS(
    `[...document.querySelectorAll('.react-flow__node.selected')].map((n) => n.getAttribute('data-id'))`
  );
  const panelTitle = await evalJS(`document.querySelector('.inspector.batch h3')?.textContent || ''`);
  check('画布上选中多个节点', selCount >= 2, `${selCount} 个`);
  check('右侧换成批量面板', /已选 \d+ 个节点/.test(panelTitle), panelTitle || '（没换）');

  /* ------------------------------------------------- 4. 批量对齐 / 统一尺寸 */
  console.log('\n[4] 批量对齐与统一尺寸');

  const beforeAlign = (await api('/api/graph')).graph.nodes.map((n) => ({ id: n.id, x: n.position.x, w: n.width }));
  const aligned = await evalJS(`(() => {
    const b = [...document.querySelectorAll('.bg-grid button')].find((x) => x.textContent.trim() === '左对齐');
    if (!b) return false;
    b.click();
    return true;
  })()`);
  check('点到「左对齐」', aligned === true);
  await sleep(800);

  const afterAlign = (await api('/api/graph')).graph.nodes.map((n) => ({ id: n.id, x: n.position.x }));
  const pickedIds = selIds;
  const xs = afterAlign.filter((n) => pickedIds.includes(n.id)).map((n) => n.x);
  check('被选中的节点 x 相同', new Set(xs).size === 1, xs.join(','));
  check(
    '没选中的节点没被动',
    afterAlign
      .filter((n) => !pickedIds.includes(n.id))
      .every((n) => beforeAlign.find((b) => b.id === n.id).x === n.x)
  );

  const setW = await evalJS(`(() => {
    const input = document.querySelector('.batch input[placeholder="宽"]');
    const btn = [...document.querySelectorAll('.bg-two button')].find((b) => b.textContent.includes('套用宽'));
    if (!input || !btn) return false;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, '300');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    btn.click();
    return true;
  })()`);
  check('点到「套用宽 300」', setW === true);
  await sleep(800);

  const widths = (await api('/api/graph')).graph.nodes.filter((n) => pickedIds.includes(n.id)).map((n) => n.width);
  check('选中的都变成 300 宽', widths.every((w) => w === 300), widths.join(','));

  /* ------------------------------------------------- 收尾 */
  console.log('\n[5] 恢复原图');
  await api('/api/graph', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ nodes: snapshot.nodes, edges: snapshot.edges, entry: snapshot.entry })
  });
  const back = await api('/api/graph');
  check('节点数还原', back.graph.nodes.length === snapshot.nodes.length, `${back.graph.nodes.length}`);
  check('连线数还原', back.graph.edges.length === snapshot.edges.length, `${back.graph.edges.length}`);
  check(
    '尺寸还原',
    back.graph.nodes.every((n) => {
      const old = snapshot.nodes.find((x) => x.id === n.id);
      return old.width === n.width && old.height === n.height;
    })
  );

  console.log(fails ? `\n${fails} 项没过` : '\n全部通过');
  if (fails) process.exitCode = 1;
}

main()
  .catch((e) => {
    console.error('✗', e.message);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      ws?.close();
      proc?.kill();
      if (userDir) await rm(userDir, { recursive: true, force: true });
    } catch {
      /* 收尾失败不影响结论 */
    }
  });
