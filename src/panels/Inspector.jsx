import { useEffect, useState } from 'react';
import { TOOLS } from '../lib/ports.js';
import { loadResources } from '../lib/resources.js';

const TYPE_LABEL = {
  entry: '目标输入',
  spec: '规范常量',
  coordinator: '总控 Agent',
  agent: '执行 Agent',
  verify: '验收节点',
  browser: '页面预览窗口',
  db: '数据库窗口',
  api: '接口窗口',
  cli: 'CLI 终端窗口'
};

const ENV = ['browser', 'db', 'api'];

// 哪几类节点可以挂资源：由服务端 kinds 里的 nodeType 决定，这里只列节点侧
const RES_TYPES = ['db', 'api', 'cli'];

/**
 * 资源选择器。
 * 节点只存 resourceId —— 库里没有地址、没有密码。
 * 换环境时改资源一处，图不用动；把图发给别人也不会带走凭证。
 */
function ResourcePick({ node, onPatch }) {
  const [list, setList] = useState(null);
  const [kinds, setKinds] = useState({});

  useEffect(() => {
    let alive = true;
    loadResources()
      .then((d) => {
        if (!alive) return;
        setList(d.resources || []);
        setKinds(d.kinds || {});
      })
      .catch(() => alive && setList([]));
    return () => {
      alive = false;
    };
  }, []);

  const id = node.data?.resourceId || '';
  // 只列能被这个节点类型用的资源：数据库节点不该看到 Git 仓库
  const usable = (list || []).filter((r) => kinds[r.kind]?.nodeType === node.type);
  const picked = (list || []).find((r) => r.id === id);
  const absent = id && list && !picked;

  return (
    <div className="field res-pick">
      <label>引用的资源</label>
      <select
        value={id}
        disabled={list === null}
        onChange={(e) => {
          const r = (list || []).find((x) => x.id === e.target.value);
          onPatch(node.id, {
            resourceId: r ? r.id : '',
            resourceName: r ? r.name : '',
            resourceKind: r ? r.kind : ''
          });
        }}
      >
        <option value="">{list === null ? '读取中…' : '不用资源，用节点自己填的'}</option>
        {usable.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
            {r.hasSecret ? ' 🔒' : ''}
          </option>
        ))}
        {absent && <option value={id}>（资源已不存在：{node.data?.resourceName || id}）</option>}
      </select>
      {absent && <div className="res-pick-warn">这个资源被删掉了，去左侧资源栏补一个，或者在这里重选。</div>}
      {picked && (
        <div className="res-pick-hint">
          {picked.kind} ·{' '}
          {picked.health
            ? picked.health.pending
              ? picked.health.msg
              : picked.health.ok
                ? `上次探测正常（${picked.health.msg}）`
                : `上次探测不通：${picked.health.msg}`
            : '还没探测过'}
        </div>
      )}
    </div>
  );
}


export default function Inspector({ node, onPatch, onSetEntry, isEntry, artifact, runStep }) {
  if (!node) {
    return (
      <aside className="inspector">
        <div className="empty">
          点一个节点看它的配置。
          <br />
          <br />
          左侧是输入端口，右侧是输出端口，颜色代表类型：文本、规范、产物、判定。只有同类型才能连上。
          <br />
          <br />
          任意节点都能设为入口，从它开始跑；改一个节点只会重跑它和它的下游。
        </div>
      </aside>
    );
  }

  const d = node.data || {};
  const toggleTool = (t) => {
    const list = d.tools || [];
    const next = list.includes(t) ? list.filter((x) => x !== t) : [...list, t];
    onPatch(node.id, { tools: next });
  };

  return (
    <aside className="inspector">
      <h3>{d.name}</h3>
      <div className="sub">
        {TYPE_LABEL[node.type] || node.type} · {d.role || '未填职责'}
      </div>

      {RES_TYPES.includes(node.type) && <ResourcePick node={node} onPatch={onPatch} />}

      <div className="kv">
        <span>节点 id</span>
        <span>{node.id}</span>
      </div>
      <div className="kv">
        <span>状态</span>
        <span>{d.status || 'idle'}</span>
      </div>
      <div className="kv">
        <span>入口</span>
        <span>{isEntry ? '是' : '否'}</span>
      </div>

      {node.type === 'agent' && (
        <>
          <div className="kv">
            <span>执行方式</span>
            <span>{d.baseUrl ? '真调模型' : '模拟'}</span>
          </div>
          <div className="kv">
            <span>模型</span>
            <span>{d.baseUrl ? d.model || '未填' : '—'}</span>
          </div>
          {d.depth > 0 && (
            <div className="kv">
              <span>被调用深度</span>
              <span>第 {d.depth} 层</span>
            </div>
          )}
        </>
      )}

      <div className="field" style={{ marginTop: 10 }}>
        <label>名称与职责</label>
        <input className="ins-input" value={d.name || ''} onChange={(e) => onPatch(node.id, { name: e.target.value })} />
        <input
          className="ins-input"
          placeholder="岗位，一句话说清它管什么"
          value={d.role || ''}
          onChange={(e) => onPatch(node.id, { role: e.target.value })}
        />
        <div className="hint" style={{ marginTop: 5 }}>
          名字是别的 Agent 用 <code>ask_agent</code> 找它的依据，改完要一致。
        </div>
      </div>

      <div className="field" style={{ marginTop: 12 }}>
        <button className="primary" onClick={() => onSetEntry(node.id)} disabled={isEntry}>
          {isEntry ? '当前入口' : '设为入口'}
        </button>
      </div>

      {node.type === 'entry' && (
        <div className="field">
          <label>目标</label>
          <textarea rows={4} value={d.prompt || ''} onChange={(e) => onPatch(node.id, { prompt: e.target.value })} />
        </div>
      )}

      {node.type === 'spec' && (
        <div className="field">
          <label>规范条目（每次一条，以 - 开头）</label>
          <textarea rows={6} value={d.text || ''} onChange={(e) => onPatch(node.id, { text: e.target.value })} />
          <div className="hint" style={{ marginTop: 5 }}>
            验收节点会逐条比对，产物里没出现这条就会被判未落实。
          </div>
        </div>
      )}

      {ENV.includes(node.type) && (
        <div className="field">
          <label>窗口配置</label>
          {node.type === 'browser' && (
            <input className="ins-input" value={d.url || ''} onChange={(e) => onPatch(node.id, { url: e.target.value })} />
          )}
          {node.type === 'db' && (
            <>
              {d.resourceId ? (
                <div className="ins-bound">库文件由资源「{d.resourceName}」决定，不在节点里改</div>
              ) : (
                <input
                  className="ins-input"
                  value={d.dbPath || './dev.db'}
                  onChange={(e) => onPatch(node.id, { dbPath: e.target.value })}
                />
              )}
              <textarea rows={3} value={d.sql || ''} onChange={(e) => onPatch(node.id, { sql: e.target.value })} />
            </>
          )}
          {node.type === 'api' && (
            <>
              <input className="ins-input" value={d.method || 'GET'} onChange={(e) => onPatch(node.id, { method: e.target.value })} />
              <input className="ins-input" value={d.url || ''} onChange={(e) => onPatch(node.id, { url: e.target.value })} />
            </>
          )}
          <div className="hint" style={{ marginTop: 6 }}>
            窗口里做的操作会写回图里；跑图时它会把采集结果当成产物交给下游。
          </div>
        </div>
      )}

      {node.type !== 'entry' && node.type !== 'spec' && !ENV.includes(node.type) && (
        <>
          <div className="field">
            <label>工具白名单 · 服务端强制校验</label>
            <div className="tool-grid">
              {Object.entries(TOOLS).map(([key, label]) => {
                const on = (d.tools || []).includes(key);
                return (
                  <button
                    key={key}
                    className="tool-toggle"
                    data-on={on ? '1' : '0'}
                    data-hot={key === 'write' || key === 'shell' ? '1' : '0'}
                    onClick={() => toggleTool(key)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="hint" style={{ marginTop: 6 }}>
              去掉「写文件」，这个节点就产不出交付物；去掉「验收」，它就判不了。不是提示词约束，是执行时直接拒绝。
            </div>
          </div>

          {node.type === 'agent' && (
            <div className="field">
              <label>模型端点 · OpenAI 兼容协议</label>
              <input
                className="ins-input"
                placeholder="http://127.0.0.1:11434/v1"
                value={d.baseUrl || ''}
                onChange={(e) => onPatch(node.id, { baseUrl: e.target.value })}
              />
              <input
                className="ins-input"
                placeholder="model，如 deepseek-chat / glm-5 / qwen3"
                value={d.model || ''}
                onChange={(e) => onPatch(node.id, { model: e.target.value })}
              />
              <input
                className="ins-input"
                placeholder="apiKey，可写 ${DEEPSEEK_API_KEY}"
                value={d.apiKey || ''}
                onChange={(e) => onPatch(node.id, { apiKey: e.target.value })}
              />
              <textarea
                rows={3}
                placeholder="额外 system 指令（可选）"
                value={d.system || ''}
                onChange={(e) => onPatch(node.id, { system: e.target.value })}
              />
              <div className="hint" style={{ marginTop: 6 }}>
                填了 baseUrl 就真调模型，留空走模拟。密钥支持 <code>{'${ENV_NAME}'}</code> 引用，不会写进 graph.json。
                想让它可以「叫别的 Agent 干活」，必须勾上「派发」——没有这个工具，它想派也派不了。
              </div>
            </div>
          )}

          {node.type === 'cli' && (
            <div className="field">
              <label>命令 · 在服务端 spawn</label>
              <input
                className="ins-input mono"
                placeholder="claude -p"
                value={d.command || ''}
                onChange={(e) => onPatch(node.id, { command: e.target.value })}
              />
              {d.resourceKind === 'repo' ? (
                <div className="ins-bound">工作目录由仓库资源「{d.resourceName}」决定，不在节点里改</div>
              ) : (
                <input
                  className="ins-input"
                  placeholder="工作目录，相对 agent-graph 目录"
                  value={d.cwd || '.'}
                  onChange={(e) => onPatch(node.id, { cwd: e.target.value })}
                />
              )}
              <input
                className="ins-input"
                placeholder="超时秒数，默认 180（上限 600）"
                value={d.timeout ?? 180}
                onChange={(e) => onPatch(node.id, { timeout: Number(e.target.value) || 180 })}
              />
              <textarea
                rows={2}
                placeholder="固定提示词（可选）；有上游 prompt 端口时会覆盖它"
                value={d.prompt || ''}
                onChange={(e) => onPatch(node.id, { prompt: e.target.value })}
              />
              <div className="hint" style={{ marginTop: 6 }}>
                <b>没有 PTY</b>：交互式 REPL 起不来，能吃的是 <code>claude -p</code>、<code>codex exec</code> 这类一次性命令。
                命令里写 <code>{'{{prompt}}'}</code> 就把上游文本拼进去，不写就喂 stdin（少一层引号转义）。
                跑图时输出会整理成产物交给下游，非零退出码记进「违规」。
              </div>
            </div>
          )}

          {node.type === 'agent' && (
            <div className="field">
              <label>自检模式</label>
              <button
                className="tool-toggle"
                data-on={d.strict ? '1' : '0'}
                onClick={() => onPatch(node.id, { strict: !d.strict })}
              >
                {d.strict ? '严格（按规范逐条自检）' : '宽松（会留违规）'}
              </button>
              <div className="hint" style={{ marginTop: 6 }}>
                切到严格再跑一次，只有这个节点和它的下游会重算，其它走缓存。
              </div>
            </div>
          )}
        </>
      )}

      {runStep && (
        <div className="field">
          <label>上次执行</label>
          <div className="kv">
            <span>结果</span>
            <span>{runStep.status}</span>
          </div>
          {runStep.summary && (
            <div className="kv">
              <span>摘要</span>
              <span>{runStep.summary}</span>
            </div>
          )}
          {runStep.reasons?.map((r, i) => (
            <div key={i} className="kv">
              <span>未通过</span>
              <span>{r}</span>
            </div>
          ))}
        </div>
      )}

      {artifact && (
        <div className="field">
          <label>交付物</label>
          <div className="artifact">{artifact}</div>
        </div>
      )}
    </aside>
  );
}
