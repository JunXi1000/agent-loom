import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ReactFlow,
  ReactFlowProvider,
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  MarkerType,
  Panel,
  applyNodeChanges,
  applyEdgeChanges,
  useReactFlow,
  useNodesInitialized
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { nodeTypes, NodeEdit } from './nodes/index.jsx';
import { BrowserNode, DbNode, ApiNode } from './nodes/env.jsx';
import { CliNode } from './nodes/cli.jsx';
import Inspector from './panels/Inspector.jsx';
import RunLog from './panels/RunLog.jsx';
import { PORTS, PORT_TYPES, checkConnection } from './lib/ports.js';

const ALL_NODE_TYPES = { ...nodeTypes, browser: BrowserNode, db: DbNode, api: ApiNode, cli: CliNode };

const EDGE_STYLE = {
  type: 'default',
  markerEnd: { type: MarkerType.ArrowClosed, width: 13, height: 13, color: 'rgba(255,255,255,0.3)' }
};

const MINIMAP_COLOR = {
  entry: '#e6b45c',
  spec: '#e6b45c',
  coordinator: '#6aa6ff',
  agent: '#4ed3c0',
  verify: '#a78bfa',
  browser: '#5d8f6a',
  db: '#c98b4b',
  api: '#8f9bd4',
  cli: '#d98c8c'
};

function cleanNode(n) {
  const { status, summary, verdict, isEntry, ...rest } = n.data || {};
  const out = { id: n.id, type: n.type, position: n.position, data: rest };
  if (n.width) out.width = Math.round(n.width);
  if (n.height) out.height = Math.round(n.height);
  if (n.style?.width) out.width = Math.round(n.style.width);
  if (n.style?.height) out.height = Math.round(n.style.height);
  return out;
}

function descendants(nodes, edges, id) {
  const out = new Set([id]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const e of edges) {
      if (out.has(e.source) && !out.has(e.target)) {
        out.add(e.target);
        changed = true;
      }
    }
  }
  return out;
}

function Flow() {
  const [nodes, setNodes] = useState([]);
  const [edges, setEdges] = useState([]);
  const [entryId, setEntryId] = useState(null);
  const [selectedId, setSelectedId] = useState(null);
  const [logs, setLogs] = useState([]);
  const [collapsed, setCollapsed] = useState(false);
  const [running, setRunning] = useState(false);
  const [lastRun, setLastRun] = useState(null);
  const [artifacts, setArtifacts] = useState({});
  const [steps, setSteps] = useState({});
  const [toast, setToast] = useState('');
  const [loaded, setLoaded] = useState(false);

  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);
  const timers = useRef({});
  const rf = useReactFlow();
  const initialized = useNodesInitialized();
  const flowRef = useRef(null);
  nodesRef.current = nodes;
  edgesRef.current = edges;

  const flash = useCallback((msg) => {
    setToast(msg);
    window.clearTimeout(flash.t);
    flash.t = window.setTimeout(() => setToast(''), 2600);
  }, []);

  useEffect(() => {
    (async () => {
      const data = await (await fetch('/api/graph')).json();
      const ns = data.graph.nodes.map((n) => ({
        id: n.id,
        type: n.type,
        position: n.position,
        ...(n.width ? { width: n.width, height: n.height } : {}),
        data: { ...n.data, status: 'idle' }
      }));
      const es = data.graph.edges.map((e) => ({ ...e, ...EDGE_STYLE }));
      setNodes(ns);
      setEdges(es);
      setEntryId(data.graph.entry);
      setLoaded(true);
    })();
  }, []);

  // 首屏只对准「设计流程」这一簇，环境窗口留在下方，滚轮下去看
  useEffect(() => {
    if (!loaded || !initialized || !entryId) return;
    const ids = descendants(nodesRef.current, edgesRef.current, entryId);
    const subset = nodesRef.current.filter((n) => ids.has(n.id));
    if (!subset.length || !flowRef.current) return;
    const minX = Math.min(...subset.map((n) => n.position.x));
    const minY = Math.min(...subset.map((n) => n.position.y));
    const maxX = Math.max(...subset.map((n) => n.position.x + (n.width || n.measured?.width || 250)));
    const maxY = Math.max(...subset.map((n) => n.position.y + (n.height || n.measured?.height || 140)));
    const vw = flowRef.current.clientWidth;
    const vh = flowRef.current.clientHeight;
    const pad = 42;
    const zoom = Math.max(0.42, Math.min(0.95, Math.min((vw - pad * 2) / (maxX - minX), (vh - pad * 2) / (maxY - minY))));
    rf.setViewport({
      x: (vw - (maxX - minX) * zoom) / 2 - minX * zoom,
      y: (vh - (maxY - minY) * zoom) / 2 - minY * zoom,
      zoom
    });
  }, [loaded, initialized, entryId, rf]);

  useEffect(() => {
    if (!loaded) return;
    setNodes((ns) => ns.map((n) => (n.data.isEntry === (n.id === entryId) ? n : { ...n, data: { ...n.data, isEntry: n.id === entryId } })));
  }, [entryId, loaded]);

  const pushLog = useCallback((kind, node, text, at) => {
    setLogs((l) => [...l, { kind, node, text, at: at || new Date().toLocaleTimeString('zh-CN', { hour12: false }) }]);
  }, []);

  const nameOf = useCallback((id) => nodesRef.current.find((n) => n.id === id)?.data?.name || id, []);

  const markNode = useCallback((id, patch) => {
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, ...patch } } : n)));
  }, []);

  useEffect(() => {
    // ?nosse=1 用于无头截图与自动化：SSE 长连接会让 headless 的 virtual-time 永远等不到空闲
    if (new URLSearchParams(window.location.search).has('nosse')) return undefined;
    const es = new EventSource('/api/events');
    es.onmessage = (e) => {
      let evt;
      try {
        evt = JSON.parse(e.data);
      } catch {
        return;
      }
      const name = evt.nodeId ? nameOf(evt.nodeId) : '';
      switch (evt.type) {
        case 'run-start':
          pushLog('run', '', `开始运行，从「${nameOf(evt.root)}」往下`, evt.at);
          break;
        case 'node-start':
          markNode(evt.nodeId, { status: 'running', summary: '执行中…' });
          pushLog('log', name, '开始执行', evt.at);
          break;
        case 'node-log':
          pushLog('log', name, evt.text, evt.at);
          break;
        case 'node-call':
          markNode(evt.nodeId, {
            status: 'running',
            summary: `被「${evt.fromName || nameOf(evt.from)}」叫走`,
            depth: evt.depth
          });
          pushLog('log', name, `← 被「${evt.fromName || nameOf(evt.from)}」派活（第 ${evt.depth} 层）`, evt.at);
          break;
        case 'node-call-done':
          markNode(evt.nodeId, {
            status: evt.ok ? 'ok' : 'fail',
            summary: evt.ok ? `替「${nameOf(evt.from)}」跑完` : `失败：${evt.reason}`
          });
          pushLog(evt.ok ? 'ok' : 'fail', name, evt.ok ? `回话给上游（${evt.ms}ms）` : evt.reason, evt.at);
          break;
        case 'node-done':
          markNode(evt.nodeId, {
            status: evt.pass === false ? 'fail' : 'ok',
            summary: evt.summary,
            ...(evt.pass === undefined ? {} : { verdict: evt.pass ? 'pass' : 'fail' })
          });
          if (evt.artifact) setArtifacts((a) => ({ ...a, [evt.nodeId]: evt.artifact }));
          setSteps((s) => ({ ...s, [evt.nodeId]: { status: evt.pass === false ? 'fail' : 'ok', summary: evt.summary, reasons: evt.reasons } }));
          pushLog(evt.pass === false ? 'fail' : 'ok', name, evt.summary, evt.at);
          (evt.reasons || []).forEach((r) => pushLog('fail', name, `↳ ${r}`, evt.at));
          break;
        case 'node-cached':
          markNode(evt.nodeId, { status: 'cached', summary: evt.summary || '缓存命中' });
          setSteps((s) => ({ ...s, [evt.nodeId]: { status: 'cached', summary: evt.summary } }));
          pushLog('cached', name, `缓存命中，跳过（${evt.summary || ''}）`, evt.at);
          break;
        case 'node-denied':
          markNode(evt.nodeId, { status: 'denied', summary: evt.reason });
          setSteps((s) => ({ ...s, [evt.nodeId]: { status: 'denied', summary: evt.reason } }));
          pushLog('denied', name, `策略拒绝${evt.tool ? ` · ${evt.tool}` : ''}：${evt.reason}`, evt.at);
          break;
        case 'node-fail':
          markNode(evt.nodeId, { status: 'fail', summary: evt.reason });
          setSteps((s) => ({ ...s, [evt.nodeId]: { status: 'fail', summary: evt.reason } }));
          pushLog('fail', name, evt.reason, evt.at);
          break;
        case 'node-blocked':
          markNode(evt.nodeId, { status: 'blocked', summary: evt.reason });
          pushLog('blocked', name, `跳过：${evt.reason}`, evt.at);
          break;
        case 'run-done':
          setRunning(false);
          setLastRun(evt);
          pushLog(
            evt.status === 'done' ? 'ok' : 'fail',
            '',
            `结束 · ${evt.total} 步，${evt.cached} 步走缓存，${evt.ms}ms${evt.verdict ? ` · 验收${evt.verdict === 'pass' ? '通过' : '不通过'}` : ''}`,
            evt.at
          );
          break;
        default:
          break;
      }
    };
    return () => es.close();
  }, [markNode, nameOf, pushLog]);

  const patch = useCallback(
    (id, data) => {
      setNodes((ns) =>
        ns.map((n) => {
          if (n.id === id) return { ...n, data: { ...n.data, ...data } };
          if (descendants(ns, edgesRef.current, id).has(n.id)) {
            return n.data.status === 'idle' ? n : { ...n, data: { ...n.data, status: 'idle', summary: '' } };
          }
          return n;
        })
      );
      window.clearTimeout(timers.current[id]);
      timers.current[id] = window.setTimeout(() => {
        fetch('/api/node', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id, data })
        });
      }, 380);
    },
    []
  );

  const persistLayout = useCallback((ns) => {
    fetch('/api/graph', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nodes: ns.map(cleanNode) })
    });
  }, []);

  const onConnect = useCallback(
    async (conn) => {
      const verdict = checkConnection(nodesRef.current, conn);
      if (!verdict.ok) {
        flash(verdict.message);
        return;
      }
      const res = await fetch('/api/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(conn)
      });
      const data = await res.json();
      if (!data.ok) {
        flash(data.message || '连不上');
        return;
      }
      setEdges((es) => {
        const filtered = es.filter((e) => !(e.target === conn.target && e.targetHandle === conn.targetHandle));
        return [...filtered, { ...data.edge, ...EDGE_STYLE }];
      });
    },
    [flash]
  );

  const isValidConnection = useCallback((conn) => checkConnection(nodesRef.current, conn).ok, []);

  const onEdgesDelete = useCallback((deleted) => {
    for (const e of deleted) fetch(`/api/edge?id=${e.id}`, { method: 'DELETE' });
  }, []);

  const run = useCallback(async () => {
    if (running) return;
    setRunning(true);
    setLogs([]);
    setArtifacts({});
    setSteps({});
    setLastRun(null);
    setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, status: 'idle', summary: '', verdict: undefined } })));
    const res = await fetch('/api/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: entryId })
    });
    const data = await res.json();
    if (!data.ok) {
      setRunning(false);
      flash(data.message || '启动失败');
    }
  }, [entryId, flash, running]);

  const setEntry = useCallback(async (id) => {
    setEntryId(id);
    await fetch('/api/entry', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id })
    });
    flash('已切换入口节点，下次运行从它开始');
  }, [flash]);

  const validate = useCallback(async () => {
    const data = await (await fetch('/api/validate')).json();
    if (data.ok) flash('图通过校验：没有缺失输入，也没有环');
    else flash(data.issues.map((i) => i.message).join('；'));
  }, [flash]);

  const clearCache = useCallback(async () => {
    await fetch('/api/cache', { method: 'DELETE' });
    flash('缓存已清空，下次全量重跑');
  }, [flash]);

  const addNode = useCallback(
    async (type, label) => {
      const p = rf.screenToFlowPosition({
        x: window.innerWidth * 0.45,
        y: window.innerHeight * 0.4
      });
      const r = await (
        await fetch('/api/add', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type, x: p.x, y: p.y })
        })
      ).json();
      if (!r.ok) {
        flash(r.message || '加不上去');
        return;
      }
      setNodes((ns) => [...ns, { ...r.node, data: { ...r.node.data, status: 'idle' } }]);
      flash(`已开一个${label}窗口`);
    },
    [flash, rf]
  );

  const selected = useMemo(() => nodes.find((n) => n.id === selectedId) || null, [nodes, selectedId]);

  const linkCount = edges.length;

  return (
    <NodeEdit.Provider value={patch}>
      <div className="app">
        <header className="topbar">
          <div className="brand">
            <span className="mark" />
            Loom 织机
            <span className="sub">节点式多智能体画布</span>
          </div>
          <button className="primary" onClick={run} disabled={running || !loaded}>
            {running ? '运行中…' : '从入口运行'}
          </button>
          <button onClick={validate}>校验图</button>
          <button onClick={clearCache}>清缓存</button>
          <div className="sep" />
          <span className="hint">开窗口</span>
          <button onClick={() => addNode('browser', '前端页面')}>＋ 页面</button>
          <button onClick={() => addNode('db', '数据库')}>＋ 数据库</button>
          <button onClick={() => addNode('api', '接口')}>＋ 接口</button>
          <button onClick={() => addNode('cli', '终端')}>＋ 终端</button>
          <button onClick={() => addNode('agent', 'Agent')}>＋ Agent</button>
          <div className="spacer" />
          <div className="kpi">
            <span className="pill">{nodes.length} 节点 · {linkCount} 连线</span>
            {lastRun && (
              <>
                <span className="pill">{lastRun.cached}/{lastRun.total} 步走缓存</span>
                <span className="pill">{lastRun.ms}ms</span>
                {lastRun.verdict && (
                  <span className={`pill ${lastRun.verdict}`}>{lastRun.verdict === 'pass' ? '验收通过' : '验收不通过'}</span>
                )}
              </>
            )}
          </div>
        </header>

        <div className="main">
          <div className="flow" ref={flowRef} data-running={running ? '1' : '0'}>
            <ReactFlow
              nodes={nodes}
              edges={edges}
              nodeTypes={ALL_NODE_TYPES}
              onNodesChange={(changes) => {
                setNodes((ns) => applyNodeChanges(changes, ns));
                const resized = changes.some((c) => c.type === 'dimensions' && c.resizing === false);
                if (resized) {
                  window.clearTimeout(timers.current.layout);
                  timers.current.layout = window.setTimeout(
                    () => persistLayout(nodesRef.current),
                    500
                  );
                }
                if (changes.some((c) => c.type === 'remove')) {
                  window.setTimeout(() => persistLayout(nodesRef.current), 120);
                }
              }}
              onNodeDragStop={(_, node) => {
                persistLayout(nodesRef.current.map((n) => (n.id === node.id ? { ...n, position: node.position } : n)));
              }}
              onEdgesChange={(changes) => {
                setEdges((es) => applyEdgeChanges(changes, es));
              }}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              onEdgesDelete={onEdgesDelete}
              onNodeClick={(_, n) => setSelectedId(n.id)}
              onPaneClick={() => setSelectedId(null)}
              fitView
              fitViewOptions={{ padding: 0.22 }}
              minZoom={0.25}
              maxZoom={1.8}
              deleteKeyCode={['Backspace', 'Delete']}
              proOptions={{ hideAttribution: false }}
            >
              <Background variant={BackgroundVariant.Dots} gap={22} size={1} color="rgba(255,255,255,0.09)" />
              <Controls showInteractive={false} position="bottom-left" />
              <MiniMap
                pannable
                zoomable
                position="bottom-right"
                maskColor="rgba(10,11,14,0.7)"
                nodeColor={(n) => MINIMAP_COLOR[n.type] || '#7c8492'}
                style={{ width: 150, height: 100 }}
              />
              <Panel position="top-right">
                <div className="legend">
                  <div className="lg-title">端口类型 · 同类型才能连</div>
                  <div className="lg-row">
                    {Object.entries(PORT_TYPES).map(([k, v]) => (
                      <span key={k} className={`lg-item t-${v.tone}`}>
                        <i className="sq" />
                        {v.label}
                      </span>
                    ))}
                  </div>
                </div>
              </Panel>
            </ReactFlow>
          </div>

          <Inspector
            node={selected}
            onPatch={patch}
            onSetEntry={setEntry}
            isEntry={selected?.id === entryId}
            artifact={selected ? artifacts[selected.id] : null}
            runStep={selected ? steps[selected.id] : null}
          />
        </div>

        <RunLog logs={logs} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
        {toast && <div className="toast">{toast}</div>}
      </div>
    </NodeEdit.Provider>
  );
}

export default function App() {
  return (
    <ReactFlowProvider>
      <Flow />
    </ReactFlowProvider>
  );
}
