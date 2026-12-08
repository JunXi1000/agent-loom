/**
 * 配对器单测：不碰浏览器，只验「两个节点该连哪两个端口」这段判断。
 * 跑：node scripts/test-link.mjs
 */
import { pairsBetween, canLand, bestPair } from '../src/lib/link.js';

let pass = 0;
let fail = 0;

function check(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${extra ? ' → ' + JSON.stringify(extra) : ''}`);
  }
}

const node = (id, type, name) => ({ id, type, position: { x: 0, y: 0 }, data: { name: name || id } });

const orch = node('n_orch', 'coordinator', '总控');
const wb = node('n_wb', 'agent', 'WorkBuddy');
const verify = node('n_verify', 'verify', '验收');
const cli = node('n_cli', 'cli', 'Claude Code');
const outHandle = (n, id) => ({ id, type: 'source' });
const inHandle = (n, id) => ({ id, type: 'target' });

console.log('\n[1] 总控的 task1 → Agent');
const p1 = pairsBetween(orch, outHandle(orch, 'task1'), wb, []);
check('总控两个出口都能连进去，共 2 对', p1.length === 2, p1.map((p) => p.sourceHandle));
check('task1 的那对排第一', p1[0]?.sourceHandle === 'task1', p1[0]);
check('落在 prompt 上', p1[0]?.targetHandle === 'prompt', p1[0]);
check('canLand 为真', canLand(orch, outHandle(orch, 'task1'), wb, []));

console.log('\n[2] Agent 的产物 → 验收（三个 artifact 口）');
const p2 = pairsBetween(wb, outHandle(wb, 'artifact'), verify, []);
check('找到 3 对', p2.length === 3, p2.map((p) => p.targetHandle));
check('第一个是主口 artifact', p2[0]?.targetHandle === 'artifact', p2[0]);
check('optional 排在后面', p2[2]?.targetHandle === 'artifact3', p2.map((p) => p.targetHandle));

console.log('\n[3] 主口被占了，自动让位给空着的 optional 口');
const taken = [{ id: 'e1', source: 'n_dsh', sourceHandle: 'artifact', target: 'n_verify', targetHandle: 'artifact' }];
const p3 = pairsBetween(wb, outHandle(wb, 'artifact'), verify, taken);
check('不再往 artifact 上挤', p3[0]?.targetHandle === 'artifact2', p3[0]);
check('已占的那对仍列在后面', p3.some((p) => p.targetHandle === 'artifact' && p.replaced === false), p3.map((p) => p.targetHandle));

console.log('\n[4] 类型对不上就是没有');
const p4 = pairsBetween(wb, outHandle(wb, 'artifact'), orch, []);
check('产物接不进总控', p4.length === 0, p4);
check('canLand 为假', !canLand(wb, outHandle(wb, 'artifact'), orch, []));

console.log('\n[5] 从输入口反向拖（target 类型的 handle）');
const p5 = pairsBetween(wb, inHandle(wb, 'prompt'), orch, []);
check('方向自动翻成 总控 → Agent', p5[0]?.source === 'n_orch' && p5[0]?.target === 'n_wb', p5[0]);
check('起点还是 prompt 这个口', p5[0]?.fromHandle === 'prompt', p5[0]);

console.log('\n[6] 终端节点的产物 → 验收；提示词 ← 总控');
check('产物接得进验收', canLand(cli, outHandle(cli, 'artifact'), verify, []));
check('总控能喂提示词给终端', bestPair(orch, outHandle(orch, 'task2'), cli, [])?.targetHandle === 'prompt', bestPair(orch, outHandle(orch, 'task2'), cli, []));
check('规范也能喂给终端', bestPair(node('n_spec', 'spec'), outHandle(null, 'spec'), cli, [])?.targetHandle === 'spec');

console.log('\n[7] 不连自己');
check('自连返回空', pairsBetween(wb, outHandle(wb, 'artifact'), wb, []).length === 0);

console.log('\n[8] 距离排序用的 canLand 与 bestPair 一致');
const pairs = pairsBetween(node('n_s', 'spec'), outHandle(null, 'spec'), wb, []);
check('规范 → Agent 的 spec 口', pairs[0]?.targetHandle === 'spec', pairs[0]);

console.log(`\n${pass} 通过 · ${fail} 失败\n`);
process.exit(fail ? 1 : 0);
