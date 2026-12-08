/**
 * 密钥仓 —— 只干一件事：把凭证加密后写到本机磁盘，别处都看不到明文。
 *
 * 为什么不用 keytar：那是原生模块，Windows 上要 MSVC 工具链，装不上就整个项目起不来。
 * 这里用 Node 自带的 scrypt + AES-256-GCM，密钥由「机器指纹」派生：
 *   hostname + 用户名 (+ 可选的 LOOM_SECRET_SEED 环境变量) → scrypt → 32 字节
 * 也就是说，把 secrets.enc 单独拷到另一台机器是解不开的。
 *
 * 边界要说清楚：这不是系统钥匙串，同机的同用户能解。它的目标是——
 * 1. 明文不落盘（防误提交、防截图、防备份泄漏）；
 * 2. 文件离开本机即失效（防拷走）。
 * 真要防同机同用户的恶意进程，得用 OS 的 DPAPI/Keychain，那是另一个量级的工程。
 */

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, renameSync, unlinkSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
export const SECRETS_FILE = join(ROOT, '..', 'secrets.enc');

const MAGIC = Buffer.from('ALOOMv1\0', 'latin1'); // 8 字节，用来快速辨认文件格式对不对
const KDF_SALT = 'agent-loom/secrets/v1';

let cachedKey = null;

function machineKey() {
  if (cachedKey) return cachedKey;
  let user = 'unknown';
  try {
    user = userInfo().username;
  } catch {
    /* 容器里可能拿不到 */
  }
  // 主机的机器名在容器/CI 里会变，所以额外留一个显式 seed 的口子
  const seed = `${hostname()}|${user}|${process.env.LOOM_SECRET_SEED || ''}`;
  cachedKey = scryptSync(seed, KDF_SALT, 32);
  return cachedKey;
}

/** 解密失败的各种可能，给前端一句人话，别只抛 ERR_OSSL */
export class SecretError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function seal(plainObj) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', machineKey(), iv);
  const body = Buffer.from(JSON.stringify(plainObj), 'utf8');
  const data = Buffer.concat([cipher.update(body), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([MAGIC, iv, tag, data]);
}

function unseal(buf) {
  if (buf.length < MAGIC.length + 12 + 16) {
    throw new SecretError('BAD_FILE', '密钥文件不完整');
  }
  if (!buf.subarray(0, MAGIC.length).equals(MAGIC)) {
    throw new SecretError('BAD_MAGIC', '这不是本工具写的密钥文件');
  }
  const iv = buf.subarray(MAGIC.length, MAGIC.length + 12);
  const tag = buf.subarray(MAGIC.length + 12, MAGIC.length + 28);
  const data = buf.subarray(MAGIC.length + 28);
  try {
    const d = createDecipheriv('aes-256-gcm', machineKey(), iv);
    d.setAuthTag(tag);
    return JSON.parse(Buffer.concat([d.update(data), d.final()]).toString('utf8'));
  } catch {
    // 认证失败：机器指纹变了，或者文件被改过
    throw new SecretError('CANNOT_DECRYPT', '解不开：机器指纹变了或文件被改动，请重新录入凭证');
  }
}

/** @returns {Record<string, Record<string,string>>} resourceId → 字段表 */
export function readSecrets() {
  if (!existsSync(SECRETS_FILE)) return {};
  try {
    return unseal(readFileSync(SECRETS_FILE));
  } catch (err) {
    if (err instanceof SecretError) throw err;
    throw new SecretError('BAD_FILE', `读密钥文件出错：${err.message}`);
  }
}

export function writeSecrets(obj) {
  // 原子写：先落临时文件再 rename，进程被杀也不会留下半个文件
  const tmp = `${SECRETS_FILE}.tmp-${process.pid}`;
  writeFileSync(tmp, seal(obj || {}), { mode: 0o600 });
  renameSync(tmp, SECRETS_FILE);
}

export function getSecret(resourceId) {
  try {
    return readSecrets()[resourceId] || null;
  } catch {
    // 读不了就当没有，别让一个坏文件把整个资源层拖垮
    return null;
  }
}

export function putSecret(resourceId, fields) {
  const all = readSecrets();
  const clean = {};
  for (const [k, v] of Object.entries(fields || {})) {
    if (typeof v === 'string' && v !== '') clean[k] = v;
  }
  if (Object.keys(clean).length === 0) delete all[resourceId];
  else all[resourceId] = clean;
  writeSecrets(all);
  return Object.keys(clean).length > 0;
}

export function dropSecret(resourceId) {
  let all;
  try {
    all = readSecrets();
  } catch {
    return false;
  }
  if (!(resourceId in all)) return false;
  delete all[resourceId];
  writeSecrets(all);
  return true;
}

export function hasSecret(resourceId) {
  return !!getSecret(resourceId) && Object.keys(getSecret(resourceId)).length > 0;
}

export function secretKeys(resourceId) {
  const s = getSecret(resourceId);
  return s ? Object.keys(s) : [];
}

export function secretsState() {
  if (!existsSync(SECRETS_FILE)) return { exists: false, ok: true, count: 0 };
  try {
    const all = readSecrets();
    return { exists: true, ok: true, count: Object.keys(all).length };
  } catch (err) {
    return { exists: true, ok: false, count: 0, message: err.message, code: err.code };
  }
}

export { unlinkSync };
