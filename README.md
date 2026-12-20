# dsh-context-layers

`dsh-context-layers` 把 DeepSeek Harness 原有的整段压缩摘要替换成分层检查点：

- **summary**：被移除的历史中发生了什么
- **notes**：需要长期保留的事实、决定、路径、错误、未决问题
- **task**：当前目标、进度、下一步、完成标准与边界
- **recent**：最近 `retainTurns` 个真实用户轮次原样保留在对话中

检查点是通过 DSH 压缩接口生成的普通用户消息。会话日志仍然保留所有原始事件。

安装插件包后，分层压缩会自动应用到四个内置预设（`standard`、`ptc`、`minimal`、`cordis`），不需要另选预设。适用于 DSH `0.2.2-rc.5`。

## 分层布局

```text
[system prompt / persona / rules / tools]
[older history]  ->  <context-checkpoint>
                        <context-summary>...</context-summary>
                        <context-notes>...</context-notes>
                        <context-task>...</context-task>
                      </context-checkpoint>
[最后 N 个完整用户轮次]
[当前轮次的任务卡（安装配套插件时）]
[当前用户轮次]
```

`retainTurns` 统计真正开启新轮次的用户侧消息：直接输入（`source.kind === "user"`），以及从 `next-turn` 队列开启轮次的 goal 继续轮次和 schedule 提醒。通过 `next-step` 注入的运行时上下文、技能目录、时间上下文、任务卡和 schedule 变更通知不占用保留额度。

## 功能

- 上下文压力达到阈值时，压缩旧历史并保留最近用户轮次原文。
- 每个真实用户轮次结束、Agent 空闲后，在后台把最近 `retainTurns` 轮之前的新增历史压成检查点；默认开启，按空闲等待和最小间隔限频。
- 需要保留的最近轮次本身过大时，改用有 token 上限的近期尾部。
- 模型返回 context-overflow 时，用同样格式压缩并让 Agent 循环重试。
- 手动 `/compact` 使用同样的分层格式。
- 上一份分层检查点，或切换到本插件之前由内置压缩生成的 `<compacted-summary>` 旧检查点，都会重新传给摘要模型，并合并成新的分层检查点。
- 任务卡消息（`source.kind === "task-card"`）不参与摘要，当前轮的任务卡不会变成长期历史。
- 摘要格式错误或缺失时会拒绝提交，原上下文保持不变。

## 配置

```yaml
- id: compaction
  name: cordis:group
  group: true
  isolate:
    compaction: true
    toolResultPruner: true
  config:
    - id: context-layers
      name: dsh-context-layers
      config:
        auto: true
        thresholdRatio: 0.8
        retainTurns: 2
        fallbackRetainTokens: 8192
        maxTokens: 65536
        headroomTokens: 65536
        defaultContextWindow: 1048576
        maxCompactionRetries: 1
        maxOverflowRetries: 1
        background: true
        backgroundIdleDelayMs: 30000
        backgroundMinIntervalMs: 300000
        backgroundIncludeSubagents: false
        # summarizationProvider: deepseek-account
        # summarizationModel: deepseek-flash
    - id: command-compact
      name: '@deepseek-ai/dsh-command-compact'
    - id: tool-result-pruner
      name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
      config:
        thresholdChars: 8192
        headChars: 4096
        tailChars: 1024
```

自动预设覆盖不会给这一行添加 `config` 块，因此使用下表默认值。要修改某个预设的默认值，可以再次覆盖该预设并补上 `config` 块，或者在自定义预设中使用这个分组。

| 字段 | 默认值 | 含义 |
|---|---:|---|
| `auto` | `true` | 注册压力压缩和上下文溢出处理 |
| `thresholdRatio` | `0.8` | 达到模型上下文窗口的该比例时开始压缩 |
| `retainTurns` | `2` | 原样保留最近 N 个真实用户轮次 |
| `fallbackRetainTokens` | `8192` | 近期尾部回退的 token 预算；同时不超过实测上下文的 25% |
| `maxTokens` | `65536` | 摘要模型回复的最大 token 数；与内置压缩的默认预算一致，避免摘要和推理被截断 |
| `headroomTokens` | `65536` | 压力阈值保留的额外安全余量；与内置压缩的默认值一致 |
| `defaultContextWindow` | `1048576` | 适配器没有声明上下文窗口时使用的值 |
| `maxCompactionRetries` | `1` | 按轮次保留压缩后，额外进行近期尾部压缩的次数 |
| `maxOverflowRetries` | `1` | 模型确认上下文溢出后的重试次数 |
| `background` | `true` | 注册空闲后台整理；设置为 `false` 可关闭 |
| `backgroundIdleDelayMs` | `30000` | 轮次结束进入空闲后，等待多久再开始后台整理 |
| `backgroundMinIntervalMs` | `300000` | 同一个 Agent 两次后台整理之间的最小间隔 |
| `backgroundIncludeSubagents` | `false` | 是否也为 `origin: "subagent"` 的会话运行后台整理 |

`summarizationProvider` 和 `summarizationModel` 必须同时设置。它们默认使用当前会话实际路由的模型，然后使用 Agent 配置的模型。

压力阈值是 `min(contextWindow * thresholdRatio, contextWindow - reserved - headroomTokens)`。默认 `headroomTokens` 为 65536，与内置 compaction-basic 一致。如果小窗口模型的 `contextWindow - reserved` 不大于 headroom，会没有压力预算；这时应调低 `headroomTokens`，或确认适配器已声明正确的 `contextWindow`。1M 窗口且预留 8K 时，阈值是 838,860；128K 窗口、预留 8K 时是 57,344。

后台整理只在 Agent 真正空闲、且最近一份检查点之后出现了新的真实用户消息时运行。它只按 `retainTurns` 选择检查点之前的旧历史，不会为了凑够 token 而吃掉最近保留的轮次。新的用户轮次会取消尚未触发的空闲定时器；如果摘要请求已经开始，新输入会等待这次后台 maintenance 结束。待压缩范围少于 256 个 token 时会直接跳过，避免为了极短片段调用摘要模型却生成更大的检查点；这时 `/compact` 会返回 `No compactable history yet.`。

## 安装到 DSH

这个包是一个 **Host 插件包**，并且必须是当前上下文中唯一的压缩引擎。它不能和 `@deepseek-ai/dsh-compaction-basic` 同时运行在同一个上下文。

安装后，它会替换所有内置预设中的原压缩后端：

- `standard`
- `ptc`
- `minimal`
- `cordis`

### 自动生效方式

DSH Desktop 和 Web 把压缩放在每个 Agent 预设隔离的 `compaction` 分组里，不存在一个能服务预设隔离服务的根级开关。因此这个插件包会覆盖四个内置的 `@deepseek-ai/dsh-agent-preset` 声明，把每个预设分组中的 `@deepseek-ai/dsh-compaction-basic` 替换为 `dsh-context-layers`。不会新增单独的预设，也不需要手动编辑预设。

根级的 `context-layers` 行仍然以 `disabled` 插入。它只适用于没有预设的 profile：在这种情况下启用 `context-layers`，同时禁用根级的 `@deepseek-ai/dsh-compaction-basic`，绝不能同时运行两个引擎。

### 生效范围和限制

- 只对使用这四个内置预设的新会话生效。已有会话保持启动时的预设版本。安装后请打开新会话；如果宿主提示需要新的模块版本，请重启 DSH。
- 用户创建或覆盖的自定义预设不会被自动发现或修改。要启用，需要在它们的 `compaction` 分组中用 `dsh-context-layers` 替换 `compaction-basic`。
- profile 自己的 `cordis.patch.yml` 中的预设覆盖（例如 Web 预设编辑器保存的）会在插件包之后应用，优先级更高。如果你保留这样的覆盖，请把 `dsh-context-layers` 合并进去。
- 预设覆盖会替换完整的 `config.plugins` 列表。因为 DSH 不会合并子行，生成的覆盖文件会重述内置预设的完整列表。这些覆盖绑定于 DSH `0.2.2-rc.5` 的内置预设。
- 卸载插件包后，下次加载会恢复内置预设。

### DSH 升级后更新

在 DSH 升级后，用新安装的 DSH 运行时重新生成覆盖文件：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/generate-preset-overrides.mjs
```

检查生成的 `cordis.patch.yml`，然后重新安装插件包。如果内置预设新增或删除了插件行，重新生成的覆盖文件会同步变化。

## 检查点约定

其他插件可以读取最近一次检查点的 `<context-task>` 部分。配套的任务卡插件会读取这一节并生成当前轮次的任务卡。标签格式由 `<context-checkpoint>` 上的 `version` 属性标识。

原始 DSH 会话事件仍然是事实来源；这个插件不新增会话事件类型。

## 已知限制

- 用户轮次判定依赖会话日志里的 `next-turn` 入队记录：`source.kind === "user"` 的直接输入，以及真正从 `next-turn` 入队并开启轮次的 goal/schedule 等消息会计入；仅通过 `next-step` 注入的消息不会计入。如果某个通道绕过了标准入队记录，它的轮次可能无法被识别。
- 摘要指令目前使用中文，非中文会话的检查点也会被要求用中文书写；XML 标签和空节占位符是跨插件契约的一部分。
- 如果单个轮次本身就超过上下文窗口，保留整个轮次无法让它装下。token 尾部回退会处理这种情况，但可能会在工具调用安全的边界处切分该轮。
- 不支持在模型切换时触发压力压缩。
- 不做跨会话记忆。长期事实请通过 DSH 指令、技能或单独的记忆插件保存。
- 摘要请求是一次额外的模型调用。后台整理会按轮次空闲后主动发起摘要，默认最多每 5 分钟一次；接受不了额外调用时请设置 `background: false` 或调大 `backgroundMinIntervalMs`。
- 如果模型无法生成合法的分层检查点，压缩会失败，不会提交格式错误的检查点。

## 开发

```sh
pnpm install
pnpm test
```

测试覆盖分层解析、按用户轮次、next-turn 与 next-step 注入的区分、goal/schedule 轮次、按 token 的选择、headroom 压力阈值、手动压缩、过短范围的跳过、自动压力压缩、空闲后台整理及其限频、上一份检查点合并、模型确认的上下文溢出恢复、摘要事件的 llmStreamCall 标记，以及针对四个内置预设生成的覆盖文件。

`src/region.js` 中的持久化事务遵循 `@deepseek-ai/dsh-compaction-basic` 的 DSH 压缩约定（MIT）。
