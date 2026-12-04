package instagram

import (
	"context"
	"fmt"
	"math"
	"net/http"
	"strconv"
	"strings"

	"github.com/tidwall/gjson"
)

// FetchDetails refreshes the media URLs for one post, reel, or TV URL.
func (c *Client) FetchDetails(raw_url string) (*FetchResult, error) {
	return c.FetchDetailsContext(context.Background(), raw_url)
}

// FetchDetailsContext uses the web media-info endpoint and the client's cookie reader.
func (c *Client) FetchDetailsContext(fetch_context context.Context, raw_url string) (*FetchResult, error) {
	shortcode, err := ExtractShortcode(raw_url)
	if err != nil {
		return nil, err
	}
	media_id, err := media_id_from_shortcode(shortcode)
	if err != nil {
		return nil, err
	}
	if fetch_context == nil {
		fetch_context = context.Background()
	}
	// shortcut: uses the web media-info endpoint; recheck it when Instagram changes its API or response format.
	request, err := http.NewRequestWithContext(fetch_context, http.MethodGet, "https://www.instagram.com/api/v1/media/"+media_id+"/info/", nil)
	if err != nil {
		return nil, fmt.Errorf("instagram: create detail request: %w", err)
	}
	request.Header.Set("User-Agent", DefaultUserAgent)
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Referer", "https://www.instagram.com/p/"+shortcode+"/")
	request.Header.Set("X-IG-App-ID", "936619743392459")
	request.Header.Set("Sec-Fetch-Site", "same-origin")
	request.Header.Set("Sec-Fetch-Mode", "cors")
	request.Header.Set("Sec-Fetch-Dest", "empty")
	body, err := c.fetch_request(request)
	if err != nil {
		return nil, fmt.Errorf("instagram: fetch details: %w", err)
	}
	return ParseDetailsResult(raw_url, body)
}

// ParseDetailsResult parses a media-info response, matching both its ID and shortcode.
func ParseDetailsResult(raw_url string, response_json string) (*FetchResult, error) {
	shortcode, err := ExtractShortcode(raw_url)
	if err != nil {
		return nil, err
	}
	media_id, err := media_id_from_shortcode(shortcode)
	if err != nil {
		return nil, err
	}
	if !gjson.Valid(response_json) {
		return nil, fmt.Errorf("instagram: detail response is not valid JSON")
	}
	response := gjson.Parse(response_json)
	if response.Get("status").String() != "ok" {
		return nil, fmt.Errorf("instagram: detail request failed: %s", response.Get("message").String())
	}
	for _, post := range response.Get("items").Array() {
		if post.Get("code").String() == shortcode && post.Get("pk").String() == media_id {
			return parse_post(shortcode, post)
		}
	}
	return nil, fmt.Errorf("instagram: detail response does not contain the requested post %s", shortcode)
}

func media_id_from_shortcode(shortcode string) (string, error) {
	const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
	var media_id uint64
	for _, character := range shortcode {
		digit := strings.IndexRune(alphabet, character)
		if digit < 0 || media_id > (math.MaxUint64-uint64(digit))/64 {
			return "", fmt.Errorf("instagram: invalid post shortcode")
		}
		media_id = media_id*64 + uint64(digit)
	}
	if media_id == 0 {
		return "", fmt.Errorf("instagram: invalid post shortcode")
	}
	return strconv.FormatUint(media_id, 10), nil
}
