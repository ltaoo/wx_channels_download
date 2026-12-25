---
title: 部署命令
---

# deploy

部署 Cloudflare Worker。该命令是父命令，需要指定二级命令。

## 用法

```sh
wx_video_download deploy <command>
```

## 前置条件

- 拥有 Cloudflare 账号，并获取 Account ID 和 API Token。
- API Token 需要有 Workers 相关的读写权限。
- 部署公众号 Worker 时，还需要 D1 相关权限。

## 二级命令

| 命令 | 说明 |
|------|------|
| `wx_video_download deploy mp` | 部署公众号 RSS/API Worker |
| `wx_video_download deploy sph` | 部署视频号查询 Worker |

## 通用配置

```yaml
cloudflare:
  accountId: "your-cloudflare-account-id"
  apiToken: "your-cloudflare-api-token"
```

| 配置项 | 说明 |
|--------|------|
| `cloudflare.accountId` | Cloudflare 账户 ID，可在 Workers 页面找到 |
| `cloudflare.apiToken` | Cloudflare API Token，需 Workers 读写权限 |

## deploy mp

部署公众号 RSS/API 相关的 Cloudflare Worker。

```sh
wx_video_download deploy mp
```

### 配置

```yaml
cloudflare:
  accountId: "your-cloudflare-account-id"
  apiToken: "your-cloudflare-api-token"
  workerName: "mp-rss-api"
  d1Name: "mp-rss-db"
  refreshToken: "refresh-token"
  adminToken: "admin-token"

mp:
  remoteServer:
    hostname: "your-remote-server-hostname"
```

| 配置项 | 说明 |
|--------|------|
| `cloudflare.workerName` | 公众号 Worker 名称 |
| `cloudflare.d1Name` | D1 数据库名称，命令会按名称查找，不存在时会创建 |
| `cloudflare.d1Id` | D1 数据库 ID；未配置 `d1Name` 时可直接指定 |
| `cloudflare.refreshToken` | 刷新公众号授权凭证接口所需 Token |
| `cloudflare.adminToken` | 管理员接口所需 Token |
| `mp.remoteServer.hostname` | 注入到 Worker 的远端服务地址 |

### 部署内容

- 部署嵌入 `internal/workers/mp/index.js` 的 Worker。
- 执行嵌入 `internal/workers/mp/migrations/` 的 D1 迁移。
- 注入 D1 绑定 `DB`，以及 `ADMIN_TOKEN`、`REFRESH_TOKEN`、`REMOTE_SERVER` 环境变量。

### 可用 API

| Method | Path | 说明 |
|--------|------|------|
| GET | `/api/mp/list` | 获取公众号列表 |
| GET | `/api/mp/msg/list` | 获取公众号消息列表 |
| POST | `/api/mp/refresh` | 刷新/同步公众号信息 |
| POST | `/admin/token/add` | 添加访问 Token |
| POST | `/admin/token/delete` | 删除访问 Token |
| GET | `/rss/mp` | RSS 订阅地址 |

## deploy sph

部署视频号视频信息查询页面到 Cloudflare Worker，提供 Web 界面查询视频号视频下载地址。

首次使用请参考[分享链接解析](../feature/wxchannels/share-link.md)，其中包含 Cookie 获取、分平台部署命令和页面使用步骤。

!!不要提供给外部使用，仅自己使用即可，有被限制使用 yuanbao 的风险!!

```sh
wx_video_download deploy sph
```

### 配置

在配置文件中添加或修改以下字段：

```yaml
cloudflare:
  accountId: "your-cloudflare-account-id"
  apiToken: "your-cloudflare-api-token"
  sphWorkerName: "worker-name"
  sphCookie: "hy_token=替换为令牌值; hy_user=替换为用户值"
  sphCredential: "自己设置的 API 访问凭证"
```

| 配置项 | 说明 |
|--------|------|
| `cloudflare.accountId` | Cloudflare 账户 ID，可在 Workers 页面找到 |
| `cloudflare.apiToken` | Cloudflare API Token，需 Workers 读写权限 |
| `cloudflare.sphWorkerName` | 视频号查询 Worker 名称，部署后标识该 Worker |
| `cloudflare.sphCookie` | 可选的元宝初始 Cookie，启用同步后优先保留线上已有的 `COOKIE` Secret |
| `cloudflare.sphCredential` | 访问 API 所需的凭证，部署时注入 `ACCESS_CREDENTIAL` 环境变量 |

元宝 Web 端指 <https://yuanbao.tencent.com/>，登录后复制 Cookie。可以使用 [dm-extension](https://github.com/ltaoo/dm-extension) 插件的「复制已选」，或在开发者工具中复制 `hy_token` 和 `hy_user`，详细操作见[获取元宝 Cookie](../feature/wxchannels/share-link.md#cookie)。

### 自动同步元宝 Cookie

1. 在同一个 `cloudflare` 配置块内设置 `sphCookieSyncToken`，填写专用于此账户的 Cloudflare API Token，只授予 Workers Scripts 编辑权限。部署时会把它保存为 Worker Secret。它可以修改账户内的 Worker，请仅在自己的可信 Worker 上启用。留空时同步接口关闭，继续使用手动配置。
2. 如需加密上传，另设 `sphCookieSyncUUID` 和 `sphCookieSyncPassword`，使用专用 UUID 和随机密码。部署只上传 UUID 和派生密钥。两项都留空时，在插件中选择「不加密」，仍须使用 HTTPS 和访问凭证。
3. 执行一次 `deploy sph`。打开 dm-extension 的「Cookie 同步」，新增独立配置，保留原来的 FindRSS 配置。接口填 `https://<worker-name>.<subdomain>.workers.dev/api/cookies/update`，方法选 POST。在「更多」中添加请求头 `Authorization`，值填 `Bearer <sphCredential>`，此处只用视频号 API 访问凭证。不要把 Cloudflare API Token 填到插件中。
4. 只勾选 `*.tencent.com`，因为 `hy_token` 可能在父域。此规则会将其他腾讯站点的 Cookie 一并发送到你的 Worker。若已配置加密，选择 AES-128-CBC（固定 IV）或 AES-256-CBC（兼容模式），填写相同的 UUID 和密码。
5. 登录元宝，设置间隔（例如 5 分钟），启用后点击「保存并同步当前」。浏览器和插件运行时会定时提交。成功时插件显示接收的 Cookie 数量。

Worker 只选取适用于元宝解析接口的 `hy_token` 和可选的 `hy_user`。值变化时调用 [Cloudflare Secrets API](https://developers.cloudflare.com/api/workers/secrets/methods/update/) 更新 `COOKIE` 并生成新版本。相同值跳过写入。未登录、过期或空上传不会清除旧值。若要撤销登录态，先停用插件同步，再删除线上 `COOKIE` 和本地 `sphCookie`。

开启同步后，再次部署会继承已有的 `COOKIE` Secret。首次从旧版普通变量迁移时使用本地 `sphCookie` 初始化，留空则需先同步一次。关闭同步后部署会重新使用本地 `sphCookie`。

!!不要提供给外部使用，仅自己使用即可，有被限制使用 yuanbao 的风险!!

### 部署内容

- 部署嵌入 `internal/workers/sph/worker.js` 的 Worker。
- 同时上传嵌入的 `internal/workers/sph/index.html` 和 `build/icon.png`。
- 解析时直接读取 `env.COOKIE`。Cookie 和访问凭证均作为 Secret 部署。
- 访问凭证以 `ACCESS_CREDENTIAL` 环境变量注入 Worker；未配置时部署命令会拒绝部署。

### 访问认证

浏览器可直接打开 Worker 页面。在页面的「访问凭证（调用接口需要）」输入框填写 `cloudflare.sphCredential`，点击「保存凭证」，然后粘贴分享链接并点击「查询」。页面会在 API 请求中携带保存的凭证。

直接调用 API 时可使用 Bearer Token：

```sh
curl -H 'Authorization: Bearer <sphCredential>' \
  -H 'Content-Type: application/json' \
  -d '{"url":"https://weixin.qq.com/sph/example"}' \
  'https://<worker-name>.<subdomain>.workers.dev/api/fetch_video_profile'
```

也可使用 Basic Auth：`curl -u 'wxchannels:<sphCredential>' ...`。

### 可用 API

| Method | Path | 说明 |
|--------|------|------|
| GET | `/` | 视频号视频信息查询页面 |
| GET | `/favicon.ico` | 页面图标 |
| GET | `/icon.png` | 页面图标 |
| POST | `/api/cookies/update` | 接收 dm 插件的元宝 Cookie，需启用同步 |
| POST | `/api/fetch_video_profile` | 通过分享链接获取视频号视频信息 |
| POST | `/api/download_feed_zip` | 将图集及 BGM 打包为 ZIP |

页面和静态资源可直接访问；除 CORS 预检请求外，API 均需认证。认证失败返回 `401`；Worker 未配置 `ACCESS_CREDENTIAL` 时 API 返回 `503`。
