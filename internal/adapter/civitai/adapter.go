package civitaiadapter

import (
	"context"
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"

	"wx_channel/internal/adapter"
	"wx_channel/internal/database/model"
	"wx_channel/internal/events"
	"wx_channel/pkg/scraper/civitai"
	"wx_channel/pkg/util"
)

const PlatformID = civitai.PlatformID

type handler struct{}

var (
	_ adapter.PlatformAdapter             = (*handler)(nil)
	_ adapter.ContextProgressFetchAdapter = (*handler)(nil)
	_ adapter.FetchDownloadTaskBuilder    = (*handler)(nil)
	_ adapter.HomeContentsBuilder         = (*handler)(nil)
	_ adapter.HomeDetailsFetcher          = (*handler)(nil)
	_ adapter.RuntimeAdapter              = (*handler)(nil)
)

func init()                           { adapter.Register(&handler{}) }
func (h *handler) PlatformID() string { return PlatformID }

func (h *handler) RegisterRuntime(options *adapter.AdapterOptions) (adapter.RuntimeHandle, error) {
	if options == nil {
		return nil, fmt.Errorf("civitai: missing runtime options")
	}
	if options.Bus != nil {
		options.Bus.Publish(events.PlatformStatusChanged{Platform: PlatformID, Key: PlatformID, Name: "Civitai", Status: "available", Available: true})
	}
	return h, nil
}
func (h *handler) Stop() {}

func (h *handler) Fetch(raw_url string) (any, error) {
	return h.FetchWithProgressContext(context.Background(), raw_url, adapter.FetchOptions{})
}

func (h *handler) FetchWithProgressContext(fetch_context context.Context, raw_url string, _ adapter.FetchOptions) (any, error) {
	client := civitai.NewClient()
	defer client.Close()
	return client.FetchContext(fetch_context, raw_url)
}

func result_from_fetch(data any) (*civitai.FetchResult, error) {
	var result *civitai.FetchResult
	switch value := data.(type) {
	case *civitai.FetchResult:
		result = value
	case civitai.FetchResult:
		result = &value
	case []byte:
		return result_from_fetch(json.RawMessage(value))
	case json.RawMessage:
		if err := json.Unmarshal(value, &result); err != nil {
			return nil, fmt.Errorf("civitai: decode result: %w", err)
		}
	default:
		return nil, fmt.Errorf("civitai: unsupported fetch data %T", data)
	}
	if result == nil {
		return nil, fmt.Errorf("civitai: missing fetch result")
	}
	kind, id, version_id, err := civitai.ParseURL(result.SourceURL)
	if err != nil {
		return nil, err
	}
	expected_id := map[string]string{"models": "version:" + version_id, "posts": "post:" + id, "images": "image:" + id}[kind]
	if result.ExternalID != expected_id || kind == "models" && version_id == "" {
		return nil, fmt.Errorf("civitai: content identity mismatch")
	}
	if _, err := civitai.ExtractUsername(result.Username); err != nil {
		return nil, err
	}
	seen := map[string]bool{}
	for _, image := range result.Images {
		if strings.TrimSpace(image.ID) == "" || seen[image.ID] || image.URL == "" || civitai.NormalizeImageURL(image.URL) != image.URL {
			return nil, fmt.Errorf("civitai: invalid or duplicate image")
		}
		seen[image.ID] = true
	}
	return result, nil
}

func to_content(result *civitai.FetchResult) *model.Content {
	now := util.NowMillis()
	metadata, _ := json.Marshal(map[string]any{"source": result.Metadata, "images": result.Images})
	content := &model.Content{Id: PlatformID + ":" + result.ExternalID, ExternalId: result.ExternalID, PlatformId: PlatformID,
		Type: model.ContentTypeAlbum, Subtype: model.ContentSubtypePhotoAlbum, Title: result.Title, Description: result.Description,
		URL: result.SourceURL, SourceURL: result.SourceURL, Metadata: string(metadata), Timestamps: model.Timestamps{CreatedAt: now, UpdatedAt: now}}
	if len(result.Images) > 0 {
		image := result.Images[0]
		content.CoverURL, content.CoverWidth, content.CoverHeight = image.URL, strconv.Itoa(image.Width), strconv.Itoa(image.Height)
	}
	if result.PublishTime > 0 {
		published := result.PublishTime
		content.PublishTime = &published
	}
	return content
}

func to_account(result *civitai.FetchResult) *model.Account {
	now := util.NowMillis()
	username := strings.ToLower(result.Username)
	return &model.Account{Id: PlatformID + ":" + username, PlatformId: PlatformID, ExternalId: username, Alias: result.Username,
		Nickname: result.Username, AvatarURL: civitai.NormalizeImageURL(result.AvatarURL), ProfileURL: "https://civitai.com/user/" + url.PathEscape(result.Username),
		Timestamps: model.Timestamps{CreatedAt: now, UpdatedAt: now}}
}

func to_details(result *civitai.FetchResult) []adapter.ContentDetail {
	content := to_content(result)
	album := &model.ContentAlbum{Id: content.Id, Description: result.Description, ImageCount: len(result.Images)}
	for image_index, image := range result.Images {
		album.Images = append(album.Images, model.ContentImage{AlbumId: content.Id,
			ImageKey: model.BuildContentAlbumImageKey(image.ID, image.URL, image_index), SortOrder: image_index,
			URL: image.URL, Width: image.Width, Height: image.Height, ImageType: model.ContentImageTypeStill})
	}
	return []adapter.ContentDetail{{Type: model.ContentTypeAlbum, Key: content.Id, Content: content, Data: album,
		Accounts: []adapter.ContentAccountReference{{Account: to_account(result), Role: "owner"}}}}
}

func (h *handler) ToContent(data any) (*model.Content, error) {
	result, err := result_from_fetch(data)
	if err != nil {
		return nil, err
	}
	return to_content(result), nil
}
func (h *handler) ToAccount(data any) (*model.Account, error) {
	result, err := result_from_fetch(data)
	if err != nil {
		return nil, err
	}
	return to_account(result), nil
}
func (h *handler) ToContentDetails(data any) ([]adapter.ContentDetail, error) {
	result, err := result_from_fetch(data)
	if err != nil {
		return nil, err
	}
	return to_details(result), nil
}

func (h *handler) BuildDownloadTask(content_json json.RawMessage, config_json json.RawMessage) (*adapter.DownloadTaskResult, error) {
	var input struct {
		ExternalID string `json:"external_id"`
		URL        string `json:"url"`
		SourceURL  string `json:"source_url"`
	}
	if err := json.Unmarshal(content_json, &input); err != nil {
		return nil, err
	}
	if input.ExternalID != "" {
		return h.BuildDownloadTaskFromFetch(content_json, config_json)
	}
	raw_url := input.SourceURL
	if raw_url == "" {
		raw_url = input.URL
	}
	result, err := h.Fetch(raw_url)
	if err != nil {
		return nil, err
	}
	return h.BuildDownloadTaskFromFetch(result, config_json)
}

func (h *handler) BuildDownloadTaskFromFetch(data any, config_json json.RawMessage) (*adapter.DownloadTaskResult, error) {
	result, err := result_from_fetch(data)
	if err != nil {
		return nil, err
	}
	if len(result.Images) == 0 {
		return nil, fmt.Errorf("civitai: model has no downloadable preview images")
	}
	config_text := strings.TrimSpace(string(config_json))
	if config_text == "" || config_text == "null" {
		config_text = "{}"
	}
	var config struct {
		Filename string `json:"filename"`
	}
	if err := json.Unmarshal([]byte(config_text), &config); err != nil {
		return nil, fmt.Errorf("civitai: invalid download config: %w", err)
	}
	content, account, details := to_content(result), to_account(result), to_details(result)
	task_name := strings.TrimSpace(config.Filename)
	if task_name == "" {
		task_name = result.Title
	}
	headers, _ := json.Marshal(map[string]string{"Referer": "https://civitai.com/", "User-Agent": civitai.DefaultUserAgent})
	resources := []*adapter.ResourceInfo{}
	for image_index, image := range result.Images {
		image_key := model.BuildContentAlbumImageKey(image.ID, image.URL, image_index)
		resources = append(resources, &adapter.ResourceInfo{
			Resource: model.DownloadResource{ContentId: &content.Id, Name: fmt.Sprintf("%s_%02d", task_name, image_index+1), Kind: "image",
				UniqueID: result.ExternalID + ":" + image.ID, MergeOrder: image_index},
			Endpoints: []model.DownloadEndpoint{{Protocol: "https", URL: image.URL, Enabled: 1, Headers: string(headers)}},
			ContentAssets: []adapter.ContentAssetReference{{Kind: model.ContentAssetKindImage, Role: model.ContentAssetRolePrimary,
				AssetKey: model.BuildContentAlbumImageAssetKey(image_key, "original"), Relation: model.DownloadResourceAssetRelationSource,
				SubjectType: model.ContentAssetSubjectAlbumImage, SubjectKey: image_key, SubjectRelation: model.ContentAssetSubjectRelationRepresentation}},
		})
	}
	return &adapter.DownloadTaskResult{Task: &model.DownloadTask{ContentId: &content.Id, Name: task_name, UniqueID: result.ExternalID,
		PlatformId: PlatformID, Status: model.TaskStatusWaiting, SourceURL: result.SourceURL, CoverURL: content.CoverURL,
		CoverWidth: content.CoverWidth, CoverHeight: content.CoverHeight, ConfigJSON: config_text, MetadataJSON: content.Metadata, Timestamps: content.Timestamps},
		Resources: resources, Content: content, Account: account, ContentDetail: details[0].Data, ContentDetails: details}, nil
}

func (h *handler) BuildBrowseHistory(content_json json.RawMessage) (*adapter.BrowseHistoryResult, error) {
	result, err := result_from_fetch(content_json)
	if err != nil {
		return nil, err
	}
	content := to_content(result)
	return &adapter.BrowseHistoryResult{BrowseHistory: &model.BrowseHistory{Id: content.Id, PlatformId: PlatformID, VisitedTimes: 1,
		Type: content.Type, ExternalId: content.ExternalId, Title: content.Title, URL: content.URL, SourceURL: content.SourceURL,
		CoverURL: content.CoverURL, PublishTime: content.PublishTime, ExtraData: content.Metadata, Timestamps: content.Timestamps}, Account: to_account(result)}, nil
}

func (h *handler) HomeContentTabs(_ *model.Account) []adapter.HomeContentTab {
	return []adapter.HomeContentTab{{Scope: "models", Name: "模型预览图", ContentTypes: []string{model.ContentTypeAlbum}},
		{Scope: "images", Name: "图片图集", ContentTypes: []string{model.ContentTypeAlbum}}}
}
func (h *handler) BuildHomeContents(account *model.Account, scope string) (*adapter.HomeContents, error) {
	return h.fetch_home_contents(account, scope, "")
}
func (h *handler) FetchHomeDetails(account *model.Account, scope string, page string) (*adapter.HomeDetails, error) {
	result, err := h.fetch_home_contents(account, scope, page)
	if err != nil {
		return nil, err
	}
	return &adapter.HomeDetails{Scope: result.Scope, Contents: result.Contents, NextMarker: result.NextMarker,
		Scopes: []adapter.HomeDetailsScope{{Label: "模型预览图", Value: "models"}, {Label: "图片图集", Value: "images"}}}, nil
}
func (h *handler) fetch_home_contents(account *model.Account, scope string, page string) (*adapter.HomeContents, error) {
	if account == nil || account.PlatformId != PlatformID {
		return nil, fmt.Errorf("civitai: invalid homepage account")
	}
	profile := account.ProfileURL
	if profile == "" {
		profile = account.Alias
	}
	if profile == "" {
		profile = account.ExternalId
	}
	if scope == "" {
		scope = "models"
	}
	client := civitai.NewClient()
	defer client.Close()
	result, err := client.FetchHomeContentsPage(profile, scope, page)
	if err != nil {
		return nil, err
	}
	contents := []model.Content{}
	for _, item := range result.Items {
		contents = append(contents, *to_content(item))
	}
	return &adapter.HomeContents{Scope: scope, Contents: contents, NextMarker: result.NextMarker}, nil
}
