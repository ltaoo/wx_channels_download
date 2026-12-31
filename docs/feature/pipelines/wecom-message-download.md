---
title: 企微新消息自动下载
---

# 企微新消息自动下载

将下方 JSON 导入「自动化 → 导入 Pipeline」，新建并启用实例。在实例的「触发器配置」找到 Webhook 地址和令牌。地址最后一段是规则 ID，每个实例各有一份。

## 使用 wecom-ipad listen 直接推送

在已登录的 `wecom-notify/wecom-ipad` 目录下，把 `config.example.yaml` 复制为 `config.yaml`，填入实际的规则 ID 和令牌。令牌只填值，亦可留空并通过 `WECOM_DOWNLOAD_TOKEN` 提供。

```yaml
listen:
  interval: 2
  verbose: false
  webhook:
    url: "http://127.0.0.1:2022/api/v1/automation/webhook/规则ID"
    token: "替换为实例令牌"
```

```sh
chmod 600 config.yaml
go run ./cmd/wecom-ipad listen -config ./config.yaml
```

轮询间隔 `interval` 以秒为单位，默认 1。省略 `-config` 时自动读取账号数据目录下的 `config.yaml`。命令行参数优先于环境变量和 YAML，环境变量优先于 YAML。可用 `-interval 5` 临时调整轮询间隔，`-webhook=` 临时关闭推送。

也可以直接用以下 zsh 命令启动，输入令牌时不回显。

```zsh
read -rs 'WECOM_DOWNLOAD_TOKEN?Webhook Token: '
echo
WECOM_DOWNLOAD_TOKEN="$WECOM_DOWNLOAD_TOKEN" go run ./cmd/wecom-ipad listen \
  -webhook 'http://127.0.0.1:2022/api/v1/automation/webhook/规则ID'
unset WECOM_DOWNLOAD_TOKEN
```

默认读取 `~/.wecom-ipad` 的登录会话。网页添加的账号可通过 `listen -data 账号目录 -webhook 地址` 指定。支持 HTTPS 或本机回环 HTTP。启用后会从启动时的会话快照开始检查新消息，按序号补拉，跳过自己发出的消息。只推送下载所需的字段，下载器会保存链接及其查询参数。

实例忙、队列满、HTTP 429、5xx 和网络错误会每两秒重试。队列保存在内存，退出时未送达的消息不会补发。直接推送和下方脚本只需运行一种，避免重复触发。

## 旧版本通过本机脚本转发

1. 在 `wecom-notify/wecom-ipad` 目录运行 `go run ./cmd/wecom-ipad web`，打开 [本机会话页面](http://127.0.0.1:18765/) 并登录。支持 Web 密码的版本需先在 `~/.wecom-ipad/config.yaml` 中设置 `web.password`，或通过 `WECOM_WEB_PASSWORD` 提供。浏览器登录框的用户名可留空。
2. 保持下载器运行，在下载器仓库根目录执行以下命令，用实际的规则 ID 替换占位内容。按提示输入令牌，或通过环境变量 `WECOM_DOWNLOAD_TOKEN` 提供。

```sh
python3 docs/examples/wecom_message_webhook.py '规则ID'
```

转发脚本只访问本机。收到 Web 密码校验请求时，脚本会读取 `WECOM_WEB_PASSWORD` 或提示输入密码。这个密码和下载器的 Webhook 令牌分别配置。默认使用企微端口 18765 和下载器 API 端口 2022，可通过 `--ipad-port` 和 `--port` 修改。多账号时脚本会列出账号，添加 `--account 账号ID` 再启动。

脚本每两秒检查所选账号的**所有会话**，按序号补拉新消息，跳过自己发出的消息。只转发卡片的作品标识、文章链接和贴图标记，或文本中的候选分享链接。下载器会保存运行输入，分享链接可能含访问参数。按 Ctrl+C 停止，重启时以当时的会话列表为起点，不补发停机期间的消息。

## Webhook 消息格式

已有转发程序时，可直接将 `/api/messages` 返回的单条消息对象作为 JSON 正文，向实例地址发送 POST，携带 `Authorization: Bearer <令牌>` 和 `Content-Type: application/json`。下载器会自动将正文放入 `input.event.data`。以下每行代表一次请求，示例中的标识仅用于说明格式。

```json
{"article_url":"https://mp.weixin.qq.com/s/example"}
{"article_url":"https://mp.weixin.qq.com/s?__biz=example&mid=123&idx=1&sn=example&real_item_show_type=8","picture_post":true}
{"export_id":"export/example"}
{"text":"复制打开抖音 https://v.douyin.com/example/ 或小红书 http://xhslink.com/a/example"}
```

- 公众号和贴图共用 `article_url`，公众号下载器根据原文详情生成正文或图集资源。贴图标记描述本条内容。封面地址不参与下载。
- 视频号将 `export_id` 原样传给 `download_wxchannels_video` 的 `eid`，需要下载器的视频号查询功能可用。企微的 `token=0` 预览地址不能直接下载。
- 文本支持抖音视频、图集和小红书笔记的作品链接及短链。保留小红书的 `xsec_token` 等查询参数，HTTP 短链会升级为 HTTPS。同一条消息中的相同链接只处理一次。

收到 HTTP 202 表示流程已受理。实例忙时，转发脚本会保留当前消息，下一轮重试。已存在的任务会跳过，其他作品使用默认目录并自动开始下载。部分链接解析失败时会继续处理其余链接，最终将该次运行标为失败。过期、已删除或需要登录的作品可能无法解析，请在「自动化」查看运行记录，在「下载任务」确认文件是否下载完成。

## Pipeline JSON

<<< ../../examples/pipelines/wecom_message_download.json

## 本机转发脚本

<<< ../../examples/wecom_message_webhook.py
