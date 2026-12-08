import { createContext, useContext } from 'react';
import { Handle, Position } from '@xyflow/react';
import { PORT_TYPES } from '../lib/ports.js';

export const NodeEdit = createContext(() => {});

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
        <i>{data.role}</i>
      </div>
      {isEntry && <span className="nd-entry">入口</span>}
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
