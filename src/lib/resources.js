/**
 * 前端的资源读取入口。
 *
 * 只缓存 20 秒——资源是低频变化的东西，多个节点同时要读，没必要每个节点各发一次请求。
 * 注意：拿到的 config 里没有凭证，服务端已经剥掉了，这里不可能泄露。
 */

let cache = null;
let at = 0;
let inflight = null;

export async function loadResources(force = false) {
  if (!force && cache && Date.now() - at < 20000) return cache;
  if (inflight) return inflight;
  inflight = (async () => {
    try {
      const d = await (await fetch('/api/resources')).json();
      cache = d;
      at = Date.now();
      return d;
    } catch {
      return cache || { resources: [], kinds: {}, secrets: null };
    } finally {
      inflight = null;
    }
  })();
  return inflight;
}

export function invalidate() {
  cache = null;
  at = 0;
}

/** 取某个资源的配置（非敏感部分）；资源不存在返回 null */
export async function configOf(resourceId) {
  if (!resourceId) return null;
  const d = await loadResources();
  return (d.resources || []).find((r) => r.id === resourceId)?.config || null;
}
