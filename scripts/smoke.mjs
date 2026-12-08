const base = process.env.BASE || 'http://127.0.0.1:7792';

const res = await fetch(`${base}/api/events`, { headers: { accept: 'text/event-stream' } });
const reader = res.body.getReader();
const dec = new TextDecoder();
let buf = '';
const t0 = Date.now();

setTimeout(() => {
  fetch(`${base}/api/run`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(process.env.FROM ? { from: process.env.FROM } : {})
  });
}, 180);

for (;;) {
  const { done, value } = await reader.read();
  if (done) break;
  buf += dec.decode(value, { stream: true });
  const parts = buf.split('\n\n');
  buf = parts.pop();
  for (const part of parts) {
    const line = part.split('\n').find((l) => l.startsWith('data:'));
    if (!line) continue;
    const evt = JSON.parse(line.slice(5));
    const info = evt.summary || evt.reason || evt.text || evt.status || '';
    console.log(`${evt.type.padEnd(12)} ${(evt.nodeId || '').padEnd(10)} ${String(info).slice(0, 78)}`);
    if (evt.type === 'run-done') {
      console.log(`--- ${Date.now() - t0}ms`);
      process.exit(0);
    }
  }
}
