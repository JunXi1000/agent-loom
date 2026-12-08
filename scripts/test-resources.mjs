/**
 * 资源层自测：凭证加密、脱敏、CRUD、四类探测。
 *
 * 跑法：node scripts/test-resources.mjs
 * 会临时占用 resources.json / secrets.enc，结束后还原，不留痕迹。
 */

import { existsSync, readFileSync, writeFileSync, rmSync, copyFileSync, unlinkSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const RES = join(ROOT, 'resources.json');
const SEC = join(ROOT, 'secrets.enc');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass += 1;
    console.log(`  \x1b[32m✓\x1b[0m ${name}${extra ? `  \x1b[90m${extra}\x1b[0m` : ''}`);
  } else {
    fail += 1;
    console.log(`  \x1b[31m✗ ${name}\x1b[0m ${extra}`);
  }
};

/* 备份现场 */
const bak = { res: null, sec: null };
if (existsSync(RES)) {
  bak.res = readFileSync(RES);
  rmSync(RES);
}
if (existsSync(SEC)) {
  bak.sec = `${SEC}.bak-test`;
  copyFileSync(SEC, bak.sec);
  rmSync(SEC);
}

const { putSecret, getSecret, readSecrets, SECRETS_FILE, dropSecret, secretsState } = await import(
  '../lib/secrets.mjs'
);
const R = await import('../lib/resources.mjs');

// server.mjs 一 import 就会 listen，测试里不能拉它，这里用同样的方式自己开库
const { DatabaseSync } = await import('node:sqlite');
const dbTables = (file) => {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
      .all()
      .map((r) => ({ name: r.name }));
  } finally {
    db.close();
  }
};

console.log('\n\x1b[1m1. 凭证加密\x1b[0m');
putSecret('r_test1', { password: 'p@ssw0rd-应该是看不见的', token: 'ghp_abcdef123456' });
ok('写入后文件存在', existsSync(SECRETS_FILE));
const raw = readFileSync(SECRETS_FILE);
ok('文件不是 JSON 明文', !raw.toString('utf8').includes('p@ssw0rd'), `${raw.length} 字节`);
ok('明文密码没出现在字节流里', !raw.includes(Buffer.from('p@ssw0rd')));
ok('明文 token 没出现在字节流里', !raw.includes(Buffer.from('ghp_abcdef123456')));
ok('文件头是 ALOOMv1', raw.subarray(0, 7).toString('latin1') === 'ALOOMv1');

const back = readSecrets();
ok('能原样解回来', back.r_test1?.password === 'p@ssw0rd-应该是看不见的', back.r_test1?.token);
ok('中文也能往返', back.r_test1?.password.includes('应该是看不见的'));

console.log('\n\x1b[1m2. 篡改检测\x1b[0m');
const broken = Buffer.from(raw);
broken[broken.length - 1] ^= 0xff;
writeFileSync(SECRETS_FILE, broken);
let caught = null;
try {
  readSecrets();
} catch (e) {
  caught = e;
}
ok('改一个字节就解不开', !!caught, caught?.code);
ok('报错是人话', !!caught && /机器指纹|改动/.test(caught.message), caught?.message);
writeFileSync(SECRETS_FILE, raw);
ok('恢复后又能解', readSecrets().r_test1?.password === 'p@ssw0rd-应该是看不见的');

console.log('\n\x1b[1m3. 资源 CRUD 与脱敏\x1b[0m');
const created = R.createResource({
  kind: 'host',
  name: '测试机',
  config: { host: '127.0.0.1', port: 7792, user: 'deploy', password: '不该出现在config里' },
  secret: { password: 'real-secret-123' }
});
ok('创建成功', !!created.id, created.id);
ok('列表里没有密码字段', !('password' in created.config));
ok('列表里标明有凭证', created.hasSecret === true);
ok('凭证字段名可见', JSON.stringify(created.secretKeys) === '["password"]', created.secretKeys?.join(','));
ok('非敏感字段保留', created.config.host === '127.0.0.1' && created.config.port === 7792);

const all = R.listResources();
ok('列表不含明文密码', !JSON.stringify(all).includes('real-secret-123'));
ok('列表不含明文 token', !JSON.stringify(all).includes('ghp_abcdef123456'));

const upd = R.updateResource(created.id, { name: '改名后的机器' });
ok('改名生效', upd.name === '改名后的机器');
const upd2 = R.updateResource(created.id, { secret: { password: '' } });
ok('传空串能清掉凭证', upd2.hasSecret === false);

console.log('\n\x1b[1m4. 引用检查\x1b[0m');
const fakeNodes = [
  { id: 'n1', data: { name: '查询节点', resourceId: created.id } },
  { id: 'n2', data: { name: '无关节点' } }
];
const refs = R.referencesOf(created.id, fakeNodes);
ok('能找出引用它的节点', refs.length === 1 && refs[0].name === '查询节点', JSON.stringify(refs));

console.log('\n\x1b[1m5. 探测（真跑）\x1b[0m');
const db = R.createResource({ kind: 'db', name: '本地库', config: { driver: 'sqlite', file: 'dev.db' } });
const repo = R.createResource({ kind: 'repo', name: '本仓库', config: { path: ROOT } });
const cloud = R.createResource({
  kind: 'cloud',
  name: '阿里云',
  config: { vendor: 'aliyun', region: 'cn-hangzhou', accessKeyId: 'LTAI-test' },
  secret: { accessKeySecret: 'aliyun-secret' }
});
const host = R.createResource({ kind: 'host', name: '本服务', config: { host: '127.0.0.1', port: 7792 } });

const hHost = await R.testResource(host.id, {});
ok('host 探测通（7792 端口）', hHost.ok === true, hHost.msg);

const hRepo = await R.testResource(repo.id, {});
ok('repo 探测通', hRepo.ok === true, hRepo.msg);
ok('repo 能报出分支', typeof hRepo.branch === 'string' && hRepo.branch.length > 0, hRepo.branch);

const hDb = await R.testResource(db.id, { dbTables });
ok('db 探测通', hDb.ok === true, hDb.msg);

const hCloud = await R.testResource(cloud.id, {});
ok('cloud 明确标为未接入', hCloud.pending === true && hCloud.ok === false, hCloud.msg);

const hBad = await R.testResource(
  R.createResource({ kind: 'host', name: '不存在的机', config: { host: '127.0.0.1', port: 59999 } }).id,
  {}
);
ok('探测失败会给出人话原因', hBad.ok === false && /拒绝|不可达|超时/.test(hBad.msg), hBad.msg);

const resolvedHost = R.resolved(R.getResource(host.id));
ok('resolve 能拿到真实配置', resolvedHost.host === '127.0.0.1' && resolvedHost.port === 7792);

console.log('\n\x1b[1m6. 删除\x1b[0m');
ok('删除成功', R.removeResource(host.id) === true);
ok('删完查不到', R.getResource(host.id) === null);
ok('删资源会连带删凭证', getSecret(host.id) === null);
ok('再删一次返回 false', R.removeResource(host.id) === false);

/* 还原现场 */
for (const p of [RES, SECRETS_FILE]) if (existsSync(p)) unlinkSync(p);
if (bak.res) writeFileSync(RES, bak.res);
if (bak.sec) {
  copyFileSync(bak.sec, SECRETS_FILE);
  unlinkSync(bak.sec);
}

console.log(`\n\x1b[1m${fail === 0 ? '\x1b[32m全部通过' : '\x1b[31m有失败'}\x1b[0m  ${pass} 通过 / ${fail} 失败`);
process.exit(fail === 0 ? 0 : 1);
