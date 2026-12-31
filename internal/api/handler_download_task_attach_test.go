package api

import (
	"bytes"
	"encoding/json"
	"image"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/gin-gonic/gin"
	"wx_channel/internal/apiresult"
	"wx_channel/internal/database/model"
	"wx_channel/internal/services"
)

func TestAttachDownloadTaskFileEndpoint(t *testing.T) {
	root := t.TempDir()
	client := new_sync_test_client(t, root)
	task := model.DownloadTask{Name: "video", PlatformId: "test", Status: model.TaskStatusFinished, Timestamps: model.Timestamps{CreatedAt: 1}}
	if err := client.db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "video_cover.png")
	file, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := png.Encode(file, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	if err := file.Close(); err != nil {
		t.Fatal(err)
	}
	router := gin.New()
	router.POST("/api/v1/download_task/attach_file", client.handle_attach_download_task_file)
	for attempt := 0; attempt < 2; attempt++ {
		body, err := json.Marshal(services.AttachDownloadTaskFileBody{TaskID: task.Id, FilePath: path, Role: "cover"})
		if err != nil {
			t.Fatal(err)
		}
		response := httptest.NewRecorder()
		request := httptest.NewRequest(http.MethodPost, "/api/v1/download_task/attach_file", bytes.NewReader(body))
		request.Header.Set("Content-Type", "application/json")
		router.ServeHTTP(response, request)
		var payload struct {
			Code int                                   `json:"code"`
			Data services.AttachDownloadTaskFileResult `json:"data"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &payload); err != nil || payload.Code != 0 || payload.Data.ResourceID <= 0 || payload.Data.Created != (attempt == 0) {
			t.Fatalf("unexpected API response: %s %v", response.Body.String(), err)
		}
	}
	response := httptest.NewRecorder()
	router.ServeHTTP(response, httptest.NewRequest(http.MethodPost, "/api/v1/download_task/attach_file", bytes.NewBufferString(`{}`)))
	var failure apiresult.Response
	if err := json.Unmarshal(response.Body.Bytes(), &failure); err != nil || failure.Code != 400 {
		t.Fatalf("invalid input accepted: %s", response.Body.String())
	}
}
