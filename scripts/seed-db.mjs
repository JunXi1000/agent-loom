// 造一个本地 SQLite 库，让画布里的数据库窗口有真东西可看
import { DatabaseSync } from 'node:sqlite';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rm } from 'node:fs/promises';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const FILE = join(ROOT, 'dev.db');

await rm(FILE, { force: true });
const db = new DatabaseSync(FILE);

db.exec(`
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  plan TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE products (
  id INTEGER PRIMARY KEY,
  sku TEXT NOT NULL,
  title TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  stock INTEGER NOT NULL
);
CREATE TABLE orders (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  product_id INTEGER NOT NULL REFERENCES products(id),
  qty INTEGER NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL
);
`);

const plans = ['free', 'pro', 'team'];
const names = ['陈默', '林一', '周鹤', '苏晚', '赵野', '吴起', '沈青', '何川', '许白', '程野'];
const users = db.prepare('INSERT INTO users (id,name,email,plan,created_at) VALUES (?,?,?,?,?)');
for (let i = 1; i <= 24; i += 1) {
  const n = names[i % names.length];
  const day = String((i % 28) + 1).padStart(2, '0');
  users.run(i, `${n}${i}`, `user${i}@studio.dev`, plans[i % 3], `2026-0${(i % 9) + 1}-${day}`);
}

const titles = ['侧边栏组件', '无限画布引擎', '颜色令牌集', '表单校验器', '图标包', '主题切换器', '表格虚拟滚动'];
const products = db.prepare('INSERT INTO products (sku,title,price_cents,stock) VALUES (?,?,?,?)');
for (let i = 0; i < titles.length; i += 1) {
  products.run(`SKU-${1000 + i}`, titles[i], [9900, 19900, 4900, 12900, 2900, 6900, 15900][i], [12, 0, 44, 7, 130, 3, 21][i]);
}

const statuses = ['paid', 'paid', 'paid', 'refunded', 'pending'];
const orders = db.prepare(
  'INSERT INTO orders (user_id,product_id,qty,amount_cents,status,created_at) VALUES (?,?,?,?,?,?)'
);
for (let i = 0; i < 60; i += 1) {
  const p = (i % titles.length) + 1;
  const qty = (i % 3) + 1;
  const price = [9900, 19900, 4900, 12900, 2900, 6900, 15900][p - 1];
  orders.run(
    (i % 24) + 1,
    p,
    qty,
    price * qty,
    statuses[i % statuses.length],
    `2026-11-${String((i % 28) + 1).padStart(2, '0')}`
  );
}

const count = (t) => db.prepare(`SELECT count(*) AS n FROM ${t}`).get().n;
console.log(`dev.db 已生成：users ${count('users')} · products ${count('products')} · orders ${count('orders')}`);
db.close();
