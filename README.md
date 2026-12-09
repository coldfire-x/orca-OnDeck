# On Deck

**On Deck**（`v0.1.0`）是一款运行在 Orca 右侧栏的轻量化草稿停放插件。当 agent 正在执行任务时，你可以随时把脑中想到的下一条指令或补充信息写进顶部输入框或停放到列表中，等需要时一键复制并粘贴到聊天输入框、终端等任意位置。

> **范围说明**：MVP 版本仅提供「停放」与「复制」，**不会**自动发送消息给 agent，也**不会**向终端注入输入。

## 功能概览

- **顶部常驻输入框**：输入后约 1 秒自动保存到插件私有存储，即使不点击「停放」或关闭右侧栏、重启 Orca 也不会丢失；点击「停放」后去除末尾空白并置顶加入列表（单条上限 5,000 字）。
- **一键复制与标记**：点击「复制」将草稿原文（含中文、emoji、换行）写入系统剪贴板；复制后草稿保留在原处并标记「已复制」，可随时点击「清除已复制」批量清理。若系统剪贴板调用失败，卡片自动展开并提示使用 `⌘A`、`⌘C` 手动复制。
- **编辑、删除与恢复**：点击草稿即可原位编辑（不改变停放顺序，自动清除「已复制」标记；清空并收起则直接移除）；删除与「清除已复制」均支持单步「撤销」，并进入默认收起的「最近删除」（保留最近 20 条，重启不丢，可一键恢复）。若两个窗口同时编辑同一草稿，以最后一次写入为准，另一窗口保存时可能会覆盖本窗口 1 秒自动保存窗口内尚未保存的输入。
- **状态栏提醒**：状态栏实时显示 `N on deck`（统计停放中条数，含已复制；0 条时仅显示 `✎` 图标），悬停展示最新一条草稿预览；点击图标或运行命令 `On Deck: 打开`（`ondeck.open`）即可在右侧栏打开面板。
- **双语界面**：面板按 Orca 界面语言（`env.locale`）、worker 按系统语言自动切换中文 / 英文；`On Deck` 与 `N on deck` 保持原文不翻译。

## 权限与安全说明

> **⚠️ 明文存储提醒**：草稿明文存放在插件私有存储中，请不要在草稿里放密码、token 或密钥。（Do not store passwords, tokens, or secrets in drafts.）

- **唯一声明权限**：`orca-plugin.json` 仅声明 `storage:own`（用于读写插件私有存储中的 `compose` 与 `drafts`）；不申请 `terminal:send`、`agent:read`、`workspace:read`、`workspace:write`、`notifications:show`，不注册任何 `keybindings`、`events`、`hooks` 或 `settings`。
- **职责隔离**：面板是 `compose` 与 `drafts` 的唯一写者；后台 worker 只读 `drafts` 并监听变更以刷新状态栏，不执行任何存储写入。读取出错时面板禁止写入，遇到损坏数据会先原样备份到 `<key>.backup.<时间戳>` 后再恢复为空。
- **受控子进程（`trusted-worker`）**：插件以 Orca `trusted-worker` 模式运行，代码中仅调用两个写死路径与参数的子进程，且**不经过 shell**：
  1. `/usr/bin/pbcopy`：仅通过 UTF-8 `stdin` 传递草稿文本，显式设置 `LANG=en_US.UTF-8` 与 `LC_CTYPE=UTF-8`，超时 3 秒。
  2. `<Orca.app>/Contents/Resources/bin/orca plugin open <key> --panel drafts --json`：由 `process.execPath` 推导 Orca 安装包内自带 CLI，超时 5 秒。
- **零外部依赖与零外联**：不联网，不读写插件私有存储以外的任何文件，日志仅记录错误码与文本长度（不含草稿正文）；无 `package.json`、零运行时第三方依赖、无 `postinstall` 脚本。

## 安装与批准

本插件面向本地目录安装（适用 Orca `>=1.4.301`），仅需在安装时由本人批准一次：

1. **发起安装并查看待批准信息**（首次执行会以退出码 `3` 停下，输出权限、贡献项与内容指纹）：

   ```sh
   orca plugin install /Users/xuepengfei/playgrounds/orca-OnDeck --json
   ```

2. **核对输出**：确认运行模式为 `trusted-worker`、权限仅有 `storage:own`、贡献项仅有面板 `On Deck`、命令 `On Deck: 打开` 与状态栏项 `count`，并记下待批准的指纹 `<hash>`。
3. **带指纹完成批准安装**：

   ```sh
   orca plugin install /Users/xuepengfei/playgrounds/orca-OnDeck --approve <hash> --json
   ```

## 更新与回退

- **更新**：拉取或修改本地代码后，运行更新命令并重新核对批准（指纹绑定版本、文件内容与权限，每次更新需再次批准）：

  ```sh
  orca plugin update local.on-deck
  ```

- **回退（保留草稿）**：如需停用或回退，请使用 **`orca plugin disable`**，**不要**使用 `orca plugin uninstall`，以免潜在清除插件私有存储中的草稿数据：

  ```sh
  orca plugin disable local.on-deck
  ```

## 安装后验证清单（F1 ~ F4）

完成安装后，请按以下四项做现场确认：

| 编号 | 检查项 | 操作步骤 | 预期结果（及退路） |
| --- | --- | --- | --- |
| **F1** | 复制（中文 / emoji / 换行） | 停放包含中文、emoji 与多行换行的草稿，点「复制」，到聊天输入框或终端 `⌘V` 粘贴 | 粘贴结果逐字一致、无乱码，草稿留在原处并标记「已复制」。若系统复制异常，面板自动展开卡片，可通过 `⌘A`、`⌘C` 手动复制并点「我复制好了」 |
| **F2** | 状态栏打开面板 | 收起右侧栏或切至其他标签，点击状态栏 `✎` 图标 | 右侧栏打开并显示 On Deck，且不抢占原输入框焦点。若 CLI 调用失败，悬停提示最后一行会自动切换为退路提示（引导从右侧栏点 `✎` 打开），后续点击仍会重试 |
| **F3** | 重启持久化 | 在顶部输入框写一半不停放、停放多条草稿（含已复制与已删除），完全退出并重开 Orca | 未停放内容、停放列表、已复制标记与最近删除中的草稿均完整保留、一字不差 |
| **F4** | 插件 key 与运行日志 | 运行 `orca plugin list --json` 与 `orca plugin logs local.on-deck` | 插件 key 与预期一致（`local.on-deck`），F1~F3 期间无异常错误，且日志不含草稿正文 |

## 开发与离线校验

开发与打包验证全程离线运行（无需 `dev load`、`install` 或批准）：

```sh
# 1. 生成 Orca 插件类型定义（.orca/ 已被 .gitignore 忽略）
orca plugin types .

# 2. TypeScript 静态类型检查
npx -p typescript tsc -p .

# 3. 校验 manifest（orca-plugin.json）
orca plugin validate . --json

# 4. 运行全部单元、面板与 worker 测试
orca plugin test .

# 5. 运行全部面板状态检查（14 个场景，无 errors/warnings/refusals）
orca plugin check . --json

# 6. 生成插件审查与指纹报告
orca plugin inspect . --json
```
