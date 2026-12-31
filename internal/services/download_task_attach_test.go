package services

import (
	"context"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"sync"
	"testing"

	"wx_channel/internal/database/model"
)

func new_attach_test_task(t *testing.T) (*DownloadTaskService, model.DownloadTask, string) {
	t.Helper()
	db := new_task_safety_db(t)
	if err := db.AutoMigrate(&model.Content{}, &model.ContentAsset{}, &model.DownloadResourceAsset{}, &model.DownloadEndpoint{}); err != nil {
		t.Fatal(err)
	}
	content := model.Content{Id: "test:item", PlatformId: "test", ExternalId: "item", Type: "video", CoverURL: "https://example.com/old.jpg"}
	if err := db.Create(&content).Error; err != nil {
		t.Fatal(err)
	}
	task := model.DownloadTask{ContentId: &content.Id, Name: "original", PlatformId: "test", Status: model.TaskStatusFinished, CoverURL: content.CoverURL, Timestamps: model.Timestamps{CreatedAt: 1}}
	if err := db.Create(&task).Error; err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	return NewDownloadTaskService(db, nil, nil, nil, root, root, nil), task, root
}

func write_attach_test_cover(t *testing.T, path string) {
	t.Helper()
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
}

func TestAttachFileRolesAndIdempotence(t *testing.T) {
	for _, role := range []string{model.ContentAssetRoleCover, model.ContentAssetRoleAudioVariant, model.ContentAssetRoleSubtitle, model.ContentAssetRoleAttachment} {
		t.Run(role, func(t *testing.T) {
			service, task, root := new_attach_test_task(t)
			name, data := "notes.txt", "notes"
			switch role {
			case model.ContentAssetRoleCover:
				name = "title_cover.png"
			case model.ContentAssetRoleAudioVariant:
				name, data = "audio.wav", "RIFF0000WAVEfmt "
			case model.ContentAssetRoleSubtitle:
				name, data = "zh.vtt", "WEBVTT\n\n00:00.000 --> 00:01.000\nhello\n"
			}
			path := filepath.Join(root, name)
			if role == model.ContentAssetRoleCover {
				write_attach_test_cover(t, path)
			} else if err := os.WriteFile(path, []byte(data), 0600); err != nil {
				t.Fatal(err)
			}
			body := AttachDownloadTaskFileBody{TaskID: task.Id, FilePath: name, Role: role, SourceURL: "https://example.com/" + name}
			first, err := service.AttachFile(context.Background(), body)
			if err != nil || !first.Created {
				t.Fatalf("attach: %+v %v", first, err)
			}
			second, err := service.AttachFile(context.Background(), body)
			if err != nil || second.Created || first.ResourceID != second.ResourceID {
				t.Fatalf("repeated attach: %+v %v", second, err)
			}
			for _, table := range []string{"download_resource", "content_asset", "download_resource_asset", "download_endpoint"} {
				var count int64
				if err := service.db.Table(table).Count(&count).Error; err != nil || count != 1 {
					t.Fatalf("%s count=%d error=%v", table, count, err)
				}
			}
			var saved model.DownloadTask
			var content model.Content
			var asset model.ContentAsset
			service.db.First(&saved, task.Id)
			service.db.First(&content, "id = ?", *task.ContentId)
			service.db.First(&asset)
			if saved.Name != task.Name || saved.Status != task.Status || asset.Role != role {
				t.Fatalf("unrelated fields changed: %+v %+v", saved, asset)
			}
			if role == model.ContentAssetRoleCover {
				if saved.CoverURL != first.FileURL || content.CoverURL != first.FileURL || asset.Kind != model.ContentAssetKindImage || asset.AssetKey != "cover" {
					t.Fatalf("cover graph not updated: %+v %+v %+v", saved, content, asset)
				}
			} else if saved.CoverURL != task.CoverURL || content.CoverURL != task.CoverURL {
				t.Fatal("non-cover changed the cover")
			}
		})
	}
}

func TestAttachFileRejectsUnsafeAndStaleRequests(t *testing.T) {
	service, task, root := new_attach_test_task(t)
	path := filepath.Join(root, "cover.png")
	write_attach_test_cover(t, path)
	outside := filepath.Join(t.TempDir(), "outside.png")
	write_attach_test_cover(t, outside)
	escape := filepath.Join(root, "escape.png")
	if err := os.Symlink(outside, escape); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "fake.jpg"), []byte("<html>not an image</html>"), 0600); err != nil {
		t.Fatal(err)
	}
	stale := "https://example.com/stale.jpg"
	for _, body := range []AttachDownloadTaskFileBody{
		{TaskID: task.Id, FilePath: outside},
		{TaskID: task.Id, FilePath: escape},
		{TaskID: task.Id, FilePath: root},
		{TaskID: task.Id, FilePath: "missing.png"},
		{TaskID: task.Id, FilePath: "fake.jpg", Role: "cover"},
		{TaskID: task.Id, FilePath: path, Role: "invalid role"},
		{TaskID: task.Id, FilePath: path, SourceURL: "file:///etc/passwd"},
		{TaskID: task.Id, FilePath: path, Role: "cover", ExpectedCoverURL: &stale},
		{TaskID: task.Id + 100, FilePath: path},
	} {
		if _, err := service.AttachFile(context.Background(), body); err == nil {
			t.Fatalf("accepted unsafe request: %+v", body)
		}
	}
	var count int64
	service.db.Model(&model.DownloadResource{}).Count(&count)
	if count != 0 {
		t.Fatal("invalid requests created resources")
	}
	alias := filepath.Join(t.TempDir(), "download-alias")
	if err := os.Symlink(root, alias); err != nil {
		t.Fatal(err)
	}
	service.download_dir = alias
	if _, err := service.AttachFile(context.Background(), AttachDownloadTaskFileBody{TaskID: task.Id, FilePath: "cover.png", Role: "cover"}); err != nil {
		t.Fatalf("rejected a valid symlinked root: %v", err)
	}
}

func TestAttachFileChecksTheResolvedCover(t *testing.T) {
	service, task, root := new_attach_test_task(t)
	first_path := filepath.Join(root, "first.png")
	write_attach_test_cover(t, first_path)
	first, err := service.AttachFile(context.Background(), AttachDownloadTaskFileBody{TaskID: task.Id, FilePath: first_path, Role: "cover"})
	if err != nil {
		t.Fatal(err)
	}
	if err := service.db.Model(&task).Update("cover_url", "https://example.com/refreshed.jpg").Error; err != nil {
		t.Fatal(err)
	}
	second_path := filepath.Join(root, "second.png")
	write_attach_test_cover(t, second_path)
	second, err := service.AttachFile(context.Background(), AttachDownloadTaskFileBody{TaskID: task.Id, FilePath: second_path, Role: "cover", ExpectedCoverURL: &first.FileURL})
	if err != nil || second.ResourceID == first.ResourceID {
		t.Fatalf("resolved cover rejected: %+v %v", second, err)
	}
}

func TestAttachFileRollsBackAndSerializesConcurrentRetries(t *testing.T) {
	service, task, root := new_attach_test_task(t)
	path := filepath.Join(root, "cover.png")
	write_attach_test_cover(t, path)
	body := AttachDownloadTaskFileBody{TaskID: task.Id, FilePath: path, Role: "cover"}
	if err := service.db.Exec("CREATE TRIGGER reject_cover BEFORE UPDATE ON content BEGIN SELECT RAISE(ABORT,'test failure'); END").Error; err != nil {
		t.Fatal(err)
	}
	if _, err := service.AttachFile(context.Background(), body); err == nil {
		t.Fatal("accepted failed content update")
	}
	for _, table := range []string{"download_resource", "content_asset", "download_resource_asset"} {
		var count int64
		service.db.Table(table).Count(&count)
		if count != 0 {
			t.Fatalf("%s did not roll back", table)
		}
	}
	var saved model.DownloadTask
	service.db.First(&saved, task.Id)
	if saved.CoverURL != task.CoverURL {
		t.Fatal("task cover did not roll back")
	}
	if err := service.db.Exec("DROP TRIGGER reject_cover").Error; err != nil {
		t.Fatal(err)
	}
	var workers sync.WaitGroup
	for index := 0; index < 8; index++ {
		workers.Add(1)
		go func() {
			defer workers.Done()
			if _, err := service.AttachFile(context.Background(), body); err != nil {
				t.Error(err)
			}
		}()
	}
	workers.Wait()
	var count int64
	service.db.Model(&model.DownloadResource{}).Count(&count)
	if count != 1 {
		t.Fatalf("concurrent retries created %d resources", count)
	}
}
