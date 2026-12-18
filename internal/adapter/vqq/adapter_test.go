package vqqadapter

import (
	"encoding/json"
	"testing"

	"wx_channel/internal/adapter"
	"wx_channel/internal/config"
	"wx_channel/pkg/scraper"
	"wx_channel/pkg/scraper/vqq"
)

func TestTencentArchiveIdentity(t *testing.T) {
	config.LoadPluginConfigs()
	if _, exists := config.Lookup("tencent.cookie"); !exists {
		t.Fatal("tencent.cookie configuration is missing")
	}
	if _, exists := config.Lookup("vqq.cookie"); exists {
		t.Fatal("obsolete cookie configuration is still registered")
	}
	handler := adapter.Get("tencent")
	if handler == nil || vqq.PlatformID != "tencent" {
		t.Fatal("tencent platform is not registered")
	}
	result := &vqq.FetchResult{
		Platform: "tencent", SourceURL: "https://v.qq.com/x/page/abcdefghijk.html",
		Profile:  scraper.Profile{Kind: "movie", Title: "Example"},
		Episodes: []scraper.Episode{{ID: "abcdefghijk", SourceURL: "https://v.qq.com/x/page/abcdefghijk.html"}},
	}
	output, err := handler.(adapter.FetchDownloadTaskBuilder).BuildDownloadTaskFromFetch(result, nil)
	if err != nil {
		t.Fatal(err)
	}
	if output.Content.Id != "tencent:abcdefghijk" || output.Content.PlatformId != "tencent" ||
		output.Account.Id != "tencent:official" || output.Account.PlatformId != "tencent" || output.Task.PlatformId != "tencent" {
		t.Fatalf("unexpected archive identity: content=%+v account=%+v task=%+v", output.Content, output.Account, output.Task)
	}
	var input struct {
		Platform string `json:"platform"`
	}
	if err := json.Unmarshal([]byte(output.Resources[0].Endpoints[0].URL), &input); err != nil || input.Platform != "tencent" {
		t.Fatalf("unexpected deferred input: %+v, %v", input, err)
	}
}
