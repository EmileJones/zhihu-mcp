# 知乎 MCP

知乎 MCP 是一个让 AI 助手和其他 MCP 客户端查询知乎内容的服务。助手可以用关键词找到相关问题，继续读取问题详情和回答正文，查看评论、楼中楼回复和图片，并用返回的原文链接供你核对。使用前需要登录知乎，提供的工具均为只读。服务支持 Streamable HTTP 和 stdio，可以通过 Docker 启动，也可以在本机运行。

[Docker 快速启动](#docker) · [本机运行](#本机运行) · [配置字段](#本机配置) · [工具列表](#工具列表)

## Docker

### 1. 拉取镜像

拉取 MCP 镜像。使用 noVNC 登录时再拉取第二个镜像。

```bash
docker pull ghcr.io/emilejones/zhihu-mcp:latest
docker pull ghcr.io/emilejones/zhihu-mcp:novnc
```

### 2. 在容器中登录

任选一种方式。登录成功后，容器会把快照保存到 `zhihu-mcp-profile` 数据卷并退出。二维码和 noVNC 登录都从知乎登录页打开后开始计时，默认等待 60 秒。

#### 方式 A：终端扫码

用普通镜像启动一次性登录容器。在终端看到二维码后，用知乎 App 扫码并确认。

```bash
docker run --rm -it --init --shm-size=512m \
  -v zhihu-mcp-profile:/var/lib/zhihu-mcp \
  ghcr.io/emilejones/zhihu-mcp:latest node dist/index.js login --qr terminal
```

#### 方式 B：读取二维码图片

用普通镜像启动一次性登录容器。看到 `QR_CODE_PATH` 后，在容器仍运行时从另一个终端复制 PNG。

```bash
docker run --rm --name zhihu-qr-login --init --shm-size=512m \
  -v zhihu-mcp-profile:/var/lib/zhihu-mcp \
  ghcr.io/emilejones/zhihu-mcp:latest node dist/index.js login --qr image
```

```bash
docker cp "zhihu-qr-login:<QR_CODE_PATH 的值>" ./zhihu-login.png
```

用知乎 App 扫描复制出来的二维码，登录后可删除图片。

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
  -v zhihu-mcp-profile:/var/lib/zhihu-mcp \
  ghcr.io/emilejones/zhihu-mcp:novnc
```

看到 `noVNC is ready` 后，打开 `http://127.0.0.1:6080/vnc.html`，点击 **Connect**，在 Chromium 中登录。

### 3. 启动 MCP 服务

服务容器只读挂载同一个数据卷，并将端口 `3000` 发布到宿主机的回环地址。

```bash
docker run -d --name zhihu-mcp --init --shm-size=512m \
  -p 127.0.0.1:3000:3000 \
  -v zhihu-mcp-profile:/var/lib/zhihu-mcp:ro \
  ghcr.io/emilejones/zhihu-mcp:latest
```

Docker 宿主机上的默认服务地址为 `http://127.0.0.1:3000/mcp`。

登录过期时，用第 2 步任一方式重新登录，再执行 `docker restart zhihu-mcp` 加载新快照。

HTTP 入口适用于服务端客户端调用，带 `Origin` 的浏览器请求会被拒绝。

### 4. Docker 可选配置

在宿主机当前目录创建 `config.json`，按[配置字段](#本机配置)填写需要调整的设置。在对应的登录或服务 `docker run` 命令中，把下面这行加到镜像名之前：

```bash
-v "$PWD/config.json:/app/config.json:ro"
```

修改 `server.port` 时，同步调整 `-p` 最右边的容器端口。镜像预设的环境变量可通过 `docker run -e` 覆盖。

## 本机运行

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

登录成功后，快照保存到 `.zhihu-profile/storage-state.json`。快照含登录凭据，请保存在本机。登录默认等待 60 秒，可通过 `login.timeoutMs` 调整。用 `node dist/index.js login-check` 检查登录状态。重新登录后，重启服务以加载新快照。

### 3. 启动 MCP 服务

```bash
npm start
```

默认服务地址为 `http://127.0.0.1:3000/mcp`，使用 Streamable HTTP。需要在 MCP 客户端里调用知乎工具时，可以在该客户端中添加这个地址。

通过 stdio 接入时，让 MCP 客户端启动 `node /绝对路径/zhihu-search/dist/index.js serve --transport stdio`。显式传入 `--transport` 时，该值决定本次服务使用的传输方式。

`node dist/index.js` 显示命令帮助。`node dist/index.js manual-check` 使用磁盘快照打开知乎首页，供手动检查。开发时也可以用 `npm run cli -- <命令>`，它会先重新构建。

### 本机配置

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
| `tools.getAnswer.commentLimit` | `5` | `zhihu_get_answer` 随正文返回的主评论条数上限，取值为 `1` 到 `50` | — |
| `pageCache.maxPages` | `8` | 每个服务实例同时打开的页面上限，须为正整数 | `ZHIHU_MAX_PAGES` |
| `pageCache.idleTtlMs` | `120000`（2 分钟） | 待续读页面空闲多久后关闭，单位为毫秒，取值为 `1` 到 `2147483647` | `ZHIHU_PAGE_IDLE_TTL_MS` |
| `pageCache.taskTimeoutSeconds` | `60` | 浏览器任务从提交给页面池开始的总时限，单位为秒，取值为 `0.001` 到 `2147483.647` | `ZHIHU_BROWSER_TASK_TIMEOUT_SECONDS` |
| `resultCache.maxBytes` | `33554432`（32 MiB） | 结果快照按 UTF-8 序列化大小计算的容量上限。容量不足时淘汰最久未使用的数据 | `ZHIHU_RESULT_CACHE_MAX_BYTES` |
| `resultCache.ttlMs` | `600000`（10 分钟） | 结果快照自最后写入起的有效期，单位为毫秒 | `ZHIHU_RESULT_CACHE_TTL_MS` |

配置优先级为 **环境变量 > JSON 文件 > 内置默认值**。JSON 中的相对快照路径以配置文件所在目录为基准。通过 `ZHIHU_CONFIG` 显式指定的文件需要存在。

浏览器任务超时会返回 `request_timeout`。

远程部署时，请使用 HTTPS 并启用 API Key。将密钥写入本地 `config.json` 的 `server.apiKey`，或在启动时通过 `ZHIHU_API_KEY` 注入。可以用 `openssl rand -hex 32` 生成密钥。启用后，MCP 客户端的每个 HTTP 请求都需携带 `Authorization: Bearer <API_KEY>`，其中 `<API_KEY>` 替换为实际密钥。密钥缺失或不匹配时返回 HTTP `401`。该配置仅作用于 HTTP。

## 工具列表

知乎 ID 一律使用数字字符串，例如 `"591764104"`。

| 工具 | 参数 | 返回内容 |
| --- | --- | --- |
| `zhihu_search_questions` | `keyword`，可选 `offset`、`limit` | 问题标题、搜索摘要和命中的回答 ID `matchedAnswerIds` |
| `zhihu_get_question` | `questionId` | 问题标题、提问者的补充说明和回答数 |
| `zhihu_list_answers` | `questionId`，可选 `offset`、`limit` | 回答摘要和条目信息，`sort` 可选 `default` 或 `updated`，默认 `default` |
| `zhihu_get_answer` | `questionId`、`answerId` | 回答正文 `contentText`、完整性状态 `contentComplete`、图片 `images`、首批主评论 `comments` 和是否还有主评论 `hasMoreComments` |
| `zhihu_list_comments` | `questionId`、`answerId`，可选 `offset`、`limit` | 主评论及随附回复 `inlineReplies`，`sort` 可选 `score` 或 `ts`，默认 `score` |
| `zhihu_list_comment_replies` | `questionId`、`answerId`、`rootCommentId`，可选 `offset`、`limit` | 指定主评论下的回复列表，`replyToCommentId` 表示被回复的评论 |
| `zhihu_view_image` | `url`，或 `questionId`、`answerId`、`index` | 传图片 URL，或先读取回答再按正文里的图片编号查看。返回一个 MCP 图片块 |
| `zhihu_check_login` | 无 | 检查首页账号菜单和第一条推荐帖是否可读，返回 `status` 和 `message` |

搜索命中的回答可以直接用 `zhihu_get_answer` 读取。要按问题页的默认排序选回答，先调用 `zhihu_list_answers`。读取楼中楼时，把 `zhihu_list_comments` 返回的主评论 `commentId` 作为 `rootCommentId`。

`zhihu_get_answer` 按知乎默认排序返回最多 5 条主评论，随附的楼中楼回复计入各主评论的 `inlineReplies`。可在 `config.json` 中调整 `tools.getAnswer.commentLimit`。`hasMoreComments` 为 `true` 时，调用 `zhihu_list_comments`，保持默认排序并将 `offset` 设为 `comments.length` 即可续读。`false` 表示已确认没有更多主评论，`null` 表示无法确认。

每条问题和回答都带有原文链接 `url`。主评论和回复的 `url` 指向它们所属的回答。
