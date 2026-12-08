import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * 右键菜单。menu: { x, y, title, name?, items, onRename? }
 * items 里三项东西：'-' 分隔线、{ label, hint, danger, disabled, onClick }、{ chips: [...] }、{ rename: true }
 */
export default function Menu({ menu, onClose }) {
  const ref = useRef(null);
  const inputRef = useRef(null);
  const [xy, setXY] = useState({ x: menu.x, y: menu.y });
  const [renaming, setRenaming] = useState(!!menu.startRename);
  const [value, setValue] = useState(menu.name || '');

  // 贴边时朝内翻，别跑到屏幕外；换端口等动作换了内容，高度会变，也要重算
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setXY({
      x: Math.max(8, Math.min(menu.x, window.innerWidth - r.width - 8)),
      y: Math.max(8, Math.min(menu.y, window.innerHeight - r.height - 8))
    });
  }, [menu, renaming]);

  useEffect(() => {
    const down = (e) => {
      if (!ref.current?.contains(e.target)) onClose();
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

  useEffect(() => {
    if (renaming) inputRef.current?.select();
  }, [renaming]);

  const pick = (item) => {
    onClose();
    item.onClick?.();
  };

  const submit = () => {
    const next = value.trim();
    onClose();
    if (next && next !== menu.name) menu.onRename?.(next);
  };

  return (
    <div className="menu" ref={ref} style={{ left: xy.x, top: xy.y }} onContextMenu={(e) => e.preventDefault()}>
      {menu.title && !renaming && <div className="menu-title">{menu.title}</div>}

      {renaming ? (
        <div className="menu-rename">
          <input
            ref={inputRef}
            className="menu-input"
            value={value}
            spellCheck={false}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === 'Enter') submit();
              if (e.key === 'Escape') setRenaming(false);
            }}
          />
          <div className="menu-hint">回车确认 · Esc 取消</div>
        </div>
      ) : (
        menu.items.map((it, i) => {
          if (it === '-') return <div className="menu-sep" key={`sep-${i}`} />;

          if (it.chips) {
            return (
              <div key={i}>
                {it.title && <div className="menu-title">{it.title}</div>}
                <div className="menu-chips">
                  {it.chips.map((c) => (
                    <button
                      key={c.label}
                      className={`menu-chip${c.active ? ' on' : ''}`}
                      onClick={() => (c.keep ? c.onClick?.() : pick(c))}
                    >
                      {c.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          }

          if (it.rename) {
            return (
              <button
                key={i}
                className="menu-item"
                onClick={() => {
                  setValue(menu.name || '');
                  setRenaming(true);
                }}
              >
                <span>{it.label}</span>
                <span className="k">{it.hint || ''}</span>
              </button>
            );
          }

          return (
            <button
              key={i}
              className={`menu-item${it.danger ? ' danger' : ''}`}
              disabled={it.disabled}
              onClick={() => pick(it)}
            >
              <span>{it.label}</span>
              {it.hint && <span className="k">{it.hint}</span>}
            </button>
          );
        })
      )}
    </div>
  );
}
