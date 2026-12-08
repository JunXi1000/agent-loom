import { PORTS } from './ports.js';

export const outPorts = (node) => PORTS[node?.type]?.out || [];
export const inPorts = (node) => PORTS[node?.type]?.in || [];

/**
 * 两个节点之间所有合法的端口配对。
 *
 * 使用者要的是「把 A 连到 B」，不该逼他先想清楚是哪个口——
 * 类型系统知道答案，所以这里按「接进去最不容易出问题」排序：
 *   1. 目标端口空着（没被别的线占）
 *   2. 必填端口优先，optional 的留着给别的上游
 *   3. 端口声明顺序
 *
 * aHandle 是从哪个端口拖出来的（{ id, type }）。它参与的配对排最前面，
 * 其余配对只在「拖到节点上自动兜底」时才用得上。
 */
export function pairsBetween(a, aHandle, b, edges = []) {
  if (!a || !b || a.id === b.id) return [];
  const src = aHandle.type === 'source' ? a : b;
  const dst = aHandle.type === 'source' ? b : a;
  const taken = new Set(edges.filter((e) => e.target === dst.id).map((e) => e.targetHandle));

  const all = [];
  outPorts(src).forEach((po, i) => {
    inPorts(dst).forEach((pi, j) => {
      if (po.type !== pi.type) return;
      all.push({
        source: src.id,
        sourceHandle: po.id,
        target: dst.id,
        targetHandle: pi.id,
        type: po.type,
        fromHandle: aHandle.type === 'source' ? po.id : pi.id,
        replaced: taken.has(pi.id) && !!pi.optional,
        score: (taken.has(pi.id) ? 100 : 0) + (pi.optional ? 10 : 0) + i + j * 0.1
      });
    });
  });

  const byScore = (x, y) => x.score - y.score;
  const mine = all.filter((p) => p.fromHandle === aHandle.id).sort(byScore);
  const rest = all.filter((p) => p.fromHandle !== aHandle.id).sort(byScore);
  return [...mine, ...rest];
}

export const bestPair = (a, aHandle, b, edges) => pairsBetween(a, aHandle, b, edges)[0] || null;

/** 这个端口拖到目标节点上，有没有着落 */
export const canLand = (a, aHandle, b, edges) =>
  pairsBetween(a, aHandle, b, edges).some((p) => p.fromHandle === aHandle.id);
