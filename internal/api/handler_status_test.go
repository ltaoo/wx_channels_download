package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"wx_channel/internal/config"
)

func TestStatusServerMode(t *testing.T) {
	for _, server_mode := range []bool{false, true} {
		client := &APIClient{cfg: &APIConfig{
			Hostname: "127.0.0.1", Port: 1,
			Original: &config.Config{ServerMode: server_mode},
		}}
		router := gin.New()
		router.GET("/api/status", client.handle_status)
		response := httptest.NewRecorder()
		router.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/api/status", nil))
		var result struct {
			Code int `json:"code"`
			Data struct {
				ServerMode *bool `json:"server_mode"`
			} `json:"data"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if response.Code != http.StatusOK || result.Code != 0 || result.Data.ServerMode == nil || *result.Data.ServerMode != server_mode {
			t.Fatalf("server_mode=%v: unexpected status response: %s", server_mode, response.Body.String())
		}
	}
}
