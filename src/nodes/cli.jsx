import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { NodeResizer } from '@xyflow/react';
import { Head, Foot, Port, NodeEdit } from './parts.jsx';

let whichOnce = null;
function loadWhich() {
  if (!whichOnce) {
    whichOnce = fetch('/api/cli/which')
      .then((r) => r.json())
      .catch(() => null);
  }
  return whichOnce;
}

const MAX_LINES = 400;

export function CliNode({ id, data, selected }) {
  const patch = useContext(NodeEdit);
  const [cmd, setCmd] = useState(data.command || '');
  const [prompt, setPrompt] = useState(data.prompt || '');
  const [lines, setLines] = useState([]);
  const [busy, setBusy] = useState(false);
  const [bins, setBins] = useState({});
  const [presets, setPresets] = useState([]);
  const [runId, setRunId] = useState(null);
  const abortRef = useRef(null);
  const boxRef = useRef(null);

  useEffect(() => {
    let live = true;
    loadWhich().then((r) => {
      if (!live || !r?.ok) return;
      setBins(r.found || {});
      setPresets(r.presets || []);
    });
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    const el = boxRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const push = useCallback((k, t) => {
    setLines((l) => {
      const next = [...l, { k, t }];
      return next.length > MAX_LINES ? next.slice(-MAX_LINES) : next;
    });
  }, []);

  const run = useCallback(async () => {
    if (busy || !cmd.trim()) return;
    setLines([]);
    setBusy(true);
    const ac = new AbortController();
    abortRef.current = ac;
    try {
      const res = await fetch('/api/cli/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          command: cmd,
          cwd: data.cwd || '.',
          prompt,
          timeout: data.timeout || 180
        }),
        signal: ac.signal
      });
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split('\n');
        buf = parts.pop() || '';
        for (const raw of parts) {
          if (!raw.trim()) continue;
          let ev;
          try {
            ev = JSON.parse(raw);
          } catch {
            continue;
          }
          if (ev.t === 'start') {
            setRunId(ev.id);
            push('meta', `$ ${ev.command}   （${ev.cwd}）`);
          } else if (ev.t === 'out') {
            push('out', ev.d);
          } else if (ev.t === 'err') {
            push('err', ev.d);
          } else if (ev.t === 'end') {
            setRunId(null);
            const code = ev.code === null || ev.code === undefined ? '—' : ev.code;
            const bad = ev.timedOut || code !== 0;
            push(
              bad ? 'err' : 'ok',
              `退出码 ${code} · ${ev.ms}ms${ev.timedOut ? ' · 超时被杀' : ''}${ev.chars ? ` · ${ev.chars} 字` : ''}`
            );
          }
        }
      }
    } catch (err) {
      if (err.name !== 'AbortError') push('err', `[前端] ${err.message || err}`);
    } finally {
      abortRef.current = null;
      setBusy(false);
      setRunId(null);
    }
  }, [busy, cmd, data.cwd, data.timeout, prompt, push]);

  const stop = useCallback(async () => {
    if (runId) {
      await fetch('/api/cli/kill', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: runId })
      }).catch(() => {});
    }
    abortRef.current?.abort();
    setBusy(false);
    setRunId(null);
  }, [runId]);

  const applyCmd = (next) => {
    setCmd(next);
    patch(id, { command: next });
  };

  const last = lines.length ? lines[lines.length - 1] : null;

  return (
    <div className={`nd env env-cli${selected ? ' sel' : ''}`} data-status={busy ? 'running' : data.status || 'idle'}>
      <NodeResizer isVisible={!!selected && !data.locked} minWidth={420} minHeight={280} lineClassName="rz-line" handleClassName="rz-hd" />
      <Port dir="in" id="prompt" type="text" top={44} />
      <Port dir="out" id="artifact" type="artifact" top={44} />
      <Head data={data} badge="CLI" isEntry={data.isEntry} />

      <div className="env-bar">
        <input
          className="env-url nodrag mono"
          value={cmd}
          spellCheck={false}
          placeholder="claude -p"
          onChange={(e) => setCmd(e.target.value)}
          onBlur={() => patch(id, { command: cmd })}
          onKeyDown={(e) => {
            if (e.key === 'Enter') run();
            e.stopPropagation();
          }}
          onPointerDown={(e) => e.stopPropagation()}
        />
        {busy ? (
          <button className="env-btn nodrag" onClick={stop} title="杀掉进程树">
            停止
          </button>
        ) : (
          <button className="env-btn primary nodrag" onClick={run} disabled={!cmd.trim()} title="跑这条命令">
            运行
          </button>
        )}
      </div>

      <div className="env-chips nodrag">
        <input
          className="env-prompt"
          value={prompt}
          placeholder="提示词（可选）：写 {{prompt}} 就拼进命令，不写就喂 stdin"
          spellCheck={false}
          onChange={(e) => setPrompt(e.target.value)}
          onBlur={() => patch(id, { prompt })}
          onPointerDown={(e) => e.stopPropagation()}
        />
      </div>

      <div className="env-chips nodrag">
        {presets.map((p) => {
          const ok = bins[p.bin]?.ok;
          return (
            <button
              key={p.bin}
              className="chip-btn"
              data-on={ok ? '1' : '0'}
              title={ok ? bins[p.bin].path || p.command : `本机没找到 ${p.bin}（${p.note || '未安装'}）`}
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => applyCmd(p.command)}
            >
              {p.name}
              <span className="chip-dot" />
            </button>
          );
        })}
        <span className="chip-hint">点一下填命令</span>
      </div>

      <div className="term nodrag nowheel" ref={boxRef}>
        {lines.length === 0 && (
          <div className="env-empty">
            点「运行」跑这条命令，输出会实时贴在这里。
            <br />
            没有 PTY：交互式 REPL 起不来，用 <code>claude -p</code> / <code>codex exec</code> 这类一次性命令。
            <br />
            提示词会拼进 <code>{'{{prompt}}'}</code>，或者直接喂 stdin。
          </div>
        )}
        {lines.map((l, i) => (
          <div key={i} className={`term-l ${l.k}`}>
            {l.t}
          </div>
        ))}
      </div>

      <div className="env-foot">
        <span className={`dot ${busy ? 'on' : last?.k === 'err' ? 'off' : ''}`} />
        <span className="txt">
          {busy ? '运行中…' : last ? last.t.slice(0, 90).replace(/\s+/g, ' ') : `${data.cwd || '.'} · 超时 ${data.timeout || 180}s`}
        </span>
      </div>
      <Foot data={data} />
    </div>
  );
}
