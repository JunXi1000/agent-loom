# Loom · 织机

> 把多个 Agent、一个数据库、一个页面预览、一个接口测试，放进**同一张可执行的数据流图**里。

不是又一个 Agent 聊天壳。Loom 的每个节点都是一件真实存在的东西——一个 Agent、一张表、一个正在渲染的网页、一个待验证的接口。你连好线，它按图执行；你点开某个窗口，直接在里面干活。

```
入口 → 总控 → ┬ WorkBuddy   ─┐
              └ DSH         ─┴→ 验收
数据库 / 页面 / 接口 ───────────┘
```

---

## 为什么不是「多开几个窗口」

同时开五个 Agent，你真正会遇到的问题不是"窗口不够放"，而是这四个：

| 问题 | 聊天式并排 | 节点图 |
|---|---|---|
| 谁在等谁 | 靠你自己记 | 边就是依赖，跑之前就知道 |
| 上游产物怎么传到下游 | 复制粘贴 | 类型化端口，类型不对根本连不上 |
| 改一处要重跑多少 | 全部重跑 | 节点级缓存，只重算下游 |
| Agent 越权 | 提示词里求它别乱来 | `tools` 白名单，服务端直接拒 |

最后一行是整套设计的出发点：**能力边界比自我克制可靠**。一个 agent 没有 `shell` 工具，它想跑命令也跑不了——这比在提示词里写十遍"你只负责样式"有用。

---

## 四类窗口

节点不是示意图，是真的能操作的东西。

### Agent 节点
一个节点 = 一家 Agent。端口收窄成 `prompt` 进、`artifact` 出。双击展开面板看会话，节点上只留状态和最后一条输出（照 ComfyUI 的做法——会话塞不进卡片）。

### 总控节点
只有 `plan` / `dispatch` / `read`，**没有** `write`、没有 `shell`。总控自己能动手，就会绕过 worker 自己干，隔离就没了。它的职责只有拆解、派发、验收。

### 环境窗口
这一类的特殊之处：它既是你看的东西，也是流水线里真执行的一环。

| 窗口 | 你能做什么 | 跑图时产出什么 |
|---|---|---|
| **数据库** | 连 SQLite，表清单带行数，点表名填 SQL，`Ctrl+Enter` 执行，结果网格显示 | 表结构、行数、慢查询判断 |
| **页面** | 真 iframe 渲染，带地址栏可跳转，可外开 | 状态码、耗时、`<title>`、断链资源 |
| **接口** | 方法 + URL + body，服务端代理避开 CORS，格式化 JSON | 非 2xx、非 JSON、响应超 1.2s 记为违规 |

### 验收节点
同时接多份产物，逐份检查 `## 产物` / `## 违规` 段落，并对照 `spec` 节点里的规范条目逐条核对。判定要么过，要么给出具体待修条目——**不做"我觉得还行"这种判定**。

---

## 快速开始

需要 Node 22+（数据库窗口用 `node:sqlite` 内置模块，不装任何驱动）。

```bash
git clone git@github.com:JunXi1000/agent-loom.git
cd agent-loom
npm install
npm run seed      # 生成演示库 dev.db（users / products / orders）
npm run build
npm start
```

打开 http://127.0.0.1:7792

开发模式（后端 + Vite 热更新双进程）：

```bash
npm run dev       # 前端 5173，API 走 7792 代理
```

换端口：`PORT=8080 npm start`。注意 `graph.json` 里页面窗口的地址写的是绝对 URL，换端口后要在检查器里改一下。

---

## 上手路径

1. **先看**：首屏对准的是设计流程那一簇（入口 → 总控 → 两个 Agent → 验收）。滚轮往下，是三个环境窗口和「环境体检」节点。
2. **先跑**：点右上角「运行」。虚线会把执行中的边走一遍，节点依次亮起。
3. **再改**：把 DSH 的 `strict` 关掉，再跑一次——它和验收会重跑，其余命中缓存。这是节点级缓存最直观的样子。
4. **拆权限**：在检查器里把 WorkBuddy 的 `tools` 改成只剩 `read`，再跑。服务端会直接拒绝，理由写在节点上：`没有 write 权限，无法产出交付物`。
5. **连线**：从 `产物` 拖到 `文本` 端口——连不上，并告诉你类型不匹配。校验发生在连线那一刻，不是跑起来之后。

命令行验证也行：

```bash
npm run smoke                              # 跑主流程
FROM=n_health node scripts/smoke.mjs       # 只跑环境窗口那一簇
```

---

## 数据结构

一张图就是一个 `graph.json`，可以直接手动改、进版本库、做 diff。

```json
{
  "entry": "n_entry",
  "nodes": [
    {
      "id": "n_wb",
      "type": "agent",
      "position": { "x": 640, "y": 180 },
      "width": 392,
      "height": 300,
      "data": {
        "name": "WorkBuddy",
        "role": "规范 · 样式落地",
        "adapter": "openai",
        "tools": ["read", "write"],
        "strict": true
      }
    }
  ],
  "edges": [
    { "id": "e4", "source": "n_orch", "sourceHandle": "task1", "target": "n_wb", "targetHandle": "prompt" }
  ]
}
```

**端口类型**共四种，只有同类型能连：

| 类型 | 含义 | 谁能产出 | 谁能接收 |
|---|---|---|---|
| `text` | 任务描述 | 入口、总控 | 总控、Agent |
| `spec` | 规范条文 | 规范节点 | Agent、验收 |
| `artifact` | 交付物 | Agent、数据库、页面、接口 | 验收 |
| `verdict` | 判定结论 | 验收 | （终点） |

**工具白名单**七个：`plan` `dispatch` `read` `write` `shell` `build` `verify`。校验在 `execNode` 之前，越权直接抛 `POLICY`。

---

## 执行引擎

`server.mjs` 是一个零依赖的图执行器，700 行左右，没有框架。

```
POST /api/run  { from?, to? }
  ↓
拓扑排序（跳过不可达节点）
  ↓
逐节点：收集上游产物 → 算指纹 → 命中缓存则跳过 → 否则执行
  ↓
SSE 推送 node-start / node-done / run-done
```

- **指纹** = `sha(节点配置 + 上游产物 + 上游缓存键)`。改一个节点的参数，它和它的下游全部失效，其余留着。
- **部分重跑**：`{ from: "n_dsh" }` 从中间某个节点起跑，适合验证单个 Agent 的改动。
- **防环**：连边时做 DFS 检测，成环直接拒绝。
- **端口独占**：一个输入端口只收一条边，避免"到底用了哪个上游"的歧义。

### API

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/graph` | 取整张图 |
| GET | `/api/validate` | 校验（缺输入、不可达、悬空边） |
| POST | `/api/connect` | 建边（类型 + 成环 + 独占校验） |
| DELETE | `/api/edge?id=` | 删边 |
| PATCH | `/api/node` | 改节点数据（tools / strict / 地址…） |
| POST | `/api/add` | 新建节点（带默认尺寸） |
| DELETE | `/api/node?id=` | 删节点及相连边 |
| POST | `/api/entry` | 设置入口 |
| POST | `/api/run` | 执行（可指定 from / to） |
| GET | `/api/events` | SSE 事件流 |
| GET | `/api/db/tables?file=` | 列出表与行数 |
| POST | `/api/db/query` | 执行只读 SQL |
| POST | `/api/probe` | 代理 HTTP 探测 |
| DELETE | `/api/cache` | 清空节点缓存 |

---

## 它和 ComfyUI、Dify 分别是什么关系

|  | ComfyUI | Dify | Loom |
|---|---|---|---|
| 节点是什么 | 算子 | 预定义函数 | **一个 Agent / 一个真窗口** |
| 边传什么 | 类型化张量 | 变量引用 | 类型化文本、产物、判定 |
| 谁决定下一步 | 图的边 | 图的边 | 图的边 **+ 节点内部自主循环** |
| 人怎么介入 | 改参数重跑 | 改配置重跑 | **在窗口里直接动手** |
| 跑一次是什么 | 一次生成 | 一次批处理 | 一次协作 |

借了 ComfyUI 的**类型化端口 + 部分重跑 + 双视图**，借了 Dify 的**节点级 trace 思路**，不借它们的"跑完再看"——Loom 的前提是**人在环内**，你随时可以接管任何一个窗口。

一个刻意的取舍：**宏观确定，微观自主**。DAG 只约束节点之间的先后和产物流向，节点内部保留完整的 agent 循环（自己调工具、自己重试）。图因此可校验、可复现、可部分重跑，节点里还是活的。

---

## 现状

诚实清单。

**能用的**
- 图编辑器：拖拽、缩放、框选、缩略图、双击展开、尺寸持久化
- 类型化端口 + 连线校验 + 防环 + 端口独占
- 工具白名单的服务端强制拒绝
- 拓扑执行、节点级缓存、部分重跑、SSE 实时进度
- 数据库窗口（SQLite 只读，`SELECT`/`WITH` 之外全部拒绝）
- 页面窗口（真 iframe + 静态资源探测）
- 接口窗口（服务端代理，无 CORS 问题）
- 验收节点（段落检查 + 规范条目核对）
- 演示数据、演示页、命令行 smoke 脚本

**没做的，别指望**
- **Agent 节点目前是模拟执行**。`adapter: "openai"` 和 `"acp"` 只是字段，`execNode` 里没有真正的模型调用——它 sleep 一下，按模板生成一份带违规项的产物。这是下一步的第一优先级。
- **没有 PTY**。接 CLI 型 Agent（Claude Code、Codex）需要 `node-pty`。
- **数据库只支持 SQLite**。PostgreSQL / MySQL 要加驱动层。
- **页面窗口没有 console 抓取**。探测只能发现"没起来、资源 404、缺 title"，运行时 JS 报错看不见。
- **缓存和运行记录在内存里**，重启即失（`runs/` 目录留了位置，还没接上）。
- **没有多用户、没有权限隔离**。它是本地单人工具，服务只监听 `127.0.0.1`，请不要绑 `0.0.0.0`——`/api/probe` 会以你的身份发任意请求。

---

## 路线图

按我判断的优先级：

1. **真接 Agent**（OpenAI 兼容 adapter + ACP adapter）。这是把它从"演示"变成"能用"的唯一一步。
2. **PTY 终端节点**。CLI 型 Agent 的入口。
3. **运行快照可回放**。每次运行落盘，能翻回去看某个节点当时收到了什么。
4. **失败分支与重试**。现在节点失败只会阻塞下游。
5. **变量引用表达式**。目前端口传整块值，多字段产物时不够用。
6. **子图**。把「总控 + 三个 worker」折叠成一个可复用节点。

---

## 目录

```
agent-loom/
├── server.mjs           # 图校验 + 执行引擎 + 环境窗口后端（零依赖）
├── graph.json           # 图定义，可直接编辑
├── src/
│   ├── App.jsx          # 画布、顶栏、连线校验
│   ├── nodes/           # 自定义节点（agent / verify / browser / db / api）
│   ├── panels/          # 右侧检查器、运行日志
│   ├── lib/ports.js     # 端口类型与连线规则（前端侧）
│   └── theme.css        # 主题
├── demo/                # 演示页（给页面窗口预览用）
├── scripts/
│   ├── seed-db.mjs      # 生成演示库
│   └── smoke.mjs        # 命令行跑图
└── dev.db               # 演示库（npm run seed 生成，不入库）
```

---

## 参考

- [ComfyUI](https://github.com/comfyanonymous/ComfyUI) — 类型化端口、部分重跑、双视图
- [React Flow](https://github.com/xyflow/xyflow) — 画布与自定义节点
- [open-maestri](https://github.com/zlh-428/open-maestri) — 焦点仲裁、注入式通信的最初启发
- [Dify](https://github.com/langgenius/dify) — 节点级 trace 与变量引用的思路

---

Made by [君兮](https://github.com/JunXi1000)
