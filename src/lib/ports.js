export const PORT_TYPES = {
  text: { label: '文本', tone: 'text' },
  spec: { label: '规范', tone: 'spec' },
  artifact: { label: '产物', tone: 'artifact' },
  verdict: { label: '判定', tone: 'verdict' }
};

export const PORTS = {
  entry: { in: [], out: [{ id: 'prompt', type: 'text' }] },
  spec: { in: [], out: [{ id: 'spec', type: 'spec' }] },
  coordinator: {
    in: [{ id: 'prompt', type: 'text' }],
    out: [
      { id: 'task1', type: 'text' },
      { id: 'task2', type: 'text' }
    ]
  },
  agent: {
    in: [
      { id: 'prompt', type: 'text' },
      { id: 'spec', type: 'spec', optional: true }
    ],
    out: [{ id: 'artifact', type: 'artifact' }]
  },
  verify: {
    in: [
      { id: 'artifact', type: 'artifact' },
      { id: 'artifact2', type: 'artifact', optional: true },
      { id: 'artifact3', type: 'artifact', optional: true },
      { id: 'spec', type: 'spec', optional: true }
    ],
    out: [{ id: 'verdict', type: 'verdict' }]
  },
  browser: { in: [], out: [{ id: 'artifact', type: 'artifact' }] },
  db: { in: [], out: [{ id: 'artifact', type: 'artifact' }] },
  api: { in: [], out: [{ id: 'artifact', type: 'artifact' }] },
  cli: {
    in: [
      { id: 'prompt', type: 'text', optional: true },
      { id: 'spec', type: 'spec', optional: true }
    ],
    out: [{ id: 'artifact', type: 'artifact' }]
  }
};

export const TOOLS = {
  dispatch: '派发',
  plan: '拆解',
  read: '读文件',
  write: '写文件',
  shell: '执行命令',
  build: '构建',
  verify: '验收'
};

export function portType(nodeType, handleId, dir) {
  const def = (PORTS[nodeType] || { in: [], out: [] })[dir].find((p) => p.id === handleId);
  return def ? def.type : null;
}

export function checkConnection(nodes, conn) {
  const s = nodes.find((n) => n.id === conn.source);
  const t = nodes.find((n) => n.id === conn.target);
  if (!s || !t || s.id === t.id) return { ok: false, message: '不能连自己' };
  const a = portType(s.type, conn.sourceHandle, 'out');
  const b = portType(t.type, conn.targetHandle, 'in');
  if (!a || !b) return { ok: false, message: '端口不存在' };
  if (a !== b) {
    return { ok: false, message: `类型不匹配：${PORT_TYPES[a].label} 接不进 ${PORT_TYPES[b].label}` };
  }
  return { ok: true };
}
