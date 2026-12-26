# 知乎 MCP

让 MCP 客户端搜索知乎问题、阅读回答正文，并查看评论、楼中楼回复和图片。服务通过 Playwright 驱动 Chromium，默认以无头模式运行，支持 `stdio` 和 Streamable HTTP。八个工具均为只读。

[快速开始](#快速开始) · [从 0.4.x 升级](#从-04x-升级) · [Docker](#docker) · [工具列表](#工具列表) · [可选配置](#4-可选配置) · [代码结构](#代码结构)

## 快速开始

以下是在本机运行的步骤。使用容器时，直接按 [Docker](#docker) 一节操作。

### 1. 安装与构建

在项目目录下使用 Node.js 24 或更高版本运行以下命令。

```bash
npm ci
npx playwright install chromium
npm run build
```

### 2. 登录知乎（必选）

- `node dist/index.js login --browser` 打开 Chromium 窗口，在页面中完成登录。
- `node dist/index.js login --qr terminal` 在终端显示二维码，用知乎 App 扫码并确认。如果扫码时提示二维码已过期，可按 `Ctrl+C` 后重新运行命令。
- `node dist/index.js login --qr image` 在无头浏览器中生成二维码 PNG，并输出 `QR_CODE_PATH=<绝对路径>`。让执行命令的助手在进程运行期间读取该图片并发给你，再用知乎 App 扫码并确认。二维码更新时，脚本会替换同一文件并再次输出路径。

图片默认写入系统临时目录。也可以指定一个已有的可写目录，例如 `node dist/index.js login --qr image --output-dir /tmp`。登录成功、超时或取消后，脚本会清理本次生成的图片。

连续遇到 `401` 或 `403` 时，可按需运行 `node dist/index.js login-check`，或调用无参数 MCP 工具 `zhihu_check_login`。检查不修改登录快照。只有知乎首页显示账号菜单，并能读取第一条推荐帖对应的内容数据，才返回 `logged_in`。缺少会话 Cookie、跳到登录页或收到 `401` 时返回 `login_required`；遇到安全验证页返回 `verification_required`。普通 `403` 返回 `access_restricted`，不能据此判断登录过期或账号异常。找不到帖子或无法验证内容时返回 `unknown`。脚本输出 JSON，只有确认登录时退出码为 `0`。

推荐帖首次返回 `403` 时，检查会短暂等待浏览器自行重载同一地址，不主动重试。重载成功且读到匹配的帖子数据才算通过。

重新登录并保存快照后，请重启已运行的 MCP 服务，使浏览器载入新快照。`node dist/index.js login-check` 每次启动都会读取磁盘上的快照。

检测到登录成功后，脚本会自动保存快照、关闭浏览器并退出。默认快照路径是 `.zhihu-profile/storage-state.json`。快照含 Cookie 等登录凭据，请保存在本机。

三种方式都在浏览器打开登录页、开始检测登录状态时计时。默认 60 秒，可以通过 `login.timeoutMs` 调整。超时会提示并退出，原有快照会保留。

保存登录快照后再启动 MCP 服务。登录失效时，重新运行登录命令并重启服务。

### 3. 启动 MCP 服务

```bash
npm start
```

默认服务地址为 `http://127.0.0.1:3000/mcp`，使用 Streamable HTTP。需要在 MCP 客户端里调用知乎工具时，可以在该客户端中添加这个地址。

通过 stdio 接入时，让 MCP 客户端启动 `node /绝对路径/zhihu-search/dist/index.js serve --transport stdio`。显式传入 `--transport` 时，该值决定本次服务使用的传输方式。

`node dist/index.js` 显示命令帮助。`node dist/index.js manual-check` 使用磁盘快照打开知乎首页，供手动检查。开发时也可以用 `npm run cli -- <命令>`，它会先重新构建。

### 4. 可选配置

需要自定义设置时，在项目根目录创建 `config.json`，只填写要调整的字段，然后重启服务。例如，将 HTTP 端口改为 `3100`：

```json
{
  "server": {
    "port": 3100
  }
}
```

也可以用 `ZHIHU_CONFIG` 指定其他 JSON 文件。服务启动时会读取并校验配置。修改后需要重启服务，登录命令会在下次运行时读取新配置。

| 字段 | 默认值 | 用途 | 环境变量覆盖 |
| --- | --- | --- | --- |
| `server.transport` | `"http"` | `"http"` 启动 HTTP 服务，`"stdio"` 由客户端启动进程并通过标准输入输出通信 | `ZHIHU_TRANSPORT` |
| `server.host` | `"127.0.0.1"` | HTTP 监听地址，Docker 镜像内设为 `0.0.0.0` | `ZHIHU_HTTP_HOST` |
| `server.port` | `3000` | HTTP 监听端口，取值为 `1` 到 `65535` | `ZHIHU_HTTP_PORT` |
| `server.apiKey` | 未设置，鉴权关闭 | HTTP `/mcp` 的 Bearer 密钥 | `ZHIHU_API_KEY` |
| `browser.headed` | `false` | 设为 `true` 时显示服务使用的 Chromium 窗口 | `ZHIHU_HEADED`，`1` 有头，`0` 无头 |
| `browser.profileDir` | `.zhihu-profile` | 服务、登录脚本和手动测试共用的登录快照目录，Docker 镜像内设为 `/var/lib/zhihu-mcp` | `ZHIHU_PROFILE` |
| `login.timeoutMs` | `60000` | 登录页打开后等待登录的时长，单位为毫秒，取值为 `1` 到 `2147483647` | `ZHIHU_LOGIN_TIMEOUT_MS` |
| `pageCache.maxPages` | `8` | 每个服务实例同时打开的页面上限，包含操作中和待续读的空闲页，须为正整数。达到上限时回收最久未使用的空闲页，所有页面都在使用时，需新开页的请求等待 | `ZHIHU_MAX_PAGES` |
| `pageCache.idleTtlMs` | `120000`（2 分钟） | 待续读页面空闲多久后关闭，单位为毫秒，取值为 `1` 到 `2147483647` | `ZHIHU_PAGE_IDLE_TTL_MS` |
| `pageCache.taskTimeoutSeconds` | `60` | 浏览器任务从提交给页面池开始的总时限，单位为秒，取值为 `0.001` 到 `2147483.647`。等待配额、创建页面、等待同一页面和执行共用这段时间 | `ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS` |
| `resultCache.maxBytes` | `33554432`（32 MiB） | 结果快照按 UTF-8 序列化大小计算的容量上限。容量不足时淘汰最久未使用的数据 | `ZHIHU_RESULT_CACHE_MAX_BYTES` |
| `resultCache.ttlMs` | `600000`（10 分钟） | 结果快照自最后写入起的有效期，单位为毫秒 | `ZHIHU_RESULT_CACHE_TTL_MS` |

配置优先级为 **环境变量 > JSON 文件 > 内置默认值**。JSON 中的相对快照路径以配置文件所在目录为基准。通过 `ZHIHU_CONFIG` 显式指定的文件需要存在。

不同页面的浏览器操作可以并发。同一页面的操作依次执行，避免同一个列表上的滚动和翻页互相干扰。

达到浏览器任务时限时，MCP 工具返回 `request_timeout`。排队超时的任务会从队列移除。执行中的任务超时后，服务会在后台关闭它使用的页面，确认关闭后释放页面配额。直接命中结果缓存的调用无需进入页面队列。缓存数据不足且原标签页已经关闭时，服务会在当前请求的剩余时限内尝试从头加载到请求区间。

远程部署时，请使用 HTTPS 并启用 API Key。将密钥写入本地 `config.json` 的 `server.apiKey`，或在启动时通过 `ZHIHU_API_KEY` 注入。可以用 `openssl rand -hex 32` 生成密钥。启用后，MCP 客户端的每个 HTTP 请求都需携带 `Authorization: Bearer <API_KEY>`，其中 `<API_KEY>` 替换为实际密钥。密钥缺失或不匹配时返回 HTTP `401`。该配置仅作用于 HTTP。

## 从 0.4.x 升级

0.5.0 统一使用 `dist/index.js`。更新本地脚本、Docker 命令和 MCP 客户端配置中的启动参数。已有的登录快照可以直接使用。

| 0.4.x 命令 | 0.5.0 命令 |
| --- | --- |
| `node dist/index.js` | `node dist/index.js serve` |
| `npm run login` | `node dist/index.js login --browser` |
| `npm run login:qrcode` | `node dist/index.js login --qr terminal` |
| `npm run login:qrcode:image` | `node dist/index.js login --qr image` |
| `npm run login:check` | `node dist/index.js login-check` |
| `npm run test:manual` | `node dist/index.js manual-check` |

`npm start` 和 noVNC 镜像的默认命令已包含各自所需的新参数。

## Docker

### 1. 拉取镜像

在 Docker 宿主机上拉取 MCP 服务镜像。如果打算用 noVNC 登录，再拉取 noVNC 镜像。

```bash
docker pull ghcr.io/emilejones/zhihu-mcp:latest
docker pull ghcr.io/emilejones/zhihu-mcp:novnc
```

`latest` 和 `novnc` 指向正式发布的镜像。需要固定版本时，可以分别使用同一版本的两个标签，例如 `0.5.0` 和 `novnc-0.5.0`。推送 `vMAJOR.MINOR.PATCH` 标签时，GitHub Actions 从对应提交构建两个镜像并发布到 GHCR。

### 2. 在容器中登录

任选一种方式。登录成功后，容器会把快照保存到 `zhihu-mcp-profile` 数据卷并退出。二维码和 noVNC 登录都从知乎登录页打开后开始计时，默认等待 60 秒。

#### 方式 A：终端扫码

用普通镜像启动一次性登录容器。在终端看到二维码后，用知乎 App 扫码并确认。

```bash
docker run --rm -it --init --shm-size=512m \
  --mount type=volume,source=zhihu-mcp-profile,target=/var/lib/zhihu-mcp \
  ghcr.io/emilejones/zhihu-mcp:latest node dist/index.js login --qr terminal
```

#### 方式 B：读取二维码图片

用普通镜像启动一次性登录容器。看到 `QR_CODE_PATH` 后，在容器仍运行时从另一个终端复制 PNG。

```bash
docker run --rm --name zhihu-qr-login --init --shm-size=512m \
  --mount type=volume,source=zhihu-mcp-profile,target=/var/lib/zhihu-mcp \
  ghcr.io/emilejones/zhihu-mcp:latest node dist/index.js login --qr image
```

```bash
docker cp "zhihu-qr-login:<QR_CODE_PATH 的值>" ./zhihu-login.png
```

打开或转发 `zhihu-login.png`，用知乎 App 扫码并确认。扫码后可删除复制出来的文件。如果希望助手直接读取宿主机上的文件，可以把一个容器内 `node` 用户有写权限的宿主机目录挂载到 `/qr`，并给登录命令加上 `--output-dir /qr`。输出路径中的 `/qr` 对应挂载的宿主机目录。

#### 方式 C：通过 noVNC 登录

如果不想扫码，或需要使用账号密码等知乎页面提供的登录方式，可以用 noVNC 远程操作容器里的 Chromium。

Docker 在远程机器上时，先在本机建立 SSH 转发，并保持连接。

```bash
ssh -N -L 6080:127.0.0.1:6080 user@docker-host
```

在 Docker 宿主机上启动一次性登录容器。

```bash
docker run --rm --init --shm-size=512m \
  -p 127.0.0.1:6080:6080 \
  --mount type=volume,source=zhihu-mcp-profile,target=/var/lib/zhihu-mcp \
  ghcr.io/emilejones/zhihu-mcp:novnc
```

看到 `noVNC is ready` 后，在本机浏览器打开 `http://127.0.0.1:6080/vnc.html`，点击 **Connect**，在 Chromium 中完成登录。快照保存后，登录容器退出，noVNC 会断开。登录过程中只有宿主机回环地址发布了 noVNC 端口，请通过上面的 SSH 转发从远程连接。

### 3. 启动 MCP 服务

服务容器只读挂载同一个数据卷，并将端口 `3000` 发布到宿主机的回环地址。

```bash
docker run -d --name zhihu-mcp --init --shm-size=512m \
  -p 127.0.0.1:3000:3000 \
  --mount type=volume,source=zhihu-mcp-profile,target=/var/lib/zhihu-mcp,readonly \
  ghcr.io/emilejones/zhihu-mcp:latest
```

Docker 宿主机上的默认服务地址为 `http://127.0.0.1:3000/mcp`。

登录过期时，用第 2 步任一方式重新登录，再执行 `docker restart zhihu-mcp` 加载新快照。

HTTP 入口适用于服务端客户端调用，带 `Origin` 的浏览器请求会被拒绝。

### 4. 可选配置

在项目根目录创建 `config.json`，可用字段及默认值见[本机配置说明](#4-可选配置)。从项目根目录执行 `docker run` 时，加入 `--mount "type=bind,source=$(pwd)/config.json,target=/app/config.json,readonly"`。设置 `login.timeoutMs` 时，将配置挂载到第 2 步的登录容器。设置 `server.port` 时，将第 3 步 `-p` 的容器端口改为同一个值。

也可以通过 `docker run -e` 设置环境变量。镜像已设置 `ZHIHU_HTTP_HOST`、`ZHIHU_PROFILE` 和 `ZHIHU_HEADED`，如需调整这三项，通过 `-e` 覆盖镜像中的值。

如果已在宿主机导出 `ZHIHU_API_KEY`，在第 3 步的 `docker run` 命令中加入 `-e ZHIHU_API_KEY` 即可将密钥传入服务容器。

## 工具列表

知乎 ID 一律使用数字字符串，例如 `"591764104"`。

| 工具 | 必填参数 | 返回内容 |
| --- | --- | --- |
| `zhihu_search_questions` | `keyword` | 问题标题、搜索摘要和命中的回答 ID `matchedAnswerIds` |
| `zhihu_get_question` | `questionId` | 问题标题、提问者的补充说明和回答数 |
| `zhihu_list_answers` | `questionId` | 回答摘要和条目信息，`sort` 可选 `default` 或 `updated`，默认 `default` |
| `zhihu_get_answer` | `questionId`、`answerId` | 回答正文 `contentText` 及其完整性状态 `contentComplete` |
| `zhihu_list_comments` | `questionId`、`answerId` | 主评论及随附回复 `inlineReplies`，`sort` 可选 `score` 或 `ts`，默认 `score` |
| `zhihu_list_comment_replies` | `questionId`、`answerId`、`rootCommentId` | 指定主评论下的回复列表，`replyToCommentId` 表示被回复的评论 |
| `zhihu_view_image` | `url`，或 `questionId`、`answerId`、`index` | 查看一张知乎图片。按编号查看时使用已缓存的回答正文。成功时返回一个 MCP 图片块 |
| `zhihu_check_login` | 无 | 检查首页账号菜单和第一条推荐帖是否可读，返回 `status` 和 `message` |

搜索命中的回答可以直接用 `zhihu_get_answer` 读取。要按问题页的默认排序选回答，先调用 `zhihu_list_answers`。读取楼中楼时，把 `zhihu_list_comments` 返回的主评论 `commentId` 作为 `rootCommentId`。

每条问题和回答都带有原文链接 `url`。主评论和回复的 `url` 指向它们所属的回答。

### 分页与正文

搜索和三个列表工具支持 `offset`、`limit`。`offset` 从 `0` 开始，`limit` 可取 `1` 到 `50`。搜索、回答列表、主评论列表和回复列表的默认条数依次为 `10`、`5`、`20`、`20`。

例如，调用 `zhihu_list_answers` 获取前 20 条回答摘要。

```json
{
  "questionId": "591764104",
  "offset": 0,
  "limit": 20
}
```

列表结果由 `items` 和 `page` 组成。`page` 包含 `offset`、`limit` 和 `hasMore`。`hasMore` 为 `true` 表示缓存中已有后续条目，`false` 表示已确认读到末尾，`null` 表示尚无法确认。服务会在一次调用里逐批补齐请求区间，并保留整批去重结果。结果缓存保留已读取的区间。只要缓存覆盖请求区间，或已确认列表到达末尾，标签页关闭后也可以直接返回。遇到访问限制或加载停滞时，可能返回部分结果；较长的评论回复串也可能只返回首批可读取的回复。

问题说明和正文为纯文本。图片按出现顺序在原位置显示为 `[图片1]`、`[图片2]` 等。有替代文字时显示为 `[图片1：替代文字]`。`<noscript>` 中的备用内容会跳过。

图片链接用 `[{ "index": 1, "url": "https://picx.zhimg.com/..." }]` 表示。`index` 对应文本中的编号，无法取得可用地址时 `url` 为 `null`，无图时返回 `[]`。回答及评论正文使用 `images`，问题补充说明使用 `detailImages`，搜索标题使用 `titleImages`，搜索和回答列表的摘要使用 `excerptImages`。查看回答详情时，正文和 `images` 一起返回。

MCP 工作页会拦截浏览器识别为图片或媒体的请求，以减少内存占用。正文中的图片地址照常返回。登录页可以加载二维码。

将需要查看的图片地址作为 `url` 传给 `zhihu_view_image`。也可以先调用 `zhihu_get_answer`，再给图片工具传 `questionId`、`answerId` 和从 1 开始的 `index`。编号取自缓存中的那版回答，原标签页关掉后仍然可用。缓存过期时返回 `cache_miss`，可以先重新读取回答。编号不存在时返回 `image_not_found`，编号对应的地址为空时返回 `image_url_unavailable`。

图片下载只接受 HTTPS 知乎图片 CDN 地址，支持 JPEG、PNG、GIF 和 WebP，单张图最多 2 MiB，下载超时为 10 秒。成功时 `content` 只有一个 `image` 块。失败时返回 `isError: true` 和一条带错误码的文本。

## 代码结构

```text
scripts/
└── novnc-login.sh               # 启动虚拟桌面和 noVNC，调用应用登录命令
src/
├── index.ts                     # 可执行入口
├── config.ts                    # 读取和校验进程配置
├── app/
│   ├── index.ts                 # 应用入口
│   ├── cli.ts                   # 命令解析、登录命令和退出状态
│   ├── qr-output.ts             # 终端二维码及临时 PNG 文件
│   └── serve.ts                 # HTTP 和 stdio 服务、鉴权及资源回收
├── error/
│   └── index.ts                 # 向调用方传递错误码的 AppError
├── mcp/
│   ├── index.ts                 # MCP 包入口
│   ├── tool.ts                  # 工具和工具提供者接口
│   └── impl/
│       ├── server.ts            # MCP 服务器和工具注册
│       ├── tool.ts              # 通用参数校验和结果包装
│       └── zhihu-tools.ts       # 八个知乎工具的协议适配
└── zhihu/
    ├── index.ts                 # 知乎包入口
    ├── client.ts                # 知乎查询和客户端生命周期接口
    ├── entity/                  # 客户端配置、请求、结果及 schema
    ├── error/                   # 知乎业务错误
    └── impl/
        ├── playwright-zhihu-client.ts # Playwright 客户端实现
        ├── login.ts             # 登录、发布二维码及保存快照
        ├── login-diagnostics.ts # 检查账号菜单和首条推荐内容
        ├── tab-pool/            # 在线标签页的租用和回收
        │   ├── browser-tab-pool.ts # 标签页池接口
        │   └── impl/            # 排队、容量和空闲回收
        ├── result-cache/        # 独立于标签页的查询结果缓存
        │   ├── result-cache.ts  # 缓存接口和结果类型
        │   └── impl/            # 内存快照、过期和容量淘汰
        ├── comment-panel-state.ts # 管理评论排序、续读及楼中楼状态
        ├── browser/
        │   ├── index.ts         # 浏览器模块入口
        │   ├── page-session.ts  # 浏览器会话接口
        │   ├── entity/          # 标签页参数和文档版本
        │   └── impl/            # Chromium 启动、会话、快照和超时工具
        ├── constant/            # 站点域名、路径、选择器和图片限制
        ├── pages/
        │   ├── page.ts          # 六个页面的内部接口
        │   ├── zhihu-tab.ts      # 标签页业务接口与页面操作接口
        │   └── impl/
        │       ├── playwright-zhihu-tab.ts # 标签页生命周期和浏览器操作
        │       ├── home-page.ts     # 首页、发起搜索、打开首页推荐
        │       ├── search-page.ts   # 搜索结果与续读
        │       ├── question-page.ts # 问题详情、回答排序与分页
        │       ├── answer-page.ts   # 回答详情、评论和回复交互
        │       ├── article-page.ts  # 专栏详情
        │       └── sign-in-page.ts  # 登录页交互和二维码截图
        └── utils/               # 实现共享的浏览器、解析、分页和地址函数
            └── download-image.ts # 下载并校验知乎 CDN 图片
```

应用和 MCP 适配通过 [知乎包入口](src/zhihu/index.ts) 使用知乎服务。`openZhihuClient()` 返回 `ZhihuClient` 接口，具体实现由知乎包创建。二维码登录通过回调提供 PNG 数据，终端输出和临时图片文件由应用层处理。

首页发起搜索时，`HomePage` 把当前标签页交给 `SearchPage`。登录检查复用 `HomePage` 打开首条推荐，并将标签页交给 `AnswerPage` 或 `ArticlePage`。MCP 按 ID 读取回答时也使用同一个 `AnswerPage` 类。`QuestionPage` 管理问题详情和回答列表，`AnswerPage` 通过 `CommentPanelState` 管理评论面板和楼中楼的分页状态。

六个页面的接口集中在 [pages/page.ts](src/zhihu/impl/pages/page.ts)，供 Playwright 客户端实现内部使用。查看具体页面的操作可以从 `pages/impl/` 下对应的页面类入手。`ZhihuPage` 定义页面标识和打开方法，各页面接口列出自己的业务方法、参数和结果。客户端通过 `ZhihuTab.getAnswer()` 等具名方法执行完整浏览器任务。页面对象通过 `PageTab.run()` 在当前页面上操作，通过 `PageTab.navigate()` 打开或切换页面。两组接口都由 `PlaywrightZhihuTab` 实现。标签页在回调前后检查页面状态，原生 Playwright `Page` 只在回调中提供。登录探测允许同一登录流程跨文档跳转。

`BrowserSession` 管 Chromium 会话，`BrowserTabPool` 管在线标签页的容量、租用和空闲淘汰。客户端按 `key` 借用，按实例归还。池满时先关闭空闲旧页，再在同一会话打开新页。`ZhihuTab.open()` 和 `ZhihuTab.close()` 管理单个标签页的生命周期。

`ZhihuClient` 先查 `ZhihuResultCache`，缓存数据不足时才借用标签页。读完后写入数据快照并归还标签页。结果缓存独立管理容量和过期。

页面类将提取到的图片映射到各自的结果字段，比如搜索页的 `titleImages` 和问题页的 `detailImages`。共享的富文本解析工具提取图片编号和 URL，`viewImage()` 通过 `utils/download-image.ts` 下载指定 URL 的图片。
