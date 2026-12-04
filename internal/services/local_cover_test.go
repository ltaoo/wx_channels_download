package services

import (
	"os"
	"path/filepath"
	"testing"

	"wx_channel/internal/database/model"
)

func TestLocalCoverProjectionAndFallback(t *testing.T) {
	service, task, root := new_attach_test_task(t)
	if err := service.db.AutoMigrate(&model.Account{}, &model.ContentAccount{}, &model.Influencer{}, &model.ContentInfluencer{}, &model.ContentRelation{}, &model.Tag{}, &model.ContentTag{}); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(root, "cover.png")
	write_attach_test_cover(t, path)
	resource := model.DownloadResource{TaskId: &task.Id, ContentId: task.ContentId, Name: "cover.png", DownloadDir: root, Kind: "image/png", Status: model.ResourceStatusFinished, Type: model.ResourceTypeFile, Timestamps: model.Timestamps{CreatedAt: 1}}
	if err := service.db.Create(&resource).Error; err != nil {
		t.Fatal(err)
	}
	asset := model.ContentAsset{ContentId: *task.ContentId, Role: model.ContentAssetRoleCover, Kind: model.ContentAssetKindImage, AssetKey: "cover"}
	if err := service.db.Create(&asset).Error; err != nil {
		t.Fatal(err)
	}
	if err := service.db.Create(&model.DownloadResourceAsset{ResourceId: resource.Id, AssetId: asset.Id, Relation: "source"}).Error; err != nil {
		t.Fatal(err)
	}
	check := func(expected string) {
		t.Helper()
		record, err := service.BuildTaskRecord(task.Id)
		if err != nil || record.CoverURL != expected {
			t.Fatalf("task cover=%+v error=%v, want %s", record, err, expected)
		}
		list, err := NewContentService(service.db).ListContents(ContentListOptions{Page: 1, PageSize: 10})
		if err != nil || len(list.List) != 1 || list.List[0].CoverURL != expected {
			t.Fatalf("content cover=%+v error=%v, want %s", list, err, expected)
		}
	}
	check(data_api_file_url(path))
	var saved model.DownloadTask
	if err := service.db.First(&saved, task.Id).Error; err != nil || saved.CoverURL != task.CoverURL {
		t.Fatal("projection overwrote the original cover URL")
	}
	if err := service.db.Model(&resource).Update("status", model.ResourceStatusWaiting).Error; err != nil {
		t.Fatal(err)
	}
	check(task.CoverURL)
	service.db.Model(&resource).Update("status", model.ResourceStatusFinished)
	service.db.Model(&asset).Update("role", model.ContentAssetRolePrimary)
	check(task.CoverURL)
	service.db.Model(&asset).Update("role", model.ContentAssetRoleCover)
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	check(task.CoverURL)
}
