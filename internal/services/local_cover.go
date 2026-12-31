package services

import (
	"os"
	"path/filepath"
	"strings"

	"gorm.io/gorm"
	"wx_channel/internal/database/model"
)

func load_local_cover_urls(db *gorm.DB, task_ids []int, content_ids []string) (map[int]string, map[string]string, error) {
	task_covers := make(map[int]string)
	content_covers := make(map[string]string)
	if len(task_ids) == 0 && len(content_ids) == 0 {
		return task_covers, content_covers, nil
	}
	var rows []struct {
		TaskID      *int   `gorm:"column:task_id"`
		ContentID   string `gorm:"column:content_id"`
		DownloadDir string `gorm:"column:download_dir"`
		Name        string `gorm:"column:name"`
		Kind        string `gorm:"column:kind"`
	}
	query := db.Select("resource.task_id, asset.content_id, resource.download_dir, resource.name, resource.kind").
		Where("asset.role = ? AND asset.deleted_at IS NULL AND resource.deleted_at IS NULL AND resource.status = ?", model.ContentAssetRoleCover, model.ResourceStatusFinished)
	// CROSS JOIN keeps SQLite on the current page even without planner statistics.
	if len(task_ids) > 0 {
		query = query.Table("download_resource AS resource").
			Joins("CROSS JOIN download_resource_asset AS link ON link.resource_id = resource.id").
			Joins("CROSS JOIN content_asset AS asset ON asset.id = link.asset_id").
			Where("resource.task_id IN ?", task_ids)
	} else {
		query = query.Table("content_asset AS asset").
			Joins("CROSS JOIN download_resource_asset AS link ON link.asset_id = asset.id").
			Joins("CROSS JOIN download_resource AS resource ON resource.id = link.resource_id").
			Where("asset.content_id IN ?", content_ids)
	}
	if err := query.Order("asset.updated_at DESC, resource.updated_at DESC, resource.id DESC").Scan(&rows).Error; err != nil {
		return nil, nil, err
	}
	for _, row := range rows {
		if !strings.HasPrefix(strings.ToLower(row.Kind), "image/") && data_file_type_by_ext(row.Name) != "image" {
			continue
		}
		path := filepath.Join(row.DownloadDir, row.Name)
		info, err := os.Stat(path)
		if err != nil || !info.Mode().IsRegular() || info.Size() == 0 {
			continue
		}
		cover_url := data_api_file_url(path)
		if row.TaskID != nil && task_covers[*row.TaskID] == "" {
			task_covers[*row.TaskID] = cover_url
		}
		if content_covers[row.ContentID] == "" {
			content_covers[row.ContentID] = cover_url
		}
	}
	return task_covers, content_covers, nil
}
