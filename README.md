# dsh-archive-manager

DSH（DeepSeek Harness）的**会话管理器**插件：在左侧面板加一行「会话管理」，按工作区分组列出全部会话，支持多选归档、恢复与永久删除。

> Session manager panel for DSH — list every session grouped by workspace, then archive, restore or permanently delete them in one place.

## 为什么需要它

DSH 0.2.x 的会话菜单只有「归档会话」：归档只是把行从列表里藏起来，日志仍然留在
`$DSH_HOME/sessions/<cwd-slug>/<session-id>/`，界面上没有任何入口能真正删掉它。

这个插件补的就是这一段，并把「先归档、再去归档箱、再删」三步压成一次多选。

## 兼容性

| 项目 | 要求 |
| --- | --- |
| DSH | `>=0.2.0-0 <0.4.0-0`（在 `0.2.2-rc.5`、`0.3.0-rc.1` 上验证过） |
| Node.js | 18+（仅打包与跑测试需要；插件本身运行在 DSH 宿主内） |
| 平台 | Windows / macOS / Linux |

## 页面能力

- **按工作区分组**：与左侧会话列表同构 —— 每个工作区一个可折叠分组（组内计数、组级全选），不属于任何工作区的会话落到「未归入工作区」。
- **三个筛选档**：全部 / 未归档 / 已归档（各带计数），默认「全部」。
- **一条操作条**：全选、已选数量、取消选择 / 归档所选 / 恢复所选 / 删除所选都在同一行；行内也有 归档|恢复、删除。
- **搜索与排序**：标题 / 路径 / id 搜索；最近活动、创建时间、占用空间、标题排序。
- **状态徽标**：已归档 / 运行中 / 日志缺失；运行中的会话不能归档也不能删除（宿主会拒）。
- **自动刷新**：页面打开后每 6 秒、以及从别的标签页切回时拉一次；不订阅实时事件，也不需要手动点刷新。

## 归档与删除到底动了什么

删除对每个 id 按顺序执行（先取消归档，再删文件：中途失败时会话重新可见，而不是既看不见又还在）：

1. 若在归档集合里 → `workspaceRegistry.unarchiveSession(id)`；
2. 递归删除 `sessions/<每个 cwd 分组>/<id>/`；
3. 删除 `storages/session_projcache/sessions/<id>.json`；
4. 发 `api-session/removed(id)`。

第 4 步是关键：宿主不广播「某个会话日志被外部删掉了」，运行中的客户端会一直留着那一行，点进去就报错 —— 以前只能重启。发出这条 session feed 事件后，列表立刻自己消失。

归档走 `workspaceRegistry.archiveSession(id)`，与界面自带的归档按钮同一条路径，所以 `archivedSessionIds` 的持久化和客户端状态都由宿主维护；运行中的会话会被宿主的 activity 检查拒绝，插件把失败原因逐条回报，不会写坏归档集合。

**不动的**：`workspace.json` 里各 workspace 的 `sessionIds` 记账数组（读取时按会话头过滤，死 id 不会出现在任何列表里），以及 `storages/session_projcache.json` 的聚合统计行（宿主内存态缓存，运行期直接改文件会和宿主抢写）。

## 安装

### 方式一：下载 Release（最省事）

到 [Releases](https://github.com/sharrrkno/dsh-archive-manager/releases/latest) 下载 `dsh-archive-manager-0.4.2.tgz`，然后在 DSH 的「插件」页从本地安装，或让 agent 调用 `plugin_manager`：

```
remove_bundle  dsh-archive-manager          # 升级时先移除旧包
install_bundle file:<tgz 的绝对路径>
```

### 方式二：从源码打包

```sh
git clone https://github.com/sharrrkno/dsh-archive-manager.git
cd dsh-archive-manager
npm pack --pack-destination .
```

得到的 `dsh-archive-manager-0.4.2.tgz` 用同样的方式安装。

注意：

- 必须装成 `node_modules` 里的真实目录；`link:` 软链的 bundle 不会被客户端模块扫描接受。
- 升级时先移除旧包再装新包（同名包不能直接覆盖安装）。改源码时版本号要一起升。
- 不要手改 profile 的 `package.json` / `cordis.patch.yml`，也不要在 profile 目录里跑 pnpm。

安装后左侧面板会出现「会话管理」一行。

### 停用 / 卸载

- 在「插件」页停用；或
- 在 `~/.dsh/profiles/<profile>/cordis.patch.yml` 里给 `archive-manager` 加 `disabled: true`；或
- `plugin_manager remove_bundle dsh-archive-manager`。

## 开发与验证

```sh
npm test              # 存储层单测（临时 home 夹具）
node --test test/     # 等价的直接写法
node test/probe.mjs   # 只读探针：打印本机 DSH home 的会话视图与归档行
```

`test/probe.mjs` 只读取，不修改任何会话数据。

启动痕迹写在 `$DSH_HOME/cache/dsh-archive-manager.boot.log`（每行 `{at, stage, detail, pid}`）：有 `apply` / `service` 两行 = 宿主半加载成功；一行都没有 = 行没被 resolve。

## 文件结构

| 文件 | 作用 |
| --- | --- |
| `index.js` | 宿主半：`Service` 提供 `list` / `archive` / `restore` / `delete` 四个 Remote 端点 + `api-session/removed` 广播 |
| `lib/store.js` | 纯存储层：扫会话目录、读归档集合与投影标题、删数据、原子改写回退 |
| `lib/typert.host.js` | typert 合约（`list` / `archive` / `restore` / `delete`） |
| `client.js` | 浏览器半：`sidebar.panellist` 行 + `main` 会话管理页 |
| `cordis.patch.yml` | bundle 层：插入一行 host 插件 |
| `test/` | `node:test` 单测 + 只读探针 |

## 与其他插件共存

占用 `sidebar.panellist` 的 `id: archive-manager` 与 `main` 的 `key: archive-manager`；与同类插件使用不同 id/key 时各占一行，互不覆盖。不注册任何 HTTP 路由、不注册工具、不发提示词。

## 已知限制

- 删除后 `workspace.json` 里该 workspace 的 `sessionIds` 仍留着死 id（读取时被过滤）；聚合缓存的一行统计也不会立刻消失。
- 归档/恢复/删除都是逐条串行执行；会话很多时批量操作会花几秒（宿主侧一次一个），期间按钮置灰。
- 运行中的会话既不归档也不删除，需要先停掉它。

## 许可证

[MIT](LICENSE)
