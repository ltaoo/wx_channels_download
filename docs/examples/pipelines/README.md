# 自动化 Pipeline 示例

此目录统一保存可导入的 Pipeline JSON，文档页面直接引用这些文件。可在「自动化 → 导入 Pipeline」中粘贴文件内容导入；已经导入的流程不会随示例文件自动更新。

| 文件 | 功能 | 建议触发方式 |
| --- | --- | --- |
| `01_creator_video_sync.json` | 通过 HTTP 接口逐页检查视频，仅下载缺失视频，遇到整页已存在时停止；手动执行可勾选 `force` 全量请求 | 每天 12:00、18:00（已内置） |
| `01_creator_video_sync_service.json` | 使用内置工具获取列表，其余增量检查与下载流程和 HTTP 版相同；手动执行可勾选 `force` 全量请求 | 每天 12:00、18:00（已内置） |
| `01_douyin_creator_video_sync.json` | 抖音：逐页同步视频和图集，复用列表媒体，仅下载缺失作品 | 每天 12:00、18:00（已内置） |
| `01_instagram_creator_video_sync.json` | Instagram：逐页检查帖子，为缺失帖子获取详情并下载视频和图集 | 每天 12:00、18:00（已内置） |
| `02_creator_live_record.json` | 查询创作者当前直播，开播时创建录制任务 | Cron `*/1 * * * *` |
| `03_creator_new_video_notify.json` | 按本地下载任务判断新视频，支持企业微信和通用 Webhook | Cron `*/5 * * * *` |
| [wecom_message_download.json](wecom_message_download.json) | [企微新消息自动下载](../../feature/pipelines/wecom-message-download.md)，支持公众号、贴图、视频号以及文本中的抖音和小红书链接 | Webhook（已内置） |
| `download_finished_qiniu_webhook.json` | 通过 JS 自定义节点上传七牛云，再发送任务详情到 Webhook | 事件 `downloadtask.finished`（已内置） |
| `node_status_demo.json` | 通过子流程循环演示节点状态刷新 | 手动触发 |

导入步骤、配置、通知行为及运行边界统一见[流程示例说明](../../feature/pipelines/index.md)。新视频通知第一次运行就会通知扫描范围内没有下载任务的视频；尚未创建下载任务的视频可能在后续运行中再次通知。

抖音示例同步视频与图集（含列表提供的实况照片视频），保留列表作品的完整媒体数据，通过 `create_download_task`（`build_from_fetch: true`）直接创建下载任务，无需再解析视频详情。已有任务仍按 `existing_action: skip` 跳过；即使整页已存在也会继续扫描，以补齐之前遗漏的图集。`max_videos` 沿用旧配置名，现在限制视频与图集的总作品数。已有流程需重新导入或更新已保存的流程定义；仅升级程序不会替换已导入的 JSON。

导入 [Instagram 配置](01_instagram_creator_video_sync.json) 后，在流程「配置」中填写 `username`，支持用户名、`@用户名` 或 HTTPS 主页链接；可在「配置下载目录与分页上限」节点修改 `download_dir`，留空使用默认目录。`max_pages` 默认 1000 页，`max_posts` 默认 100000 条去重帖子，均须为正整数；达到上限且扫描未完成时会报错。定时器按服务运行时区每天 12:00、18:00 执行。

流程沿 `next_marker` 逐页读取并按帖子 ID 跨页去重，再批量检查本地下载任务，仅为缺失帖子调用 `InstagramFetchDetailNode`，把新获取的完整媒体交给 `create_download_task`（`build_from_fetch: true`）。支持视频、单图与轮播图集，创建时仍以 `existing_action: skip` 避免重复任务。即使整页已有任务或当前页为空，只要还有游标就继续检查；缺失、无效或重复游标会报错，避免把未完成的扫描记为成功。已有失败任务也会跳过，需在下载列表重试；汇总中的 `submitted` 只表示已提交任务，不表示文件下载完成。公开主页使用未登录查询进行分页，无需配置登录 Cookie。运行环境需能访问 Instagram；受限或不可见的账号、帖子可能无法获取，平台访问或频率限制会直接报错。

七牛上传流程需先安装 `docs/examples/nodes/qiniu_upload.js`，详见[安装与 Hook 迁移](../../feature/pipelines/download-finished-qiniu-webhook.md)。

## 内置工具版视频同步

`01_creator_video_sync_service.json` 以 HTTP 版为基准，仅把「获取创作者视频列表」替换为 `get_wxchannels_account_videos` 内置工具，并移除 HTTP 专用的 `url`、`method`、`token` 配置。导入后同样在流程「配置」中填写 `username`；运行时需要视频号查询能力可用。HTTP 版只解析原始下划线字段；内置工具版只解析 `errCode/data` 包装及驼峰字段，两版不兼容对方的响应格式。定时触发、分页、批量检查、整页已存在时停止、手动执行时的 `force` 全量请求、并行提交下载及下载结果统计完全相同，下载均通过 `create_download_task` 复用列表媒体，不再查询详情。

内置工具版在顶层 `subflows` 中声明分页、列表查询和单个视频下载子流程。`WorkflowNode` 和 `LoopNode` 使用 `config.flow_id` 引用声明的键，循环和遍历会重复执行同一份定义；子流程内也可引用顶层的其他子流程。保存的模板保留引用，创建执行记录时冻结依赖，保证重试使用当时的定义。详情页直接展开子流程容器，显示内部节点的实时状态和日志。
