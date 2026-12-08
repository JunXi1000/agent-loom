import { createContext, useContext } from 'react';
import { Handle, NodeResizer, Position } from '@xyflow/react';
import { PORT_TYPES } from '../lib/ports.js';

export const NodeEdit = createContext(() => {});

/* 拖角改大小。锁定的节点不给改，尺寸也归固定的一部分。 */
export function Resizer({ selected, locked, minWidth = 180, minHeight = 100 }) {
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

export const STATUS = {
  idle: '就绪',
  running: '执行中',
  ok: '已完成',
  cached: '缓存命中',
  fail: '失败',
  denied: '被策略拒绝',
  blocked: '被上游阻塞'
};

export function Port({ dir, id, type, top }) {
  const isIn = dir === 'in';
  return (
    <>
      <Handle
        type={isIn ? 'target' : 'source'}
        position={isIn ? Position.Left : Position.Right}
        id={id}
        className={`ph t-${type}`}
        style={{ top }}
        title={`${id} · ${PORT_TYPES[type].label}`}
      />
      <span className={`pl ${isIn ? 'pl-in' : 'pl-out'} t-${type}`} style={{ top }}>
        {PORT_TYPES[type].label}
      </span>
    </>
  );
}

export function Head({ data, badge, isEntry }) {
  return (
    <div className="nd-head">
      <span className="nd-dot" />
      <div className="nd-tt">
        <b>{data.name}</b>
        <i title={data.resourceName ? `引用资源：${data.resourceName}` : undefined}>
          {data.role}
          {data.resourceName ? <span className="nd-res">· {data.resourceName}</span> : null}
        </i>
      </div>
      {isEntry && <span className="nd-entry">入口</span>}
      {data.locked && (
        <span className="nd-lock" title="位置与尺寸已固定">
          固定
        </span>
      )}
      {badge && <span className="nd-badge">{badge}</span>}
    </div>
  );
}

export function Foot({ data }) {
  const st = data.status || 'idle';
  const text = data.summary || STATUS[st] || '';
  return (
    <div className="nd-foot" data-st={st}>
      <span className="st" />
      <span className="ft">{text}</span>
    </div>
  );
}
