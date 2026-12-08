import { useState } from 'react';

const TYPE_LABEL = {
  entry: '入口',
  spec: '规范',
  coordinator: '总控',
  agent: 'Agent',
  verify: '验收',
  browser: '页面',
  db: '数据库',
  api: '接口',
  cli: '终端'
};

// 尺寸以节点上记的为准，量出来的兜底
const dim = (n) => ({
  w: Math.round(n.width || n.measured?.width || 240),
  h: Math.round(n.height || n.measured?.height || 140)
});

const num = (v) => (v === '' || v == null ? NaN : Number(v));

export default function Batch({ nodes, onBulk, onLock, onCut, onFocus }) {
  const [w, setW] = useState('');
  const [h, setH] = useState('');
  const [field, setField] = useState('timeout');
  const [value, setValue] = useState('');
  const [armDelete, setArmDelete] = useState(false);

  const ids = nodes.map((n) => n.id);
  const allLocked = nodes.every((n) => n.data?.locked);

  /* ------------------------------------------------------------------ 对齐 */

  const align = (mode) => {
    const left = Math.min(...nodes.map((n) => n.position.x));
    const top = Math.min(...nodes.map((n) => n.position.y));
    const right = Math.max(...nodes.map((n) => n.position.x + dim(n).w));
    const bottom = Math.max(...nodes.map((n) => n.position.y + dim(n).h));
    const updates = nodes.map((n) => {
      const { w: nw, h: nh } = dim(n);
      let { x, y } = n.position;
      if (mode === 'left') x = left;
      if (mode === 'right') x = right - nw;
      if (mode === 'cx') x = (left + right) / 2 - nw / 2;
      if (mode === 'top') y = top;
      if (mode === 'bottom') y = bottom - nh;
      if (mode === 'cy') y = (top + bottom) / 2 - nh / 2;
      return { id: n.id, position: { x: Math.round(x), y: Math.round(y) } };
    });
    onBulk(updates);
  };

  // 等距：首尾原地不动，中间的间隙平均分。节点比跨度还宽时 gap 为负，那就是重叠着排。
  const distribute = (axis) => {
    const list = [...nodes].sort((a, b) => (axis === 'x' ? a.position.x - b.position.x : a.position.y - b.position.y));
    const size = (n) => (axis === 'x' ? dim(n).w : dim(n).h);
    const head = axis === 'x' ? list[0].position.x : list[0].position.y;
    const last = list[list.length - 1];
    const tail = axis === 'x' ? last.position.x + dim(last).w : last.position.y + dim(last).h;
    const gap = (tail - head - list.reduce((a, n) => a + size(n), 0)) / (list.length - 1);
    let cur = head;
    const updates = list.map((n) => {
      const at = Math.round(cur);
      cur += size(n) + gap;
      return {
        id: n.id,
        position: axis === 'x' ? { x: at, y: n.position.y } : { x: n.position.x, y: at }
      };
    });
    onBulk(updates);
  };

  /* ------------------------------------------------------------------ 尺寸 */

  const setAll = (key, v) => {
    const n = num(v);
    // 跟服务端同一个下限，别出现「界面收了、落盘被改」的偏差
    if (!Number.isFinite(n) || n < 120) return;
    onBulk(nodes.map((node) => ({ id: node.id, [key]: Math.round(n) })));
  };

  const matchFirst = () => {
    const first = dim(nodes[0]);
    onBulk(nodes.map((n) => ({ id: n.id, width: first.w, height: first.h })));
  };

  /* ------------------------------------------------------------ 统一配置 */

  const applyField = () => {
    if (value === '' || !nodes.length) return;
    const v = field === 'timeout' || field === 'temperature' ? Number(value) : value;
    if (typeof v === 'number' && !Number.isFinite(v)) return;
    onBulk(nodes.map((n) => ({ id: n.id, data: { [field]: v } })));
  };

  const removeAll = () => {
    if (!armDelete) {
      setArmDelete(true);
      window.setTimeout(() => setArmDelete(false), 4500);
      return;
    }
    onBulk([], { remove: ids });
    setArmDelete(false);
  };

  return (
    <aside className="inspector batch">
      <h3>已选 {nodes.length} 个节点</h3>
      <div className="sub">Alt + 拖动框选 · Esc 取消 · 这里的改动一次落盘</div>

      <div className="bg-list">
        {nodes.map((n) => (
          <button key={n.id} className="bg-row" onClick={() => onFocus(n.id)} title="点一下跳到它">
            <span className={`bg-dot t-${n.type}`} />
            <span className="bg-name">{n.data?.name || n.type}</span>
            <span className="bg-meta">
              {n.data?.locked ? '固定' : ''}
              {TYPE_LABEL[n.type] || n.type}
            </span>
          </button>
        ))}
      </div>

      <div className="field">
        <label>对齐</label>
        <div className="bg-grid">
          <button onClick={() => align('left')}>左对齐</button>
          <button onClick={() => align('cx')}>水平居中</button>
          <button onClick={() => align('right')}>右对齐</button>
          <button onClick={() => align('top')}>顶部对齐</button>
          <button onClick={() => align('cy')}>垂直居中</button>
          <button onClick={() => align('bottom')}>底部对齐</button>
          <button onClick={() => distribute('x')}>横向等距</button>
          <button onClick={() => distribute('y')}>纵向等距</button>
        </div>
      </div>

      <div className="field">
        <label>尺寸</label>
        <div className="bg-two">
          <input className="ins-input" placeholder="宽" value={w} onChange={(e) => setW(e.target.value)} />
          <button onClick={() => setAll('width', w)}>套用宽</button>
        </div>
        <div className="bg-two">
          <input className="ins-input" placeholder="高" value={h} onChange={(e) => setH(e.target.value)} />
          <button onClick={() => setAll('height', h)}>套用高</button>
        </div>
        <button className="bg-wide" onClick={matchFirst}>
          都变成第一个的大小（{dim(nodes[0]).w}×{dim(nodes[0]).h}）
        </button>
      </div>

      <div className="field">
        <label>统一配置</label>
        <div className="bg-two">
          <select className="ins-input" value={field} onChange={(e) => setField(e.target.value)}>
            <option value="timeout">超时（秒）</option>
            <option value="temperature">温度</option>
            <option value="model">模型名</option>
            <option value="baseUrl">baseUrl</option>
          </select>
          <button onClick={applyField}>套用</button>
        </div>
        <input
          className="ins-input"
          placeholder={field === 'model' ? '如 deepseek-chat' : field === 'baseUrl' ? 'http://127.0.0.1:8080/v1' : '数值'}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
        <div className="hint" style={{ marginTop: 5 }}>
          写进选中的每个节点；不接受这些字段的节点会带着但不读。
        </div>
      </div>

      <div className="field">
        <label>固定</label>
        <button className="bg-wide" onClick={() => onLock(nodes, !allLocked)}>
          {allLocked ? '全部解除固定' : '全部固定位置'}
        </button>
      </div>

      <div className="field">
        <button className="bg-wide" onClick={() => onCut(ids)}>
          断开这些节点的所有连线
        </button>
        <button className={`bg-wide${armDelete ? ' danger' : ''}`} onClick={removeAll}>
          {armDelete ? `再点一次确认删除 ${nodes.length} 个` : '删除选中的节点'}
        </button>
      </div>
    </aside>
  );
}
