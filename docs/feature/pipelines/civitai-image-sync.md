---
title: Civitai 图片同步
description: 定时分页同步 Civitai 模型最新版本预览图或用户完整帖子图集。
---

# Civitai 图片同步

复制下方 JSON，在「自动化 → 导入 Pipeline」中导入，再创建流程实例并填写配置。默认每天 12:00、18:00 运行，下载器需要保持运行；不需要 Worker、浏览器或账号 Cookie。

| 配置 | 用法 |
| --- | --- |
| `username` | 必填，例如 `ruanyi`、`Lykon` 或 `https://civitai.com/user/ruanyi/images` |
| `scope` | `images`（默认）：用户图片按帖子合并为图集；`models`：每个模型最新发布版本的预览图 |
| `nsfw` | 默认 `true`，包含接口允许访问的各级内容；`false` 仅请求 SFW。实际结果受官方接口权限和地区限制 |
| `remark` | 可选备注 |

下载目录在「配置下载目录与分页上限」节点的 `download_dir` 填写，留空使用应用默认目录。模型模式保存预览图和模型资料，不下载 `.safetensors` 等模型权重文件。图片采用 API 返回的原图地址，保留提示词、尺寸、模型和发布时间，不使用 RSS 的 450 像素缩略图。

流程按游标扫描所有可访问页面，每页批量检查已有下载任务，仅对缺失内容获取详情并创建任务。帖子详情补齐图集的全部分页；空页仍有游标时继续翻页，重复游标、来源不匹配和上游错误会使运行明确失败。视频不在同步范围内。模型没有可下载预览图时会报错。

模型的任务身份为 `civitai:version:<版本ID>`，新版本会创建新任务；帖子为 `civitai:post:<帖子ID>`，独立图片为 `civitai:image:<图片ID>`。已有任务（包括失败或未完成任务）会跳过；需要重试时到下载任务页面操作。同一帖子后来新增图片不会自动更新已有任务，需删除原任务后重新同步。流程每次扫描全部页面，不以整页已存在作为终止条件。

`max_pages` 默认 1000，`max_posts` 默认 100000；达到分页上限仍有下一页或超过内容上限时会失败。图集详情最多读取 1000 页。`submitted` 只表示下载任务已提交，实际文件状态在下载任务页面查看。

采集实现参考 `findrss-scripts/rss/civitai.js`；图片分页、`withMeta` 和内容筛选依据 [Civitai 官方图片 API](https://github.com/civitai/civitai-developer-docs/blob/main/site/reference/images.md)，模型版本依据 [模型 API](https://github.com/civitai/civitai-developer-docs/blob/main/site/reference/models.md)。列表只返回官方接口允许访问的内容。

<<< ../../examples/pipelines/01_civitai_creator_image_sync.json
