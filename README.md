# Loom · 织机

> 把多个 Agent、一个数据库、一个页面预览、一个接口测试、一个终端，放进**同一张可执行的数据流图**里。

不是又一个 Agent 聊天壳。Loom 的每个节点都是一件真实存在的东西——一个 Agent、一张表、一个正在渲染的网页、一个待验证的接口。你连好线，它按图执行；你点开某个窗口，直接在里面干活。

```
入口 → 总控 → ┬ WorkBuddy   ─┐
              └ DSH         ─┴→ 验收
数据库 / 页面 / 接口 / 终端 ────┘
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

## 五类窗口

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
| **终端** | 在服务端 spawn 一条本地命令（`claude -p` / `codex exec` / 任意命令），输出逐块贴到窗口里，随时能停 | 退出码、耗时、stdout 末尾；非零退出与超时记为违规 |

### CLI 终端窗口

CLI 型 Agent（Claude Code、Codex、Gemini CLI、任意本地脚本）没法走 HTTP，只能起进程。这个节点就是它们的入口：

- 命令里写 `{{prompt}}`，上游文本就拼进去；不写，提示词走 stdin（省掉一层 shell 引号转义）
- 窗口上有预设芯片，本机装没装一眼能看出来（点一下填命令）
- 输出是 NDJSON 流，边跑边贴；「停止」杀的是**进程树**，Windows 上 `taskkill /T`，不留孙进程
- 跑图时它把输出整理成标准产物（`## 产物` / `## 违规`），非零退出码直接判违规

一句诚实话：**这里没有 PTY**。直接敲 `claude` 进交互式 REPL 是不行的——那是 TUI，要 terminal emulation。能用的是 `claude -p`、`codex exec` 这类一次性命令，而这恰好也是流水线需要的形式。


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

1. **先看**：首屏对准的是设计流程那一簇（入口 → 总控 → 两个 Agent → 验收）。滚轮往下，是四个环境窗口（数据库 / 页面 / 接口 / 终端）和「环境体检」节点。
2. **先跑**：点右上角「运行」。虚线会把执行中的边走一遍，节点依次亮起。
3. **再改**：把 DSH 的 `strict` 关掉，再跑一次——它和验收会重跑，其余命中缓存。这是节点级缓存最直观的样子。
4. **拆权限**：在检查器里把 WorkBuddy 的 `tools` 改成只剩 `read`，再跑。服务端会直接拒绝，理由写在节点上：`没有 write 权限，无法产出交付物`。
5. **连线**：从 `产物` 拖到 `文本` 端口——连不上，并告诉你类型不匹配。校验发生在连线那一刻，不是跑起来之后。

命令行验证也行：

```bash
npm run smoke                              # 跑主流程
FROM=n_health node scripts/smoke.mjs       # 只跑环境窗口那一簇
node scripts/smoke-cli.mjs                 # 终端窗口的四类用例：喂词 / 非零退出 / 超时 / 空命令
```

---

## 接真模型

点开任意 Agent 节点，右侧检查器填三项就通：

| 字段 | 填什么 | 例子 |
|---|---|---|
| `baseUrl` | OpenAI 兼容端点，可不带 `/v1` | `http://127.0.0.1:11434/v1` |
| `model` | 模型名 | `deepseek-chat`、`qwen3`、`glm-5` |
| `apiKey` | 密钥，支持 `${ENV_NAME}` 引用 | `${DEEPSEEK_API_KEY}` |

**留空就走模拟**，所以你不配任何东西也能把 demo 跑通。一旦填了 `baseUrl`，它就开始真调模型，流式输出会以 `▍ 已经收到多少字` 的形式出现在运行日志里。

密钥写 `${...}` 的好处很实际：`graph.json` 是要进版本库的，明文密钥会被提交上去。

没有现成端点也能验证整条链路，项目自带一个假模型：

```bash
npm run mock            # 监听 7800，行为可预测
# 然后把节点 baseUrl 填成 http://127.0.0.1:7800/v1，model 随便填
```

这个假端点会**先返回一次 `ask_agent` 工具调用**，拿到结果后再流式吐出正文——正好把流式解析、工具循环、回填三条路都走一遍。

---

## Agent 互相派活

这是整套东西里最容易做错的部分，所以护栏写在服务端，不在提示词里。

一个 Agent 能拿到 `ask_agent` 工具的前提是：**它的工具白名单里有「派发」**。没有这个白名单，模型想派活也没有那个工具可调——`node-call` 事件数是 0，这是验证过的。

调用发生时画布上会真的动起来：目标节点亮起、标注「被 XX 叫走（第 N 层）」，跑完标「替 XX 跑完」，结果回填给发起方，发起方带着这份结果继续生成。

工具一共三个：

| 工具 | 作用 | 前提 |
|---|---|---|
| `ask_agent(agent, task)` | 同步派活，等对方做完拿结论 | 白名单含 `dispatch` |
| `read_artifact(node)` | 读本轮某个节点的产物全文 | 白名单含 `read` |
| `list_agents()` | 列出所有 Agent 的职责与工具 | 总是提供 |

三道护栏，全部实测过：

1. **链重入拒绝**。`A → B → A` 会被拦下，报「调用链里已经出现过 X」。链在递归时逐层累积，不是全局标记，所以 `A → B` 和 `C → B` 互不影响。
2. **深度上限**。默认 3 层，`MAX_DEPTH=1 node server.mjs` 可以调低来验证。到顶时报「请自己完成或交回给上游」。
3. **工具失败不打断整轮**。派活失败会把原因作为工具结果交回给模型，它能自己换策略——实测中模型收到「ACP 未实现」后仍然完成了自己的工作。

一个刻意的设计：**被调用的 Agent 不重新走图**。`ask_agent` 是发起方的一次内部调用，不会触发对方的下游节点。否则一次派活会引发半张图重跑，成本和语义都失控。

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
| `artifact` | 交付物 | Agent、数据库、页面、接口、终端 | 验收 |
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
| GET | `/api/cli/which` | 探测本机有没有 claude / codex / gemini / ollama |
| POST | `/api/cli/run` | 起一条本地命令，NDJSON 流式返回 stdout / stderr / 退出码 |
| POST | `/api/cli/kill` | 按运行 id 杀掉进程树 |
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
- **真接模型**：OpenAI 兼容协议，流式解析，DeepSeek / Ollama / vLLM / WorkBuddy shim 都能接
- **Agent 互派**：模型自己用 `ask_agent` 把活交给另一个节点，结果回填后继续，带三道护栏
- 数据库窗口（SQLite 只读，`SELECT`/`WITH` 之外全部拒绝）
- 页面窗口（真 iframe + 静态资源探测）
- 接口窗口（服务端代理，无 CORS 问题）
- **终端窗口**：spawn 本地命令，NDJSON 流式输出，杀进程树，非零退出记违规；`claude -p` / `codex exec` 实测可跑
- 验收节点（段落检查 + 规范条目核对，兼容自由格式产物）
- 演示数据、演示页、命令行 smoke 脚本、假模型端点

**没做的，别指望**
- **没有 PTY**。终端窗口吃的是 `claude -p` 这类一次性命令；交互式 TUI（直接敲 `claude` 进 REPL、`vim`）起不来，要它得接 `node-pty` + conpty。
- **ACP 适配器是空的**。`adapter: "acp"` 目前只会走模拟产出并提示一句；真接要走 JSON-RPC 握手，属于独立一轮。现在接 CLI 型 Agent 请用终端窗口。
- **数据库只支持 SQLite**。PostgreSQL / MySQL 要加驱动层。
- **页面窗口没有 console 抓取**。探测只能发现"没起来、资源 404、缺 title"，运行时 JS 报错看不见。
- **缓存和运行记录在内存里**，重启即失（`runs/` 目录留了位置，还没接上）。
- **终端窗口不解析结构化输出**。它把 stdout 当一段文本，claude/codex 的 JSON 输出要你自己在命令里 `| jq` 收窄。
- **没有多用户、没有权限隔离**。它是本地单人工具，服务只监听 `127.0.0.1`，请不要绑 `0.0.0.0`——`/api/probe` 和 `/api/cli/run` 都会以你的身份执行任意东西。

---

## 路线图

1. ~~**真接 Agent**~~（OpenAI 兼容已完成；CLI 走终端窗口，ACP 待做）
2. ~~**CLI 终端节点**~~（无 PTY 版本已完成；真 PTY 另算一轮）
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
│   ├── nodes/           # 自定义节点（agent / verify / browser / db / api / cli）
│   ├── panels/          # 右侧检查器、运行日志
│   ├── lib/ports.js     # 端口类型与连线规则（前端侧）
│   └── theme.css        # 主题
├── demo/                # 演示页（给页面窗口预览用）
├── scripts/
│   ├── seed-db.mjs      # 生成演示库
│   ├── mock-openai.mjs  # 假模型端点，用来验证流式与工具循环
│   ├── smoke-cli.mjs    # 终端窗口接口自测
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
