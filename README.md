# 知乎 MCP

通过原版 Playwright Chromium 读取知乎问题、回答和评论。MCP 使用 stdio。

## 安装与启动

使用 Node.js 24。在有图形桌面的环境运行以下命令。

```bash
npm ci
npx playwright install chromium
npm run login
```

在弹出的知乎页面手动登录。确认登录后保持窗口打开，回到终端按 Enter 保存。脚本将 Cookie、localStorage 和 IndexedDB 写入项目根目录的 `.zhihu-profile/storage-state.json`，再关闭窗口。`npm run login` 已包含构建步骤。

每次运行 `npm start`，服务都会启动一个新的 Chromium 进程，创建新的 context 并加载快照。没有快照时以匿名状态启动。服务退出时会关闭自己启动的 Chromium。快照含登录凭据，请留在本机。旧版 Chromium 配置下保存过的登录需要重新运行一次 `npm run login` 生成快照。会话失效时重新登录并重启 MCP。

MCP 客户端直接启动构建好的 Node 入口，避免 npm 命令横幅混入 stdio 协议。

```json
{
  "mcpServers": {
    "zhihu": {
      "command": "node",
      "args": ["/绝对路径/zhihu-search/dist/index.js"]
    }
  }
}
```

### 服务配置

项目根目录的 [config.json](config.json) 提供默认配置，可以直接修改需要的字段。也可通过 `ZHIHU_CONFIG` 指定个人配置文件。默认文件和各字段都可以省略。显式指定的文件需要存在，启动时会校验字段类型和值，并拒绝未知字段。

| 字段 | 默认值 | 用途 |
| --- | --- | --- |
| `browser.headed` | `false` | 设为 `true` 时显示 MCP 使用的 Chromium 窗口。 |
| `browser.profileDir` | 项目下的 `.zhihu-profile` | 登录快照目录。显式填写的相对路径以配置文件所在目录为基准。 |
| `pageCache.maxPages` | `20` | 同时打开的页面上限，须为正整数。满额时关闭最久未使用的空闲页，所有页面都在使用时新请求排队。 |
| `pageCache.idleTtlMs` | `300000` | 页面空闲有效期，单位为毫秒，须为正整数且最大为 `2147483647`。 |

配置优先级为环境变量、JSON 文件、内置默认值。可覆盖对应字段的环境变量为 `ZHIHU_HEADED`（`1` 显示窗口，`0` 使用无头模式）、`ZHIHU_PROFILE`、`ZHIHU_MAX_PAGES` 和 `ZHIHU_PAGE_IDLE_TTL_MS`。服务、登录脚本和手动测试共享快照目录设置。修改配置后需重启服务。

回答列表确认读完后会释放标签页。评论页会保留到主评论读完且没有待展开的回复。已读完的列表可在缓存有效期内继续分页读取。

### Debian / WSL 浏览器依赖

如果 Chromium 报缺少动态库，有管理员权限时运行 `npx playwright install-deps chromium`。Debian 上如果缺的是 `libnspr4.so`、`libnss3.so`、`libnssutil3.so` 或 `libsmime3.so`，也可以在项目根目录运行以下命令，把所需软件包解到项目里。`login` 和 `start` 都会读取这个目录。

```bash
mkdir -p .chromium-libs
(
  cd .chromium-libs
  apt-get download libnss3 libnspr4 &&
    for package in ./*.deb; do dpkg-deb -x "$package" . || exit; done
)
```

## 调用

`zhihu_search_questions`、`zhihu_list_answers`、`zhihu_list_comments` 和 `zhihu_list_comment_replies` 使用 `limit` 与从零开始的 `offset`。首次从 `offset: 0` 读取。只要页面可以继续翻页，服务会在本次调用内逐批加载，直到补齐请求区间、读到末尾或遇到加载阻碍。服务保留整批去重结果，返回时只截取请求区间。

`zhihu_get_question` 接收 `questionId`。`zhihu_get_answer` 接收 `questionId` 和 `answerId`。所有知乎 ID 用字符串。分页响应的 `page` 包含 `offset`、`limit` 和 `hasMore`，其中 `null` 表示未知。列表加载受阻时会返回已取得的条目。知乎对详情返回 `403` 时，工具错误码为 `access_restricted`。

正文以纯文本返回。图片在原位置显示为 `[图片]`，有替代文字时显示为 `[图片：替代文字]`。

## 验证

运行 `npm run test:manual` 会用已保存的登录快照打开知乎首页。可以在窗口里手动测试搜索、问题、回答和评论。关闭测试标签页或按 `Ctrl+C` 退出，测试期间的登录状态变更不会写回快照。

```bash
npm run check
npm test
npx playwright install chromium
ZHIHU_TEST_BROWSER=1 npm test
```

浏览器测试使用独立 Chromium 实例和本地响应样本，覆盖 stdio、六个工具、按关键词续页、空闲过期和 `403`。
