/**
 * 截图工具：起一个 headless Edge，打开画布，截一张图。
 *
 * 跑：node scripts/shot.mjs out.png
 * 可选：node scripts/shot.mjs out.png "点资源栏第 1 项"  —— 第三个参数是执行前的 JS
 */
import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const API = 'http://127.0.0.1:7792';
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9393;
const out = process.argv[2] || 'shot.png';
const prep = process.argv[3] || '';
const W = Number(process.env.SHOT_W || 1440);
const H = Number(process.env.SHOT_H || 900);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

const userDir = await mkdtemp(join(tmpdir(), 'loom-shot-'));
const proc = spawn(
  EDGE,
  [
    '--headless=new',
    '--disable-gpu',
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${userDir}`,
    `--window-size=${W},${H}`,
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
    /* 还没好 */
  }
}
if (!target) {
  proc.kill();
  throw new Error('Edge 没开调试端口');
}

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
await send('Emulation.setDeviceMetricsOverride', { width: W, height: H, deviceScaleFactor: 2, mobile: false });
await send('Page.navigate', { url: `${API}/?nosse=1` });
await sleep(2400);

if (prep) {
  const r = await evalJS(prep);
  console.log('prep →', JSON.stringify(r));
  await sleep(700);
}

const shot = await send('Page.captureScreenshot', { format: 'png' });
await writeFile(out, Buffer.from(shot.data, 'base64'));
console.log(`已写出 ${out}`);

ws.close();
proc.kill();
await sleep(200);
await rm(userDir, { recursive: true, force: true }).catch(() => {});
process.exit(0);
