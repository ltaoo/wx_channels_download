package sph

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"wx_channel/pkg/cloudflare/worker"
)

func TestDeployPreservesSyncedCookie(t *testing.T) {
	var metadata worker.Metadata
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.Method + " " + r.URL.Path {
		case "GET /accounts/test/workers/scripts/sph/secrets":
			w.Write([]byte(`{"success":true,"result":[{"name":"COOKIE","type":"secret_text"}]}`))
		case "PUT /accounts/test/workers/scripts/sph":
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Error(err)
				return
			}
			if len(r.MultipartForm.File["cookie_sync.js"]) != 1 {
				t.Error("missing sync module")
			}
			if err := json.Unmarshal([]byte(r.FormValue("metadata")), &metadata); err != nil {
				t.Error(err)
			}
			w.Write([]byte(`{"success":true,"result":{"id":"sph"}}`))
		default:
			w.Write([]byte(`{"success":true,"result":{"subdomain":"test"}}`))
		}
	}))
	defer server.Close()
	options := DeployOptions{
		AccountID: "test", AuthToken: "deploy", WorkerName: "sph", Credential: "access", Cookie: "stale",
		SyncToken: "writer", SyncUUID: "sync", SyncPassword: "pass123", RepositoryDir: "../../..", APIBaseURL: server.URL,
	}
	if _, err := Deploy(context.Background(), options); err != nil {
		t.Fatal(err)
	}
	bindings := map[string]worker.Binding{}
	for _, binding := range metadata.Bindings {
		bindings[binding.Name] = binding
		if binding.Text == options.AuthToken || binding.Text == options.SyncPassword || binding.Text == options.Cookie {
			t.Fatal("unexpected credential in upload")
		}
	}
	if bindings["COOKIE"].Type != "inherit" || bindings["COOKIE_SYNC_TOKEN"].Type != "secret_text" ||
		bindings["COOKIE_SYNC_TOKEN"].Text != "writer" || len(bindings["COOKIE_PUSH_KEY"].Text) != 16 {
		t.Fatal("incorrect sync bindings")
	}
}
