# 知乎 MCP

让 MCP 客户端搜索知乎问题、阅读回答正文，并查看评论和楼中楼回复。服务通过 Playwright 驱动 Chromium，默认以无头模式运行，支持 `stdio` 和 Streamable HTTP。六个工具均为只读。

[快速开始](#快速开始) · [Docker](#docker) · [工具列表](#工具列表) · [服务配置](#服务配置)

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

- `npm run login` 打开 Chromium 窗口，在页面中完成登录。
- `npm run login:qrcode` 在终端显示二维码，用知乎 App 扫码并确认。如果扫码时提示二维码已过期，可按 `Ctrl+C` 后重新运行命令。

检测到登录成功后，脚本会自动保存快照、关闭浏览器并退出。默认快照路径是 `.zhihu-profile/storage-state.json`。快照含 Cookie 等登录凭据，请保存在本机。

两种模式都在浏览器打开登录页、开始检测登录状态时计时。默认 60 秒，可以通过 `login.timeoutMs` 调整。超时会提示并退出，原有快照会保留。

保存登录快照后再启动 MCP 服务。登录失效时，重新运行登录命令并重启服务。

### 3. 接入 MCP 客户端

运行 `npm start` 启动服务，再将下面的配置加入支持 Streamable HTTP 和 `mcpServers` 格式的客户端。

```json
{
  "mcpServers": {
    "zhihu": {
      "url": "http://127.0.0.1:3000/mcp"
    }
  }
}
```

重新加载客户端配置后，试着让它「搜索知乎上关于 AI 取代程序员的问题，并阅读第一条结果下默认排序的第一条回答」。

如果客户端使用 `stdio`，先在项目的 `config.json` 中将 `server.transport` 设为 `"stdio"`，然后由客户端启动进程。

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

## Docker

### 1. 构建镜像

```bash
docker build -t zhihu-mcp .
```

### 2. 在容器中登录

任选一种方式。登录成功后，容器会把快照保存到 `zhihu-mcp-profile` 数据卷并退出。两种方式都从知乎登录页打开后开始计时，默认等待 60 秒，可通过 `config.json` 的 `login.timeoutMs` 调整。

#### 方式 A：终端扫码

用普通镜像启动一次性登录容器。在终端看到二维码后，用知乎 App 扫码并确认。

```bash
docker run --rm -it --init --shm-size=512m \
  --mount type=volume,source=zhihu-mcp-profile,target=/var/lib/zhihu-mcp \
  zhihu-mcp node dist/login/index.js --qrcode
```

#### 方式 B：通过 noVNC 登录

如果不想扫码，或需要使用账号密码等知乎页面提供的登录方式，可以用 noVNC 远程操作容器里的 Chromium。

Docker 在远程机器上时，先在本机建立 SSH 转发，并保持连接。

```bash
ssh -N -L 6080:127.0.0.1:6080 user@docker-host
```

在 Docker 宿主机上构建并启动一次性登录镜像。

```bash
docker build --target novnc -t zhihu-mcp:novnc .
docker run --rm --init --shm-size=512m \
  -p 127.0.0.1:6080:6080 \
  --mount type=volume,source=zhihu-mcp-profile,target=/var/lib/zhihu-mcp \
  zhihu-mcp:novnc
```

看到 `noVNC is ready` 后，在本机浏览器打开 `http://127.0.0.1:6080/vnc.html`，点击 **Connect**，在 Chromium 中完成登录。快照保存后，登录容器退出，noVNC 会断开。登录过程中只有宿主机回环地址发布了 noVNC 端口，请通过上面的 SSH 转发从远程连接。

### 3. 启动 MCP 服务

服务容器只读挂载同一个数据卷，并将端口 `3000` 发布到宿主机的回环地址。

```bash
docker run -d --name zhihu-mcp --init --shm-size=512m \
  -p 127.0.0.1:3000:3000 \
  --mount type=volume,source=zhihu-mcp-profile,target=/var/lib/zhihu-mcp,readonly \
  zhihu-mcp
```

客户端连接地址仍为 `http://127.0.0.1:3000/mcp`。在 `config.json` 中保留 `server.transport: "http"` 即可通过映射的端口访问。

登录过期时，用第 2 步任一方式重新登录，再执行 `docker restart zhihu-mcp` 加载新快照。

HTTP 入口适用于服务端客户端调用，带 `Origin` 的浏览器请求会被拒绝。服务本身没有鉴权，远程部署时请通过带鉴权的网关提供访问。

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

搜索命中的回答可以直接用 `zhihu_get_answer` 读取。要按问题页的默认排序选回答，先调用 `zhihu_list_answers`。读取楼中楼时，把 `zhihu_list_comments` 返回的主评论 `commentId` 作为 `rootCommentId`。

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

列表结果由 `items` 和 `page` 组成。`page` 包含 `offset`、`limit` 和 `hasMore`。`hasMore` 为 `true` 表示缓存中已有后续条目，`false` 表示已确认读到末尾，`null` 表示尚无法确认。服务会在一次调用里逐批补齐请求区间，并保留整批去重结果。遇到访问限制或加载停滞时，可能返回部分结果；较长的评论回复串也可能只返回首批可读取的回复。

问题说明和正文为纯文本。图片在原位置显示为 `[图片]`，有替代文字时显示为 `[图片：替代文字]`。

## 服务配置

修改项目根目录的 [config.json](config.json)，然后重启 MCP 服务。也可设置 `ZHIHU_CONFIG` 指定其他 JSON 文件。配置字段可省略，服务会校验字段名、类型和取值。

| 字段 | 默认值 | 用途 | 环境变量覆盖 |
| --- | --- | --- | --- |
| `server.transport` | `"http"` | 启动方式，可选 `"http"` 或 `"stdio"` | |
| `server.host` | `"127.0.0.1"` | HTTP 监听地址，Docker 镜像默认使用 `0.0.0.0` | `ZHIHU_HTTP_HOST` |
| `server.port` | `3000` | HTTP 监听端口，取值为 `1` 到 `65535` | `ZHIHU_HTTP_PORT` |
| `browser.headed` | `false` | 设为 `true` 时显示服务使用的 Chromium 窗口 | `ZHIHU_HEADED`，`1` 有头，`0` 无头 |
| `browser.profileDir` | `.zhihu-profile` | 服务、登录脚本和手动测试共用的快照目录 | `ZHIHU_PROFILE` |
| `login.timeoutMs` | `60000` | 浏览器和扫码登录的总超时，单位为毫秒，取值为 `1` 到 `2147483647` | |
| `pageCache.maxPages` | `20` | 同时打开的页面上限，须为正整数 | `ZHIHU_MAX_PAGES` |
| `pageCache.idleTtlMs` | `300000` | 空闲页面保留时长，单位为毫秒，最大为 `2147483647` | `ZHIHU_PAGE_IDLE_TTL_MS` |

配置优先级为 **环境变量 > JSON 文件 > 内置默认值**。JSON 中的相对快照路径以配置文件所在目录为基准。通过 `ZHIHU_CONFIG` 显式指定的文件需要存在。

达到页面上限时，服务关闭最久未使用的空闲页。所有页面都在使用时，新请求排队。需要续读的页面默认空闲五分钟后关闭，已读完的列表可在结果缓存有效期内继续分页读取。
