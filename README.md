# AI4Kingdom

服务教会与基督徒家庭的 AI 助手平台，正式网站：[ai4kingdom.org](https://ai4kingdom.org)。

本仓库是平台的 Next.js 应用。页面以 iframe 嵌入 WordPress 网站；会员与付款由 WordPress 管理，AI 对话、讲章处理与点数由本应用负责。

**目录**：[功能](#功能) · [架构](#架构) · [本地开发](#本地开发) · [核心概念](#核心概念) · [新增聊天助手](#新增聊天助手) · [新增教会单位](#新增教会单位) · [部署](#部署) · [转录与讲章 Worker](#转录与讲章-worker)

## 功能

| 类别 | 内容 | 主要路径 |
|---|---|---|
| 牧者助手 | 上传讲章（文件、音频或 YouTube 链接），自动转录并生成信息总结、每日灵修、查经指引 | `/sunday-guide-v2`、`/user-sunday-guide-v2` |
| 教会与牧者专页 | 各单位有自己的讲章库、上传名单与问答助手 | `/agape-church`、`/east-christ-home`、`/cfsc-church`、`/chinese-pastor-network`、`/jian-zhu`、`/zhiming-yuan` |
| 属灵与家庭助手 | 灵修伙伴、人生导师、宋尚节、寇世远、家庭教育、儿童与家庭辅导 | `/spiritual-partner`、`/life-mentor`、`/johnsung`、`/kou-shih-yuan`、`/homeschool`、`/child-mental`、`/teen-console`、`/home-console` |
| 工具 | AI 工具介绍、AI 短视频生成 | `/ai-tools`、`/creative-studio` |
| 后台 | 用户权限、点数、提示词、AI 工具与流量统计 | `/management`、`/user-permissions`、`/token-management`、`/admin/prompts`、`/admin/ai-tools`、`/site-analytics` |

## 架构

```
WordPress（ai4kingdom.org：会员、付款、页面）
  │  iframe 嵌入页面；签发会员身份 token
  ▼
Next.js 应用（AWS Amplify）
  ├── OpenAI    对话（Responses API）、向量库检索、语音转录
  ├── DynamoDB  对话记录、讲章、用量、提示词、流量统计
  └── Fly.io worker  YouTube／大音频转录、讲章内容生成
```

技术栈：Next.js 15（App Router）、React 19、TypeScript、AWS Amplify Gen 2、DynamoDB、OpenAI API。

### 目录结构

| 路径 | 说明 |
|---|---|
| `app/` | 页面与 API 路由（`app/api/`） |
| `app/config/` | 聊天类型、助手与向量库 ID、助手指令、方案额度 |
| `app/lib/` | 服务器端共用逻辑：身份验证、点数、OpenAI、讲章处理 |
| `services/youtube-audio-worker/` | Fly.io 转录与讲章生成服务（[说明](#转录与讲章-worker)） |
| `wp-mu-plugins/` | WordPress 端的 must-use 插件 |
| `scripts/` | 维护脚本 |
| `docs/` | 设计与部署文档 |

## 本地开发

需要 Node.js 20 或以上版本。

```bash
git clone https://github.com/AI4Kingdom-org/ai_4kingdom.git
cd ai_4kingdom
npm ci --legacy-peer-deps
cp .env.local.example .env.local   # 然后填入下表的变量
npm run dev
```

打开 `http://localhost:3000`。

> ⚠️ 数据表名称的默认值与正式环境相同。若使用正式环境的 AWS 凭证，本地操作会直接读写正式数据。

### 环境变量

必填：

| 变量 | 用途 |
|---|---|
| `OPENAI_API_KEY` | OpenAI API 密钥 |
| `WP_SERVICE_TOKEN` | 签发与验证会员／访客身份；须与 WordPress 的 `A4K_SERVICE_TOKEN` 一致。未设置时，需要身份的 API 无法使用 |
| `NEXT_PUBLIC_REGION` | DynamoDB 所在区域，例如 `us-east-2` |
| `NEXT_PUBLIC_ACCESS_KEY_ID`、`NEXT_PUBLIC_SECRET_ACCESS_KEY` | 存取 DynamoDB 的 AWS 凭证 |
| `NEXT_PUBLIC_DYNAMODB_TABLE_NAME` | 对话记录表，通常为 `ChatHistory` |

> ⚠️ 两个 AWS 凭证变量虽带 `NEXT_PUBLIC_` 前缀，但只能在服务器端代码中使用。一旦在客户端组件中引用，Next.js 会把它们打包进浏览器代码，造成密钥外泄。

选填：

| 变量 | 用途 |
|---|---|
| `YOUTUBE_WORKER_URL`、`YOUTUBE_WORKER_SECRET` | 转录 worker 的网址与共用密钥。未设置时，讲章生成等工作改在本机执行 |
| `ADMIN_USER_IDS` | 超级管理员的 WordPress 用户 ID，以逗号分隔 |
| `GUEST_IP_DAILY_CREDITS`、`GUEST_DAILY_BUDGET_CREDITS` | 访客每日点数上限：单一 IP／全站合计 |
| `CREATIVE_RENDER_CREDITS` | 每次生成视频扣除的点数 |
| `OPENAI_RESPONSES_MODEL` | 助手没有指定模型时使用的默认模型 |
| `WORDPRESS_SITE_URL`、`WORDPRESS_MEDIA_USERNAME`、`WORDPRESS_MEDIA_APP_PASSWORD` | 将 AI 工具图标上传到 WordPress 媒体库 |

切勿提交 `.env.local` 或任何密钥。

### 常用命令

| 命令 | 用途 |
|---|---|
| `npm run dev` | 启动开发服务器 |
| `npm run build` | 生产构建 |
| `npm start` | 运行生产构建 |
| `npm run test:security` | 运行存取权限测试 |

## 核心概念

### 身份与点数

- **会员**：WordPress 确认登录后签发短效 token，由本应用的服务器端验证。
- **访客**：无需登录即可使用助手，每台设备有一次性的试用点数。
- API 一律以签名 token 判断身份，不可相信前端传来的 `userId`。相关函数在 `app/lib/identity/`。
- 1,000 tokens = 1 点。各方案额度统一定义在 `app/config/plans.ts`：

| 身份 | 点数 |
|---|---|
| 访客 | 50（一次性） |
| 免费会员 | 300／月 |
| Pro | 3,000／月 |
| Ultimate | 10,000／月 |

### AI 对话

- 使用 OpenAI Responses API 与 Conversations，共用代码在 `app/lib/openai/`。
- 助手的模型与指令定义在 `app/config/assistantProfiles.ts`。代码中的 `asst_...` ID 只是查找这份设置的键；OpenAI 的 Assistants API 已停用，无需也无法再到 OpenAI 后台创建 Assistant。
- 资料检索使用 OpenAI 向量库，每次调用时传入该助手的 `vectorStoreId`。
- 对话 ID（`conv_...`）沿用旧字段名 `threadId`，存于 `ChatHistory` 表。

### 讲章处理

上传讲章后，应用把生成工作交给 Fly.io worker，结果写回 DynamoDB，前端轮询进度。原因是 Amplify 约 28 秒后就会中断请求，不足以完成生成。

生成逻辑在 `app/lib/sunday-guide/processDocument.ts`。**修改它或它的依赖后，必须重新打包并部署 worker**，否则正式环境仍会运行旧版本，详见[修改讲章生成逻辑](#修改讲章生成逻辑)。

## 新增聊天助手

以下以 `new-chat` 为例。

1. **`app/config/constants.ts`**：在 `ASSISTANT_IDS` 与 `VECTOR_STORE_IDS` 各加一项。助手 ID 可用任意唯一字符串；向量库须先在 OpenAI 创建。未登记的向量库会被 `/api/chat` 拒绝。

   ```typescript
   NEW_CHAT: 'new-chat-assistant',   // ASSISTANT_IDS
   NEW_CHAT: 'vs_xxxx',              // VECTOR_STORE_IDS
   ```

2. **`app/config/assistantProfiles.ts`**：以同一个助手 ID 登记模型与指令。漏掉这一步，助手将无法按预期回答。

   ```typescript
   "new-chat-assistant": {
     "model": "gpt-5.6-terra",
     "instructions": "你是……",
   },
   ```

3. **`app/config/chatTypes.ts`**：在 `ChatType`、`CHAT_TYPES`、`CHAT_TYPE_CONFIGS` 与 `CHAT_CONFIGS` 加入 `new-chat`。

4. **`app/new-chat/page.tsx`**：创建页面，并用 `WithChat` 包裹内容。

   ```tsx
   'use client';

   import WithChat from '@/app/components/layouts/WithChat';
   import Chat from '@/app/components/Chat/Chat';
   import { CHAT_TYPES } from '@/app/config/chatTypes';
   import { ASSISTANT_IDS, VECTOR_STORE_IDS } from '@/app/config/constants';

   export default function NewChatPage() {
     return (
       <WithChat chatType={CHAT_TYPES.NEW_CHAT}>
         <Chat
           type={CHAT_TYPES.NEW_CHAT}
           assistantId={ASSISTANT_IDS.NEW_CHAT}
           vectorStoreId={VECTOR_STORE_IDS.NEW_CHAT}
         />
       </WithChat>
     );
   }
   ```

   需要浮动对话框、开场问候与会员对话记录时，可参考 `app/life-mentor/page.tsx`。

5. **嵌入 WordPress**：在 `hello-biz` 主题的 `functions.php` 注册 `[new_chat_iframe]` shortcode（参考现有的 `*_iframe`），再放进页面。若要对访客开放，还须在 `wp-mu-plugins/a4k-public-iframes.php` 的对照表加入：

   ```php
   'new_chat_iframe' => '/new-chat/',
   ```

## 新增教会单位

步骤见 [add-church-unit.md](add-church-unit.md)。

> ⚠️ 该文档与 `add-church-unit.js` 仍引用已移除的 ChatKit，脚本会在中途失败并留下部分修改。更新之前，请参考 `app/east-christ-home/` 手动新增。

## 部署

- **应用**：AWS Amplify 按 `amplify.yml` 构建。新增服务器端环境变量时，除了在 Amplify 控制台设置，还须加进 `amplify.yml` 中生成 `.env.production` 的部分，否则运行时读不到。
- **Worker**：单独部署到 Fly.io，见[部署 Worker](#部署-worker)。
- **WordPress 插件**：把 `wp-mu-plugins/` 中的文件上传到网站的 `wp-content/mu-plugins/`，不会随应用自动部署。

## 转录与讲章 Worker

`services/youtube-audio-worker/` 是部署在 Fly.io 的 Express 服务，负责主应用在 AWS Amplify 上做不到的长时间工作：

- **YouTube 转录**：YouTube 会封锁 AWS 的 IP，因此改由这里获取字幕或下载音频。
- **大型音频转录**：浏览器直接上传到这里（最大 250 MB），绕过 Amplify 的 10 MB 限制。
- **讲章内容生成**：信息总结、每日灵修、查经指引。

```
浏览器 ──► Next.js 应用（Amplify）──► worker（带 x-worker-secret）
   │                                     ├── 转录：字幕，或 yt-dlp → ffmpeg 分片 → gpt-transcribe → GPT 整理格式
   │                                     └── 讲章生成 → 写回 DynamoDB，前端轮询结果
   └── 大型音频直传（带 15 分钟有效的上传通行证）──► worker
```

### API

| 方法与路径 | 用途 | 验证 |
|---|---|---|
| `GET /health` | 健康检查 | 无 |
| `POST /api/youtube-audio/start` | 开始转录，返回 202 与 `jobId` | 服务密钥 |
| `GET /api/youtube-audio/status/:jobId` | 查询转录进度与结果 | 服务密钥 |
| `POST /api/youtube-audio` | 同步转录，适合短视频 | 服务密钥 |
| `POST /api/audio-transcribe` | 上传音频并转录；内容为文件本身，文件名放在 `X-Filename` | 服务密钥或上传通行证 |
| `POST /api/sunday-guide/process-document` | 开始生成讲章内容，收到即返回 202 | 服务密钥 |
| `GET /api/sunday-guide/jobs` | 列出这台机器正在处理的讲章 | 服务密钥 |

- 服务密钥放在 `x-worker-secret` 标头，只能由服务器端使用，不可发送到浏览器。
- 上传通行证放在 `x-upload-token` 标头，由主应用发给登录会员。
- 未设置 `WORKER_SECRET` 时，除 `/health` 外一律返回 503。

YouTube 转录的请求示例：

```json
{
  "url": "https://www.youtube.com/watch?v=...",
  "startTime": "00:05:00",
  "endTime": "00:25:00"
}
```

`startTime` 与 `endTime` 可省略，格式为 `HH`、`HH:MM` 或 `HH:MM:SS`。单次最长处理 180 分钟。

同步转录的响应如下；后台任务完成时，相同内容放在 `result` 字段：

```json
{
  "transcript": "整理后的文字...",
  "source": "whisper",
  "videoId": "abc123def45",
  "charCount": 1234
}
```

`source: "whisper"` 是为兼容现有客户端而保留的标记，实际使用的模型是 `gpt-transcribe`。

### Worker 环境变量

| 变量 | 必填 | 用途 |
|---|---|---|
| `OPENAI_API_KEY` | 是 | OpenAI API 密钥 |
| `WORKER_SECRET` | 是 | 服务密钥，须与主应用的 `YOUTUBE_WORKER_SECRET` 相同 |
| `NEXT_PUBLIC_ACCESS_KEY_ID`、`NEXT_PUBLIC_SECRET_ACCESS_KEY`、`NEXT_PUBLIC_REGION` | 讲章生成需要 | 存取 DynamoDB |
| `WORKER_SECRET_NEXT` | 否 | 更换密钥期间同时接受的第二把密钥 |
| `YOUTUBE_COOKIES_B64` 或 `YOUTUBE_COOKIES` | 否 | yt-dlp 使用的 YouTube cookies |
| `YTDLP_PROXY`、`OPENAI_HTTP_PROXY` | 否 | 对外连接的代理 |
| `WHISPER_CONCURRENCY` | 否 | 同时转录的分片数，默认 3 |
| `FORMAT_CONCURRENCY`、`FORMAT_CHUNK_CHARS` | 否 | 整理格式的并行数与每段字数，默认 4 与 6000 |
| `PORT` | 否 | 默认 8080 |

更换密钥的步骤与过渡期设置见 [docs/worker-auth-deploy.md](docs/worker-auth-deploy.md)。

### 在本地运行 Worker

需要 Node.js 20 或以上版本；转录功能另需 `ffmpeg`、Python 3 与 `youtube-transcript-api`。

在 Windows 或 macOS 测试 YouTube 转录时，还要自行安装最新版 `yt-dlp` 并加入 PATH；找不到或版本过旧时，服务会自动下载，但只下载 Linux 版。

```bash
cd services/youtube-audio-worker
npm install
cp .env.example .env      # 填入密钥
node --env-file=.env --import tsx src/index.ts
```

服务默认在 `http://localhost:8080`。`npm run dev` 会在代码变更时自动重启，但不会读取 `.env`，需先自行设置环境变量。

### 部署 Worker

先安装 [Fly CLI](https://fly.io/docs/flyctl/install/) 并执行 `fly auth login`。打包需要主项目的 `esbuild`，因此要先在仓库根目录安装过依赖。

```bash
cd services/youtube-audio-worker
npm run deploy
```

一律使用 `npm run deploy`，不要直接执行 `fly deploy`：前者会先重新打包讲章生成代码。

首次部署前先设置 secrets，再到 Amplify 设置 `YOUTUBE_WORKER_URL` 与 `YOUTUBE_WORKER_SECRET`：

```bash
fly secrets set OPENAI_API_KEY=... WORKER_SECRET=...
fly secrets set NEXT_PUBLIC_ACCESS_KEY_ID=... NEXT_PUBLIC_SECRET_ACCESS_KEY=... NEXT_PUBLIC_REGION=us-east-2
```

若要部署到自己的 Fly 账号，请先执行 `fly apps create <名称>`，并修改 `fly.toml` 的 `app`。

`fly.toml` 目前设置为 2 个共享 CPU、2 GB 内存，并至少保持一台机器运行，会产生费用。

### 修改讲章生成逻辑

源代码在 `app/lib/sunday-guide/processDocument.ts`，打包成 worker 的 `generated/process-document.cjs`。Docker 构建时看不到主项目，所以这个文件必须提交。

修改源代码或它的依赖后：

1. 执行 `npm run deploy`（打包并部署）。
2. 提交更新后的 `generated/process-document.cjs`。

部署时仍在处理的讲章会标记为失败，用户需重新点击「开始处理」，请避开使用高峰。

### Worker 故障排除

在 `services/youtube-audio-worker/` 目录下执行：

```bash
fly status        # 机器状态
fly logs          # 实时日志
fly ssh console   # 进入容器
```

| 现象 | 可能原因 |
|---|---|
| 返回 503 `WORKER_NOT_CONFIGURED` | 没有设置 `WORKER_SECRET` |
| 主应用调用时验证失败 | 两边的密钥不一致 |
| 查询进度返回 404 `JOB_NOT_FOUND` | 任务已过期或机器重启过，需重新开始 |
| 讲章生成仍是旧行为 | 改了主项目但没有重新打包部署 |

## 参与贡献

请从 `main` 创建分支并提交 Pull Request，提交前运行 `npm run test:security` 与 `npm run build`。

## 许可证

[MIT No Attribution（MIT-0）](LICENSE)
