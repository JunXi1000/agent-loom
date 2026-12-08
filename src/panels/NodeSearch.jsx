import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { PORT_TYPES } from '../lib/ports.js';

/**
 * 节点的「就地搜索」面板。
 *
 * 带一条线来（from 有值）时，列表按这条线的类型过滤：只列能接得上的节点，
 * 新建的节点会当场接上。空手来（双击空白）就是纯粹的新建。
 *
 * props:
 *   at        {x,y}                屏幕坐标，面板在这里展开，节点也建在这
 *   from      {nodeId,id,type}|null 手上拖着的线从哪儿来
 *   catalog   [{type,label,role}]  可新建的节点类型
 *   targets   [{node,pair}]        已有节点里能接上的
 *   onCreate  (type) => void
 *   onPair    (pair) => void
 *   onClose   () => void
 */
export default function NodeSearch({ at, from, catalog, targets, onCreate, onPair, onClose }) {
  const boxRef = useRef(null);
  const inputRef = useRef(null);
  const [q, setQ] = useState('');
  const [cursor, setCursor] = useState(0);
  const [xy, setXY] = useState(at);

  const tone = from ? PORT_TYPES[from.tone]?.label || from.tone : '';

  const { newRows, exRows } = useMemo(() => {
    const k = q.trim().toLowerCase();
    const hit = (s) => !k || String(s).toLowerCase().includes(k);
    return {
      newRows: catalog.filter((c) => hit(c.label) || hit(c.role) || hit(c.type)),
      exRows: targets.filter((t) => hit(t.node.data?.name) || hit(t.node.type))
    };
  }, [catalog, targets, q]);

  const flat = useMemo(
    () => [
      ...newRows.map((c) => ({ kind: 'new', key: `new:${c.type}`, item: c })),
      ...exRows.map((t) => ({ kind: 'pair', key: `pair:${t.pair.targetHandle}:${t.node.id}`, item: t }))
    ],
    [newRows, exRows]
  );

  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setXY({
      x: Math.max(8, Math.min(at.x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(at.y, window.innerHeight - r.height - 8))
    });
  }, [at.x, at.y]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  useEffect(() => {
    setCursor((c) => Math.min(c, Math.max(0, flat.length - 1)));
  }, [flat.length]);

  useEffect(() => {
    const down = (e) => {
      if (!boxRef.current?.contains(e.target)) onClose();
    };
    const key = (e) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('keydown', key);
    };
  }, [onClose]);

  const fire = (row) => {
    onClose();
    if (!row) return;
    if (row.kind === 'new') onCreate(row.item);
    else onPair(row.item.pair);
  };

  const onKey = (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') return onClose();
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor((c) => (c + 1) % Math.max(1, flat.length));
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor((c) => (c - 1 + Math.max(1, flat.length)) % Math.max(1, flat.length));
    }
    if (e.key === 'Enter') fire(flat[cursor]);
  };

  let idx = -1;
  const row = (r, kind) => {
    idx += 1;
    const active = idx === cursor;
    return (
      <button
        key={r.key || r.type}
        className={`ns-row${active ? ' on' : ''}`}
        onMouseEnter={() => setCursor(idx)}
        onClick={() => fire(kind === 'new' ? { kind: 'new', item: r } : { kind: 'pair', item: r })}
      >
        <span className="ns-name">{kind === 'new' ? r.label : r.node.data?.name || r.node.type}</span>
        <span className="ns-hint">
          {kind === 'new'
            ? r.role
            : `${r.pair.sourceHandle} → ${r.pair.targetHandle}${r.pair.replaced ? ' · 替换' : ''}`}
        </span>
      </button>
    );
  };

  return (
    <div className="ns" ref={boxRef} style={{ left: xy.x, top: xy.y }} onContextMenu={(e) => e.preventDefault()}>
      <div className="ns-head">
        <span className="ns-mag">⌕</span>
        <input
          ref={inputRef}
          className="ns-input"
          value={q}
          spellCheck={false}
          placeholder={from ? `接这条「${tone}」线…` : '搜索节点，回车新建…'}
          onChange={(e) => {
            setQ(e.target.value);
            setCursor(0);
          }}
          onKeyDown={onKey}
        />
        <span className="ns-esc">Esc</span>
      </div>

      <div className="ns-body">
        {newRows.length > 0 && (
          <>
            <div className="ns-group">{from ? '新建并接上' : '新建'}</div>
            {newRows.map((c) => row(c, 'new'))}
          </>
        )}
        {exRows.length > 0 && (
          <>
            <div className="ns-group">接到已有的</div>
            {exRows.map((t) => row(t, 'pair'))}
          </>
        )}
        {!flat.length && (
          <div className="ns-empty">
            没有能接这条「{tone}」线的节点。
            <br />
            换个类型，或者先去画布上建一个。
          </div>
        )}
      </div>
    </div>
  );
}
