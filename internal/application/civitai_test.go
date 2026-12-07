package application

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"

	"wx_channel/internal/adapter"
	"wx_channel/internal/services"
)

type civitai_test_transport func(*http.Request) (*http.Response, error)

func (transport civitai_test_transport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func TestCivitaiPlatformIntegration(t *testing.T) {
	handler := adapter.Get("civitai")
	if handler == nil {
		t.Fatal("Civitai adapter not registered")
	}
	var catalog_found bool
	for _, platform := range services.ScraperPlatforms() {
		if platform.ID == "civitai" {
			catalog_found = true
			if !platform.List || !platform.Detail || len(platform.Tabs) != 2 || platform.Name != "Civitai" {
				t.Fatalf("incomplete catalog entry: %+v", platform)
			}
		}
	}
	if !catalog_found {
		t.Fatal("Civitai missing from catalog")
	}
	for _, address := range []string{"https://civitai.com/posts/7", "https://civitai.com/models/10?modelVersionId=12", "https://www.civitai.com/images/1"} {
		resolution, err := services.ResolveScraperPlatform(address)
		if err != nil || resolution.Platform != "civitai" {
			t.Fatalf("wrong URL resolution: %+v %v", resolution, err)
		}
	}
	original_transport := http.DefaultTransport
	t.Cleanup(func() { http.DefaultTransport = original_transport })
	http.DefaultTransport = civitai_test_transport(func(request *http.Request) (*http.Response, error) {
		if request.URL.Host != "civitai.com" || request.URL.Query().Get("cursor") != "opaque+==" {
			t.Fatalf("invalid homepage request: %s", request.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"items":[{"id":1,"postId":7,"username":"Example","url":"https://image.civitai.com/example/original=true/1.jpeg","type":"image"}],"metadata":{"nextCursor":"next"}}`))}, nil
	})
	output, err := services.FetchScraperPlatform(context.Background(), services.ScraperPlatformFetchRequest{
		Platform: "civitai", Operation: "list", Profile: "Example", Scope: "images", Page: "opaque+=="})
	if err != nil {
		t.Fatal(err)
	}
	list := output.(*services.ScraperPlatformListResult)
	if len(list.List) != 1 || list.List[0].Id != "civitai:post:7" || list.NextMarker != "next" {
		t.Fatalf("invalid homepage output: %+v", list)
	}
}
