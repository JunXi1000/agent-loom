import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { loadResources } from '../lib/resources.js';

/**
 * 资源栏 —— 服务器 / 仓库 / 容器 / 数据库 / 云账号。
 *
 * 这里只有「列表 + 增删改测」，不画任何业务图。
 * 节点要引用资源，是靠把这里的某一项拖到画布上，或者到 Inspector 里选。
 * 表单字段由服务端 /api/resources 下发的 kinds 生成，前端不重复定义一份。
 */

const DND_KEY = 'application/x-loom-resource';

const stateOf = (r) => {
  if (!r.health) return { k: 'unknown', text: '未探测' };
  if (r.health.pending) return { k: 'pending', text: r.health.msg || '未接入' };
  if (r.health.ok) return { k: 'ok', text: r.health.msg || '正常' };
  return { k: 'fail', text: r.health.msg || '不通' };
};

function whenLabel(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleTimeString('zh-CN', { hour12: false });
}

export default function Resources({ collapsed, onToggle, onDropResource }) {
  const [all, setAll] = useState([]);
  const [kinds, setKinds] = useState({});
  const [secrets, setSecrets] = useState(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(null); // 展开详情的资源 id
  const [form, setForm] = useState(null); // 新建/编辑表单
  const [ask, setAsk] = useState(null); // { id, used:[], name }
  const [err, setErr] = useState('');
  const nameRef = useRef(null);

  // 资源栏是唯一的「真相刷新点」：每次改动后 force 拉一次，别让其它面板拿到旧缓存
  const load = useCallback(async () => {
    try {
      const d = await loadResources(true);
      setAll(d.resources || []);
      setKinds(d.kinds || {});
      setSecrets(d.secrets || null);
    } catch {
      setErr('拿不到资源列表');
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const grouped = useMemo(() => {
    const order = Object.keys(kinds);
    const out = [];
    for (const k of order) {
      const items = all.filter((r) => r.kind === k);
      out.push({ kind: k, meta: kinds[k], items });
    }
    return out;
  }, [all, kinds]);

  const openNew = (kind) => {
    setErr('');
    const v = {};
    for (const f of kinds[kind]?.fields || []) v[f.key] = '';
    setForm({ mode: 'new', kind, name: '', note: '', config: v, secret: {} });
    setTimeout(() => nameRef.current?.focus(), 30);
  };

  const openEdit = (r) => {
    setErr('');
    const v = {};
    for (const f of kinds[r.kind]?.fields || []) {
      v[f.key] = f.secret ? '' : r.config?.[f.key] ?? '';
    }
    setForm({ mode: 'edit', id: r.id, kind: r.kind, name: r.name, note: r.note, config: v, secret: {} });
    setTimeout(() => nameRef.current?.focus(), 30);
  };

  const submit = async () => {
    if (!form) return;
    setErr('');
    const config = {};
    const secret = {};
    for (const f of kinds[form.kind]?.fields || []) {
      const v = form.config[f.key];
      if (f.secret) {
        if (v !== '' && v !== undefined && v !== null) secret[f.key] = String(v);
      } else if (v !== '' && v !== undefined && v !== null) {
        config[f.key] = v;
      }
    }
    const body =
      form.mode === 'new'
        ? { kind: form.kind, name: form.name, note: form.note, config, secret }
        : { name: form.name, note: form.note, config, ...(Object.keys(secret).length ? { secret } : {}) };
    const url = form.mode === 'new' ? '/api/resources' : `/api/resources?id=${form.id}`;
    const r = await (await fetch(url, {
      method: form.mode === 'new' ? 'POST' : 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    })).json();
    if (!r.ok) {
      setErr(r.message || '保存失败');
      return;
    }
    setForm(null);
    await load();
    // 新建完顺手探一次，省得用户还要手动点
    if (form.mode === 'new') test(r.resource.id);
  };

  const test = async (id) => {
    setBusy(true);
    try {
      const r = await (await fetch('/api/resources/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id })
      })).json();
      if (!r.ok) setErr(r.message || '探测失败');
      await load();
    } finally {
      setBusy(false);
    }
  };

  const testAll = async () => {
    setBusy(true);
    try {
      await fetch('/api/resources/test', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ all: true })
      });
      await load();
    } finally {
      setBusy(false);
    }
  };

  const del = async (id, force = false) => {
    const r = await (await fetch(`/api/resources?id=${id}${force ? '&force=1' : ''}`, { method: 'DELETE' })).json();
    if (!r.ok) {
      if (r.code === 'IN_USE') {
        setAsk({ id, used: r.used || [] });
        return;
      }
      setErr(r.message || '删除失败');
      return;
    }
    setAsk(null);
    setOpen(null);
    await load();
  };

  const rename = async (r, name) => {
    if (!name.trim() || name === r.name) return;
    await fetch(`/api/resources?id=${r.id}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name })
    });
    await load();
  };

  if (collapsed) {
    return (
      <div className="res res-mini">
        <button className="res-fold" onClick={onToggle} title="展开资源栏">
          <span className="ico">▸</span>
        </button>
        <div className="res-mini-count">{all.length}</div>
        <div className="res-mini-dots">
          {all.map((r) => (
            <i key={r.id} className={`dot s-${stateOf(r).k}`} title={`${r.name} · ${stateOf(r).text}`} />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="res">
      <div className="res-head">
        <span className="res-title">资源</span>
        <span className="res-count">{all.length}</span>
        <span className="spacer" />
        <button className="res-ico" onClick={testAll} disabled={busy || !all.length} title="探测全部">
          {busy ? '⋯' : '↻'}
        </button>
        <button className="res-ico" onClick={onToggle} title="收起">
          ◂
        </button>
      </div>

      {secrets && secrets.exists && !secrets.ok && (
        <div className="res-warn">
          密钥文件解不开：{secrets.message}
          <br />
          重新录入一次凭证即可恢复。
        </div>
      )}

      <div className="res-body">
        {all.length === 0 && !form && (
          <div className="res-empty">
            还没有资源。
            <br />
            先把本机的服务器、仓库、库加进来，节点才有东西可引用。
          </div>
        )}

        {grouped.map(({ kind, meta, items }) => {
          if (!items.length && Object.keys(kinds).length > 0 && kind !== 'host') return null;
          return (
            <div className="res-group" key={kind}>
              <div className="res-gt">
                <span className={`dot tint-${meta.tint}`} />
                {meta.label}
                <span className="res-gn">{items.length}</span>
                <button className="res-add" onClick={() => openNew(kind)} title={`新建${meta.label}`}>
                  ＋
                </button>
              </div>
              {items.map((r) => {
                const st = stateOf(r);
                const isOpen = open === r.id;
                return (
                  <div
                    key={r.id}
                    className={`res-item${isOpen ? ' open' : ''}`}
                    draggable
                    onDragStart={(e) => {
                      // 拖的是「引用」，不是配置——所以只带 id、名字和该建什么节点
                      e.dataTransfer.setData(
                        DND_KEY,
                        JSON.stringify({ id: r.id, name: r.name, kind: r.kind, nodeType: meta.nodeType })
                      );
                      e.dataTransfer.setData('text/plain', r.name);
                      e.dataTransfer.effectAllowed = 'copy';
                    }}
                    onDragEnd={() => onDropResource?.(null)}
                    onClick={() => setOpen(isOpen ? null : r.id)}
                  >
                    <div className="res-line">
                      <i className={`dot s-${st.k}`} title={st.text} />
                      <span
                        className="res-name"
                        title="双击改名"
                        onDoubleClick={(e) => {
                          e.stopPropagation();
                          const next = window.prompt('改个名字', r.name);
                          if (next) rename(r, next);
                        }}
                      >
                        {r.name}
                      </span>
                      {r.hasSecret && <i className="res-lock" title={`凭证：${r.secretKeys.join('、')}`}>🔒</i>}
                      <button
                        className="res-more"
                        onClick={(e) => {
                          e.stopPropagation();
                          test(r.id);
                        }}
                        title="探测连通性"
                      >
                        ↻
                      </button>
                    </div>
                    {isOpen && (
                      <div className="res-detail">
                        <div className="res-kv">
                          <span>状态</span>
                          <b className={`s-${st.k}`}>{st.text}</b>
                        </div>
                        {Object.entries(r.config).map(([k, v]) => (
                          <div className="res-kv" key={k}>
                            <span>{k}</span>
                            <b title={String(v)}>{String(v)}</b>
                          </div>
                        ))}
                        {r.hasSecret && (
                          <div className="res-kv">
                            <span>凭证</span>
                            <b>{r.secretKeys.map((k) => `${k} ✓`).join(' ')}</b>
                          </div>
                        )}
                        {r.health?.at && (
                          <div className="res-kv">
                            <span>上次探测</span>
                            <b>
                              {whenLabel(r.health.at)}
                              {r.health.ms ? ` · ${r.health.ms}ms` : ''}
                            </b>
                          </div>
                        )}
                        {ask?.id === r.id && (
                          <div className="res-ask">
                            还有 {ask.used.length} 个节点在用（{ask.used.map((u) => u.name).join('、')}），删了它们会失去引用。
                            <div className="res-ask-btns">
                              <button onClick={() => setAsk(null)}>留着</button>
                              <button className="danger" onClick={() => del(r.id, true)}>
                                仍然删除
                              </button>
                            </div>
                          </div>
                        )}
                        <div className="res-acts">
                          <button onClick={() => openEdit(r)}>编辑</button>
                          <button className="danger" onClick={() => del(r.id)}>
                            删除
                          </button>
                        </div>
                        <div className="res-tip">
                          拖到画布上，会自动建一个 {meta.nodeType} 节点并接上它
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}

        {form && (
          <div className="res-form">
            <div className="res-ft">
              {form.mode === 'new' ? `新建${kinds[form.kind]?.label || ''}` : `编辑 · ${kinds[form.kind]?.label || ''}`}
            </div>
            <div className="field">
              <label>名称</label>
              <input
                ref={nameRef}
                value={form.name}
                placeholder={kinds[form.kind]?.label}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
              />
            </div>
            {(kinds[form.kind]?.fields || []).map((f) => (
              <div className="field" key={f.key}>
                <label>
                  {f.label}
                  {f.required && <span className="req"> *</span>}
                  {f.secret && <span className="sec"> 加密</span>}
                </label>
                <input
                  type={f.type === 'password' ? 'password' : 'text'}
                  value={form.config[f.key] ?? ''}
                  placeholder={
                    f.secret && form.mode === 'edit' ? '留空表示不改' : f.placeholder || ''
                  }
                  onChange={(e) => setForm({ ...form, config: { ...form.config, [f.key]: e.target.value } })}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') submit();
                    e.stopPropagation();
                  }}
                />
              </div>
            ))}
            {err && <div className="res-err">{err}</div>}
            <div className="res-acts">
              <button className="primary" onClick={submit}>
                保存
              </button>
              <button
                onClick={() => {
                  setForm(null);
                  setErr('');
                }}
              >
                取消
              </button>
            </div>
          </div>
        )}

        {!form && (
          <div className="res-new">
            {Object.entries(kinds).map(([k, m]) => (
              <button key={k} onClick={() => openNew(k)}>
                ＋ {m.label}
              </button>
            ))}
          </div>
        )}
        {err && !form && <div className="res-err">{err}</div>}
      </div>
    </div>
  );
}

export { DND_KEY };
