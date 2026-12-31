// Package civitai extracts model previews and image posts from Civitai's public API.
package civitai

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/tidwall/gjson"
)

const (
	PlatformID       = "civitai"
	DefaultUserAgent = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36"
	response_limit   = 16 << 20
)

var (
	username_pattern = regexp.MustCompile(`^[A-Za-z0-9_.-]{1,64}$`)
	id_pattern       = regexp.MustCompile(`^[1-9][0-9]*$`)
)

type Client struct{ http_client *http.Client }

func NewClient() *Client {
	return &Client{http_client: &http.Client{Timeout: 30 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error { return http.ErrUseLastResponse }}}
}

func (c *Client) Close() { c.http_client.CloseIdleConnections() }

func parse_url(raw_url string) (*url.URL, error) {
	parsed, err := url.Parse(strings.TrimSpace(raw_url))
	if err != nil || parsed.Scheme != "https" || parsed.User != nil ||
		(parsed.Host != "civitai.com" && parsed.Host != "www.civitai.com") {
		return nil, fmt.Errorf("civitai: expected an official HTTPS URL")
	}
	return parsed, nil
}

// ExtractUsername accepts a username, /user/name[/images], or /models?username=name.
func ExtractUsername(value string) (string, error) {
	username := strings.TrimSpace(value)
	if strings.Contains(username, "://") {
		parsed, err := parse_url(username)
		if err != nil {
			return "", err
		}
		parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
		switch {
		case len(parts) == 2 && parts[0] == "user", len(parts) == 3 && parts[0] == "user" && parts[2] == "images":
			username = parts[1]
		case parsed.Path == "/models" || parsed.Path == "/models/":
			username = parsed.Query().Get("username")
		default:
			return "", fmt.Errorf("civitai: expected a user profile URL")
		}
	}
	if !username_pattern.MatchString(username) {
		return "", fmt.Errorf("civitai: invalid username")
	}
	return username, nil
}

// ParseURL returns the detail kind, numeric ID and optional model version ID.
func ParseURL(raw_url string) (string, string, string, error) {
	parsed, err := parse_url(raw_url)
	if err != nil {
		return "", "", "", err
	}
	parts := strings.Split(strings.Trim(parsed.Path, "/"), "/")
	if (len(parts) != 2 && !(len(parts) == 3 && parts[0] == "models")) || (parts[0] != "models" && parts[0] != "posts" && parts[0] != "images") || !id_pattern.MatchString(parts[1]) {
		return "", "", "", fmt.Errorf("civitai: expected a model, post or image URL")
	}
	version_id := parsed.Query().Get("modelVersionId")
	if version_id != "" && (parts[0] != "models" || !id_pattern.MatchString(version_id)) {
		return "", "", "", fmt.Errorf("civitai: invalid model version ID")
	}
	return parts[0], parts[1], version_id, nil
}

func nsfw_filter(value string, scope string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "", "true", "1":
		if scope == "images" {
			return "X", nil
		}
		return "true", nil
	case "false", "0":
		return "false", nil
	default:
		return "", fmt.Errorf("civitai: nsfw must be true/false or 1/0")
	}
}

func (c *Client) request_json(fetch_context context.Context, path string, query url.Values) (gjson.Result, error) {
	if fetch_context == nil {
		fetch_context = context.Background()
	}
	request, err := http.NewRequestWithContext(fetch_context, http.MethodGet, "https://civitai.com/api/v1/"+path+"?"+query.Encode(), nil)
	if err != nil {
		return gjson.Result{}, fmt.Errorf("civitai: create API request: %w", err)
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Referer", "https://civitai.com/")
	request.Header.Set("User-Agent", DefaultUserAgent)
	response, err := c.http_client.Do(request)
	if err != nil {
		return gjson.Result{}, fmt.Errorf("civitai: request API: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return gjson.Result{}, fmt.Errorf("civitai: API returned HTTP %d", response.StatusCode)
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, response_limit+1))
	if err != nil {
		return gjson.Result{}, fmt.Errorf("civitai: read API response: %w", err)
	}
	if len(body) > response_limit || !gjson.ValidBytes(body) {
		return gjson.Result{}, fmt.Errorf("civitai: invalid or oversized API JSON")
	}
	result := gjson.ParseBytes(body)
	if !result.IsObject() || result.Get("error").Exists() {
		return gjson.Result{}, fmt.Errorf("civitai: API response contains no valid data")
	}
	return result, nil
}

func (c *Client) Fetch(raw_url string) (*FetchResult, error) {
	return c.FetchContext(context.Background(), raw_url)
}

func (c *Client) FetchContext(fetch_context context.Context, raw_url string) (*FetchResult, error) {
	kind, id, version_id, err := ParseURL(raw_url)
	if err != nil {
		return nil, err
	}
	parsed, _ := parse_url(raw_url)
	scope := "images"
	if kind == "models" {
		scope = "models"
	}
	nsfw, err := nsfw_filter(parsed.Query().Get("nsfw"), scope)
	if err != nil {
		return nil, err
	}
	if kind == "models" {
		record, err := c.request_json(fetch_context, "models/"+id, url.Values{"nsfw": {nsfw}})
		if err != nil {
			return nil, err
		}
		if record.Get("id").String() != id {
			return nil, fmt.Errorf("civitai: model identity mismatch")
		}
		return model_result(record, version_id, "", nsfw)
	}
	filter := "postId"
	if kind == "images" {
		filter = "imageId"
	}
	records, err := c.fetch_images(fetch_context, filter, id, nsfw)
	if err != nil {
		return nil, err
	}
	if len(records) == 0 {
		return nil, fmt.Errorf("civitai: image or post is unavailable")
	}
	if kind == "images" {
		for _, record := range records {
			if record.Get("id").String() == id {
				if post_id := record.Get("postId").String(); id_pattern.MatchString(post_id) {
					return c.FetchContext(fetch_context, detail_url("posts", post_id, "", nsfw))
				}
				return image_result(record, []gjson.Result{record}, "", nsfw)
			}
		}
		return nil, fmt.Errorf("civitai: image identity mismatch")
	}
	return image_result(records[0], records, "", nsfw)
}

// FetchHomeContentsPage leaves complete post expansion to FetchContext.
func (c *Client) FetchHomeContentsPage(profile string, scope string, cursor string) (*HomeResult, error) {
	return c.FetchHomeContentsPageContext(context.Background(), profile, scope, cursor)
}

func (c *Client) FetchHomeContentsPageContext(fetch_context context.Context, profile string, scope string, cursor string) (*HomeResult, error) {
	username, err := ExtractUsername(profile)
	if err != nil {
		return nil, err
	}
	if scope != "models" && scope != "images" {
		return nil, fmt.Errorf("civitai: unsupported scope %q", scope)
	}
	nsfw_value := ""
	limit := "30"
	if strings.Contains(profile, "://") {
		parsed, _ := parse_url(profile)
		nsfw_value = parsed.Query().Get("nsfw")
		if value := parsed.Query().Get("limit"); value != "" {
			count, err := strconv.Atoi(value)
			if err != nil || count < 1 || count > 100 {
				return nil, fmt.Errorf("civitai: limit must be between 1 and 100")
			}
			limit = strconv.Itoa(count)
		}
	}
	nsfw, err := nsfw_filter(nsfw_value, scope)
	if err != nil {
		return nil, err
	}
	query := url.Values{"username": {username}, "sort": {"Newest"}, "limit": {limit}, "nsfw": {nsfw}}
	if scope == "images" {
		query.Set("withMeta", "true")
	}
	if cursor != "" {
		query.Set("cursor", cursor)
	}
	response, err := c.request_json(fetch_context, scope, query)
	if err != nil {
		return nil, err
	}
	if !response.Get("items").IsArray() {
		return nil, fmt.Errorf("civitai: list response is missing items")
	}
	next_cursor, err := pagination_cursor(response, scope)
	if err != nil {
		return nil, err
	}
	if next_cursor != "" && next_cursor == cursor {
		return nil, fmt.Errorf("civitai: repeated pagination cursor")
	}
	result := &HomeResult{Scope: scope, Items: []*FetchResult{}, NextMarker: next_cursor}
	seen := map[string]bool{}
	for _, record := range response.Get("items").Array() {
		if scope == "images" && !still_image(record) {
			continue
		}
		var item *FetchResult
		if scope == "models" {
			item, err = model_result(record, "", username, nsfw)
		} else {
			item, err = image_result(record, []gjson.Result{record}, username, nsfw)
		}
		if err != nil {
			return nil, err
		}
		if !seen[item.ExternalID] {
			result.Items = append(result.Items, item)
			seen[item.ExternalID] = true
		}
	}
	return result, nil
}

func (c *Client) fetch_images(fetch_context context.Context, filter string, id string, nsfw string) ([]gjson.Result, error) {
	query := url.Values{filter: {id}, "sort": {"Newest"}, "limit": {"200"}, "withMeta": {"true"}, "nsfw": {nsfw}}
	var images []gjson.Result
	seen := map[string]bool{}
	for page := 0; page < 1000; page++ {
		response, err := c.request_json(fetch_context, "images", query)
		if err != nil {
			return nil, err
		}
		if !response.Get("items").IsArray() {
			return nil, fmt.Errorf("civitai: gallery response is missing items")
		}
		for _, record := range response.Get("items").Array() {
			if record.Get(filter).String() != id && !(filter == "imageId" && record.Get("id").String() == id) {
				return nil, fmt.Errorf("civitai: gallery identity mismatch")
			}
			if still_image(record) {
				images = append(images, record)
			}
		}
		cursor, err := pagination_cursor(response, "images")
		if err != nil {
			return nil, err
		}
		if cursor == "" {
			return images, nil
		}
		if seen[cursor] {
			return nil, fmt.Errorf("civitai: repeated gallery cursor")
		}
		seen[cursor] = true
		query.Set("cursor", cursor)
	}
	return nil, fmt.Errorf("civitai: gallery exceeds 1000 pages")
}

func pagination_cursor(response gjson.Result, scope string) (string, error) {
	cursor := response.Get("metadata.nextCursor")
	if cursor.Exists() && cursor.Type != gjson.Null {
		if cursor.Type != gjson.String && cursor.Type != gjson.Number {
			return "", fmt.Errorf("civitai: invalid pagination cursor")
		}
		return cursor.String(), nil
	}
	if next_page := response.Get("metadata.nextPage").String(); next_page != "" {
		parsed, err := parse_url(next_page)
		if err != nil || parsed.Path != "/api/v1/"+scope || parsed.Query().Get("cursor") == "" {
			return "", fmt.Errorf("civitai: next page is missing a valid cursor")
		}
		return parsed.Query().Get("cursor"), nil
	}
	return "", nil
}
