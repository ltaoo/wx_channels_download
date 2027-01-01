package services

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/glebarez/sqlite"
	"gorm.io/gorm"

	"wx_channel/internal/database"
	"wx_channel/internal/database/model"
	"wx_channel/pkg/hermes"
)

type postprocessor_func func(ctx context.Context, job *hermes.TaskJob) error

func (f postprocessor_func) Process(ctx context.Context, job *hermes.TaskJob) error {
	return f(ctx, job)
}

func open_download_task_test_db(t *testing.T) *gorm.DB {
	t.Helper()
	db, err := gorm.Open(sqlite.Open(database.SQLiteDSN(filepath.Join(t.TempDir(), "test.db"))), &gorm.Config{})
	if err != nil {
		t.Fatalf("failed to open database: %v", err)
	}
	sql_db, err := db.DB()
	if err != nil {
		t.Fatalf("failed to get database handle: %v", err)
	}
	// Windows cannot remove the temp dir while the database file is open.
	t.Cleanup(func() { _ = sql_db.Close() })
	if err := db.AutoMigrate(
		&model.DownloadTask{},
		&model.DownloadResource{},
		&model.DownloadEndpoint{},
		&model.DownloadSegment{},
		&model.DownloadConnection{},
	); err != nil {
		t.Fatalf("failed to migrate database: %v", err)
	}
	return db
}

// Clients poll the task detail until progress reaches 100 and then use the
// reported file names, so 100 must not be visible before the final rename.
func TestBuildTaskRecord_ProgressIsNotCompleteBeforeFinalRename(t *testing.T) {
	media := bytes.Repeat([]byte("x"), 1024)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "video/mp4")
		http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(media))
	}))
	defer server.Close()

	db := open_download_task_test_db(t)
	download_dir := t.TempDir()
	timestamps := model.Timestamps{CreatedAt: 1, UpdatedAt: 1}
	task := model.DownloadTask{Name: "first\nsecond", PlatformId: "test", Timestamps: timestamps}
	if err := db.Create(&task).Error; err != nil {
		t.Fatalf("failed to create task: %v", err)
	}
	resource := model.DownloadResource{
		TaskId:      &task.Id,
		DownloadDir: download_dir,
		Name:        "first\nsecond",
		Kind:        "video/mp4",
		UniqueID:    "resource-1",
		Type:        model.ResourceTypeFile,
		Timestamps:  timestamps,
	}
	if err := db.Create(&resource).Error; err != nil {
		t.Fatalf("failed to create resource: %v", err)
	}
	endpoint := model.DownloadEndpoint{
		ResourceId: resource.Id,
		Protocol:   "http",
		URL:        server.URL,
		Enabled:    1,
		Timestamps: timestamps,
	}
	if err := db.Create(&endpoint).Error; err != nil {
		t.Fatalf("failed to create endpoint: %v", err)
	}

	engine := hermes.New(hermes.HermesNewConfig{
		Store:  database.NewDBTaskStore(db, nil),
		Config: hermes.HermesEngineConfig{BasePath: download_dir},
	})
	service := NewDownloadTaskService(db, nil, engine, nil, download_dir, download_dir, nil)

	// The postprocessor runs after every byte is transferred and before the
	// output is renamed, which is the window a polling client can observe.
	var finalizing_record *DownloadTaskRecord
	engine.SetPostprocessor(postprocessor_func(func(context.Context, *hermes.TaskJob) error {
		record, err := service.BuildTaskRecord(task.Id)
		finalizing_record = record
		return err
	}))
	done := make(chan string, 1)
	engine.OnEvent(func(event hermes.EventType, data hermes.EventData) {
		switch event {
		case hermes.EventFinished:
			done <- ""
		case hermes.EventFailed:
			done <- data.(hermes.TaskFailedEventData).Error
		}
	})
	if err := engine.StartTask(task.Id); err != nil {
		t.Fatalf("failed to start task: %v", err)
	}
	select {
	case message := <-done:
		if message != "" {
			t.Fatalf("download failed: %s", message)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("timed out waiting for the download to finish")
	}

	if finalizing_record == nil {
		t.Fatal("expected a task record while the task was finalizing")
	}
	if finalizing_record.Downloaded != int64(len(media)) {
		t.Fatalf("expected all %d bytes to be transferred, got %d", len(media), finalizing_record.Downloaded)
	}
	if finalizing_record.Progress >= 100 {
		t.Errorf("expected progress below 100 before the final rename, got %v with file name %q",
			finalizing_record.Progress, finalizing_record.Files[0].Name)
	}

	record, err := service.BuildTaskRecord(task.Id)
	if err != nil || record == nil {
		t.Fatalf("failed to build finished task record: %v", err)
	}
	if record.Status != model.TaskStatusFinished || record.Progress != 100 {
		t.Errorf("expected finished task at 100, got status %d progress %v", record.Status, record.Progress)
	}
	if name := record.Files[0].Name; name != "first_second.mp4" {
		t.Errorf("expected final file name, got %q", name)
	}
	if _, err := os.Stat(record.Files[0].FilePath); err != nil {
		t.Errorf("expected the reported file to exist: %v", err)
	}
}

func TestTaskProgressPercent_DoesNotRoundUpToComplete(t *testing.T) {
	const total = int64(1_000_000)
	if got := TaskProgressPercent(total-1, total, model.TaskStatusDownloading); got >= 100 {
		t.Errorf("expected progress below 100 with bytes remaining, got %v", got)
	}
	if got := TaskProgressPercent(total/2, total, model.TaskStatusDownloading); got != 50 {
		t.Errorf("expected 50, got %v", got)
	}
	if got := TaskProgressPercent(total, total, model.TaskStatusFinished); got != 100 {
		t.Errorf("expected 100 for a finished task, got %v", got)
	}
}
