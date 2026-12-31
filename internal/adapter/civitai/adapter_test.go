package civitaiadapter

import (
	"encoding/json"
	"github.com/tidwall/gjson"
	"testing"

	"wx_channel/internal/database/model"
	"wx_channel/pkg/scraper/civitai"
)

func TestCivitaiAlbumDownload(t *testing.T) {
	result := &civitai.FetchResult{ExternalID: "post:7", SourceURL: "https://civitai.com/posts/7", Username: "Example", Title: "Landscape",
		PublishTime: 1700000000000, Description: "prompt", Metadata: json.RawMessage(`{"meta":{"Model":"SDXL"}}`),
		Images: []civitai.Image{{ID: "1", URL: "https://image.civitai.com/example/original=true/1.jpeg", Width: 832, Height: 1216},
			{ID: "2", URL: "https://image.civitai.com/example/original=true/2.jpeg"}}}
	handler := &handler{}
	for _, input := range []any{result, *result, json.RawMessage(must_json(t, result)), must_json(t, result)} {
		task, err := handler.BuildDownloadTaskFromFetch(input, json.RawMessage(`{"filename":"Custom","existing_action":"skip"}`))
		if err != nil {
			t.Fatal(err)
		}
		album, ok := task.ContentDetail.(*model.ContentAlbum)
		if !ok || album.ImageCount != 2 || len(task.Resources) != 2 || task.Content.Id != "civitai:post:7" || task.Account.Id != "civitai:example" || task.Task.Name != "Custom" {
			t.Fatalf("invalid album task: %+v", task)
		}
		for image_index, resource := range task.Resources {
			if resource.Endpoints[0].URL != result.Images[image_index].URL || resource.Resource.MergeOrder != image_index || resource.ContentAssets[0].SubjectKey != album.Images[image_index].ImageKey {
				t.Fatalf("image asset mismatch: %+v", resource)
			}
		}
		if task.Content.PublishTime == nil || *task.Content.PublishTime != result.PublishTime || gjson.Get(task.Content.Metadata, "source.meta.Model").String() != "SDXL" || len(gjson.Get(task.Content.Metadata, "images").Array()) != 2 {
			t.Fatal("lost metadata")
		}
	}
	for _, mutation := range []func(*civitai.FetchResult){
		func(item *civitai.FetchResult) { item.ExternalID = "post:8" },
		func(item *civitai.FetchResult) { item.Images[0].URL = "https://localhost/private" },
		func(item *civitai.FetchResult) { item.Images[1].ID = item.Images[0].ID },
		func(item *civitai.FetchResult) { item.Images = nil },
	} {
		var invalid civitai.FetchResult
		if err := json.Unmarshal(must_json(t, result), &invalid); err != nil {
			t.Fatal(err)
		}
		mutation(&invalid)
		if _, err := handler.BuildDownloadTaskFromFetch(&invalid, nil); err == nil {
			t.Fatal("invalid task accepted")
		}
	}
}

func must_json(t *testing.T, value any) []byte {
	t.Helper()
	data, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	return data
}
