# dsh-context-layers

`dsh-context-layers` 把 DeepSeek Harness 原有的整段压缩摘要替换成分层检查点：

- **summary**：被移除的历史中发生了什么
- **notes**：需要长期保留的事实、决定、路径、错误、未决问题
- **task**：截至被压缩历史末尾的交接说明，不是当前任务或授权
- **recent**：最近 `retainTurns` 个真实用户轮次原样保留在对话中

检查点是通过 DSH 压缩接口生成的普通用户消息。会话日志仍然保留所有原始事件。

适配 DSH `0.3.0-rc.5`。安装后应用到五个内置预设（`standard`、`chat`、`ptc`、`minimal`、`cordis`）的新 Agent；不覆盖已经运行的 Agent。

## 分层布局

```text
[system prompt / persona / rules / tools]
[older history]  ->  <context-checkpoint>
                        <context-summary>...</context-summary>
                        <context-notes>...</context-notes>
                        <context-task>...</context-task>
                      </context-checkpoint>
[最后 N 个完整用户轮次]
[最新输入 + 可选任务卡与工作现场快照]
```

`retainTurns` 统计开启轮次的用户侧消息，包括从 `next-turn` 领取的直接输入、goal 继续轮次和 schedule 提醒。轮内追加指令、运行时上下文、任务卡和 schedule 变更通知不另外占用保留额度。如果直接输入通过 `next-step` 唤醒空闲 Agent 且没有 `next-turn` 消息，该轮仍计一次。日志没有对应的队列领取记录时，才按 `source.kind === "user"` 识别直接输入。

## 功能

- 上下文压力达到阈值时，压缩旧历史并保留最近用户轮次原文。
- Agent 空闲后检查后台整理收益；短会话、新增旧历史不足或估算净节省过小不调用模型。
- 需要保留的最近轮次本身过大时，改用有 token 上限的近期尾部。
- 模型返回 context-overflow 时，用同样格式压缩并让 Agent 循环重试。
- 手动 `/compact` 使用同样的分层格式。
- 上一份分层检查点，或切换到本插件之前由内置压缩生成的 `<compacted-summary>` 旧检查点，都会重新传给摘要模型，并合并成新的分层检查点。
- 切换模型前按目标窗口和已领取的输入预检。需要压缩时，默认用最后成功回答的模型生成摘要；无法适配时中止切换前的请求，不消费已领取输入。
- 任务卡和工作现场快照不参与摘要。
- 摘要格式错误或缺失时会拒绝提交，原上下文保持不变。

## 压缩后接着工作

下一次有真实工作时，从日志恢复被压掉的最近文件引用（至多五个）和可识别的验证结果（至多三个），并在作业服务可用时附上本会话仍运行或正在停止的作业编号。只提供引用和历史结果，不重读文件、不重跑命令、不承诺结果仍有效，也不会凭历史宣布某作业正在运行。只有已记录的原生文件工具结果和支持的简单 Shell 验证命令才会被识别；不能从任意工具或脚本推断文件变更。

### 独立记录约束与决策

在直接用户消息中，用独立一行登记；下例去掉代码围栏后发送。`key` 以小写英文字母开头，最多 32 位，后续可用小写字母、数字、下划线或连字符；最多 16 条，每条值最多 180 字符。用同一个键覆盖，用 `forget` 撤销。

```text
@context constraint no-publish: 不发布，不推送
@context decision retention: 保留最近两个真实用户轮次
@context decision retention: 改为保留最近三个轮次
@context forget retention
```

记录带原用户消息 ID（旧日志可用事件序号），从会话日志重建，不靠模型反复摘要。不自动提取普通对话里的约束；引用、围栏代码示例、工具输出和摘要不登记。它是模型可见的会话背景，并非授权策略。撤销会更新当前列表，不会删除原始日志或其他历史消息。切换会话工作区时清空该列表及文件/验证快照，不跨独立会话共享。

## 上下文策略（P2.0）

在左侧栏打开「设置 → 分层上下文」，可以选择**全局默认**的上下文模式、恢复范围和压缩模型。选择后立即保存，不需要打开会话。手动 `/compact` 和自动压缩共用这里选定的模型，不改变聊天模型；选择「使用默认压缩路由」后，恢复引擎原有的路由（优先使用引擎配置指定的摘要模型，否则使用既有会话路由）。

选择「当前会话模型」时，每次压缩都跟随被压缩会话最新选定的聊天模型，刚切换模型也不必等它先回复。也可直接从目录指定固定的压缩模型。

输入框旁的模型菜单保留「上下文策略」快捷入口，用于设置当前会话和已注册工作区。第一排选择上下文模式，第二排选择恢复范围，点选即保存。如需恢复当前会话的继承关系，可用 `/context-policy inherit`。优先级为 **会话覆盖 > 注册工作区默认 > 全局默认**；未更改时，全局默认是标准＋当前会话。设置保存在 DSH 本地，重启保留。工作区归属以会话初始目录对应的注册工作区为准，不随临时工具目录改变。

| 档位 | 对话软预算 | 轮次保留目标 | 后台整理 | 配套任务卡 |
|---|---:|---:|---|---|
| 轻量 | 16K | 1 | 关闭 | 有直接文本时不重复发卡，必要时补短卡 |
| 标准 | 64K | 2（可配置） | 达到门槛才运行 | 标准 |
| 深度 | 128K | 4 | 达到门槛才运行 | 默认允许更长的卡片 |

软预算是整理旧内容的阈值，计算对话正文、工具结果等内容，不计系统消息、工具定义或本次回复预留；如果没有足够的旧历史可压缩，允许超过软预算。模型窗口预检、溢出恢复和手动 `/compact` 仍独立工作。选择「临时」会停止自动添加工作现场和显式决定的恢复卡；不清除已在上下文里的内容，也不是无痕会话。需要与主任务隔离时，请新建会话。预留的「工作区」恢复范围不在菜单显示，旧配置仍可读取，行为同「当前会话」。工作区默认策略只共享偏好，不跨会话共享聊天或记忆。

也可以用 `/context-policy status`、`/context-policy set light temporary`、`/context-policy inherit`、`/context-policy default standard session` 和 `/context-policy default-reset`。手动命令在聊天中显示策略摘要；面板操作只在面板内反馈。两者都不启动模型轮次。DSH 仍在会话日志中记录命令参数和结果，面板请求带 `--panel` 标记。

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
      name: dsh-context-layers/engine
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
        backgroundPressureRatio: 0.5
        backgroundMinNewTokens: 4096
        backgroundMinSavingsTokens: 2048
        backgroundSummaryMaxTokens: 2048
        restoreWorkspace: true
        rememberDecisions: true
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
| `maxTokens` | `65536` | 摘要输出上限，还会按摘要模型的默认输出额度和窗口余量下调 |
| `headroomTokens` | `65536` | 压力阈值保留的额外安全余量；与内置压缩的默认值一致 |
| `defaultContextWindow` | `1048576` | 适配器没有声明上下文窗口时使用的值 |
| `maxCompactionRetries` | `1` | 按轮次保留压缩后，额外进行近期尾部压缩的次数 |
| `maxOverflowRetries` | `1` | 模型确认上下文溢出后的重试次数 |
| `background` | `true` | 注册空闲后台整理；设置为 `false` 可关闭 |
| `backgroundIdleDelayMs` | `30000` | 轮次结束进入空闲后，等待多久再开始后台整理 |
| `backgroundTimeoutMs` | `120000` | 后台摘要提交前的超时（毫秒），不影响手动压缩或自动压力压缩 |
| `backgroundMinIntervalMs` | `300000` | 同一个 Agent 两次后台整理之间的最小间隔 |
| `backgroundIncludeSubagents` | `false` | 是否也为 `origin: "subagent"` 的会话运行后台整理 |
| `backgroundPressureRatio` | `0.5` | 至少达到正常压力阈值的此比例才启动后台摘要；`0` 跳过该项门槛 |
| `backgroundMinNewTokens` | `4096` | 选中范围内新增可压缩内容门槛，不计旧检查点和生成的上下文卡 |
| `backgroundMinSavingsTokens` | `2048` | 预估以及提交前验证的最低节省量 |
| `backgroundSummaryMaxTokens` | `2048` | 仅后台摘要使用的附加输出上限 |
| `restoreWorkspace` | `true` | 压缩后恢复工作引用，不额外调用模型 |
| `rememberDecisions` | `true` | 从人类显式的 `@context` 指令维护会话记录 |

设置页选定的压缩模型优先于引擎的 `summarizationProvider` 和 `summarizationModel`。两个引擎字段必须成对设置；两处都未指定模型时，依次使用最后成功回答的模型、最新请求路由和 Agent 配置的模型。

压力阈值是 `min(contextWindow * thresholdRatio, contextWindow - reserved - headroomTokens)`。默认 `headroomTokens` 为 65536；窗口扣除回复预算后不足以容纳这个默认余量时，余量改为剩余空间的 10%。1M 窗口且预留 8K 时，阈值是 838,860；128K 窗口、预留 8K 时是 57,344。

后台整理只在 Agent 真正空闲、且最近一份检查点之后出现了新的真实用户消息时运行。它只按 `retainTurns` 选择旧历史，不会为了凑够 token 而吃掉最近保留的轮次。新输入入队或超时会取消尚未提交的后台摘要，迟到的结果不会写入。已开始的提交和持久化仍会完成。手动 `/compact` 不受后台取消机制影响。待压缩范围少于 256 个 token 时会直接跳过，这时 `/compact` 会返回 `No compactable history yet.`。

后台估算先扣除摘要输出上限和 128 token 的检查点开销，再判断是否值得调用。提交前再次检查实际估算节省量。它是保守的 token 估算，不是缓存命中率或账单预测。

摘要请求按目标模型估算系统消息、工具、所选历史和整理指令的成本。若剩余额度不足 `min(256, maxTokens)`，不发起该请求。估算并非服务商的精确计数。自动压力压缩遇到预算不足、模型报告超窗或输出截断时，会尝试更短且不拆分工具调用的前缀；摘要不够小时可按 token 重新选区。额外尝试受 `maxCompactionRetries` 限制，取消、内容变化和提交失败不触发该回退。

## 安装到 DSH

这个包是一个 **Host 插件包**，并且必须是当前上下文中唯一的压缩引擎。它不能和 `@deepseek-ai/dsh-compaction-basic` 同时运行在同一个上下文。

安装后，它会替换所有内置预设中的原压缩后端：

- `standard`
- `chat`
- `ptc`
- `minimal`
- `cordis`

### 自动生效方式

DSH Desktop 和 Web 把压缩放在每个 Agent 预设隔离的 `compaction` 分组里。此包覆盖上述五个内置预设，把各自的 `@deepseek-ai/dsh-compaction-basic` 换为 `dsh-context-layers/engine`，保留新版其他工具与服务。不新增预设。

根级 `context-layers-policy` 行负责偏好存储、用户命令和 GUI。根级的可选引擎 `context-layers` 行仍以 `disabled` 插入；仅在不使用预设且已禁用根级内置压缩时启用它。

### 生效范围和限制

- 只对使用这些内置预设的新 Agent 生效；验证时请打开新会话。如果插件管理器提示待重载，先按提示完成重载。
- 用户创建或覆盖的自定义预设不会被自动修改。要启用，需要在 `compaction` 分组中使用 `dsh-context-layers/engine`。如果自定义预设仍指向旧的包根 `dsh-context-layers`，也请改为 `/engine`。
- profile 自己的 `cordis.patch.yml` 中的预设覆盖（例如 Web 预设编辑器保存的）会在插件包之后应用，优先级更高。
- 预设覆盖会替换完整的 `config.plugins` 列表，随 DSH 版本变化需重新生成和验证。当前从 `0.3.0-rc.5` 生成。
- 卸载插件包后，下次加载会恢复内置预设。

### DSH 升级后更新

在 DSH 升级后，用新安装的 DSH 运行时重新生成覆盖文件：

```sh
ELECTRON_RUN_AS_NODE=1 "$DSH_NODE_EXECUTABLE" scripts/generate-preset-overrides.mjs
```

检查生成的 `cordis.patch.yml`，然后重新安装插件包。如果内置预设新增或删除了插件行，重新生成的覆盖文件会同步变化。

## 检查点约定

兼容读取旧 `<context-task>`，但只当成历史交接。配套任务卡基于当前输入和此后写入的待办生成，不读取旧 task 作为当前任务。标签格式由 `<context-checkpoint>` 上的 `version` 属性标识。

原始 DSH 会话事件仍然是事实来源；这个插件不新增会话事件类型。

## 已知限制

- 用户轮次判定依赖会话日志里的队列领取记录。绕过标准队列的消息只能按来源识别，可能无法区分开启新轮和轮内追加。
- 摘要指令目前使用中文，非中文会话的检查点也会被要求用中文书写；XML 标签和空节占位符是跨插件契约的一部分。
- 如果单个轮次本身就超过上下文窗口，保留整个轮次无法让它装下。token 尾部回退会处理这种情况，但可能会在工具调用安全的边界处切分该轮。
- 不做跨会话记忆。长期事实请通过 DSH 指令、技能或单独的记忆插件保存。
- 摘要会额外调用模型，不足收益时不会主动发起；不希望自动发起后台摘要时设置 `background: false`。
- 如果模型无法生成合法的分层检查点，压缩会失败，不会提交格式错误的检查点。

## 开发

```sh
pnpm install --frozen-lockfile
pnpm check
pnpm test
```

离线测试覆盖分层解析、会话事件、切换模型、后台收益门槛与取消、压缩后恢复、独立记录更正撤销和五个内置预设覆盖，使用模拟模型，不产生真实 API 调用。

`src/region.js` 中的持久化事务遵循 `@deepseek-ai/dsh-compaction-basic` 的 DSH 压缩约定（MIT）。
