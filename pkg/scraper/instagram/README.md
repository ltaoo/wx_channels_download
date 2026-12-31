# Instagram 详情

`Client.FetchDetails` / `FetchDetailsContext` 接受帖子、Reel 或 TV 链接，通过媒体详情接口获取最新媒体地址和封面地址，返回现有的 `FetchResult`。使用运行目录中的 Instagram Cookie；登录失效、限流和帖子不可用等错误会返回给调用方。

```go
package example

import (
    "context"
    "wx_channel/pkg/cookies"
    "wx_channel/pkg/scraper/instagram"
)

func fetch_instagram_details(ctx context.Context, work_dir, post_url string) (*instagram.FetchResult, error) {
    client, err := instagram.NewClient(cookies.NewPersistentReader(work_dir))
    if err != nil {
        return nil, err
    }
    defer client.Close()
    return client.FetchDetailsContext(ctx, post_url)
}
```

封面地址位于 `result.Media[i].CoverURL`；图片、视频和轮播顺序沿用现有数据结构。响应中的帖子短码和媒体 ID 必须与请求匹配，避免关联到推荐内容或其他帖子。

原有 `Fetch` / `FetchContext` 仍先解析页面内嵌数据，页面没有帖子数据时会调用详情接口。第三方媒体地址带时效签名，应及时下载文件；归档时通过 `/api/v1/download_task/attach_file` 挂载本地封面，而非长期保存第三方地址作为展示资源。
