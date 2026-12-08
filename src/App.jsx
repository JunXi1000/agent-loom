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
import Menu from './panels/Menu.jsx';
import NodeSearch from './panels/NodeSearch.jsx';
import Batch from './panels/Batch.jsx';
import Resources, { DND_KEY } from './panels/Resources.jsx';
import { PORTS, PORT_TYPES, checkConnection, portType } from './lib/ports.js';
import { pairsBetween, bestPair, inPorts, outPorts } from './lib/link.js';

const ALL_NODE_TYPES = { ...nodeTypes, browser: BrowserNode, db: DbNode, api: ApiNode, cli: CliNode };

// 可新建的节点类型：右键菜单、搜索面板共用这一份，改名只改这里
const NEW_NODES = [
  { type: 'entry', label: '入口', role: '任务起点' },
  { type: 'spec', label: '规范', role: '只读常量' },
  { type: 'coordinator', label: '总控', role: '拆解 · 派发' },
  { type: 'agent', label: 'Agent', role: '独立执行体' },
  { type: 'verify', label: '验收', role: '机器判定' },
  { type: 'browser', label: '页面', role: '真渲染预览' },
  { type: 'db', label: '数据库', role: '只读 SQL' },
  { type: 'api', label: '接口', role: '请求 · 响应' },
  { type: 'cli', label: '终端', role: '本地命令行' }
];

// 连线配色跟端口类型走：颜色就是数据类型，跟 ComfyUI 一个道理。
// 这里的色值要和 theme.css 里的 --blue/--amber/--purple/--teal 保持一致。
const TONE_HEX = {
  text: '#6aa6ff',
  spec: '#e6b45c',
  artifact: '#a78bfa',
  verdict: '#4ed3c0'
};

const edgeStyle = (type) => {
  const c = TONE_HEX[type] || '#7c8492';
  return {
    type: 'default',
    className: `eg t-${type || 'none'}`,
    markerEnd: { type: MarkerType.ArrowClosed, width: 13, height: 13, color: `${c}cc` }
  };
};

// 与 server.mjs 的 DEFAULT_SIZE 一致：新节点没给尺寸时前端也用它兜底，
// 保证每个节点都带 width/height——拖角改大小靠的就是这两个数
const DEFAULT_DIM = {
  entry: [244, 134],
  spec: [252, 172],
  coordinator: [232, 128],
  agent: [252, 128],
  verify: [254, 138],
  browser: [460, 320],
  db: [500, 360],
  api: [440, 320],
  cli: [560, 360]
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

// 在输入框里点右键，要留给系统菜单（粘贴/复制），别抢
const isEditable = (el) => !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable);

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
  const [menu, setMenu] = useState(null);
  const [linking, setLinking] = useState(null); // 正在拖线：{ nodeId, id, type }
  const [search, setSearch] = useState(null); // 就地搜索：{ x, y, from }
  const [selection, setSelection] = useState([]); // 多选（Alt 框选）的节点 id
  const [resCollapsed, setResCollapsed] = useState(false); // 左侧资源栏收起
  const [dropReady, setDropReady] = useState(false); // 资源正被拖到画布上方
  const hoverRef = useRef(null);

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
      const ns = data.graph.nodes.map((n) => {
        const [w, h] = DEFAULT_DIM[n.type] || [240, 140];
        return {
          id: n.id,
          type: n.type,
          position: n.position,
          width: Math.round(n.width || w),
          height: Math.round(n.height || h),
          data: { ...n.data, status: 'idle' }
        };
      });
      const es = data.graph.edges.map((e) => ({ ...e }));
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

  const connect = useCallback(
    async (conn, opts = {}) => {
      const verdict = opts.skipCheck ? { ok: true } : checkConnection(nodesRef.current, conn);
      if (!verdict.ok) {
        flash(verdict.message);
        return false;
      }
      const res = await fetch('/api/connect', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // 只发连线本身需要的四个字段，配对算法带来的附加信息别外泄
        body: JSON.stringify({
          source: conn.source,
          sourceHandle: conn.sourceHandle,
          target: conn.target,
          targetHandle: conn.targetHandle
        })
      });
      const data = await res.json();
      if (!data.ok) {
        flash(data.message || '连不上');
        return false;
      }
      setEdges((es) => {
        const filtered = es.filter((e) => !(e.target === conn.target && e.targetHandle === conn.targetHandle));
        return [...filtered, data.edge];
      });
      if (opts.announce) {
        const s = nodesRef.current.find((n) => n.id === conn.source);
        const t = nodesRef.current.find((n) => n.id === conn.target);
        flash(`已连：${s?.data?.name || conn.source}.${conn.sourceHandle} → ${t?.data?.name || conn.target}.${conn.targetHandle}`);
      }
      return true;
    },
    [flash]
  );

  const onConnect = useCallback((conn) => connect(conn, { announce: true }), [connect]);

  const isValidConnection = useCallback((conn) => checkConnection(nodesRef.current, conn).ok, []);

  const onEdgesDelete = useCallback((deleted) => {
    for (const e of deleted) fetch(`/api/edge?id=${e.id}`, { method: 'DELETE' });
  }, []);

  /* ------------------------------------------------------- 连线：落到哪就接哪 */

  const nodeAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return el?.closest?.('.react-flow__node')?.getAttribute('data-id') || null;
  };
  const onHandleAt = (x, y) => {
    const el = document.elementFromPoint(x, y);
    return !!el?.closest?.('.react-flow__handle');
  };

  // 拖线时把「能接的节点」点亮、「接不了的」压暗：连不上是因为类型，不是手抖
  useEffect(() => {
    const paint = () => {
      const from = linking && nodesRef.current.find((n) => n.id === linking.nodeId);
      for (const el of document.querySelectorAll('.react-flow__node')) {
        const id = el.getAttribute('data-id');
        el.classList.remove('lk-ok', 'lk-no', 'lk-hit', 'lk-self');
        el.querySelectorAll('.ph.ph-live').forEach((h) => h.classList.remove('ph-live'));
        if (!from) continue;
        if (id === from.id) {
          el.classList.add('lk-self');
          continue;
        }
        const target = nodesRef.current.find((n) => n.id === id);
        const mine = pairsBetween(from, linking, target, edgesRef.current).filter(
          (p) => p.fromHandle === linking.id
        );
        if (!mine.length) {
          el.classList.add('lk-no');
          continue;
        }
        el.classList.add(hoverRef.current === id ? 'lk-hit' : 'lk-ok');
        // 把「具体哪个端口能接」标出来，不只是整块节点亮
        const key = linking.type === 'source' ? 'targetHandle' : 'sourceHandle';
        for (const p of mine) {
          const h = el.querySelector(`.ph[data-handleid="${p[key]}"]`);
          if (h) h.classList.add('ph-live');
        }
      }
    };
    paint();
    if (!linking) return;
    let last = 0;
    const move = (e) => {
      const now = performance.now();
      if (now - last < 60) return;
      last = now;
      const id = nodeAt(e.clientX, e.clientY);
      if (id === hoverRef.current) return;
      hoverRef.current = id;
      paint();
    };
    window.addEventListener('pointermove', move, true);
    return () => {
      window.removeEventListener('pointermove', move, true);
      hoverRef.current = null;
      paint();
    };
  }, [linking]);

  const dropEdge = useCallback(
    async (edge, msg) => {
      await fetch(`/api/edge?id=${edge.id}`, { method: 'DELETE' });
      setEdges((es) => es.filter((e) => e.id !== edge.id));
      if (msg) flash(msg);
    },
    [flash]
  );

  const openSearch = useCallback((x, y, from) => {
    setMenu(null);
    setSearch({ x, y, from: from || null });
  }, []);

  // 面板里列什么：手上没线就是全部类型；有线就按这条线的类型筛
  const searchData = useMemo(() => {
    if (!search) return { catalog: [], targets: [] };
    const from = search.from;
    if (!from) return { catalog: NEW_NODES, targets: [] };
    const fromNode = nodesRef.current.find((n) => n.id === from.nodeId);
    if (!fromNode) return { catalog: NEW_NODES, targets: [] };
    const probe = (type) => ({ id: '__probe', type, position: { x: 0, y: 0 }, data: {} });
    const catalog = NEW_NODES.filter((c) =>
      pairsBetween(fromNode, from, probe(c.type), []).some((p) => p.fromHandle === from.id)
    );
    const dist = (n) =>
      Math.abs(n.position.x - fromNode.position.x) + Math.abs(n.position.y - fromNode.position.y);
    const targets = nodesRef.current
      .filter((n) => n.id !== fromNode.id)
      .map((n) => ({
        node: n,
        pair: pairsBetween(fromNode, from, n, edgesRef.current).find((p) => p.fromHandle === from.id)
      }))
      .filter((t) => t.pair)
      .sort((a, b) => dist(a.node) - dist(b.node));
    return { catalog, targets };
  }, [search]);

  const openLinkPicker = useCallback(
    (fromNode, fromHandle, x, y, showAll = false) => {
      const mine = fromHandle.type === 'source' ? outPorts(fromNode) : inPorts(fromNode);
      const dist = (n) =>
        Math.abs(n.position.x - fromNode.position.x) + Math.abs(n.position.y - fromNode.position.y);
      const rows = nodesRef.current
        .filter((n) => n.id !== fromNode.id)
        .map((n) => ({
          node: n,
          pair: pairsBetween(fromNode, fromHandle, n, edgesRef.current).find(
            (p) => p.fromHandle === fromHandle.id
          )
        }))
        .sort((p, q) => dist(p.node) - dist(q.node));

      const ok = rows.filter((r) => r.pair);
      const no = rows.filter((r) => !r.pair);

      const items = [];
      if (mine.length > 1) {
        items.push({
          title: '换个起点端口',
          chips: mine.map((p) => ({
            label: `${p.id} · ${PORT_TYPES[p.type]?.label || p.type}`,
            keep: true,
            active: p.id === fromHandle.id,
            onClick: () => openLinkPicker(fromNode, { ...fromHandle, id: p.id, type: p.type }, x, y, showAll)
          }))
        });
        items.push('-');
      }
      if (ok.length) {
        items.push(
          ...ok.map((r) => ({
            label: `→ ${r.node.data?.name || r.node.type}`,
            hint:
              `${r.pair.sourceHandle} → ${r.pair.targetHandle}` +
              (r.pair.replaced ? ' · 替换' : ''),
            onClick: () => connect(r.pair, { announce: true })
          }))
        );
      } else {
        items.push({ label: '没有能接的节点', disabled: true });
      }

      // 类型对不上的默认收起来，面板才不至于被一堆灰条撑满
      if (no.length) {
        items.push('-');
        if (showAll) {
          items.push(
            ...no.map((r) => ({
              label: `· ${r.node.data?.name || r.node.type}`,
              hint: '类型对不上',
              disabled: true
            })),
            {
              label: '收起这些',
              hint: `${no.length} 个`,
              onClick: () => openLinkPicker(fromNode, fromHandle, x, y, false)
            }
          );
        } else {
          items.push({
            label: `另有 ${no.length} 个类型对不上`,
            hint: '展开',
            onClick: () => openLinkPicker(fromNode, fromHandle, x, y, true)
          });
        }
      }

      setMenu({
        x,
        y,
        title: `从「${fromNode.data?.name || fromNode.type} · ${fromHandle.id}」连到…`,
        items
      });
    },
    [connect]
  );

  const onConnectStart = useCallback((_, p) => {
    hoverRef.current = null;
    setLinking({ nodeId: p.nodeId, id: p.handleId, type: p.handleType });
  }, []);

  const onConnectEnd = useCallback(
    (evt, state) => {
      const from = state?.fromHandle;
      setLinking(null);
      if (!from) return;
      const fromId = from.nodeId || state?.fromNode?.id;
      const fromNode = nodesRef.current.find((n) => n.id === fromId);
      if (!fromNode) return;

      // 正落在合法端口上，onConnect 已经把它连好了
      if (state?.isValid && state?.toHandle) return;

      const fromHandle = { id: from.id, type: from.type || 'source' };
      const x = evt?.clientX || 0;
      const y = evt?.clientY || 0;
      const hitId = nodeAt(x, y) || hoverRef.current;
      const toNode = hitId ? nodesRef.current.find((n) => n.id === hitId) : null;

      // 精确落在某个对不上的端口上：如实说，不擅自改连别的口
      if (toNode && onHandleAt(x, y)) {
        const forward = fromHandle.type === 'source';
        const verdict = checkConnection(nodesRef.current, {
          source: forward ? fromNode.id : toNode.id,
          sourceHandle: forward ? fromHandle.id : state?.toHandle?.id,
          target: forward ? toNode.id : fromNode.id,
          targetHandle: forward ? state?.toHandle?.id : fromHandle.id
        });
        flash(verdict.ok ? '这个端口接不上' : verdict.message);
        return;
      }

      // 落在空白处：从输入口拖出来 = 断开这条线；从输出口拖出来 = 就地搜节点
      if (!toNode || toNode.id === fromNode.id) {
        if (fromHandle.type === 'target') {
          const dead = edgesRef.current.find(
            (e) => e.target === fromNode.id && e.targetHandle === fromHandle.id
          );
          if (dead) {
            dropEdge(dead, `已断开 ${fromNode.data?.name || fromNode.type}.${fromHandle.id}`);
            return;
          }
        }
        openSearch(x, y, {
          nodeId: fromNode.id,
          id: fromHandle.id,
          type: fromHandle.type,
          tone: portType(fromNode.type, fromHandle.id, fromHandle.type === 'source' ? 'out' : 'in')
        });
        return;
      }

      // 落在目标节点身上（不是端口）：替你挑一对最合适的端口
      const pair = bestPair(fromNode, fromHandle, toNode, edgesRef.current);
      if (!pair) {
        flash(`「${fromNode.data?.name}」和「${toNode.data?.name}」之间没有类型对得上的端口`);
        return;
      }
      connect(pair, { announce: true });
    },
    [connect, dropEdge, flash, openSearch]
  );

  const run = useCallback(async (from = entryId) => {
    if (running || !from) return;
    setRunning(true);
    setLogs([]);
    setArtifacts({});
    setSteps({});
    setLastRun(null);
    setNodes((ns) => ns.map((n) => ({ ...n, data: { ...n.data, status: 'idle', summary: '', verdict: undefined } })));
    const res = await fetch('/api/run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from })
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
    async (type, label, at, data) => {
      const p = at || rf.screenToFlowPosition({
        x: window.innerWidth * 0.45,
        y: window.innerHeight * 0.4
      });
      const r = await (
        await fetch('/api/add', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ type, x: p.x, y: p.y, ...(data ? { data } : {}) })
        })
      ).json();
      if (!r.ok) {
        flash(r.message || '加不上去');
        return null;
      }
      setNodes((ns) => [...ns, { ...r.node, data: { ...r.node.data, status: 'idle' } }]);
      flash(`已加「${label}」`);
      return r.node;
    },
    [flash, rf]
  );

  // 把资源从左侧栏拖进画布：建一个对应类型的节点，顺手把 resourceId 绑上。
  // 这才是「资源层」和「画布层」真正的接线口——节点不存连接串，只存引用。
  const dropResource = useCallback(
    async (e) => {
      setDropReady(false);
      const raw = e.dataTransfer.getData(DND_KEY);
      if (!raw) return;
      e.preventDefault();
      let res;
      try {
        res = JSON.parse(raw);
      } catch {
        return;
      }
      if (!res?.id || !res?.nodeType) return;
      const p = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY });
      const node = await addNode(res.nodeType, res.name, p, {
        name: res.name,
        resourceId: res.id,
        resourceName: res.name,
        resourceKind: res.kind
      });
      if (node) flash(`已建「${res.name}」，绑上了这个资源`);
    },
    [addNode, flash, rf]
  );

  // 搜索面板里选「新建」：建在该处，顺手接上刚才那条线
  const createAt = useCallback(
    async (item, from, at) => {
      const p = rf.screenToFlowPosition(at);
      const node = await addNode(item.type, item.label, p);
      if (!node || !from) return;
      const fromNode = nodesRef.current.find((n) => n.id === from.nodeId);
      if (!fromNode) return;
      const fresh = { id: node.id, type: node.type, position: node.position, data: node.data };
      const pair = bestPair(fromNode, from, fresh, edgesRef.current);
      if (!pair) {
        flash(`「${item.label}」建好了，但这条线接不上：类型对不上`);
        return;
      }
      connect(pair, { announce: true, skipCheck: true });
    },
    [addNode, connect, flash, rf]
  );

  /* ------------------------------------------------------------ 右键菜单 */

  const closeMenu = useCallback(() => setMenu(null), []);

  const refreshEntry = useCallback(async () => {
    const g = await (await fetch('/api/graph')).json();
    setEntryId(g.graph.entry);
  }, []);

  const removeNode = useCallback(
    async (id) => {
      const name = nameOf(id);
      await fetch(`/api/node?id=${id}`, { method: 'DELETE' });
      setNodes((ns) => ns.filter((n) => n.id !== id));
      setEdges((es) => es.filter((e) => e.source !== id && e.target !== id));
      setSelectedId(null);
      await refreshEntry();
      flash(`已删除「${name}」，连线一起带走`);
    },
    [flash, nameOf, refreshEntry]
  );

  const duplicateNode = useCallback(
    async (node) => {
      const r = await (
        await fetch('/api/add', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            type: node.type,
            x: node.position.x + 48,
            y: node.position.y + 48,
            width: node.width,
            height: node.height,
            data: { ...(node.data || {}), name: `${node.data?.name || node.type} 副本` }
          })
        })
      ).json();
      if (!r.ok) {
        flash(r.message || '复制失败');
        return;
      }
      setNodes((ns) => [...ns, { ...r.node, data: { ...r.node.data, status: 'idle' } }]);
      setSelectedId(r.node.id);
      flash(`已复制「${node.data?.name || node.type}」，配置原样带过来`);
    },
    [flash]
  );

  // 批量改动（对齐、统一尺寸、批量锁、批量配置）一次提交，只落一次盘
  const bulk = useCallback(
    async (updates, opts = {}) => {
      const remove = opts.remove || [];
      if (!updates.length && !remove.length) return false;
      const res = await fetch('/api/bulk', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ nodes: updates, remove })
      });
      const data = await res.json();
      if (!data.ok) {
        flash(data.message || '批量修改没成功');
        return false;
      }
      const byId = new Map(updates.map((u) => [u.id, u]));
      setNodes((ns) =>
        ns
          .filter((n) => !remove.includes(n.id))
          .map((n) => {
            const u = byId.get(n.id);
            if (!u) return n;
            return {
              ...n,
              ...(u.position ? { position: u.position } : {}),
              ...(Number.isFinite(u.width) ? { width: u.width } : {}),
              ...(Number.isFinite(u.height) ? { height: u.height } : {}),
              ...(u.data ? { data: { ...n.data, ...u.data } } : {})
            };
          })
      );
      if (remove.length) {
        setEdges((es) => es.filter((e) => !remove.includes(e.source) && !remove.includes(e.target)));
        setSelectedId(null);
        setSelection([]);
        await refreshEntry();
      }
      return true;
    },
    [flash, refreshEntry]
  );

  // 固定 = 钉住位置和尺寸。锁住之后拖不动、也拉不动角。
  const toggleLock = useCallback(
    (targets, locked) => {
      const list = (Array.isArray(targets) ? targets : [targets]).filter(Boolean);
      if (!list.length) return;
      bulk(list.map((n) => ({ id: n.id, data: { locked } })));
      flash(locked ? `已固定 ${list.length} 个节点，拖不动了` : `已解除固定（${list.length} 个）`);
    },
    [bulk, flash]
  );

  const cutEdgesOf = useCallback(
    async (ids) => {
      const list = Array.isArray(ids) ? ids : [ids];
      const gone = edgesRef.current.filter((e) => list.includes(e.source) || list.includes(e.target));
      if (!gone.length) {
        flash(list.length > 1 ? '这些节点没有连线' : '这个节点没有连线');
        return;
      }
      await Promise.all(gone.map((e) => fetch(`/api/edge?id=${e.id}`, { method: 'DELETE' })));
      setEdges((es) => es.filter((e) => !list.includes(e.source) && !list.includes(e.target)));
      flash(`断开 ${gone.length} 条连线`);
    },
    [flash]
  );

  const disconnectAll = useCallback((id) => cutEdgesOf([id]), [cutEdgesOf]);

  // 点批量面板里的节点名，把视野挪过去
  const focusNode = useCallback(
    (id) => {
      const n = nodesRef.current.find((x) => x.id === id);
      if (!n) return;
      const [dw, dh] = DEFAULT_DIM[n.type] || [240, 140];
      rf.setCenter(n.position.x + (n.width || dw) / 2, n.position.y + (n.height || dh) / 2, {
        zoom: 0.9,
        duration: 320
      });
    },
    [rf]
  );

  const renameNode = useCallback(
    (id, name) => {
      patch(id, { name });
      flash(`改名：${name}`);
    },
    [flash, patch]
  );

  const buildNodeMenu = useCallback(
    (node, x, y) => ({
      x,
      y,
      title: `${node.data?.name || node.type} · ${node.type}`,
      name: node.data?.name,
      onRename: (v) => renameNode(node.id, v),
      items: [
        { label: '从这里运行', hint: '含下游', onClick: () => run(node.id) },
        {
          label: node.id === entryId ? '当前入口' : '设为入口',
          disabled: node.id === entryId,
          onClick: () => setEntry(node.id)
        },
        '-',
        { label: '重命名', rename: true, hint: 'Enter' },
        { label: '复制节点', hint: '带配置', onClick: () => duplicateNode(node) },
        {
          label: node.data?.locked ? '解除固定' : '固定位置与尺寸',
          hint: node.data?.locked ? '可再拖' : '拖不动',
          onClick: () => toggleLock(node, !node.data?.locked)
        },
        {
          label: '连接到…',
          hint: outPorts(node).length ? '选目标' : '没有出口',
          disabled: !outPorts(node).length,
          onClick: () =>
            openLinkPicker(node, { id: outPorts(node)[0].id, type: 'source' }, x, y)
        },
        { label: '断开所有连线', onClick: () => disconnectAll(node.id) },
        '-',
        { label: '删除节点', danger: true, hint: 'Delete', onClick: () => removeNode(node.id) }
      ]
    }),
    [disconnectAll, duplicateNode, entryId, openLinkPicker, removeNode, renameNode, run, setEntry, toggleLock]
  );

  // 已经框选了多个，又右键其中一个：给的是「对这一批」的动作，而不是单个节点
  const buildBatchMenu = useCallback(
    (x, y) => {
      const picked = nodesRef.current.filter((n) => selection.includes(n.id));
      const allLocked = picked.length > 0 && picked.every((n) => n.data?.locked);
      return {
        x,
        y,
        title: `已选 ${picked.length} 个节点`,
        items: [
          { label: '批量面板里对齐 / 统一尺寸', hint: '右侧', onClick: () => setMenu(null) },
          '-',
          {
            label: allLocked ? '全部解除固定' : '全部固定位置',
            onClick: () => toggleLock(picked, !allLocked)
          },
          { label: '断开这些节点的所有连线', onClick: () => cutEdgesOf(selection) },
          '-',
          {
            label: `删除这 ${picked.length} 个节点`,
            danger: true,
            hint: '含连线',
            onClick: () => bulk([], { remove: selection })
          }
        ]
      };
    },
    [bulk, cutEdgesOf, selection, toggleLock]
  );

  const nodeMenu = useCallback(
    (evt, node) => {
      if (isEditable(evt.target)) return;
      evt.preventDefault();
      setSelectedId(node.id);
      const multi = selection.length > 1 && selection.includes(node.id);
      setMenu(multi ? buildBatchMenu(evt.clientX, evt.clientY) : buildNodeMenu(node, evt.clientX, evt.clientY));
    },
    [buildBatchMenu, buildNodeMenu, selection]
  );

  const buildPaneMenu = useCallback(
    (x, y, at) => ({
      x,
      y,
      title: '画布',
      items: [
        {
          title: '在这里新建',
          chips: NEW_NODES.map((n) => ({
            label: n.label,
            onClick: () => addNode(n.type, n.label, at)
          }))
        },
        '-',
        { label: '校验图', onClick: validate },
        { label: '清空缓存', onClick: clearCache }
      ]
    }),
    [addNode, clearCache, validate]
  );

  const paneMenu = useCallback(
    (evt) => {
      if (isEditable(evt.target)) return;
      evt.preventDefault();
      const at = rf.screenToFlowPosition({ x: evt.clientX, y: evt.clientY });
      setMenu(buildPaneMenu(evt.clientX, evt.clientY, at));
    },
    [buildPaneMenu, rf]
  );

  const edgeMenu = useCallback((evt, edge) => {
    evt.preventDefault();
    setMenu({
      x: evt.clientX,
      y: evt.clientY,
      title: '连线',
      items: [
        {
          label: '删除这条连线',
          danger: true,
          onClick: () => {
            fetch(`/api/edge?id=${edge.id}`, { method: 'DELETE' });
            setEdges((es) => es.filter((e) => e.id !== edge.id));
          }
        }
      ]
    });
  }, []);

  // ?menu=n_cli / ?menu=pane / ?link=n_coord 把面板直接摊开，方便截图、演示
  const menuHookDone = useRef(false);
  useEffect(() => {
    if (!loaded || menuHookDone.current) return;
    const q = new URLSearchParams(window.location.search);
    const want = q.get('menu') || q.get('link') || q.get('search');
    if (!want) return;
    menuHookDone.current = true;
    const x = window.innerWidth * 0.32;
    const y = window.innerHeight * 0.26;
    if (want === 'pane') {
      setMenu(buildPaneMenu(x, y, rf.screenToFlowPosition({ x, y })));
      return;
    }
    if (q.get('search')) {
      const node = want === '1' ? null : nodesRef.current.find((n) => n.id === want);
      const out = node ? outPorts(node)[0] : null;
      openSearch(
        x,
        y,
        node && out ? { nodeId: node.id, id: out.id, type: 'source', tone: out.type } : null
      );
      return;
    }
    const node = nodesRef.current.find((n) => n.id === want);
    if (!node) return;
    if (q.get('link')) {
      const out = outPorts(node)[0];
      if (out) openLinkPicker(node, { id: out.id, type: 'source' }, x, y);
      return;
    }
    setMenu({ ...buildNodeMenu(node, x, y), startRename: q.has('rename') });
  }, [buildNodeMenu, buildPaneMenu, loaded, openLinkPicker, openSearch, rf]);

  const selected = useMemo(() => nodes.find((n) => n.id === selectedId) || null, [nodes, selectedId]);

  // 节点类型只在加/删时变，位置变不算——这样拖节点不会重建整批连线
  const typeSig = nodes.map((n) => `${n.id}:${n.type}`).join('|');
  const drawnEdges = useMemo(() => {
    const kinds = new Map(typeSig.split('|').map((s) => s.split(':')));
    return edges.map((e) => ({ ...e, ...edgeStyle(portType(kinds.get(e.source), e.sourceHandle, 'out')) }));
  }, [edges, typeSig]);

  // 锁定的节点交给 React Flow 去挡：draggable=false 比在事件里拦截更干净
  const flowNodes = useMemo(
    () => nodes.map((n) => (n.data?.locked ? { ...n, draggable: false } : n)),
    [nodes]
  );

  const onSelectionChange = useCallback(({ nodes: picked }) => {
    const ids = picked.map((n) => n.id);
    setSelection((prev) =>
      prev.length === ids.length && ids.every((id) => prev.includes(id)) ? prev : ids
    );
  }, []);

  const pickedNodes = useMemo(
    () => nodes.filter((n) => selection.includes(n.id)),
    [nodes, selection]
  );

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
          <button className="primary" onClick={() => run()} disabled={running || !loaded}>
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
          <Resources
            collapsed={resCollapsed}
            onToggle={() => setResCollapsed((c) => !c)}
            onDropResource={() => setDropReady(false)}
          />
          <div
            className="flow"
            ref={flowRef}
            data-running={running ? '1' : '0'}
            data-multi={pickedNodes.length > 1 ? '1' : '0'}
            data-drop={dropReady ? '1' : '0'}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(DND_KEY)) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'copy';
              if (!dropReady) setDropReady(true);
            }}
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setDropReady(false);
            }}
            onDrop={dropResource}
          >
            <ReactFlow
              nodes={flowNodes}
              edges={drawnEdges}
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
                  // 删掉的可能正是入口，服务端回落之后前端要跟上
                  window.setTimeout(() => refreshEntry(), 260);
                }
              }}
              onNodeDragStop={(_, node) => {
                persistLayout(nodesRef.current.map((n) => (n.id === node.id ? { ...n, position: node.position } : n)));
              }}
              selectionKeyCode="Alt"
              onSelectionChange={onSelectionChange}
              onEdgesChange={(changes) => {
                setEdges((es) => applyEdgeChanges(changes, es));
              }}
              onConnect={onConnect}
              onConnectStart={onConnectStart}
              onConnectEnd={onConnectEnd}
              isValidConnection={isValidConnection}
              onEdgesDelete={onEdgesDelete}
              onNodeClick={(_, n) => setSelectedId(n.id)}
              onPaneClick={(e) => {
                setSelectedId(null);
                if (e.detail === 2) openSearch(e.clientX, e.clientY, null);
              }}
              onNodeContextMenu={nodeMenu}
              onPaneContextMenu={paneMenu}
              onEdgeContextMenu={edgeMenu}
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
                  <div className="lg-tip">Alt + 拖动框选一批节点，右侧换成批量编辑</div>
                </div>
              </Panel>
            </ReactFlow>
          </div>

          {pickedNodes.length > 1 ? (
            <Batch
              nodes={pickedNodes}
              onBulk={bulk}
              onLock={toggleLock}
              onCut={cutEdgesOf}
              onFocus={focusNode}
            />
          ) : (
            <Inspector
              node={selected}
              onPatch={patch}
              onSetEntry={setEntry}
              isEntry={selected?.id === entryId}
              artifact={selected ? artifacts[selected.id] : null}
              runStep={selected ? steps[selected.id] : null}
            />
          )}
        </div>

        <RunLog logs={logs} collapsed={collapsed} onToggle={() => setCollapsed((c) => !c)} />
        {toast && <div className="toast">{toast}</div>}
        {menu && <Menu menu={menu} onClose={closeMenu} />}
        {search && (
          <NodeSearch
            at={{ x: search.x, y: search.y }}
            from={search.from}
            catalog={searchData.catalog}
            targets={searchData.targets}
            onCreate={(item) => createAt(item, search.from, { x: search.x, y: search.y })}
            onPair={(pair) => connect(pair, { announce: true })}
            onClose={() => setSearch(null)}
          />
        )}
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
