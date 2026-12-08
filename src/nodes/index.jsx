import { useContext } from 'react';
import { Head, Foot, Port, Resizer, NodeEdit } from './parts.jsx';
import { TOOLS } from '../lib/ports.js';

export { NodeEdit };

export function EntryNode({ id, data, selected }) {
  const patch = useContext(NodeEdit);
  return (
    <div className={`nd nd-input${selected ? ' sel' : ''}`} data-status={data.status || 'idle'}>
      <Resizer selected={selected} locked={data.locked} minWidth={200} minHeight={118} />
      <Port dir="out" id="prompt" type="text" top={72} />
      <Head data={data} badge="输入" isEntry={data.isEntry} />
      <textarea
        className="nd-area"
        value={data.prompt || ''}
        rows={3}
        onChange={(e) => patch(id, { prompt: e.target.value })}
        onPointerDown={(e) => e.stopPropagation()}
      />
      <Foot data={data} />
    </div>
  );
}

export function SpecNode({ id, data, selected }) {
  const patch = useContext(NodeEdit);
  return (
    <div className={`nd nd-spec${selected ? ' sel' : ''}`} data-status={data.status || 'idle'}>
      <Resizer selected={selected} locked={data.locked} minWidth={200} minHeight={140} />
      <Port dir="out" id="spec" type="spec" top={72} />
      <Head data={data} badge="只读" isEntry={data.isEntry} />
      <textarea
        className="nd-area"
        value={data.text || ''}
        rows={5}
        onChange={(e) => patch(id, { text: e.target.value })}
        onPointerDown={(e) => e.stopPropagation()}
      />
      <Foot data={data} />
    </div>
  );
}

export function CoordinatorNode({ id, data, selected }) {
  return (
    <div className={`nd nd-orch${selected ? ' sel' : ''}`} data-status={data.status || 'idle'}>
      <Resizer selected={selected} locked={data.locked} minWidth={196} minHeight={112} />
      <Port dir="in" id="prompt" type="text" top={72} />
      <Port dir="out" id="task1" type="text" top={62} />
      <Port dir="out" id="task2" type="text" top={96} />
      <Head data={data} badge="总控" isEntry={data.isEntry} />
      <div className="nd-body">
        <div className="nd-line">
          <span className="k">子任务</span>
          <span className="v">固定两个出口，超出的会被截断</span>
        </div>
        <div className="nd-tools">
          {(data.tools || []).map((t) => (
            <span key={t} className="chip">
              {TOOLS[t] || t}
            </span>
          ))}
        </div>
      </div>
      <Foot data={data} />
    </div>
  );
}

export function AgentNode({ id, data, selected }) {
  return (
    <div className={`nd nd-agent${selected ? ' sel' : ''}`} data-status={data.status || 'idle'}>
      <Resizer selected={selected} locked={data.locked} minWidth={200} minHeight={112} />
      <Port dir="in" id="prompt" type="text" top={72} />
      <Port dir="in" id="spec" type="spec" top={102} />
      <Port dir="out" id="artifact" type="artifact" top={72} />
      <Head data={data} badge={data.adapter === 'acp' ? 'ACP' : 'API'} isEntry={data.isEntry} />
      <div className="nd-body">
        <div className="nd-tools">
          {(data.tools || []).map((t) => (
            <span key={t} className={`chip${t === 'write' || t === 'shell' ? ' hot' : ''}`}>
              {TOOLS[t] || t}
            </span>
          ))}
          {(data.tools || []).length === 0 && <span className="chip off">无工具</span>}
        </div>
        {data.strict && (
          <div className="nd-line">
            <span className="k">严格</span>
            <span className="v">按规范逐条自检</span>
          </div>
        )}
      </div>
      <Foot data={data} />
    </div>
  );
}

export function VerifyNode({ id, data, selected }) {
  return (
    <div className={`nd nd-verify${selected ? ' sel' : ''}`} data-status={data.status || 'idle'}>
      <Resizer selected={selected} locked={data.locked} minWidth={204} minHeight={120} />
      <Port dir="in" id="artifact" type="artifact" top={52} />
      <Port dir="in" id="artifact2" type="artifact" top={78} />
      <Port dir="in" id="artifact3" type="artifact" top={104} />
      <Port dir="in" id="spec" type="spec" top={130} />
      <Port dir="out" id="verdict" type="verdict" top={72} />
      <Head data={data} badge="判定" isEntry={data.isEntry} />
      <div className="nd-body">
        <div className="nd-line">
          <span className={`verdict ${data.verdict || 'none'}`}>
            {data.verdict === 'pass' ? '通过' : data.verdict === 'fail' ? '不通过' : '待跑'}
          </span>
        </div>
      </div>
      <Foot data={data} />
    </div>
  );
}

export const nodeTypes = {
  entry: EntryNode,
  spec: SpecNode,
  coordinator: CoordinatorNode,
  agent: AgentNode,
  verify: VerifyNode
};
