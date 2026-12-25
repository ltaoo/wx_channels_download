---
title: 挂载本地文件
---

# 挂载本地文件

将已经保存在下载器服务端的封面、音频、字幕或其他附件关联到已有下载记录。接口为 `POST /api/v1/download_task/attach_file`；它只登记文件，不传输或重新下载文件。

## 挂载封面

先通过 `GET /api/v1/download_task/list` 获取任务 ID，再将文件保存到服务端允许的下载目录。下面的 `video_cover.jpg` 是相对于全局下载目录的已有文件：

```sh
curl -sS http://127.0.0.1:2022/api/v1/download_task/attach_file \
  -H 'Content-Type: application/json' \
  -d '{"task_id":42,"file_path":"video_cover.jpg","role":"cover"}'
```

挂载封面会在同一事务内创建已完成的文件资源、保存内容资产关联，并将下载记录和关联内容的 `cover_url` 更新为 `/api/file?path=...`。前端随后加载本地文件。

重复挂载相同任务下的同一文件会返回原有 `resource_id`，`created=false`。任务标题、状态和原有资源保持不变。可选的 `expected_cover_url` 用来防止覆盖已被其他操作修改的封面；它必须与下载记录当前的地址完全一致。

## 挂载音频和字幕

更换 `role` 表明文件用途。`asset_key` 用来区分同一角色下的不同文件；未提供时默认使用文件名，封面默认使用 `cover`。

| 文件用途 | role | asset_key 示例 |
| --- | --- | --- |
| 封面 | `cover` | `cover` |
| 音频 | `audio_variant` | `original` |
| 字幕 | `subtitle` | `zh-CN`、`en` |
| 文稿 | `transcript` | `original` |
| 普通附件 | `attachment` | 文件名 |

音频、字幕等文件只新增资源与内容资产关联，不改变封面。挂载字幕不会自动配置播放器字幕轨。

文件必须是非空普通文件，并位于全局下载目录、任务配置下载目录或该任务已有资源目录内。接口会检查符号链接解析后的真实路径，拒绝目录外文件。`source_url` 可选，用于保存原始 HTTP/HTTPS 来源地址。

成功响应使用 `code=0`；错误使用 `code=400`，`msg` 说明原因。失败时所有数据库修改回滚，磁盘文件保留，修正问题后可以重试。完整参数和示例见 [API Reference](./api)。

## 补齐历史封面

仓库脚本 `build/backfill-covers.py` 从 API 分页获取下载记录，优先在 NAS 下载封面；失败时改为本机下载并通过 SSH 上传。所有文件关联都通过挂载接口保存，脚本不访问 SQLite 数据库。

NAS 上的工作脚本默认通过 `http://127.0.0.1:2022` 调用接口，避免通过自身 VPN 地址回环访问；可用 `--remote-server` 指定其他地址。接口挂载失败时保留文件并报错，不会将其当作下载失败重复下载。

脚本必须连接到已经提供挂载接口的服务。使用 `--first` 验证第一条记录，或通过 `--task-id` 指定单个任务，确认后使用 `--all`。SSH 主机、端口和服务目录分别通过 `--ssh-host`、`--ssh-port`、`--remote-dir` 指定。封面文件名以 `_cover` 结尾；遇到同名但内容不同的文件时，保存到同级 `covers/<task_id>/` 子目录，保留原文件。接口逐条确认挂载结果，批次结束后抽查最多 10 条记录的文件访问。
