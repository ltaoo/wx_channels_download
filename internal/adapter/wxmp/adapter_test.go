package wxmpadapter

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"wx_channel/internal/adapter"
	"wx_channel/pkg/cache"
)

func TestArticleCacheRecovery(t *testing.T) {
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch requests.Add(1) {
		case 2:
			io.WriteString(w, `<script>window.cgiDataNew = {bizuin:'biz', mid:123, idx:1, user_name:'gh_test', title:'ok'};</script>`)
		case 3:
			io.WriteString(w, `<script>window.cgiDataNew = {user_name:'gh_test', title:'missing ids'};</script>`)
		default:
			io.WriteString(w, `<html><title>操作失败</title></html>`)
		}
	}))
	defer server.Close()
	registry, err := cache.NewProviderRegistry(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	a := NewOfficialAccountAdapter()
	a.file_cache, err = registry.Namespace(PlatformID)
	if err != nil {
		t.Fatal(err)
	}
	a.client.SetPersistentCache(a.file_cache)
	raw_url := server.URL + "/s/short-link"
	// Seed a legacy HTTP 200 error page in the shared HTML cache.
	if _, err := a.client.Scrape(raw_url); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 2; i++ {
		data, err := a.Fetch(raw_url)
		if err != nil || requests.Load() != 2 {
			t.Fatalf("fetch %d: requests=%d err=%v", i, requests.Load(), err)
		}
		if _, err := a.BuildDownloadTaskFromFetch(data, []byte("{}")); err != nil {
			t.Fatal(err)
		}
	}
	var entry *adapter.FetchCacheEntry
	_, err = a.FetchWithProgressContext(context.Background(), raw_url, adapter.FetchOptions{
		ForceRefresh: true,
		ArtifactHandler: func(artifact adapter.FetchArtifact) {
			entry = artifact.CacheEntry
		},
	})
	if err == nil || requests.Load() != 3 || entry == nil || entry.URL != raw_url {
		t.Fatalf("failed refresh: requests=%d entry=%v err=%v", requests.Load(), entry, err)
	}
	if _, err := a.Fetch(raw_url); err != nil || requests.Load() != 3 {
		t.Fatalf("refresh lost valid cache: %v", err)
	}
	if removed, err := a.ClearFetchCache(raw_url); err != nil || !removed {
		t.Fatalf("clear cache: removed=%v err=%v", removed, err)
	}
	if _, err := a.Fetch(raw_url); err == nil {
		t.Fatal("accepted an error page as an article")
	}
	if entries, err := a.FetchCacheEntries(raw_url, nil); err != nil || len(entries) != 0 {
		t.Fatalf("unexpected cache after failure: %v err=%v", entries, err)
	}
}
