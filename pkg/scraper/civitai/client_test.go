package civitai

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"

	"github.com/tidwall/gjson"
)

type test_transport func(*http.Request) (*http.Response, error)

func (transport test_transport) RoundTrip(request *http.Request) (*http.Response, error) {
	return transport(request)
}

func test_client(t *testing.T, fetch func(*http.Request) string) *Client {
	t.Helper()
	client := NewClient()
	client.http_client.Transport = test_transport(func(request *http.Request) (*http.Response, error) {
		if request.URL.Host != "civitai.com" || request.Header.Get("Accept") != "application/json" || request.Header.Get("Referer") != "https://civitai.com/" {
			t.Fatalf("invalid API request: %v", request)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(fetch(request))), Header: http.Header{}}, nil
	})
	t.Cleanup(client.Close)
	return client
}

func image_json(id string, post_id string) string {
	return fmt.Sprintf(`{"id":%s,"postId":%s,"username":"Example","type":"image","url":"https://image.civitai.com/example/original=true/%s.jpeg","width":832,"height":1216,"createdAt":"2026-11-01T00:00:00Z","meta":{"prompt":"A landscape","Model":"SDXL"}}`, id, post_id, id)
}

const model_json = `{"id":10,"name":"Example model","creator":{"username":"Example"},"tags":["landscape"],"modelVersions":[{"id":11,"name":"v1","publishedAt":"2025-01-01T00:00:00Z","images":[]},{"id":12,"name":"v2","baseModel":"SDXL","publishedAt":"2026-01-01T00:00:00Z","description":"<p>Latest model</p>","images":[{"url":"https://image.civitai.com/example/original=true/1.jpeg","type":"image"},{"url":"https://image.civitai.com/example/video.mp4","type":"video"}]}]}`

func TestCivitaiModels(t *testing.T) {
	client := test_client(t, func(request *http.Request) string {
		if request.URL.Path == "/api/v1/models" {
			if request.URL.Query().Get("username") != "Example" || request.URL.Query().Get("sort") != "Newest" || request.URL.Query().Get("nsfw") != "true" {
				t.Fatal(request.URL)
			}
			return `{"items":[` + model_json + `],"metadata":{"nextCursor":"opaque+|cursor=="}}`
		}
		return model_json
	})
	page, err := client.FetchHomeContentsPage("https://civitai.com/models?username=Example", "models", "")
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Items) != 1 || page.NextMarker != "opaque+|cursor==" {
		t.Fatalf("invalid model list: %+v", page)
	}
	item := page.Items[0]
	if item.ExternalID != "version:12" || item.Title != "Example model - v2" || item.Description != "Latest model" || len(item.Images) != 1 || !strings.Contains(item.Images[0].URL, "original=true") {
		t.Fatalf("invalid latest version: %+v", item)
	}
	old_version, err := client.Fetch("https://civitai.com/models/10?modelVersionId=11")
	if err != nil || old_version.ExternalID != "version:11" {
		t.Fatalf("requested version: %+v %v", old_version, err)
	}
	if _, err := client.Fetch("https://civitai.com/models/10?modelVersionId=99"); err == nil {
		t.Fatal("missing version accepted")
	}
}

func TestCivitaiImagePagination(t *testing.T) {
	requests := 0
	client := test_client(t, func(request *http.Request) string {
		requests++
		query := request.URL.Query()
		if query.Get("withMeta") != "true" || query.Get("nsfw") != "X" {
			t.Fatal(request.URL)
		}
		if query.Get("username") != "" {
			return `{"items":[` + image_json("1", "7") + `,` + image_json("2", "7") + `],"metadata":{"nextCursor":"feed:next+=="}}`
		}
		if query.Get("postId") != "7" {
			t.Fatal(request.URL)
		}
		switch query.Get("cursor") {
		case "":
			return `{"items":[` + image_json("1", "7") + `],"metadata":{"nextCursor":"opaque+=="}}`
		case "opaque+==":
			return `{"items":[],"metadata":{"nextCursor":"last"}}`
		case "last":
			return `{"items":[` + image_json("1", "7") + `,` + image_json("2", "7") + `],"metadata":{}}`
		default:
			t.Fatal(request.URL)
			return ""
		}
	})
	page, err := client.FetchHomeContentsPage("Example", "images", "")
	if err != nil || len(page.Items) != 1 || page.Items[0].ExternalID != "post:7" || requests != 1 {
		t.Fatalf("list should deduplicate posts without fetching details: %+v %v", page, err)
	}
	post, err := client.Fetch("https://civitai.com/posts/7")
	if err != nil {
		t.Fatal(err)
	}
	if len(post.Images) != 2 || post.Images[1].ID != "2" || post.Title != "A landscape" || post.PublishTime == 0 || requests != 4 {
		t.Fatalf("incomplete gallery: %+v requests=%d", post, requests)
	}
}

func TestCivitaiImageDetailAndSFW(t *testing.T) {
	client := test_client(t, func(request *http.Request) string {
		if request.URL.Query().Get("nsfw") != "false" {
			t.Fatal(request.URL)
		}
		return `{"items":[` + image_json("1", "7") + `],"metadata":{}}`
	})
	result, err := client.Fetch("https://civitai.com/images/1?nsfw=false")
	if err != nil || result.ExternalID != "post:7" || result.SourceURL != "https://civitai.com/posts/7?nsfw=false" {
		t.Fatalf("image should resolve its post: %+v %v", result, err)
	}
}

func TestCivitaiRejectsBadResponses(t *testing.T) {
	for _, test_case := range []struct {
		name     string
		response string
	}{
		{"malformed JSON", "<html>Challenge</html>"},
		{"missing items", `{}`},
		{"wrong post", `{"items":[` + image_json("1", "8") + `]}`},
		{"wrong author", `{"items":[` + strings.ReplaceAll(image_json("1", "7"), "Example", "Another") + `,` + image_json("2", "7") + `]}`},
		{"invalid CDN", `{"items":[` + strings.ReplaceAll(image_json("1", "7"), "image.civitai.com", "localhost") + `]}`},
		{"repeated cursor", `{"items":[],"metadata":{"nextCursor":"same"}}`},
		{"cursor object", `{"items":[],"metadata":{"nextCursor":{}}}`},
		{"foreign next page", `{"items":[],"metadata":{"nextPage":"https://example.com/?cursor=secret"}}`},
	} {
		t.Run(test_case.name, func(t *testing.T) {
			client := test_client(t, func(_ *http.Request) string { return test_case.response })
			if _, err := client.Fetch("https://civitai.com/posts/7"); err == nil {
				t.Fatal("invalid response accepted")
			}
		})
	}
	client := NewClient()
	defer client.Close()
	client.http_client.Transport = test_transport(func(request *http.Request) (*http.Response, error) {
		if request.Context().Err() != nil {
			return nil, request.Context().Err()
		}
		return &http.Response{StatusCode: 429, Body: io.NopCloser(strings.NewReader("private upstream data"))}, nil
	})
	if _, err := client.Fetch("https://civitai.com/posts/7"); err == nil || !strings.Contains(err.Error(), "429") || strings.Contains(err.Error(), "private") {
		t.Fatal(err)
	}
	fetch_context, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := client.FetchContext(fetch_context, "https://civitai.com/posts/7"); !errors.Is(err, context.Canceled) {
		t.Fatal(err)
	}
}

func TestCivitaiInputs(t *testing.T) {
	for _, profile := range []string{"Example", "https://civitai.com/user/Example", "https://civitai.com/user/Example/images", "https://civitai.com/models?username=Example"} {
		if username, err := ExtractUsername(profile); err != nil || username != "Example" {
			t.Fatalf("profile %q: %q %v", profile, username, err)
		}
	}
	client := test_client(t, func(_ *http.Request) string { t.Fatal("invalid input reached network"); return "" })
	for _, address := range []string{"http://civitai.com/posts/7", "https://civitai.com.evil/posts/7", "https://user:pass@civitai.com/posts/7", "https://civitai.com/posts/0", "https://civitai.com/models/10?modelVersionId=bad", "https://civitai.com/posts/7?nsfw=bad"} {
		if _, err := client.Fetch(address); err == nil {
			t.Fatalf("accepted %s", address)
		}
	}
	if _, err := client.FetchHomeContentsPage("Example", "bad", ""); err == nil {
		t.Fatal("accepted invalid scope")
	}
	if _, err := ExtractUsername("https://civitai.com/posts/7"); err == nil {
		t.Fatal("accepted post as profile")
	}
	response := gjson.Parse(`{"metadata":{"nextCursor":9007199254740993}}`)
	if cursor, err := pagination_cursor(response, "images"); err != nil || cursor != "9007199254740993" {
		t.Fatalf("lost cursor precision: %s %v", cursor, err)
	}
}
