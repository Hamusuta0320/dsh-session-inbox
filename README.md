# dsh-session-inbox

DSH Web 客户端插件：给「回答完成、点开看过、但还没处理」的会话留一个待办标记。
每次回答完成（包括你正在看的会话）都会记一条；打开、继续发消息都不清除，只有归档或标记已处理才移除。会话行显示「待」徽标，悬停有 ✓ 按钮；侧边栏「会话待办 N」进列表，右侧可拖动的小浮球（52px），点开是待办列表（双击条目直接打开真实会话窗口）。

详见 [docs/DETAIL.md](docs/DETAIL.md)。

## 安装

1. 打开 DSH Web 的 **插件** 页 → **添加插件**，选择本仓库目录（整个包，不是 `client.js`）。
   Agent 也可以直接调 `plugin_manager` 的 `install_bundle`，目标传这个目录的绝对路径。
2. 刷新页面：侧边栏出现「会话待办 N」，窗口右下角出现待办浮球（可拖动）。

要求：DSH Web（0.2.x）profile；插件状态只存在浏览器 `localStorage`，不写会话日志、不发网络请求。

## 结构

- `index.js` — host 半边，空实现；只用于让同一包的 Client 模块进入 Web 启动图。
- `client.js` — 浏览器半边：观察 `uiSession.sessionStatus` 的完成事实，维护
  `localStorage` 里的待办集合，并注册会话行徽标 / 悬停行 / 行内按钮 / 右键菜单 /
  侧边栏面板。
- `cordis.patch.yml` — bundle 补丁层，插入 `session-inbox` 行。
- `locale/{zh,en}.json` — 插件管理页的标题与描述（`meta.detail` 指向 docs/DETAIL.md）。
- `icon.svg` — 插件图标。
- `LICENSE` — MIT。

## 开发

无构建步骤：`client.js` 是 DSH 客户端包的 lazy-CJS 格式
（`window.__ModuleLoader__.load({ id, factory })`），改动后在插件页重载或刷新页面即可。
