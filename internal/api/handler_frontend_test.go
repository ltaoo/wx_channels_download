package api

import (
	"encoding/json"
	"testing"

	"wx_channel/internal/config"
)

func TestFrontendServerMode(t *testing.T) {
	for _, server_mode := range []bool{false, true} {
		client := &APIClient{cfg: &APIConfig{Original: &config.Config{ServerMode: server_mode}}}
		var variables map[string]any
		if err := json.Unmarshal(client.render_frontend_html([]byte("__WX_DOWNLOAD_CONFIG_JSON__")), &variables); err != nil {
			t.Fatal(err)
		}
		if variables["serverMode"] != server_mode {
			t.Fatalf("serverMode=%v, want %v", variables["serverMode"], server_mode)
		}
	}
}
