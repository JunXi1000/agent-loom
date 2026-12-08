/**
 * CLI 窗口的接口自测：探测本机命令 + 跑四类用例（stdin 喂词 / 非零退出 / 超时 / 空命令）。
 * 用法：node server.mjs 之后，另开终端 node scripts/smoke-cli.mjs
 */
import { writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const base = process.env.BASE || 'http://127.0.0.1:7792';

const which = await (await fetch(`${base}/api/cli/which`)).json();
console.log('本机命令：');
for (const [bin, info] of Object.entries(which.found || {})) {
  console.log(`  ${info.ok ? '✓' : '·'} ${bin.padEnd(8)} ${info.path || '（没装）'}`);
}

// stdin 用例写成临时文件，免得和 shell 引号打架
const echoStdin = join(tmpdir(), `loom-stdin-${Date.now()}.mjs`);
await writeFile(
  echoStdin,
  "let s='';process.stdin.on('data',(d)=>(s+=d)).on('end',()=>console.log('got:'+s.trim()));\n",
  'utf8'
);

const cases = [
  { name: 'stdin 喂词', body: { command: `node "${echoStdin}"`, prompt: '你好 loom', timeout: 30 } },
  { name: '非零退出', body: { command: 'node -e "process.exit(3)"', timeout: 30 } },
  { name: '超时 5s', body: { command: 'node -e "setTimeout(()=>{},99999)"', timeout: 5 } },
  { name: '空命令', body: { command: '   ', timeout: 30 } }
];

let bad = 0;
for (const c of cases) {
  const t0 = Date.now();
  const res = await fetch(`${base}/api/cli/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(c.body)
  });
  const lines = (await res.text())
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  const end = lines.find((l) => l.t === 'end') || {};
  const out = lines.filter((l) => l.t === 'out').map((l) => l.d).join('');
  const ok =
    c.name === 'stdin 喂词'
      ? out.includes('你好 loom')
      : c.name === '非零退出'
        ? end.code === 3
        : c.name === '超时 5s'
          ? end.timedOut === true
          : !!end.error;
  if (!ok) bad += 1;
  console.log(
    `${ok ? '✓' : '✗'} ${c.name.padEnd(10)} ${String(Date.now() - t0).padStart(6)}ms  exit=${end.code} timedOut=${!!end.timedOut}${end.error ? ` err=${end.error}` : ''}`
  );
}

await rm(echoStdin, { force: true });
console.log(bad ? `\n${bad} 个用例不符合预期` : '\n全部通过');
process.exit(bad ? 1 : 0);
