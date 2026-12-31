package services

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"gorm.io/gorm"
	"wx_channel/internal/adapter"
	"wx_channel/internal/database/model"
)

type AttachDownloadTaskFileBody struct {
	TaskID           int     `json:"task_id"`
	FilePath         string  `json:"file_path"`
	Role             string  `json:"role"`
	AssetKey         string  `json:"asset_key"`
	SourceURL        string  `json:"source_url"`
	ExpectedCoverURL *string `json:"expected_cover_url,omitempty"`
}

type AttachDownloadTaskFileResult struct {
	TaskID     int    `json:"task_id"`
	ResourceID int    `json:"resource_id"`
	FilePath   string `json:"file_path"`
	FileURL    string `json:"file_url"`
	Created    bool   `json:"created"`
}

var attached_file_role_pattern = regexp.MustCompile(`^[a-z][a-z0-9_]{0,63}$`)

// AttachFile registers a file already on disk, without starting a download or replacing task fields.
func (s *DownloadTaskService) AttachFile(ctx context.Context, body AttachDownloadTaskFileBody) (*AttachDownloadTaskFileResult, error) {
	if s == nil || s.db == nil {
		return nil, errors.New("数据库不可用")
	}
	body.FilePath, body.Role = strings.TrimSpace(body.FilePath), strings.TrimSpace(body.Role)
	body.AssetKey, body.SourceURL = strings.TrimSpace(body.AssetKey), strings.TrimSpace(body.SourceURL)
	if body.Role == "" {
		body.Role = model.ContentAssetRoleAttachment
	}
	if body.TaskID <= 0 || body.FilePath == "" || !attached_file_role_pattern.MatchString(body.Role) || len(body.AssetKey) > 512 {
		return nil, errors.New("任务 ID、文件路径或资产角色不合法")
	}
	if body.SourceURL != "" {
		parsed_url, err := url.Parse(body.SourceURL)
		if err != nil || parsed_url.Hostname() == "" || (parsed_url.Scheme != "http" && parsed_url.Scheme != "https") {
			return nil, errors.New("来源地址必须是有效的 HTTP/HTTPS 地址")
		}
	}
	var result AttachDownloadTaskFileResult
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		// Take the writer slot before reading so concurrent attachments cannot both create a resource.
		if err := tx.Model(&model.DownloadTask{}).Where("id = ? AND deleted_at IS NULL", body.TaskID).UpdateColumn("id", gorm.Expr("id")).Error; err != nil {
			return err
		}
		var task model.DownloadTask
		if err := tx.Where("id = ? AND deleted_at IS NULL", body.TaskID).First(&task).Error; err != nil {
			return fmt.Errorf("下载任务不存在: %w", err)
		}
		if body.Role == model.ContentAssetRoleCover && body.ExpectedCoverURL != nil {
			current_cover_url := task.CoverURL
			task_covers, _, err := load_local_cover_urls(tx, []int{task.Id}, nil)
			if err != nil {
				return err
			}
			if task_covers[task.Id] != "" {
				current_cover_url = task_covers[task.Id]
			}
			if current_cover_url != *body.ExpectedCoverURL {
				return errors.New("封面已变更，请刷新下载记录后重试")
			}
		}
		path, mime_type, size, err := s.attached_file_info(tx, task, body.FilePath)
		if err != nil {
			return err
		}
		if body.Role == model.ContentAssetRoleCover && !strings.HasPrefix(mime_type, "image/") {
			return errors.New("封面文件必须是图片")
		}
		if body.AssetKey == "" {
			body.AssetKey = filepath.Base(path)
			if body.Role == model.ContentAssetRoleCover {
				body.AssetKey = "cover"
			}
		}
		var content *model.Content
		if task.ContentId != nil && *task.ContentId != "" {
			content = &model.Content{}
			if err := tx.Where("id = ? AND deleted_at IS NULL", *task.ContentId).First(content).Error; err != nil {
				return fmt.Errorf("关联内容不存在: %w", err)
			}
		}
		now := time.Now().UnixMilli()
		var resource model.DownloadResource
		find_err := tx.Where("task_id = ? AND download_dir = ? AND name = ? AND deleted_at IS NULL", task.Id, filepath.Dir(path), filepath.Base(path)).First(&resource).Error
		if find_err != nil && !errors.Is(find_err, gorm.ErrRecordNotFound) {
			return find_err
		}
		result.Created = errors.Is(find_err, gorm.ErrRecordNotFound)
		if result.Created {
			resource = model.DownloadResource{TaskId: &task.Id, ContentId: task.ContentId,
				DownloadDir: filepath.Dir(path), Name: filepath.Base(path), Kind: mime_type,
				UniqueID: fmt.Sprintf("attached_%x", sha256.Sum256([]byte(path))), Type: model.ResourceTypeFile,
				Size: size, Downloaded: size, Status: model.ResourceStatusFinished, FinishTime: &now,
				Timestamps: model.Timestamps{CreatedAt: now, UpdatedAt: now}}
			if err := tx.Create(&resource).Error; err != nil {
				return err
			}
		} else if resource.Status != model.ResourceStatusFinished || !strings.EqualFold(resource.Type, model.ResourceTypeFile) || resource.Size != size {
			return errors.New("该文件已有未完成或不一致的下载资源，不能挂载")
		}
		asset_kind, _ := content_asset_kind_and_role_from_resource(model.DownloadResource{Kind: mime_type, Name: resource.Name})
		info := &adapter.ResourceInfo{Resource: resource, ContentAssets: []adapter.ContentAssetReference{{Kind: asset_kind, Role: body.Role, AssetKey: body.AssetKey, Relation: model.DownloadResourceAssetRelationSource}}}
		if err := save_download_resource_assets(tx, &resource, info, content, nil, now); err != nil {
			return err
		}
		if body.SourceURL != "" {
			endpoint := model.DownloadEndpoint{ResourceId: resource.Id, URL: body.SourceURL}
			parsed_url, _ := url.Parse(body.SourceURL)
			if err := tx.Where("resource_id = ? AND url = ? AND deleted_at IS NULL", resource.Id, body.SourceURL).
				Attrs(model.DownloadEndpoint{Protocol: strings.ToUpper(parsed_url.Scheme), Enabled: 1, Timestamps: model.Timestamps{CreatedAt: now, UpdatedAt: now}}).FirstOrCreate(&endpoint).Error; err != nil {
				return err
			}
		}
		file_url := data_api_file_url(path)
		if body.Role == model.ContentAssetRoleCover {
			updates := map[string]any{"cover_url": file_url, "updated_at": now}
			if err := tx.Model(&task).Updates(updates).Error; err != nil {
				return err
			}
			if content != nil {
				if err := tx.Model(content).Updates(updates).Error; err != nil {
					return err
				}
			}
		}
		result.TaskID, result.ResourceID, result.FilePath, result.FileURL = task.Id, resource.Id, path, file_url
		return nil
	})
	if err != nil {
		return nil, err
	}
	return &result, nil
}

func (s *DownloadTaskService) attached_file_info(tx *gorm.DB, task model.DownloadTask, path string) (string, string, int64, error) {
	if !filepath.IsAbs(path) {
		path = filepath.Join(s.download_dir, path)
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return "", "", 0, err
	}
	path, err = filepath.EvalSymlinks(path)
	if err != nil {
		return "", "", 0, fmt.Errorf("文件不存在或不可访问: %w", err)
	}
	roots := s.DownloadTaskLocalFileRoots(task, nil)
	var resources []model.DownloadResource
	if err := tx.Where("task_id = ? AND deleted_at IS NULL", task.Id).Find(&resources).Error; err != nil {
		return "", "", 0, err
	}
	for _, resource := range resources {
		for root, source := range s.DownloadTaskLocalFileRoots(task, &resource) {
			roots[root] = source
		}
	}
	allowed := false
	for root := range roots {
		resolved_root, err := filepath.EvalSymlinks(root)
		if err == nil && PathWithinDownloadRoot(resolved_root, path) {
			allowed = true
			break
		}
	}
	if !allowed {
		return "", "", 0, errors.New("文件必须位于任务允许的下载目录内")
	}
	stat, err := os.Stat(path)
	if err != nil || !stat.Mode().IsRegular() || stat.Size() == 0 {
		return "", "", 0, errors.New("挂载文件必须是可读取的非空普通文件")
	}
	file, err := os.Open(path)
	if err != nil {
		return "", "", 0, err
	}
	defer file.Close()
	header := make([]byte, 512)
	length, err := file.Read(header)
	if err != nil && !errors.Is(err, io.EOF) {
		return "", "", 0, err
	}
	mime_type := http.DetectContentType(header[:length])
	if !strings.HasPrefix(mime_type, "image/") {
		if extension_mime := mime.TypeByExtension(strings.ToLower(filepath.Ext(path))); extension_mime != "" && !strings.HasPrefix(extension_mime, "image/") {
			mime_type = extension_mime
		}
	}
	mime_type, _, _ = mime.ParseMediaType(mime_type)
	return path, mime_type, stat.Size(), nil
}
