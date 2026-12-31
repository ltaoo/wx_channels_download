package wxchannelsadapter

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"

	"github.com/rs/zerolog"

	"wx_channel/internal/adapter"
	"wx_channel/internal/config"
	"wx_channel/internal/events"
	"wx_channel/pkg/hermes"
	"wx_channel/pkg/scraper/wxchannels"
)

// ChannelsAdapter owns all wxchannels platform and runtime capabilities.
type ChannelsAdapter struct {
	runtime_mu         sync.Mutex
	runtime_registered bool
	config             *config.Config
	routes             *WebsocketRoutes
	hooks              *hermes.HookManager
	logger             *zerolog.Logger
	status_bus         *events.Bus
}

var (
	_ adapter.PlatformAdapter          = (*ChannelsAdapter)(nil)
	_ adapter.RuntimeAdapter           = (*ChannelsAdapter)(nil)
	_ adapter.RuntimeHandle            = (*ChannelsAdapter)(nil)
	_ adapter.FetchDownloadTaskBuilder = (*ChannelsAdapter)(nil)
	_ adapter.HomeContentsBuilder      = (*ChannelsAdapter)(nil)
	_ adapter.HomeDetailsFetcher       = (*ChannelsAdapter)(nil)
	_ adapter.Postprocessor            = (*ChannelsAdapter)(nil)
	_ adapter.PlatformStatusDescriber  = (*ChannelsAdapter)(nil)
	_ adapter.PlatformStatusRefresher  = (*ChannelsAdapter)(nil)
)

const (
	wxchannels_status_key_page = PlatformID + ":page"
	wxchannels_status_key_sph  = PlatformID + ":sph"
)

func init() {
	adapter.Register(NewChannelsAdapter())
}

func NewChannelsAdapter() *ChannelsAdapter {
	return &ChannelsAdapter{}
}

func (a *ChannelsAdapter) PlatformID() string { return PlatformID }

func (a *ChannelsAdapter) PlatformStatuses() []adapter.PlatformStatusDescriptor {
	return []adapter.PlatformStatusDescriptor{
		{Platform: PlatformID, Key: wxchannels_status_key_page, Name: "视频号页面"},
		{Platform: PlatformID, Key: wxchannels_status_key_sph, Name: "视频号分享链接"},
	}
}

func (a *ChannelsAdapter) Fetch(raw_url string) (any, error) {
	if a == nil {
		return nil, errors.New("wxchannels adapter is not initialized")
	}
	raw_url = strings.TrimSpace(raw_url)
	if raw_url == "" {
		return nil, errors.New("wxchannels url is empty")
	}

	a.runtime_mu.Lock()
	routes := a.routes
	a.runtime_mu.Unlock()
	if routes == nil || routes.client == nil {
		return nil, errors.New("wxchannels runtime is not initialized")
	}

	return routes.client.Fetch(wxchannels.FetchParams{URL: raw_url})
}

// SearchChannelsContact searches for Channels authors through the active
// browser-backed runtime.
func (a *ChannelsAdapter) SearchChannelsContact(
	keyword string,
	next_marker string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.SearchChannelsContact(keyword, next_marker)
}

// FetchChannelsFeedListOfContact fetches a Channels author's feed list through
// the active browser-backed runtime.
func (a *ChannelsAdapter) FetchChannelsFeedListOfContact(
	username string,
	next_marker string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.FetchChannelsFeedListOfContact(username, next_marker)
}

// FetchChannelsLiveReplayList fetches a Channels author's live replay list
// through the active browser-backed runtime.
func (a *ChannelsAdapter) FetchChannelsLiveReplayList(
	username string,
	next_marker string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.FetchChannelsLiveReplayList(username, next_marker)
}

// FetchChannelsFeedProfile fetches one Channels feed profile through the
// active browser-backed runtime.
func (a *ChannelsAdapter) FetchChannelsFeedProfile(
	oid string,
	nid string,
	request_url string,
	eid string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.FetchChannelsFeedProfile(oid, nid, request_url, eid)
}

// FetchChannelsFeedCommentList fetches one Channels feed's comments through
// the active browser-backed runtime.
func (a *ChannelsAdapter) FetchChannelsFeedCommentList(
	oid string,
	nid string,
	comment_id string,
	next_marker string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.FetchChannelsFeedCommentList(oid, nid, comment_id, next_marker)
}

// FetchChannelsFeedShareUrl fetches one Channels feed's share URL through the
// active browser-backed runtime.
func (a *ChannelsAdapter) FetchChannelsFeedShareUrl(
	oid string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.FetchChannelsFeedShareUrl(oid)
}

// FetchLiveProfile fetches a live profile through the active browser-backed
// runtime's joinLive API.
func (a *ChannelsAdapter) FetchLiveProfile(
	oid string,
	nid string,
	live_id string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.FetchLiveProfile(oid, nid, live_id)
}

// FetchChannelsInteractionedFeedList fetches the user's liked or favorited feed
// list through the active browser-backed runtime.
func (a *ChannelsAdapter) FetchChannelsInteractionedFeedList(
	flag string,
	next_marker string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.FetchChannelsInteractionedFeedList(flag, next_marker)
}

// FetchChannelsFollowList fetches the user's following list through the active
// browser-backed runtime.
func (a *ChannelsAdapter) FetchChannelsFollowList(
	next_marker string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.FetchChannelsFollowList(next_marker)
}

// FetchChannelsPlayHistory fetches the user's watch history through the active
// browser-backed runtime.
func (a *ChannelsAdapter) FetchChannelsPlayHistory(
	next_marker string,
) (json.RawMessage, error) {
	client, err := a.wxchannels_client()
	if err != nil {
		return nil, err
	}
	return client.FetchChannelsPlayHistory(next_marker)
}

// PageAvailable reports whether a Channels page is connected. It is false when
// the runtime is not initialized, matching a disconnected page.
func (a *ChannelsAdapter) PageAvailable() bool {
	client, err := a.wxchannels_client()
	return err == nil && client.Available()
}

// DecryptVideoInPlace decrypts a local encrypted video without a page
// connection: the HTTP decrypt route never needed the runtime either.
func (a *ChannelsAdapter) DecryptVideoInPlace(file_path string, key uint64) error {
	return wxchannels.DecryptFileInPlace(file_path, key)
}

func (a *ChannelsAdapter) wxchannels_client() (*wxchannels.Client, error) {
	if a == nil {
		return nil, errors.New("wxchannels adapter is not initialized")
	}
	a.runtime_mu.Lock()
	routes := a.routes
	a.runtime_mu.Unlock()
	if routes == nil || routes.client == nil {
		return nil, errors.New("wxchannels runtime is not initialized")
	}
	return routes.client, nil
}

// Register creates and initializes a standalone channels adapter.
func Register(d *adapter.AdapterOptions) (*ChannelsAdapter, error) {
	channels_adapter := NewChannelsAdapter()
	if err := channels_adapter.register(d); err != nil {
		return nil, err
	}
	return channels_adapter, nil
}

// register wires up static assets, interceptor plugins, routes, and lifecycle
// state on this adapter instance.
func (a *ChannelsAdapter) register(d *adapter.AdapterOptions) error {
	if d == nil {
		return errors.New("wxchannels runtime dependencies are nil")
	}
	a.runtime_mu.Lock()
	if a.runtime_registered {
		a.runtime_mu.Unlock()
		return errors.New("wxchannels adapter runtime is already registered")
	}
	a.runtime_registered = true
	a.runtime_mu.Unlock()

	registered := false
	defer func() {
		if registered {
			return
		}
		a.runtime_mu.Lock()
		a.runtime_registered = false
		a.runtime_mu.Unlock()
	}()

	if d.StaticAssets != nil {
		if err := register_static_assets(d.StaticAssets); err != nil {
			return fmt.Errorf("wxchannels static assets: %w", err)
		}
	}

	if d.Interceptor != nil {
		if d.Config == nil {
			return errors.New("wxchannels config is required for interceptor registration")
		}
		if d.Logger != nil {
			d.Logger.Info().
				Str("file", "internal/adapter/wxchannels/adapter.go").
				Bool("global_script_configured", d.Config.GlobalScriptPath != "").
				Str("global_script_path", d.Config.GlobalScriptPath).
				Msg("wxchannels adapter register: creating interceptor config")
		}
		for _, plugin := range wxchannels.NewInterceptorPlugins(new_interceptor_config(d.Config), d.Logger) {
			d.Interceptor.AddPostPlugin(plugin)
		}
	}

	refresh_interval := 0
	sph_cookie := ""
	if d.Config != nil {
		refresh_interval = d.Config.GetInt("channels.refreshInterval")
		sph_cookie = d.Config.GetString("cloudflare.sphCookie")
	}
	r := NewWebsocketRoutes(refresh_interval, d.Cookies, sph_cookie)
	bind_platform_status_events(r, d.Bus)
	if d.Config != nil {
		if token := strings.TrimSpace(d.Config.GetString("cloudflare.sphFindRSSToken")); token != "" {
			ctx, cancel := context.WithCancel(context.Background())
			r.cancel_token_pull = cancel
			go r.client.SyncYuanbaoToken(ctx, token, func(err error) {
				if err != nil && d.Logger != nil {
					d.Logger.Warn().Err(err).Msg("FindRSS 元宝登录态同步失败")
				}
				publish_wxchannels_sph_status(r, d.Bus)
			})
		}
	}
	if d.Routes != nil {
		r.RegisterRoutes(d.Routes)
	}

	a.runtime_mu.Lock()
	a.routes = r
	a.hooks = d.Hooks
	a.logger = d.Logger
	a.config = d.Config
	a.status_bus = d.Bus
	a.runtime_mu.Unlock()
	registered = true
	return nil
}

func bind_platform_status_events(routes *WebsocketRoutes, bus *events.Bus) {
	if routes == nil || routes.client == nil || bus == nil {
		return
	}
	routes.client.OnConnected = func(_ *wxchannels.WebsocketClient) {
		publish_wxchannels_platform_statuses(routes, bus)
	}
	routes.client.OnDisconnected = func(_ *wxchannels.WebsocketClient) {
		publish_wxchannels_platform_statuses(routes, bus)
	}
	publish_wxchannels_platform_statuses(routes, bus)
}

func publish_wxchannels_platform_statuses(routes *WebsocketRoutes, bus *events.Bus) {
	publish_wxchannels_page_status(routes, bus)
	publish_wxchannels_sph_status(routes, bus)
}

func publish_wxchannels_page_status(routes *WebsocketRoutes, bus *events.Bus) {
	if routes == nil || routes.client == nil || bus == nil {
		return
	}
	available := routes.client.Available()
	reason := ""
	if !available {
		reason = "等待视频号页面连接"
	}
	bus.Publish(events.PlatformStatusChanged{
		Platform:  PlatformID,
		Key:       wxchannels_status_key_page,
		Name:      "视频号",
		Status:    platform_status_name(available),
		Available: available,
		Reason:    reason,
	})
}

func publish_wxchannels_sph_status(routes *WebsocketRoutes, bus *events.Bus) {
	if routes == nil || routes.client == nil || bus == nil {
		return
	}
	cookie_error := routes.client.CheckSphCookie()
	available, reason := resolve_wxchannels_sph_status(routes.client.Available(), cookie_error)
	bus.Publish(events.PlatformStatusChanged{
		Platform:  PlatformID,
		Key:       wxchannels_status_key_sph,
		Name:      "视频号分享",
		Status:    platform_status_name(available),
		Available: available,
		Reason:    reason,
	})
}

func resolve_wxchannels_sph_status(page_available bool, cookie_error error) (bool, string) {
	if page_available || cookie_error == nil {
		return true, ""
	}
	return false, wxchannels_sph_status_reason(cookie_error)
}

func wxchannels_sph_status_reason(err error) string {
	if err == nil {
		return ""
	}
	text := strings.TrimSpace(err.Error())
	if strings.Contains(text, "no yuanbao.tencent.com cookie") {
		return "缺少 yuanbao.tencent.com Cookie"
	}
	if text == "" {
		return "无法读取 yuanbao.tencent.com Cookie"
	}
	return "读取 yuanbao.tencent.com Cookie 失败：" + text
}

func platform_status_name(available bool) string {
	if available {
		return "available"
	}
	return "unavailable"
}

// RegisterRuntime exposes the complete adapter through the shared registry
// contract. The concrete package remains responsible for interpreting config.
func (a *ChannelsAdapter) RegisterRuntime(d *adapter.AdapterOptions) (adapter.RuntimeHandle, error) {
	if err := a.register(d); err != nil {
		return nil, err
	}
	return a, nil
}

func (a *ChannelsAdapter) RefreshPlatformStatus() {
	if a == nil {
		return
	}
	a.runtime_mu.Lock()
	routes := a.routes
	bus := a.status_bus
	a.runtime_mu.Unlock()
	publish_wxchannels_platform_statuses(routes, bus)
}

// Stop shuts down the adapter's routes.
func (a *ChannelsAdapter) Stop() {
	if a == nil {
		return
	}
	a.runtime_mu.Lock()
	routes := a.routes
	a.runtime_registered = false
	a.routes = nil
	a.hooks = nil
	a.logger = nil
	a.config = nil
	a.status_bus = nil
	a.runtime_mu.Unlock()
	if routes != nil {
		routes.Stop()
	}
}

func new_interceptor_config(c *config.Config) wxchannels.InterceptorConfig {
	api_protocol := c.GetString("api.protocol")
	api_bind_hostname := c.GetString("api.hostname")
	api_port := c.GetInt("api.port")
	remote_server_protocol := c.GetString("download.remoteServer.protocol")
	remote_server_hostname := c.GetString("download.remoteServer.hostname")
	remote_server_port := c.GetInt("download.remoteServer.port")
	max_running := c.GetInt("download.maxRunning")
	if max_running == 0 {
		max_running = 3
	}
	return wxchannels.InterceptorConfig{
		Version:               c.Version,
		Mode:                  c.Mode,
		DebugShowError:        c.GetBool("debug.error"),
		DisableLocationToHome: c.GetBool("channels.disableLocationToHome"),
		GlobalScriptPath:      c.GlobalScriptPath,
		InjectContentScript:   c.ContentScriptContent,
		FrontendVariables: map[string]any{
			"serverMode":                 c.ServerMode,
			"apiHost":                    config.APIClientHost(api_bind_hostname, api_port),
			"apiOrigin":                  config.APIClientOrigin(api_protocol, api_bind_hostname, api_port),
			"apiProtocol":                api_protocol,
			"remoteServerEnabled":        c.GetBool("download.remoteServer.enabled"),
			"remoteServerOrigin":         remote_server_protocol + "://" + remote_server_hostname + ":" + strconv.Itoa(remote_server_port),
			"maxRunning":                 max_running,
			"downloadFilenameTemplate":   c.GetString("download.filenameTemplate"),
			"defaultHighest":             c.GetBool("channels.download.defaultHighest") || c.GetBool("download.defaultHighest"),
			"downloadPauseWhenDownload":  c.GetBool("channels.download.pauseWhenDownload"),
			"downloadInFrontend":         c.GetBool("channels.download.frontend"),
			"downloadForceCheckAllFeeds": c.GetBool("channels.download.forceCheckAllFeeds"),
		},
	}
}

func (a *ChannelsAdapter) config_bool(key string) bool {
	if a == nil {
		return false
	}
	a.runtime_mu.Lock()
	runtime_config := a.config
	a.runtime_mu.Unlock()
	if runtime_config == nil {
		return false
	}
	return runtime_config.GetBool(key)
}

// config_download_cover reports whether the cover should be stored alongside the
// main resource. The current channels key and the legacy download key are both
// honoured; either one enables it.
func (a *ChannelsAdapter) config_download_cover() bool {
	return a.config_bool("channels.download.cover") || a.config_bool("download.cover")
}

func (a *ChannelsAdapter) config_string(key string) string {
	if a == nil {
		return ""
	}
	a.runtime_mu.Lock()
	runtime_config := a.config
	a.runtime_mu.Unlock()
	if runtime_config == nil {
		return ""
	}
	return runtime_config.GetString(key)
}
