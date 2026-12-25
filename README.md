# Worker Tree

## 1. 插件简介

Worker Tree 在 Orca 右侧边栏提供「工作区与 Worker」面板。每个工作区是一组，组内列出本机仍可核实的 Worker 会话。

### 1.1 工作区范围与筛选

聚焦 Bot 主聊天或其子工作区时，面板自动跟随当前 Bot，显示它名下的工作区并隐藏 Bot 自身的聊天节点。聚焦独立工作区时，面板显示独立工作区。打开「显示全部 Bot 工作区」可查看所有符合条件的本机工作区。已归档或远程工作区会被过滤。

搜索支持工作区、会话、Agent 类型、状态和派发模型，并可与状态筛选及「仅已确认派发」一起使用。非空组默认展开，可选择显示空工作区。全量视图、空组显示和折叠状态由插件保存。

### 1.2 状态更新与模型回填

面板打开时，Worker 监听工作区和 Agent 状态事件，并定期刷新本机清单。Orca 重启后，插件从本机持久化派发记录回填模型，按工作区、会话 UUID 和 Agent 类型核实匹配。模型依次取派发记录中的 runtime、effective、configured 和 provider 投影。证据不足时显示「模型未知」。这些字段反映派发时的配置。

面板按稳定键复用工作区和 Worker 的 DOM 节点，局部更新变化的内容或位置。只有读取时间变化时，Worker 发送轻量读时通知，面板只更新时间显示。

### 1.3 拖拽排序与右键菜单

拖动整行或左侧手柄可排序。基于 Pointer Events 的拖拽会显示插入位置，同级行平滑让位，靠近列表边缘时自动滚动，按 `Esc` 可取消。工作区顺序按 Bot、独立或全量视图保存，Worker 只能在所属工作区内排序。

双击行或使用右键菜单可打开相应工作区或 Worker。「打开 Worker」会优先定位可核验的终端。右键 Worker 后选择「添加到聊天」，可将一行编排引用复制到剪贴板，再按 `Ctrl+V` 粘贴到目标聊天。引用包含工作区、Worker、Agent、模型和状态，并附上已核实的派发 ID，或在缺少该 ID 时附上会话 UUID。

## 2. 环境要求

- Windows 和 Orca 1.4.321 或更高版本。
- Orca 可访问本机的 `orca.exe`。插件源码使用 TypeScript 和 Orca 提供的 API，无第三方依赖，无需 `npm install` 或单独构建。

## 3. 安装与启用

### 3.1 从 Git 仓库安装

```powershell
orca plugin install https://github.com/xiaoxin179/orca-worker-tree.git
```

### 3.2 从本地目录安装或开发加载

在含有 `orca-plugin.json` 的目录执行其一。开发加载会监听本地文件变更，由 Orca 自动重载。

```powershell
orca plugin install .
orca plugin dev load .
```

### 3.3 审批权限与打开面板

首次执行时，Orca 返回 `approval_required`，列出插件请求的权限及带 `--approve <指纹>` 的重试命令。确认来源、代码和权限后，执行 Orca 给出的命令。指纹绑定插件内容和权限，遇到 `approval_stale` 时，以新提示中的指纹为准。插件启用后，在右侧边栏打开「工作区与 Worker」。

## 4. 在其他电脑上配置 Orca CLI

`src/sources.ts` 优先读取 Orca 进程继承的 `ORCA_CLI_COMMAND`。值须为现有 `orca.exe` 的绝对路径，文件名核验通过后才会执行。默认回退路径为 `C:\app\codeAgentApp\Orca\resources\bin\orca.exe`。

如果本机安装在其他目录，在 Windows 用户环境变量中将 `ORCA_CLI_COMMAND` 设置为实际的 `orca.exe` 路径，再重启 Orca，使新进程读取配置。示例值如下。

```text
D:\Apps\Orca\resources\bin\orca.exe
```

## 5. 权限与数据处理

| 执行模式或权限 | 用途 |
| --- | --- |
| `trusted-worker` | 在本机调用 Orca CLI 只读命令。面板剪贴板接口不可用时，应用户点击将引用写入 Windows 剪贴板。 |
| `workspace:read` | 读取工作区映射并监听工作区变更。 |
| `agent:read` | 读取会话标题和状态，核验跳转目标。 |
| `workspace:write` | 响应用户操作，打开对应工作区或定位可核验的终端。 |
| `storage:own` | 保存工作区与 Worker 排序、折叠状态、全量视图和空组显示偏好。 |

CLI 调用限定在本机，使用固定子命令、独立参数、环境变量白名单和输出限额。面板只接收经过校验的白名单字段。插件不读取私有对话文件，不保存 CLI 原始输出，不向外部服务传输数据。HTML 面板在 Orca 隔离框架中使用本地资源和 Orca 主题变量。

## 6. Orca 1.4.321 平台限制

- Orca 未提供 `chat.focus`。打开结构化聊天行，或无法定位终端时，插件会打开核验通过的工作区，由用户手动选择对应会话。工作区映射无法核验时，面板会停用相关跳转。
- Orca 未提供聊天输入框写入接口。「添加到聊天」将引用写入剪贴板，由用户按 `Ctrl+V` 粘贴。
- 列表截断、CLI 暂不可用或派发模型证据不足时，面板显示相应提示。

## 7. 本地验证

在插件目录使用 Orca CLI 验证清单与运行测试。

```powershell
orca plugin validate . --json
orca plugin test . --json
```

如需在编辑器中补全 Orca API 类型，执行 `orca plugin types .` 生成 `.orca/types`。开发加载时 Orca 也会刷新这些类型。
