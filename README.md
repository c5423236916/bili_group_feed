<div align="center">

<img src="icons/icon128.png" alt="BiliGroupFeed Logo" width="88" height="88" />

# B站关注分组动态 · BiliGroupFeed

**按 B 站「关注分组」聚合查看 UP 主最新视频更新的开源 Chrome 扩展（Manifest V3）**

原生无缝融入 **BewlyCat** 首页标签栏 · 同源打开视频默认有声 · 四重极速加载 · 关注分组全量备份与批量整理

![Manifest V3](https://img.shields.io/badge/Chrome-Manifest%20V3-00AEEC?style=flat-square&logo=googlechrome&logoColor=white)
![License MIT](https://img.shields.io/badge/License-MIT-FB7299?style=flat-square)
![BewlyCat Friendly](https://img.shields.io/badge/BewlyCat-原生融合%20·%20零冲突-42B883?style=flat-square)
![Zero Dependencies](https://img.shields.io/badge/Dependencies-零构建%20·%20纯原生ESM-64748B?style=flat-square)

</div>

---

## ✨ 效果预览

安装本扩展并搭配 **[BewlyCat](https://github.com/keleus/BewlyCat)** 使用时，打开 B 站首页即可在菜单栏「直播」后无缝看到 **「关注分组」** 入口——点击后保持 BewlyCat 顶栏、菜单栏与右侧 Dock 框架不动，下方呈现同风格横向分组胶囊栏与全宽视频网格：

![BewlyCat 无缝融合效果示意图](docs/images/preview-bewlycat-integration.jpg)

---

## 📖 目录

- [为什么做这个插件？](#为什么做这个插件)
- [与 BewlyCat 的配合方式](#与-bewlycat-的配合方式)
- [核心功能介绍](#核心功能介绍)
- [技术原理与四重提速引擎](#技术原理与四重提速引擎)
- [安装与使用指南](#安装与使用指南)
- [快捷操作一览](#快捷操作一览)
- [关注分组备份与批量整理](#关注分组备份与批量整理)
- [隐私、安全与权限说明](#隐私安全与权限说明)
- [本地开发与测试](#本地开发与测试)
- [常见问题 FAQ](#常见问题-faq)
- [开源协议](#开源协议)

---

## 💡 为什么做这个插件？

B 站关注了几百位 UP 主后，把大家分门别类放进了「知识科普」「数码装机」「游戏」「美食」「魔兽世界」等关注分组，但网页端默认动态流依然是把所有人混在一起，**无法按关注分组只看某一类 UP 主的最新投稿**。

**BiliGroupFeed** 专门解决这个痛点：
- 点击任意关注分组，**严格按发布时间倒序**汇总该分组内 UP 主的最新视频投稿，自动过滤非视频动态并去重合作视频；
- 与高颜值 B 站美化插件 **BewlyCat** 深度无缝融合，**不改 B 站播放页、零样式冲突、点开视频默认有声音**；
- 内置分组备份与批量整理工具，帮你把几百个关注 UP 主安全高效地归类管理。

---

## 🤝 与 BewlyCat 的配合方式

本插件强烈推荐与开源插件 **[BewlyCat](https://github.com/keleus/BewlyCat)**（BewlyBewly 社区活跃维护版）配合使用，体验最佳：

1. **先安装 BewlyCat**：从 Chrome 应用商店或 [BewlyCat GitHub 仓库](https://github.com/keleus/BewlyCat) 安装并启用，打开 `https://www.bilibili.com/` 即可进入 BewlyCat 首页。
2. **再加载 BiliGroupFeed**：刷新 B 站首页后，本插件会自动识别 BewlyCat 的首页菜单栏（「个性推荐 / 正在关注 / 订阅剧集 / 热门视频 / 每周必看 / 排行 / 直播」），在末尾自动无缝追加 **「关注分组」** 按钮：
   - **视觉原汁原味**：自动复刻 BewlyCat 当前浅色 / 深色主题与胶囊选中高亮样式，单选互斥，绝不双高亮。
   - **框架完整保留**：切入「关注分组」后，BewlyCat 顶栏搜索框、菜单栏、通知与右侧 Dock 栏保持原样不动，仅将下方内容区平滑切换为横向关注分组栏 + 全宽视频网格。
   - **零刷新秒切回**：点击「个性推荐 / 正在关注 / 直播」等任意原生标签，或按 `Esc`，立即切回 BewlyCat 原视频流；点回原激活标签时保留刚才刷到的推荐内容，不触发重复刷新。
   - **绝对零冲突**：界面运行在完全隔离的 **Shadow DOM** 内，不改写 BewlyCat 任何 CSS 或 Vue 状态，且**绝不向 `/video/*`、`/bangumi/*` 播放页注入任何脚本**。
3. **没有安装 BewlyCat 也能用吗？**
   - **完全可以！** 如果你未安装 BewlyCat（或通过顶部开关切回了 B 站原版首页），扩展会自动在页面左下角展示一个可自由拖拽、记忆位置的 **「关注分组」** 悬浮按钮，点击以同源全屏浮层展开（同样默认有声）。
   - 同时保留「独立完整标签页」和「Chrome 原生侧边栏」两种备用形态，右键点击浏览器右上角插件图标即可随时呼出。

---

## 🚀 核心功能介绍

### 1. 横向关注分组胶囊栏 & 全宽视频流
- 自动同步你在 B 站账号下的全部分组：**全部关注、特别关注、悄悄关注、默认分组** 及所有自定义分组（含 UP 主人数显示）。
- 横向胶囊栏支持 **鼠标滚轮直接左右平滑滚动**，右侧自带实时「筛选分组」搜索框，分组再多也能一秒定位。
- 严格按视频发布时间倒序展示，自动过滤图文/转发/专栏等非视频动态，并自动去重联合投稿合作视频。

### 2. 智能双拉取引擎（小中分组完整，大分组飞快）
针对不同规模的关注分组，自动匹配最优拉取模式，也支持在页面右上角一键手动切换：

| 拉取模式 | 默认触发条件 | 工作方式 | 适用场景 |
| :--- | :--- | :--- | :--- |
| **按 UP 精准聚合** | 分组人数 `≤ 35` 人 | 6 并发带 WBI 签名逐个拉取分组内每位 UP 主最新投稿，边拉边渲染，遇 412 自动退避重试 | 垂类/宝藏低频更新分组，**一个 UP 主都不漏** |
| **全局过滤** | 分组人数 `> 35` 人 或「全部关注」 | 优先复用预热池，流式翻页全局视频动态并按分组成员白名单过滤，每翻 1 页即时上屏，滚到底部自动无限续载 | 大分组（50~100+ 人），**极速、低请求数、省风控** |

### 3. UP 主横向筛选 & 站内即时搜索
- 选中任意分组后，顶部展示该分组内所有 UP 主的圆角头像条（支持鼠标滚轮横向滚动），点击某位 UP 主即可 **只看 TA 的最新投稿**，再次点击恢复看全组。
- 顶部搜索框支持按 **视频标题、UP 主昵称、BV 号** 实时毫秒级过滤当前分组视频。
- 鼠标悬停视频封面即可一键 **复制视频链接**。

### 4. 关注分组全量备份与批量整理助手
点击横向分组栏右侧的 **「分组备份」** 即可打开整理弹窗，安全高效地备份、补查与批量整理数百位关注 UP 主（详见下方专题说明）。

---

## ⚡ 技术原理与四重提速引擎

![BiliGroupFeed 核心原理与四重极速加载引擎](docs/images/architecture-overview.jpg)

1. **为什么在 BewlyCat 页内打开视频默认有声音？**
   - Chrome 的自动播放策略（Autoplay Policy）会拦截来自 `chrome-extension://` 跨源新标签页的有声自动播放，导致 B 站播放器自动降级为静音。
   - 本插件直接通过 Shadow DOM 融入 `https://www.bilibili.com/` 首页，点击视频卡片成为纯正的 **同源导航（`www.bilibili.com` → `www.bilibili.com/video/...`）**，天然保留用户点击手势与 Referer，打开视频默认即有声音。
2. **四重极速加载引擎**：
   - **SWR 本地持久化缓存**：将公开分组列表、成员名单及最近访问分组的视频快照缓存至 `chrome.storage.local`（按 UID 隔离，不含任何凭据）。刷新页面或切换分组时 **0ms 秒出画面**，同时后台无感同步最新更新。
   - **全局动态预热池**：打开面板时后台预拉前 3 页全局视频动态，切入未缓存分组时瞬间先出最新投稿，告别漫长白屏骨架。
   - **并发初始化 + 6 并发自适应退避**：登录态与分组接口并发请求；精准聚合 6 并发拉取，触发 412 / -352 频控时自动降速退避重试；全局过滤模式每翻 1 页流式上屏。
   - **B 站官方 CDN WebP 缩略图**：封面自动请求 `@640w_400h_1c.webp`，头像自动请求 `@96w_96h_1c.webp`，单张图片体积缩减 80%+，整屏瞬间出图。

---

## 🛠️ 安装与使用指南

### 第一步：获取代码
点击本页面右上角 **Code → Download ZIP** 解压到本地固定文件夹，或使用 Git 克隆：

```bash
git clone https://github.com/c5423236916/bili_group_feed.git
```

### 第二步：在 Chrome / Edge 加载扩展
1. 在浏览器地址栏输入并打开 `chrome://extensions/`（Edge 为 `edge://extensions/`）。
2. 打开右上角的 **「开发者模式」** 开关。
3. 点击左上角 **「加载已解压的扩展程序」**，选择刚刚解压/克隆的 `bili_group_feed` 目录。
4. 确保浏览器已登录 `https://www.bilibili.com/`（扩展自动复用浏览器登录态，无需单独登录）。

### 第三步：开始使用
1. 打开（或按 `F5` 刷新）你的 B 站首页 `https://www.bilibili.com/`。
2. **已装 BewlyCat**：直接在首页菜单栏 **「直播」** 右侧点击 **「关注分组」** 即可无缝切换！
3. **未装 BewlyCat**：点击页面左下角出现的 **「关注分组」** 悬浮按钮（可按住拖动到任意位置），或直接按快捷键 `Alt + G`。

> **版本更新提示**：通过 `git pull` 更新代码后，回到 `chrome://extensions/` 点击「B站关注分组动态」卡片上的 **刷新按钮**，再刷新 B 站首页即可生效。

---

## ⌨️ 快捷操作一览

| 操作 / 快捷键 | 效果说明 |
| :--- | :--- |
| 点击菜单栏 **「关注分组」** | 首次点击切入关注分组视频流；已在当前页时再次点击则回到顶部并刷新拉取最新视频 |
| `Alt + G` | 在 B 站首页随时一键展开 / 收起关注分组面板 |
| `Esc` | 优先关闭整理弹窗；若无弹窗则一键切回 BewlyCat 原标签页 |
| 鼠标悬停分组栏 / UP 头像条 + **滚轮** | 直接横向平滑滚动查看更多分组与 UP 主 |
| 点击浏览器右上角 **扩展图标** | 智能聚焦当前/已有 B 站首页并展开关注分组（若未打开则新开 B 站首页并自动展开） |
| **右键** 浏览器右上角扩展图标 | 可随时选择「独立标签页打开（备用）」或「在浏览器侧边栏打开」 |

---

## 📦 关注分组备份与批量整理

![关注分组备份与批量整理助手示意图](docs/images/feature-organizer.jpg)

适合关注了几百位 UP 主、想借助本地工具或 AI 帮你重新梳理分组的用户：

1. **导出全量关注快照（备份）**：一键导出 `bili_follow_snapshot.json`，包含当前所有分组及每位关注 UP 主的公开资料（昵称、简介、认证信息、所属分组），随时可作为还原点一键恢复。
2. **补查 UP 主近期视频标题**：自动筛选默认分组或简介模糊的 UP 主，限流补查其近期投稿标题并导出 `bili_follow_enriched.json`，方便精准判断领域归属。
3. **导入方案一键批量整理**：支持导入本地 `.json` 文件或从剪贴板导入方案，自动预览变更明细并分批限流执行（每批 20 人带防风控间隔），完成后导出 `bili_apply_report.json` 执行报告。**安全承诺：仅调用分组增删改与归位接口，绝不会取关任何 UP 主。**

<details>
<summary>点击查看批量整理方案 JSON 格式示例</summary>

```json
{
  "rename": [
    { "tagid": 123456, "newName": "科技与AI" }
  ],
  "create": ["数码硬件装机", "魔兽世界"],
  "assign": [
    { "tagName": "魔兽世界", "mids": [10001, 10002, 10003] },
    { "tagName": "默认分组", "tagid": 0, "mids": [20001] }
  ],
  "deleteAfterAssign": [987654]
}
```

</details>

---

## 🔒 隐私、安全与权限说明

本项目完全开源、零第三方统计、零外部后端服务器，所有数据仅在你的浏览器与官方 B 站接口（`api.bilibili.com`）之间直接交互：

- **严格零凭据存储**：通过浏览器原生 `credentials: 'include'` 复用 B 站登录态，绝不读取、不保存、不上传 `SESSDATA` 或账号密码；仅在你手动触发「批量整理分组」写入操作时，临时在内存中读取官方 CSRF 校验参数 `bili_jct`。
- **代码级 XSS 防护**：全项目严格禁止 `innerHTML`、`outerHTML`、`insertAdjacentHTML`、`eval`、`localStorage`，所有 DOM 均通过 `safe-dom.js` 声明式安全构建，所有外链与图床 URL 均经过 HTTPS 与 B 站白名单域名校验（并由自动化单元测试强制守护）。
- **最小化注入与权限**：
  - `content_scripts` 仅限注入 B 站首页（`https://www.bilibili.com/`、`/?*`、`/index.html*`），**绝不注入视频/番剧播放页**。
  - `declarativeNetRequestWithHostAccess`：仅对本扩展独立页/侧边栏自身发往 `api.bilibili.com` 的请求补全 Referer/Origin，绝不影响其他页面和插件。
  - `storage`：仅保存界面偏好与公开分组/视频 SWR 加速缓存。
  - `cookies`：仅在执行分组写入时临时读取内存态 `bili_jct`。
  - `sidePanel` / `contextMenus` / `clipboardRead`：分别用于侧边栏形态、右键备用入口与“从剪贴板导入分组方案”。

---

## 🧑‍💻 本地开发与测试

项目采用 **纯原生 ES Modules + 零第三方构建依赖**，修改完代码即可直接在 Chrome 刷新生效：

```text
bili_group_feed/
├── manifest.json              # Chrome Manifest V3 清单
├── feed.html                  # 独立标签页 & 侧边栏入口页面
├── icons/                     # 扩展图标（16 / 48 / 128）
├── docs/images/               # README 展示示意图
├── src/
│   ├── background.js          # Service Worker（图标切换、右键菜单、DNR、CSRF 通道）
│   ├── content-entry.js       # B 站首页内容脚本极简 ESM 引导入口
│   ├── content-overlay.js     # BewlyCat 原生 Tab 栏无缝嵌入 + Shadow DOM 融合管理
│   ├── feed-controller.js     # 共享界面控制器（SWR 缓存、预热池、流式聚合、备份整理）
│   ├── feed.js                # 独立扩展页 / 侧边栏引导层
│   ├── ui/feed-dom.js         # 声明式零 innerHTML 界面骨架构建器
│   ├── api/bilibili.js        # B 站接口封装、WBI 签名请求、并发退避与分组写入
│   ├── styles/feed.css        # 独立页与 Shadow DOM 共享样式（浅色/深色/嵌入横向栏）
│   └── utils/                 # md5.js / wbi.js / format.js / safe-dom.js
└── tests/
    └── unit.test.mjs          # Node 内置单元测试 + 静态安全规范守护
```

运行本地单元测试与安全检查（需 Node.js 18+）：

```bash
node --test tests/unit.test.mjs
```

---

## ❓ 常见问题 FAQ

**Q：打开 B 站首页后，BewlyCat 菜单栏里没看到「关注分组」？**
- 请确认已在 `chrome://extensions/` 点击了扩展卡片的刷新按钮，并在 `https://www.bilibili.com/` 页面按 `F5` 硬刷新一次。若你切到了 BewlyCat 的“收藏/历史/动态”等子页面，切回首页（蓝色小房子图标）即可看到。

**Q：没有安装 BewlyCat 可以用吗？**
- 可以！在原版 B 站首页会自动在左下角显示可拖拽的 **「关注分组」** 悬浮按钮，同样是同源有声打开；也可以右键扩展图标打开独立标签页或侧边栏。

**Q：为什么大分组（比如 50+ 人）默认是「全局过滤」模式？**
- 逐个拉取上百位 UP 主容易触发 B 站接口频率限制（HTTP 412）且耗时较久；「全局过滤」直接从全局动态流按分组白名单流式筛选，速度快、不易风控，滑到底部往下滚动即自动无限加载更多，也可在右上角手动切换为「按 UP 精准」。

**Q：我从右键打开了「独立页」或「侧边栏」，为什么那里点开视频还是可能静音？**
- 这是 Chrome 浏览器对 `chrome-extension://` 跨源页面的自动播放策略限制。建议日常优先在 **BewlyCat / B 站首页内** 点击「关注分组」使用（纯同源导航，天然默认有声音）。

---

## 📄 开源协议

本项目基于 **[MIT License](LICENSE)** 开源，欢迎 Star、提 Issue 或提交 PR 一起完善！

特别感谢开源项目 **[BewlyCat](https://github.com/keleus/BewlyCat)** 与 **[BewlyBewly](https://github.com/BewlyBewly/BewlyBewly)** 带来的优秀 B 站界面体验。
