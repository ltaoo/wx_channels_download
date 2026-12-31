package instagram

import (
	"context"
	"io"
	"net/http"
	"path/filepath"
	"strings"
	"testing"

	"wx_channel/pkg/cookies"
)

const detail_test_post = `{"pk":"1282821653633452065","code":"BHNf39PAEgh","media_type":2,"taken_at":1467144279,"caption":{"text":"Post caption"},"like_count":12,"comment_count":3,"original_width":1080,"original_height":1920,"user":{"pk":"123","username":"example","full_name":"Example"},"image_versions2":{"candidates":[{"url":"https://cdninstagram.com/small.jpg","width":100,"height":200},{"url":"https://cdninstagram.com/fresh.jpg?oe=new","width":1080,"height":1920}]},"video_versions":[{"url":"https://cdninstagram.com/video.mp4","width":1080,"height":1920}]}`
const detail_test_response = `{"status":"ok","items":[` + detail_test_post + `]}`

func TestFetchDetailsAndPageFallback(t *testing.T) {
	for _, fallback := range []bool{false, true} {
		work_dir := t.TempDir()
		if err := cookies.SaveJSON([]cookies.Cookie{
			{Name: "sessionid", Value: "test-session", Domain: ".instagram.com", Path: "/"},
			{Name: "csrftoken", Value: "test-csrf", Domain: ".instagram.com", Path: "/"},
		}, filepath.Join(work_dir, "cookies.json")); err != nil {
			t.Fatal(err)
		}
		client, err := NewClient(cookies.NewPersistentReader(work_dir))
		if err != nil {
			t.Fatal(err)
		}
		defer client.Close()
		calls := 0
		client.http_client.Transport = homepage_test_transport(func(request *http.Request) (*http.Response, error) {
			calls++
			if request.Method != http.MethodGet || !strings.Contains(request.Header.Get("Cookie"), "sessionid=test-session") {
				t.Fatal("missing session or unexpected method")
			}
			body := detail_test_response
			if fallback && calls == 1 {
				if request.URL.Path != "/p/BHNf39PAEgh/" {
					t.Fatal("unexpected page URL")
				}
				body = `<html><script type="application/json">{"page":"post shell"}</script></html>`
			} else if request.URL.String() != "https://www.instagram.com/api/v1/media/1282821653633452065/info/" || request.Header.Get("X-IG-App-ID") != "936619743392459" || request.Header.Get("X-CSRFToken") != "test-csrf" {
				t.Fatalf("incorrect detail request: %s", request.URL)
			}
			return &http.Response{StatusCode: 200, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body)), Request: request}, nil
		})
		var result *FetchResult
		if fallback {
			result, err = client.Fetch("https://www.instagram.com/reel/BHNf39PAEgh/?img_index=2")
		} else {
			result, err = client.FetchDetailsContext(nil, "https://www.instagram.com/p/BHNf39PAEgh/")
		}
		if err != nil || result.ExternalID != "1282821653633452065" || result.Account.Username != "example" || result.Media[0].CoverURL != "https://cdninstagram.com/fresh.jpg?oe=new" || result.PublishTime != 1467144279000 {
			t.Fatalf("incorrect detail: %+v %v", result, err)
		}
		if calls != 1 && !fallback || calls != 2 && fallback {
			t.Fatalf("unexpected request count %d (fallback=%t)", calls, fallback)
		}
	}
}

func TestParseDetailsValidationAndCarousel(t *testing.T) {
	url := "https://www.instagram.com/p/BHNf39PAEgh/"
	for _, body := range []string{
		`<html>Login</html>`,
		`{"status":"fail","message":"login_required"}`,
		`{"status":"ok","items":[]}`,
		strings.ReplaceAll(detail_test_response, `"BHNf39PAEgh"`, `"OtherPost"`),
		strings.ReplaceAll(detail_test_response, `"1282821653633452065"`, `"1282821653633452066"`),
		strings.ReplaceAll(detail_test_response, `https://cdninstagram.com/video.mp4`, `https://example.com/not-instagram.mp4`),
	} {
		if _, err := ParseDetailsResult(url, body); err == nil {
			t.Fatal("accepted invalid or mismatched detail")
		}
	}
	carousel := strings.Replace(detail_test_post, `"media_type":2`, `"media_type":8,"carousel_media":[`+detail_test_post+`]`, 1)
	result, err := ParseDetailsResult(url, `{"status":"ok","items":[`+carousel+`]}`)
	if err != nil || len(result.Media) != 1 || result.Media[0].Type != "video" {
		t.Fatalf("carousel parsing failed: %+v %v", result, err)
	}
	for _, url := range []string{"http://www.instagram.com/p/BHNf39PAEgh/", "https://example.com/p/BHNf39PAEgh/", "https://www.instagram.com/p/AAAAAAAAAAAAAAAAAAAAAAAAA/"} {
		if _, err := ParseDetailsResult(url, detail_test_response); err == nil {
			t.Fatalf("accepted invalid URL or overflowing ID: %s", url)
		}
	}
	if id, err := media_id_from_shortcode("Da5gZlUyWeJ"); err != nil || id != "3943325444292044681" {
		t.Fatalf("64-bit media ID was corrupted: %s %v", id, err)
	}
}

func TestFetchDetailsPropagatesErrors(t *testing.T) {
	client, err := NewClient()
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	client.http_client.Transport = homepage_test_transport(func(request *http.Request) (*http.Response, error) {
		if err := request.Context().Err(); err != nil {
			return nil, err
		}
		return &http.Response{StatusCode: 429, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("limited")), Request: request}, nil
	})
	if _, err := client.FetchDetails("https://www.instagram.com/p/BHNf39PAEgh/"); err == nil || !strings.Contains(err.Error(), "HTTP 429") {
		t.Fatalf("lost rate limit error: %v", err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := client.FetchDetailsContext(ctx, "https://www.instagram.com/p/BHNf39PAEgh/"); err == nil || !strings.Contains(err.Error(), "context canceled") {
		t.Fatalf("lost cancellation: %v", err)
	}
}
