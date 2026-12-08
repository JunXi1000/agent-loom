import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { NodeResizer } from '@xyflow/react';
import { Head, Foot, Port, NodeEdit } from './parts.jsx';
import { loadResources } from '../lib/resources.js';

const DEMO_PAGE = 'http://127.0.0.1:7792/demo/';

function Abs(u) {
  const t = String(u || '').trim();
  if (!t) return '';
  return /^https?:\/\//i.test(t) ? t : `http://${t}`;
}

function Resizer({ selected, locked, minWidth = 340, minHeight = 230 }) {
  return (
    <NodeResizer
      isVisible={!!selected && !locked}
      minWidth={minWidth}
      minHeight={minHeight}
      lineClassName="rz-line"
      handleClassName="rz-hd"
    />
  );
}

/* ------------------------------------------------------------- 前端页面窗口 */

export function BrowserNode({ id, data, selected }) {
  const patch = useContext(NodeEdit);
  const url = data.url || DEMO_PAGE;
  const [draft, setDraft] = useState(url);
  const [nonce, setNonce] = useState(1);
  const [stat, setStat] = useState(null);
  const [busy, setBusy] = useState(false);

  const probe = useCallback(async (target) => {
    setBusy(true);
    try {
      const r = await (
        await fetch('/api/probe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ method: 'GET', url: target })
        })
      ).json();
      setStat(r.ok ? { ok: r.status > 0 && r.status < 400, text: `${r.status || r.error} · ${r.ms}ms` } : { ok: false, text: r.message });
    } finally {
      setBusy(false);
    }
  }, []);

  const go = () => {
    const next = Abs(draft);
    if (!next) return;
    setDraft(next);
    patch(id, { url: next });
    setNonce((n) => n + 1);
    probe(next);
  };

  useEffect(() => {
    probe(url);
  }, [probe, url]);

  return (
    <div className={`nd env env-browser${selected ? ' sel' : ''}`} data-status={data.status || 'idle'}>
      <Resizer selected={selected} locked={data.locked} minWidth={360} minHeight={260} />
      <Port dir="out" id="artifact" type="artifact" top={44} />
      <Head data={data} badge="页面" isEntry={data.isEntry} />
      <div className="env-bar">
        <input
          className="env-url nodrag"
          value={draft}
          spellCheck={false}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') go();
            e.stopPropagation();
          }}
          onPointerDown={(e) => e.stopPropagation()}
        />
        <button className="env-btn nodrag" onClick={go} disabled={busy} title="重新加载">
          打开
        </button>
        <button className="env-btn nodrag" onClick={() => window.open(url, '_blank', 'noopener')} title="在浏览器里开">
          外开
        </button>
      </div>
      <div className="env-frame nodrag nowheel">
        <iframe key={nonce} src={url} title={`preview-${id}`} />
      </div>
      <div className="env-foot">
        <span className={`dot ${stat ? (stat.ok ? 'on' : 'off') : ''}`} />
        <span className="txt">{stat ? stat.text : '未探测'}</span>
        <span className="txt dim">拖动右下角可以拉大</span>
      </div>
      <Foot data={data} />
    </div>
  );
}

/* ----------------------------------------------------------------- 数据库窗口 */

export function DbNode({ id, data, selected }) {
  const patch = useContext(NodeEdit);
  // 绑了资源就听资源的：库文件从资源里来，节点上那个 dbPath 已经被服务端剥掉了。
  // 不这么做的话，资源指到 B 库、节点还显示 A 库的表结构，比报错更难查。
  const [resFile, setResFile] = useState(null);
  useEffect(() => {
    let alive = true;
    if (!data.resourceId) {
      setResFile(null);
      return undefined;
    }
    loadResources()
      .then((d) => {
        if (!alive) return;
        const r = (d.resources || []).find((x) => x.id === data.resourceId);
        setResFile(r?.config?.file || null);
      })
      .catch(() => alive && setResFile(null));
    return () => {
      alive = false;
    };
  }, [data.resourceId]);

  const bound = !!data.resourceId;
  const file = resFile || data.dbPath || './dev.db';
  const [tables, setTables] = useState([]);
  const [sql, setSql] = useState(data.sql || 'SELECT id, user_id, amount_cents, status FROM orders ORDER BY id DESC LIMIT 12');
  const [res, setRes] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const loadTables = useCallback(async () => {
    const r = await (await fetch(`/api/db/tables?file=${encodeURIComponent(file)}`)).json();
    if (r.ok) {
      setTables(r.tables);
      setErr('');
    } else {
      setErr(r.message || '打不开数据库');
    }
  }, [file]);

  useEffect(() => {
    loadTables();
  }, [loadTables]);

  const run = useCallback(async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await (
        await fetch('/api/db/query', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ file, sql })
        })
      ).json();
      if (r.ok) {
        setRes(r);
        patch(id, { sql });
      } else {
        setErr(r.message || '查询失败');
      }
    } finally {
      setBusy(false);
    }
  }, [file, id, patch, sql]);

  return (
    <div className={`nd env env-db${selected ? ' sel' : ''}`} data-status={data.status || 'idle'}>
      <Resizer selected={selected} locked={data.locked} minWidth={380} minHeight={300} />
      <Port dir="out" id="artifact" type="artifact" top={44} />
      <Head data={data} badge="只读库" isEntry={data.isEntry} />
      <div className="env-bar">
        <span className={`env-file${bound ? ' env-file-res' : ''}`} title={bound ? `库文件由资源「${data.resourceName}」决定` : file}>
          {resFile || (bound ? '资源读取中…' : file)}
        </span>
        {bound && <span className="env-tag">资源</span>}
        <button className="env-btn nodrag" onClick={loadTables} title="刷新表结构">
          刷新
        </button>
      </div>
      <div className="env-tables nodrag nowheel">
        {tables.map((t) => (
          <button
            key={t.name}
            className="tbl nodrag"
            title={`${t.columns.map((c) => `${c.name} ${c.type}`).join('\n')}`}
            onClick={() => setSql(`SELECT * FROM "${t.name}" LIMIT 20`)}
          >
            {t.name}
            <i>{t.rows}</i>
          </button>
        ))}
        {!tables.length && !err && <span className="env-empty">没有表</span>}
      </div>
      <div className="env-sql">
        <textarea
          className="env-sqlbox nodrag nowheel"
          value={sql}
          rows={2}
          spellCheck={false}
          onChange={(e) => setSql(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) run();
            e.stopPropagation();
          }}
          onPointerDown={(e) => e.stopPropagation()}
        />
        <button className="env-btn primary nodrag" onClick={run} disabled={busy}>
          {busy ? '…' : '运行'}
        </button>
      </div>
      <div className="env-grid nodrag nowheel">
        {err && <div className="env-err">{err}</div>}
        {!err && res && (
          <table>
            <thead>
              <tr>
                {res.columns.map((c) => (
                  <th key={c}>{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {res.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((v, j) => (
                    <td key={j} title={String(v)}>
                      {v === null ? <span className="null">NULL</span> : String(v)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {!err && !res && <div className="env-empty">选一张表，或者写条 SQL 按 Ctrl+Enter</div>}
      </div>
      <div className="env-foot">
        <span className={`dot ${res ? 'on' : ''}`} />
        <span className="txt">
          {res ? `${res.rows.length} 行 · ${res.ms}ms${res.truncated ? ' · 已截断' : ''}` : `${tables.length} 张表`}
        </span>
      </div>
      <Foot data={data} />
    </div>
  );
}

/* ------------------------------------------------------------------ 接口窗口 */

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];

export function ApiNode({ id, data, selected }) {
  const patch = useContext(NodeEdit);
  const [method, setMethod] = useState(data.method || 'GET');
  const [url, setUrl] = useState(data.url || 'http://127.0.0.1:7792/api/graph');
  const [body, setBody] = useState(data.body || '');
  const [res, setRes] = useState(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const send = useCallback(async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await (
        await fetch('/api/probe', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ method, url: Abs(url), body: ['GET', 'HEAD'].includes(method) ? '' : body })
        })
      ).json();
      if (!r.ok) {
        setErr(r.message || '请求失败');
        setRes(null);
        return;
      }
      setRes(r);
      patch(id, { method, url, body });
    } finally {
      setBusy(false);
    }
  }, [body, id, method, patch, url]);

  const sentOnce = useRef(false);
  useEffect(() => {
    if (sentOnce.current) return;
    sentOnce.current = true;
    send();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pretty = (() => {
    if (!res) return '';
    if (res.json) return JSON.stringify(res.json, null, 2).slice(0, 8000);
    return (res.body || '').slice(0, 4000);
  })();

  return (
    <div className={`nd env env-api${selected ? ' sel' : ''}`} data-status={data.status || 'idle'}>
      <Resizer selected={selected} locked={data.locked} minWidth={360} minHeight={260} />
      <Port dir="out" id="artifact" type="artifact" top={44} />
      <Head data={data} badge="接口" isEntry={data.isEntry} />
      <div className="env-bar">
        <select
          className="env-method nodrag"
          value={method}
          onChange={(e) => setMethod(e.target.value)}
          onPointerDown={(e) => e.stopPropagation()}
        >
          {METHODS.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
        <input
          className="env-url nodrag"
          value={url}
          spellCheck={false}
          onChange={(e) => setUrl(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') send();
            e.stopPropagation();
          }}
          onPointerDown={(e) => e.stopPropagation()}
        />
        <button className="env-btn primary nodrag" onClick={send} disabled={busy}>
          {busy ? '…' : '发送'}
        </button>
      </div>
      {!['GET', 'HEAD'].includes(method) && (
        <textarea
          className="env-body nodrag nowheel"
          value={body}
          rows={2}
          spellCheck={false}
          placeholder='{"key":"value"}'
          onChange={(e) => setBody(e.target.value)}
          onPointerDown={(e) => e.stopPropagation()}
        />
      )}
      <div className="env-resp nodrag nowheel">
        {err && <div className="env-err">{err}</div>}
        {!err && res && <pre>{pretty}</pre>}
        {!err && !res && <div className="env-empty">点「发送」看响应</div>}
      </div>
      <div className="env-foot">
        {res ? (
          <>
            <span className={`code ${res.status >= 200 && res.status < 300 ? 'ok' : 'bad'}`}>{res.status || res.error}</span>
            <span className="txt">
              {res.ms}ms · {res.bytes} B · {res.headers['content-type'] || 'no content-type'}
            </span>
          </>
        ) : (
          <>
            <span className={`dot ${err ? 'off' : ''}`} />
            <span className="txt">{err ? '请求失败' : '未发送'}</span>
          </>
        )}
      </div>
      <Foot data={data} />
    </div>
  );
}
