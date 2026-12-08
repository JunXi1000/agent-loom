const KIND_LABEL = {
  run: '运行',
  ok: '完成',
  cached: '缓存',
  fail: '失败',
  denied: '拒绝',
  blocked: '阻塞',
  log: '日志'
};

export default function RunLog({ logs, collapsed, onToggle }) {
  return (
    <section className={`logs${collapsed ? ' collapsed' : ''}`}>
      <div className="logs-head" onClick={onToggle}>
        <b>运行日志</b>
        <span>{logs.length} 条</span>
        <span style={{ marginLeft: 'auto' }}>{collapsed ? '展开' : '收起'}</span>
      </div>
      {!collapsed && (
        <div className="logs-body">
          {logs.length === 0 && <div className="log-row" data-k="log"><span className="m">还没有运行过。点右上角「运行」。</span></div>}
          {logs.map((l, i) => (
            <div key={i} className="log-row" data-k={l.kind}>
              <span className="t">{l.at}</span>
              <span className="n">{l.node || '—'}</span>
              <span className="m">{l.text}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export { KIND_LABEL };
