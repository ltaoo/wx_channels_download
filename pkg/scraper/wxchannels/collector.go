package wxchannels

import (
	"encoding/json"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"
)

// FeedCollector 收集代理经过的视频号列表接口返回的视频数据。
//
// 微信 4.2.1 首页的数据不一定能从页面 Pinia store 稳定读取，
// 这里在代理层直接解析列表接口响应，作为批量下载面板的可靠数据源。
type FeedCollector struct {
	mu        sync.RWMutex
	feeds     map[string]feed_record
	order     []string
	tab_feeds map[string][]string
}

type feed_record struct {
	id      string
	raw     json.RawMessage
	tab_id  string
	updated time.Time
}

var feed_collector = &FeedCollector{
	feeds:     map[string]feed_record{},
	tab_feeds: map[string][]string{},
}

// FeedCollectorInstance 返回全局列表采集器。
func FeedCollectorInstance() *FeedCollector {
	return feed_collector
}

// Record 记录一次列表接口返回的视频，返回新增数量。
func (c *FeedCollector) Record(feeds []json.RawMessage, tab_id string) int {
	if len(feeds) == 0 {
		return 0
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	added := 0
	for _, raw := range feeds {
		var meta struct {
			ID         string          `json:"id"`
			ObjectDesc json.RawMessage `json:"objectDesc"`
		}
		if json.Unmarshal(raw, &meta) != nil || meta.ID == "" || len(meta.ObjectDesc) == 0 {
			continue
		}
		record, exists := c.feeds[meta.ID]
		if !exists {
			c.order = append(c.order, meta.ID)
			added++
		}
		record.id = meta.ID
		record.raw = append(json.RawMessage(nil), raw...)
		record.updated = time.Now()
		if tab_id != "" {
			record.tab_id = tab_id
		}
		c.feeds[meta.ID] = record
		if tab_id != "" && !contains_id(c.tab_feeds[tab_id], meta.ID) {
			c.tab_feeds[tab_id] = append(c.tab_feeds[tab_id], meta.ID)
		}
	}
	return added
}

func contains_id(ids []string, id string) bool {
	for _, item := range ids {
		if item == id {
			return true
		}
	}
	return false
}

// Snapshot 返回指定标签页的视频；未找到该标签页数据时返回全部已采集视频。
// 同时附带 tab_id 为空（无法确定标签页）的视频作为兜底。
func (c *FeedCollector) Snapshot(tab_id string) []json.RawMessage {
	c.mu.RLock()
	defer c.mu.RUnlock()
	ids := []string{}
	if tab_id != "" {
		ids = append(ids, c.tab_feeds[tab_id]...)
	}
	if len(ids) == 0 {
		ids = append(ids, c.order...)
	} else {
		// 追加所有未标注标签页的视频，避免部分接口未带标签信息时遗漏。
		for _, id := range c.order {
			if record, ok := c.feeds[id]; ok && record.tab_id == "" {
				ids = append(ids, id)
			}
		}
	}
	seen := make(map[string]bool, len(ids))
	out := make([]json.RawMessage, 0, len(ids))
	for _, id := range ids {
		if seen[id] {
			continue
		}
		record, ok := c.feeds[id]
		if !ok {
			continue
		}
		seen[id] = true
		out = append(out, record.raw)
	}
	return out
}

// TabIDs 返回已知的标签页标识，仅用于诊断。
func (c *FeedCollector) TabIDs() []string {
	c.mu.RLock()
	defer c.mu.RUnlock()
	ids := make([]string, 0, len(c.tab_feeds))
	for id := range c.tab_feeds {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return ids
}

// Count 返回已采集的视频总数。
func (c *FeedCollector) Count() int {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return len(c.feeds)
}

const feeds_endpoint = "/__assets/wxchannels/feeds"

// collect_feeds_from_json 从列表接口响应中提取视频对象数组。
func collect_feeds_from_json(body []byte) []json.RawMessage {
	decoder := json.NewDecoder(strings.NewReader(string(body)))
	decoder.UseNumber()
	var payload any
	if decoder.Decode(&payload) != nil {
		return nil
	}
	return find_feed_arrays(payload, 0)
}

// find_feed_arrays 递归查找元素包含 objectDesc 的对象数组。
func find_feed_arrays(value any, depth int) []json.RawMessage {
	if depth > 6 {
		return nil
	}
	switch typed := value.(type) {
	case []any:
		if is_feed_array(typed) {
			out := make([]json.RawMessage, 0, len(typed))
			for _, item := range typed {
				raw, err := json.Marshal(item)
				if err == nil {
					out = append(out, raw)
				}
			}
			return out
		}
		var out []json.RawMessage
		for _, item := range typed {
			out = append(out, find_feed_arrays(item, depth+1)...)
		}
		return out
	case map[string]any:
		var out []json.RawMessage
		for _, key := range []string{"object", "objects", "feeds", "list", "data"} {
			if child, ok := typed[key]; ok {
				out = append(out, find_feed_arrays(child, depth+1)...)
			}
		}
		if len(out) > 0 {
			return out
		}
		for key, child := range typed {
			if key == "object" || key == "objects" || key == "feeds" || key == "list" || key == "data" {
				continue
			}
			out = append(out, find_feed_arrays(child, depth+2)...)
		}
		return out
	default:
		return nil
	}
}

func is_feed_array(items []any) bool {
	if len(items) == 0 {
		return false
	}
	for _, item := range items {
		obj, ok := item.(map[string]any)
		if !ok {
			return false
		}
		if _, has_id := obj["id"]; !has_id {
			return false
		}
		if _, has_desc := obj["objectDesc"]; !has_desc {
			return false
		}
	}
	return true
}

// collect_tab_id_from_request 从列表接口请求体中提取标签页标识。
func collect_tab_id_from_request(body string) string {
	if strings.TrimSpace(body) == "" {
		return ""
	}
	var payload map[string]any
	if json.Unmarshal([]byte(body), &payload) != nil {
		return ""
	}
	if tags, ok := payload["tagItem"].([]any); ok && len(tags) > 0 {
		if tag, ok := tags[0].(map[string]any); ok {
			if id, ok := tag["id"]; ok {
				return stringify_tab_id(id)
			}
		}
	}
	for _, key := range []string{"tagId", "tabId", "tab_id"} {
		if value, ok := payload[key]; ok {
			if id := stringify_tab_id(value); id != "" {
				return id
			}
		}
	}
	return ""
}

func stringify_tab_id(value any) string {
	switch typed := value.(type) {
	case string:
		return typed
	case json.Number:
		return typed.String()
	case float64:
		if typed == float64(int64(typed)) {
			return strconv.FormatInt(int64(typed), 10)
		}
		return strconv.FormatFloat(typed, 'f', -1, 64)
	case int:
		return strconv.Itoa(typed)
	case int64:
		return strconv.FormatInt(typed, 10)
	default:
		return ""
	}
}
