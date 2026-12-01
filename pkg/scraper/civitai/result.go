package civitai

import (
	"encoding/json"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/PuerkitoBio/goquery"
	"github.com/tidwall/gjson"
)

type Image struct {
	ID       string          `json:"id"`
	URL      string          `json:"url"`
	Width    int             `json:"width"`
	Height   int             `json:"height"`
	Metadata json.RawMessage `json:"metadata,omitempty"`
}

type FetchResult struct {
	ExternalID  string          `json:"external_id"` // version:ID, post:ID or image:ID.
	SourceURL   string          `json:"source_url"`
	Title       string          `json:"title"`
	Description string          `json:"description"`
	Username    string          `json:"username"`
	AvatarURL   string          `json:"avatar_url,omitempty"`
	PublishTime int64           `json:"publish_time"`
	Images      []Image         `json:"images"`
	Metadata    json.RawMessage `json:"metadata"`
}

type HomeResult struct {
	Scope      string         `json:"scope"`
	Items      []*FetchResult `json:"items"`
	NextMarker string         `json:"next_marker"`
}

func detail_url(kind string, id string, version_id string, nsfw string) string {
	parsed, _ := url.Parse("https://civitai.com/" + kind + "/" + id)
	query := url.Values{}
	if version_id != "" {
		query.Set("modelVersionId", version_id)
	}
	if nsfw == "false" {
		query.Set("nsfw", "false")
	}
	parsed.RawQuery = query.Encode()
	return parsed.String()
}

func timestamp(value string) int64 {
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return 0
	}
	return parsed.UnixMilli()
}

func plain_text(value string) string {
	document, err := goquery.NewDocumentFromReader(strings.NewReader(value))
	if err != nil {
		return strings.TrimSpace(value)
	}
	return strings.TrimSpace(document.Text())
}

func still_image(record gjson.Result) bool {
	return record.Get("type").String() == "" || record.Get("type").String() == "image"
}

// NormalizeImageURL keeps the API's full-size URL instead of the RSS thumbnail.
func NormalizeImageURL(value string) string {
	if strings.HasPrefix(value, "//") {
		value = "https:" + value
	}
	value = strings.TrimPrefix(value, "http://")
	if strings.HasPrefix(value, "image.civitai.com/") {
		value = "https://" + value
	}
	parsed, err := url.Parse(value)
	if err != nil || parsed.Scheme != "https" || parsed.User != nil || parsed.Host != "image.civitai.com" || parsed.Fragment != "" {
		return ""
	}
	return parsed.String()
}

func parse_images(records []gjson.Result) ([]Image, error) {
	images := []Image{}
	seen := map[string]bool{}
	for _, record := range records {
		if !still_image(record) {
			continue
		}
		address := NormalizeImageURL(record.Get("url").String())
		if address == "" {
			return nil, fmt.Errorf("civitai: invalid image CDN URL")
		}
		id := record.Get("id").String()
		if id == "" {
			id = strconv.Itoa(len(images) + 1)
		}
		if seen[address] {
			continue
		}
		seen[address] = true
		images = append(images, Image{ID: id, URL: address, Width: int(record.Get("width").Int()), Height: int(record.Get("height").Int()), Metadata: json.RawMessage(record.Raw)})
	}
	return images, nil
}

func model_result(record gjson.Result, version_id string, username string, nsfw string) (*FetchResult, error) {
	id := record.Get("id").String()
	if !id_pattern.MatchString(id) || !record.Get("modelVersions").IsArray() {
		return nil, fmt.Errorf("civitai: invalid model data")
	}
	var latest gjson.Result
	for _, version := range record.Get("modelVersions").Array() {
		if !id_pattern.MatchString(version.Get("id").String()) {
			return nil, fmt.Errorf("civitai: invalid version ID")
		}
		if version_id != "" {
			if version.Get("id").String() == version_id {
				latest = version
				break
			}
		} else if !latest.Exists() || timestamp(version.Get("publishedAt").String()) > timestamp(latest.Get("publishedAt").String()) {
			latest = version
		}
	}
	if !latest.Exists() {
		return nil, fmt.Errorf("civitai: requested model version is unavailable")
	}
	creator := record.Get("creator.username").String()
	if creator == "" {
		creator = username
	}
	if _, err := ExtractUsername(creator); err != nil {
		return nil, err
	}
	if username != "" && !strings.EqualFold(username, creator) {
		return nil, fmt.Errorf("civitai: model creator mismatch")
	}
	images, err := parse_images(latest.Get("images").Array())
	if err != nil {
		return nil, err
	}
	title := record.Get("name").String()
	if title == "" {
		title = "Civitai 模型 " + id
	}
	if name := latest.Get("name").String(); name != "" && !strings.Contains(strings.ToLower(title), strings.ToLower(name)) {
		title += " - " + name
	}
	description := latest.Get("description").String()
	if description == "" {
		description = record.Get("description").String()
	}
	return &FetchResult{ExternalID: "version:" + latest.Get("id").String(), SourceURL: detail_url("models", id, latest.Get("id").String(), nsfw),
		Title: title, Description: plain_text(description), Username: creator, AvatarURL: NormalizeImageURL(record.Get("creator.image").String()),
		PublishTime: timestamp(latest.Get("publishedAt").String()), Images: images, Metadata: json.RawMessage(record.Raw)}, nil
}

func image_result(record gjson.Result, gallery []gjson.Result, username string, nsfw string) (*FetchResult, error) {
	id := record.Get("id").String()
	if !id_pattern.MatchString(id) || !still_image(record) {
		return nil, fmt.Errorf("civitai: invalid image data")
	}
	creator := record.Get("username").String()
	if creator == "" {
		creator = username
	}
	if _, err := ExtractUsername(creator); err != nil {
		return nil, err
	}
	if username != "" && !strings.EqualFold(username, creator) {
		return nil, fmt.Errorf("civitai: image creator mismatch")
	}
	post_id := record.Get("postId").String()
	for _, image := range gallery {
		if image.Get("username").String() != "" && !strings.EqualFold(image.Get("username").String(), creator) {
			return nil, fmt.Errorf("civitai: gallery creator mismatch")
		}
		if id_pattern.MatchString(post_id) && image.Get("postId").String() != post_id {
			return nil, fmt.Errorf("civitai: gallery post mismatch")
		}
	}
	images, err := parse_images(gallery)
	if err != nil {
		return nil, err
	}
	if len(images) == 0 {
		return nil, fmt.Errorf("civitai: no downloadable images")
	}
	result := &FetchResult{ExternalID: "image:" + id, SourceURL: detail_url("images", id, "", nsfw), Username: creator,
		Description: plain_text(record.Get("meta.prompt").String()), PublishTime: timestamp(record.Get("createdAt").String()), Images: images, Metadata: json.RawMessage(record.Raw)}
	if id_pattern.MatchString(post_id) {
		result.ExternalID, result.SourceURL = "post:"+post_id, detail_url("posts", post_id, "", nsfw)
	}
	for _, line := range strings.Split(result.Description, "\n") {
		if strings.TrimSpace(line) != "" {
			result.Title = strings.TrimSpace(line)
			break
		}
	}
	if result.Title == "" {
		result.Title = "Civitai 图片 " + id
	}
	if title := []rune(result.Title); len(title) > 80 {
		result.Title = string(title[:80]) + "…"
	}
	return result, nil
}
