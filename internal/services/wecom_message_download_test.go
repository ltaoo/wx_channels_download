package services

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"reflect"
	"strings"
	"testing"

	"wx_channel/internal/adapter"
	_ "wx_channel/internal/adapter/douyin"
	_ "wx_channel/internal/adapter/wxchannels"
	_ "wx_channel/internal/adapter/wxmp"
	_ "wx_channel/internal/adapter/xiaohongshu"
	"wx_channel/internal/database/model"
	"wx_channel/internal/mcpserver"
	"wx_channel/pkg/flowengine"
)

type wecom_download_backend struct {
	mcpserver.ScraperJobBackend
	mcpserver.WXChannelsBackend
	sources []string
	tasks   []string
}

func (b *wecom_download_backend) CreateScraperJob(_ context.Context, raw_url string, _ bool) (*mcpserver.ScraperJob, error) {
	b.sources = append(b.sources, raw_url)
	platform, err := DetectScraperPlatform(raw_url)
	if err != nil {
		return nil, err
	}
	if raw_url == "https://v.douyin.com/expired/" {
		return nil, fmt.Errorf("作品已失效")
	}
	var result json.RawMessage
	switch platform {
	case "wxmp":
		result = json.RawMessage(`{"bizuin":"a","mid":123,"idx":1,"user_name":"gh_test","content_noencode":"<p>文章</p>"}`)
		if strings.Contains(raw_url, "real_item_show_type=8") {
			result = json.RawMessage(`{"bizuin":"a","mid":123,"idx":1,"user_name":"gh_test","page_type":2,"picture_page_info_list":[{"cdn_url":"https://media.example/picture.jpg"}]}`)
		}
	case "douyin":
		result = json.RawMessage(`{"aweme_detail":{"aweme_id":"123","author":{"sec_uid":"owner"},"video":{"play_addr":{"url_list":["https://media.example/video.mp4"]}}}}`)
	case "xiaohongshu":
		result = json.RawMessage(`{"note":{"noteId":"123","user":{"userId":"owner"},"imageList":[{"urlDefault":"https://media.example/note.jpg"}]}}`)
	}
	output, err := json.Marshal(map[string]any{"platform": platform, "result": result, "download_info": map[string]any{}})
	return &mcpserver.ScraperJob{ID: "test", Status: "completed", Output: output}, err
}

func (b *wecom_download_backend) FeedProfile(_ context.Context, oid, nid, raw_url, eid string) (json.RawMessage, error) {
	if oid != "" || nid != "" || raw_url != "" {
		return nil, fmt.Errorf("expected eid only")
	}
	b.sources = append(b.sources, eid)
	return json.RawMessage(`{"errCode":0,"data":{"object":{"id":"123","contact":{"username":"owner"},"objectDesc":{"mediaType":4,"media":[{"url":"https://media.example/finder.mp4"}]}}}}`), nil
}

func (b *wecom_download_backend) CreateDownloadTask(_ context.Context, request mcpserver.DownloadTaskCreateRequest) (*mcpserver.DownloadTaskCreateResult, error) {
	if request.Config["existing_action"] != "skip" || request.AutoStart == nil || !*request.AutoStart {
		return nil, fmt.Errorf("expected auto-start and skip")
	}
	handler := adapter.Get(request.Platform)
	var task *adapter.DownloadTaskResult
	var err error
	if request.BuildFromFetch {
		task, err = handler.(adapter.FetchDownloadTaskBuilder).BuildDownloadTaskFromFetch(request.Content, json.RawMessage("{}"))
	} else {
		task, err = handler.BuildDownloadTask(request.Content, json.RawMessage("{}"))
	}
	if err != nil {
		return nil, err
	}
	if len(task.Resources) == 0 || len(task.Resources[0].Endpoints) == 0 || task.Resources[0].Endpoints[0].URL == "" {
		return nil, fmt.Errorf("missing download endpoint")
	}
	b.tasks = append(b.tasks, task.Task.PlatformId)
	return &mcpserver.DownloadTaskCreateResult{IDs: []int{1}}, nil
}

func TestWecomMessageDownload(t *testing.T) {
	_, db := new_automation_checkpoint_service(t)
	if err := db.AutoMigrate(&model.UserFlowDefinition{}, &model.UserFlowInstance{}, &model.FlowSchedule{}, &model.FlowRunNodeLog{}); err != nil {
		t.Fatal(err)
	}
	backend := &wecom_download_backend{}
	tools, err := mcpserver.NewToolSet(mcpserver.Config{ScraperJobs: backend, WXChannels: backend, DownloadTaskCreator: backend})
	if err != nil {
		t.Fatal(err)
	}
	engine := flowengine.NewWorkflowEngine()
	flowengine.RegisterServiceNode(engine, tools.ExecuteTool)
	service := NewAutomationService(db, nil, engine, nil, nil)
	defer service.Stop()
	raw, err := os.ReadFile("../../docs/examples/pipelines/wecom_message_download.json")
	if err != nil {
		t.Fatal(err)
	}
	flow, err := service.ImportFlowDefinition(string(raw))
	if err != nil {
		t.Fatal(err)
	}
	instance, err := service.CreateUserFlowInstance(flow.ID)
	if err != nil {
		t.Fatal(err)
	}
	rules, _, err := service.ListSchedules(ListSchedulesInput{InstanceID: instance.ID})
	if err != nil || len(rules) != 1 {
		t.Fatalf("expected one webhook, got %d, %v", len(rules), err)
	}
	token := automation_schedule_metadata(rules[0]).WebhookToken

	const article = "https://mp.weixin.qq.com/s/z17N2Twe7pnt7UW5hJGHiQ"
	const picture = "https://mp.weixin.qq.com/s?__biz=a&idx=1&mid=123&real_item_show_type=8&sn=test"
	const eid = "export/UzFfBgAAxK6kVDQGUW7FkszT4DCCGn0l4mR8fsmU7Gq0guXwaw"
	const dy = "https://v.douyin.com/Ab_C-12/"
	const xhs = "https://www.xiaohongshu.com/explore/68abcdef0000000001234568?xsec_token=abc%2B%3D&xsec_source=pc_share"
	for _, tc := range []struct {
		name           string
		msg            map[string]any
		sources, tasks []string
		failed         bool
	}{
		{"article", map[string]any{"article_url": article, "text": dy, "cover_url": "/api/article-cover"}, []string{article}, []string{"wxmp"}, false},
		{"picture", map[string]any{"article_url": picture, "picture_post": true}, []string{picture}, []string{"wxmp"}, false},
		{"finder", map[string]any{"export_id": eid, "cover_url": "/api/finder-cover", "text": dy}, []string{eid}, []string{"wxchannels"}, false},
		{"share text", map[string]any{"text": "复制打开抖音 " + dy + "，" + dy + " 小红书（" + xhs + "）。"}, []string{dy, xhs}, []string{"douyin", "xiaohongshu"}, false},
		{"short links", map[string]any{"text": "http://xhslink.com/a/xyz！ https://xhslink.cn/o/xyz"}, []string{"https://xhslink.com/a/xyz", "https://xhslink.cn/o/xyz"}, []string{"xiaohongshu", "xiaohongshu"}, false},
		{"ignore", map[string]any{"text": "你好 https://v.douyin.com.fake/123 https://xhslink.com@evil.test/abc https://www.douyin.com/user/123"}, nil, nil, false},
		{"outgoing", map[string]any{"mine": true, "text": dy}, nil, nil, false},
		{"bad card", map[string]any{"article_url": "https://mp.weixin.qq.com.fake/s/abc", "text": dy}, nil, nil, true},
		{"bad eid", map[string]any{"export_id": "https://channels.weixin.qq.com/finder-preview/pages/feed?token=0"}, nil, nil, true},
		{"expired", map[string]any{"text": "https://v.douyin.com/expired/ https://www.douyin.com/note/123"}, []string{"https://v.douyin.com/expired/", "https://www.douyin.com/note/123"}, []string{"douyin"}, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			backend.sources, backend.tasks = nil, nil
			run, err := service.TriggerWebhook(rules[0].ID, token, tc.msg)
			if err != nil {
				t.Fatal(err)
			}
			service.wg.Wait()
			run, err = service.GetRunMetadata(run.ID)
			if err != nil {
				t.Fatal(err)
			}
			want := model.FlowRunStatusCompleted
			if tc.failed {
				want = model.FlowRunStatusFailed
			}
			if run.Status != want || !reflect.DeepEqual(backend.sources, tc.sources) || !reflect.DeepEqual(backend.tasks, tc.tasks) {
				t.Fatalf("status=%s error=%s sources=%v tasks=%v", run.Status, run.Error, backend.sources, backend.tasks)
			}
		})
	}
}
