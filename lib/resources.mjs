/**
 * 资源层 —— 服务器、仓库、容器、数据库、云账号，是「被节点引用的对象」，不是节点。
 *
 * 三条硬规矩：
 * 1. 节点只存 resourceId。graph.json 里永远不出现地址、用户名、密码 —— 所以图能直接分享。
 * 2. 凭证字段（标了 secret:true 的）进 secrets.enc，不进 resources.json。
 * 3. KINDS 是唯一真相源：字段表、表单、探测方式、对应节点类型全从这里长出来，
 *    前端拿 /api/resources 返回的 kinds 渲染表单，不自己再写一份。
 */

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import net from 'node:net';
import { getSecret, putSecret, dropSecret, secretKeys, hasSecret } from './secrets.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
export const RESOURCES_FILE = join(ROOT, 'resources.json');

const run = promisify(execFile);
const uid = () => Math.random().toString(36).slice(2, 8);

/* -------------------------------------------------------------- 类型定义 */

export const KINDS = {
  host: {
    label: '服务器',
    tint: 'teal',
    nodeType: 'cli',
    hint: 'SSH 主机，节点里可以直接跑命令',
    fields: [
      { key: 'host', label: '主机', required: true, placeholder: '127.0.0.1' },
      { key: 'port', label: '端口', type: 'number', placeholder: '22' },
      { key: 'user', label: '用户名', placeholder: 'root' },
      { key: 'password', label: '密码', secret: true, type: 'password' },
      { key: 'privateKey', label: '私钥路径', secret: true, placeholder: '~/.ssh/id_ed25519' }
    ]
  },
  repo: {
    label: 'Git 仓库',
    tint: 'blue',
    nodeType: 'cli',
    hint: '本地仓库目录，用于看分支与脏文件',
    fields: [
      { key: 'path', label: '仓库路径', required: true, placeholder: 'E:/code/my-app' },
      { key: 'remote', label: '远端', placeholder: 'origin' },
      { key: 'branch', label: '常用分支', placeholder: 'main' },
      { key: 'token', label: '访问令牌', secret: true, type: 'password' }
    ]
  },
  container: {
    label: '容器',
    tint: 'purple',
    nodeType: 'cli',
    hint: 'Docker / Podman 的上下文',
    fields: [
      { key: 'engine', label: '引擎', placeholder: 'docker' },
      { key: 'context', label: '上下文', placeholder: 'default' },
      { key: 'compose', label: 'compose 文件', placeholder: 'docker-compose.yml' }
    ]
  },
  db: {
    label: '数据库',
    tint: 'amber',
    nodeType: 'db',
    hint: 'P0 支持 SQLite 文件，MySQL / PG 排在 P1',
    fields: [
      { key: 'driver', label: '驱动', placeholder: 'sqlite', enum: ['sqlite', 'mysql', 'postgres'] },
      { key: 'file', label: '库文件', placeholder: './dev.db' },
      { key: 'host', label: '主机', placeholder: '127.0.0.1' },
      { key: 'port', label: '端口', type: 'number', placeholder: '3306' },
      { key: 'database', label: '库名', placeholder: 'app' },
      { key: 'user', label: '用户', placeholder: 'root' },
      { key: 'password', label: '密码', secret: true, type: 'password' }
    ]
  },
  cloud: {
    label: '云账号',
    tint: 'coral',
    nodeType: 'api',
    hint: '只读查询排在 P4，当前先存账号',
    fields: [
      { key: 'vendor', label: '厂商', placeholder: 'aliyun', enum: ['aliyun', 'tencent'] },
      { key: 'region', label: '地域', placeholder: 'cn-hangzhou' },
      { key: 'accessKeyId', label: 'AccessKeyId', placeholder: 'LTAI...' },
      { key: 'accessKeySecret', label: 'AccessKeySecret', secret: true, type: 'password' }
    ]
  }
};

const SECRET_KEYS = new Set(
  Object.values(KINDS).flatMap((k) => k.fields.filter((f) => f.secret).map((f) => f.key))
);

export const isSecretKey = (k) => SECRET_KEYS.has(k);

/* ---------------------------------------------------------------- 存储 */

function abs(p) {
  const t = String(p || '').trim();
  if (!t) return '';
  if (isAbsolute(t)) return t;
  if (t.startsWith('~')) return join(process.env.HOME || process.env.USERPROFILE || '', t.slice(1));
  return resolve(ROOT, t);
}

let cache = null;

export function loadResources() {
  if (cache) return cache;
  if (!existsSync(RESOURCES_FILE)) {
    cache = { version: 1, resources: [] };
    return cache;
  }
  try {
    const raw = JSON.parse(readFileSync(RESOURCES_FILE, 'utf8'));
    cache = { version: raw.version || 1, resources: Array.isArray(raw.resources) ? raw.resources : [] };
  } catch {
    // 文件坏了也别把服务拖死，留一份空表让它自愈
    cache = { version: 1, resources: [] };
  }
  return cache;
}

function save() {
  const tmp = `${RESOURCES_FILE}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(loadResources(), null, 2), 'utf8');
  renameSync(tmp, RESOURCES_FILE);
}

/* ------------------------------------------------------- 对外：读写资源 */

/** 列表绝对不含凭证：config 里凡属 secret 字段一律剔除，只留「有没有」和字段名 */
export function view(r) {
  const config = {};
  for (const [k, v] of Object.entries(r.config || {})) {
    if (SECRET_KEYS.has(k)) continue;
    config[k] = v;
  }
  const keys = secretKeys(r.id);
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    note: r.note || '',
    config,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    health: r.health || null,
    hasSecret: keys.length > 0,
    secretKeys: keys
  };
}

export function listResources() {
  return loadResources().resources.map(view);
}

export function getResource(id) {
  return loadResources().resources.find((r) => r.id === id) || null;
}

/** 合并 config + 凭证，给执行器用。对外接口一律不外传这个结果。 */
export function resolved(resource) {
  if (!resource) return null;
  const s = getSecret(resource.id) || {};
  const cfg = { ...(resource.config || {}) };
  if (cfg.file) cfg.file = abs(cfg.file);
  if (cfg.path) cfg.path = abs(cfg.path);
  return { ...cfg, ...s };
}

function sanitize(kind, config) {
  const defs = KINDS[kind]?.fields || [];
  const out = {};
  for (const f of defs) {
    if (f.secret) continue;
    const v = config?.[f.key];
    if (v === undefined || v === null || v === '') continue;
    out[f.key] = f.type === 'number' ? Number(v) || undefined : String(v).trim();
    if (out[f.key] === undefined) delete out[f.key];
  }
  return out;
}

export function createResource({ kind, name, config, secret, note }) {
  if (!KINDS[kind]) throw Object.assign(new Error(`未知资源类型 ${kind}`), { code: 'BAD_KIND' });
  const clean = sanitize(kind, config);
  for (const f of KINDS[kind].fields) {
    if (f.required && !clean[f.key]) {
      throw Object.assign(new Error(`「${f.label}」是必填的`), { code: 'MISSING_FIELD' });
    }
  }
  const now = new Date().toISOString();
  const r = {
    id: `r_${uid()}`,
    kind,
    name: String(name || KINDS[kind].label).trim() || KINDS[kind].label,
    note: String(note || '').trim(),
    config: clean,
    createdAt: now,
    updatedAt: now,
    health: null
  };
  loadResources().resources.push(r);
  save();
  if (secret && Object.keys(secret).length) putSecret(r.id, secret);
  return view(r);
}

export function updateResource(id, patch) {
  const r = getResource(id);
  if (!r) throw Object.assign(new Error('资源不存在'), { code: 'NOT_FOUND' });
  if (patch.name !== undefined) r.name = String(patch.name).trim() || r.name;
  if (patch.note !== undefined) r.note = String(patch.note).trim();
  if (patch.config) r.config = { ...sanitize(r.kind, { ...r.config, ...patch.config }) };
  r.updatedAt = new Date().toISOString();
  save();
  if (patch.secret) {
    // 传空字符串表示「清掉这个字段」，不过滤掉就没法删凭证了
    const merged = { ...(getSecret(id) || {}), ...patch.secret };
    putSecret(id, merged);
  }
  return view(r);
}

export function removeResource(id) {
  const before = loadResources().resources.length;
  loadResources().resources = loadResources().resources.filter((r) => r.id !== id);
  if (loadResources().resources.length === before) return false;
  save();
  dropSecret(id);
  return true;
}

/** 图里有多少节点引用了它 —— 删之前要问一句 */
export function referencesOf(id, nodes = []) {
  return nodes
    .filter((n) => n.data?.resourceId === id)
    .map((n) => ({ id: n.id, name: n.data?.name || n.id }));
}

export function markHealth(id, health) {
  const r = getResource(id);
  if (!r) return;
  r.health = health;
  save();
}

/* ------------------------------------------------------------- 探测（真跑） */

function tcpProbe(host, port, timeout = 4000) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let done = false;
    const sock = net.connect({ host, port: Number(port) || 22 });
    const finish = (ok, msg) => {
      if (done) return;
      done = true;
      try {
        sock.destroy();
      } catch {
        /* noop */
      }
      resolve({ ok, ms: Date.now() - t0, msg });
    };
    sock.setTimeout(timeout);
    sock.on('connect', () => finish(true, `${host}:${Number(port) || 22} 端口通`));
    sock.on('timeout', () => finish(false, `${timeout}ms 没应答`));
    sock.on('error', (e) => {
      const map = { ECONNREFUSED: '端口拒绝连接', EHOSTUNREACH: '主机不可达', ENOTFOUND: '解析不到主机名', ETIMEDOUT: '连接超时' };
      finish(false, map[e.code] || e.message);
    });
  });
}

async function probeHost(cfg) {
  if (!cfg.host) return { ok: false, msg: '没填主机' };
  return tcpProbe(cfg.host, cfg.port || 22);
}

async function probeRepo(cfg) {
  const p = abs(cfg.path);
  if (!p) return { ok: false, msg: '没填仓库路径' };
  if (!existsSync(p)) return { ok: false, msg: `目录不存在：${p}` };
  const t0 = Date.now();
  try {
    const { stdout } = await run('git', ['-C', p, 'rev-parse', '--abbrev-ref', 'HEAD'], { timeout: 8000 });
    const branch = stdout.trim();
    const { stdout: st } = await run('git', ['-C', p, 'status', '--porcelain'], { timeout: 8000 });
    const dirty = st.split('\n').filter(Boolean).length;
    return { ok: true, ms: Date.now() - t0, msg: `${branch}${dirty ? ` · ${dirty} 个改动` : ' · 干净'}`, branch, dirty };
  } catch (err) {
    const why =
      err.code === 'ENOENT'
        ? '本机没装 git'
        : (err.stderr || err.message || '')
            .toString()
            .split('\n')
            .filter(Boolean)
            .slice(0, 2)
            .join(' / ')
            .slice(0, 160) || '不是 git 仓库';
    return { ok: false, ms: Date.now() - t0, msg: why };
  }
}

async function probeContainer(cfg) {
  const engine = cfg.engine || 'docker';
  const args = ['ps', '--format', '{{.Names}}'];
  if (cfg.context) args.push('--context', cfg.context);
  const t0 = Date.now();
  try {
    const { stdout } = await run(engine, args, { timeout: 10000 });
    const names = stdout.split('\n').filter(Boolean);
    return { ok: true, ms: Date.now() - t0, msg: `${names.length} 个容器在跑`, count: names.length };
  } catch (err) {
    return {
      ok: false,
      ms: Date.now() - t0,
      msg: err.code === 'ENOENT' ? `本机没有 ${engine}` : '引擎没响应（守护进程没起？）'
    };
  }
}

async function probeDb(cfg, deps) {
  const driver = (cfg.driver || 'sqlite').toLowerCase();
  if (driver !== 'sqlite') {
    return { ok: false, pending: true, msg: `${driver} 驱动排在 P1，P0 只通 SQLite` };
  }
  const file = abs(cfg.file) || join(ROOT, 'dev.db');
  if (!existsSync(file)) return { ok: false, msg: `库文件不存在：${file}` };
  const t0 = Date.now();
  try {
    const tables = await deps.dbTables(file);
    return { ok: true, ms: Date.now() - t0, msg: `${tables.length} 张表`, tables: tables.length };
  } catch (err) {
    return { ok: false, ms: Date.now() - t0, msg: `打不开：${err.message}` };
  }
}

async function probeCloud() {
  return { ok: false, pending: true, msg: '云厂商只读查询排在 P4，当前只存账号' };
}

const PROBES = { host: probeHost, repo: probeRepo, container: probeContainer, db: probeDb, cloud: probeCloud };

export async function testResource(id, deps = {}) {
  const r = getResource(id);
  if (!r) throw Object.assign(new Error('资源不存在'), { code: 'NOT_FOUND' });
  const cfg = resolved(r);
  const fn = PROBES[r.kind];
  if (!fn) return { ok: false, msg: '这类资源还没有探测方式' };
  let out;
  try {
    out = await fn(cfg, deps);
  } catch (err) {
    out = { ok: false, msg: err.message };
  }
  const health = {
    ok: !!out.ok,
    at: new Date().toISOString(),
    ms: out.ms || 0,
    msg: out.msg || '',
    pending: !!out.pending,
    ...(out.branch ? { branch: out.branch } : {}),
    ...(out.dirty !== undefined ? { dirty: out.dirty } : {}),
    ...(out.count !== undefined ? { count: out.count } : {}),
    ...(out.tables !== undefined ? { tables: out.tables } : {})
  };
  markHealth(id, health);
  return health;
}

export async function testAll(deps = {}) {
  const out = [];
  for (const r of loadResources().resources) {
    out.push({ id: r.id, kind: r.kind, name: r.name, ...(await testResource(r.id, deps)) });
  }
  return out;
}

export function kindsMeta() {
  return KINDS;
}

export { hasSecret };
