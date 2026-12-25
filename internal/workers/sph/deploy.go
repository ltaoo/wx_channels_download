package sph

import (
	"context"
	"crypto/md5"
	_ "embed"
	"encoding/base64"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"wx_channel/pkg/cloudflare/worker"
)

const (
	default_api_base_url            = "https://api.cloudflare.com/client/v4"
	worker_compatibility_date       = "2024-01-01"
	worker_main_module              = "worker.js"
	worker_deploy_timeout           = 2 * time.Minute
	worker_subdomain_timeout        = 30 * time.Second
	cloudflare_http_request_timeout = 2 * time.Minute
)

//go:embed worker.js
var worker_javascript []byte

//go:embed cookie_sync.js
var cookie_sync_javascript []byte

//go:embed index.html
var index_html []byte

// DeployStage identifies the current Sph deployment phase.
type DeployStage string

const (
	DeployStageWorker          DeployStage = "worker"
	DeployStageWorkerSubdomain DeployStage = "worker_subdomain"
)

// DeployProgress is emitted before each Sph deployment phase.
type DeployProgress struct {
	Stage   DeployStage
	Message string
}

// DeployOptions contains the configuration needed to deploy the Sph Worker.
type DeployOptions struct {
	AccountID     string
	AuthToken     string
	WorkerName    string
	Cookie        string
	Credential    string
	SyncToken     string
	SyncUUID      string
	SyncPassword  string
	RepositoryDir string
	APIBaseURL    string
	HTTPClient    *http.Client
	Progress      func(DeployProgress)
}

// OptionsFromConfig keeps CLI and MCP deployments on the same bindings.
func OptionsFromConfig(get_string func(string) string, root_dir string) DeployOptions {
	return DeployOptions{
		AccountID:     get_string("cloudflare.accountId"),
		AuthToken:     get_string("cloudflare.apiToken"),
		WorkerName:    get_string("cloudflare.sphWorkerName"),
		Cookie:        get_string("cloudflare.sphCookie"),
		Credential:    get_string("cloudflare.sphCredential"),
		SyncToken:     get_string("cloudflare.sphCookieSyncToken"),
		SyncUUID:      get_string("cloudflare.sphCookieSyncUUID"),
		SyncPassword:  get_string("cloudflare.sphCookieSyncPassword"),
		RepositoryDir: root_dir,
	}
}

// DeployResult identifies the deployed Sph Worker and its workers.dev URL.
type DeployResult struct {
	WorkerID         string
	WorkerName       string
	WorkerURL        string
	WorkerURLWarning string
	ScriptBytes      int
}

// Deploy uploads the embedded Sph Worker, page and icon module, enables its
// workers.dev route, and resolves the account subdomain.
func Deploy(request_context context.Context, options DeployOptions) (*DeployResult, error) {
	normalized_options, err := normalize_deploy_options(options)
	if err != nil {
		return nil, err
	}
	options = normalized_options

	icon_path := filepath.Join(options.RepositoryDir, "build", "icon.png")
	icon_bytes, err := os.ReadFile(icon_path)
	if err != nil {
		return nil, fmt.Errorf("读取 Sph Worker 图标 %s 失败: %w", icon_path, err)
	}
	icon_module := build_icon_module(icon_bytes)

	http_client := options.HTTPClient
	if http_client == nil {
		http_client = &http.Client{Timeout: cloudflare_http_request_timeout}
	}
	api_client := worker.NewClient(worker.ClientOptions{
		BaseURL:    options.APIBaseURL,
		HTTPClient: http_client,
	})

	notify_progress(options, DeployStageWorker, "正在部署视频号查询 Worker...")
	deploy_context, cancel_deploy := context.WithTimeout(request_context, worker_deploy_timeout)
	defer cancel_deploy()
	inherit_cookie := false
	if options.SyncToken != "" {
		inherit_cookie, err = api_client.HasSecret(deploy_context, options.AccountID, options.AuthToken, options.WorkerName, "COOKIE")
		if err != nil {
			return nil, fmt.Errorf("检查线上 COOKIE 失败: %w", err)
		}
	}
	worker_id, err := api_client.Deploy(deploy_context, worker.DeployBody{
		AccountID:         options.AccountID,
		AuthToken:         options.AuthToken,
		WorkerName:        options.WorkerName,
		ScriptContent:     worker_javascript,
		CompatibilityDate: worker_compatibility_date,
		MainModule:        worker_main_module,
		Bindings:          worker_bindings(options, inherit_cookie),
		AdditionalFiles: map[string][]byte{
			"cookie_sync.js": cookie_sync_javascript,
			"index.html":     index_html,
			"icon.js":        icon_module,
		},
	})
	if err != nil {
		return nil, fmt.Errorf("部署视频号查询 Worker 失败: %w", err)
	}

	result := &DeployResult{
		WorkerID:    worker_id,
		WorkerName:  options.WorkerName,
		WorkerURL:   fmt.Sprintf("https://%s.<your-subdomain>.workers.dev", options.WorkerName),
		ScriptBytes: len(worker_javascript) + len(cookie_sync_javascript),
	}
	warnings := make([]string, 0, 2)

	subdomain_context, cancel_subdomain := context.WithTimeout(request_context, worker_subdomain_timeout)
	if err := api_client.EnableSubdomain(
		subdomain_context,
		options.AccountID,
		options.AuthToken,
		options.WorkerName,
	); err != nil {
		warnings = append(warnings, fmt.Sprintf("启用 workers.dev 地址失败: %v", err))
	}
	cancel_subdomain()

	notify_progress(options, DeployStageWorkerSubdomain, "正在获取 Worker 访问地址...")
	subdomain_context, cancel_subdomain = context.WithTimeout(request_context, worker_subdomain_timeout)
	subdomain, subdomain_err := api_client.GetSubdomain(
		subdomain_context,
		options.AccountID,
		options.AuthToken,
	)
	cancel_subdomain()
	if subdomain_err != nil {
		warnings = append(warnings, fmt.Sprintf("获取 Worker 子域名失败: %v", subdomain_err))
	} else {
		result.WorkerURL = fmt.Sprintf("https://%s.%s.workers.dev", options.WorkerName, subdomain)
	}
	result.WorkerURLWarning = strings.Join(warnings, "; ")
	return result, nil
}

func worker_bindings(options DeployOptions, inherit_cookie bool) []worker.Binding {
	bindings := []worker.Binding{
		{Type: "secret_text", Name: "ACCESS_CREDENTIAL", Text: options.Credential},
	}
	if options.SyncToken != "" {
		bindings = append(bindings,
			worker.Binding{Type: "plain_text", Name: "CF_ACCOUNT_ID", Text: options.AccountID},
			worker.Binding{Type: "plain_text", Name: "SPH_WORKER_NAME", Text: options.WorkerName},
			worker.Binding{Type: "secret_text", Name: "COOKIE_SYNC_TOKEN", Text: options.SyncToken},
		)
	}
	if inherit_cookie {
		bindings = append(bindings, worker.Binding{Type: "inherit", Name: "COOKIE"})
	} else if options.Cookie != "" {
		bindings = append(bindings, worker.Binding{Type: "secret_text", Name: "COOKIE", Text: options.Cookie})
	}
	if options.SyncUUID != "" {
		// dm-extension uses the first 16 hexadecimal characters as the AES passphrase.
		digest := md5.Sum([]byte(options.SyncUUID + "-" + options.SyncPassword))
		bindings = append(bindings,
			worker.Binding{Type: "secret_text", Name: "COOKIE_PUSH_UUID", Text: options.SyncUUID},
			worker.Binding{Type: "secret_text", Name: "COOKIE_PUSH_KEY", Text: fmt.Sprintf("%x", digest[:8])},
		)
	}
	return bindings
}

func normalize_deploy_options(options DeployOptions) (DeployOptions, error) {
	options.AccountID = strings.TrimSpace(options.AccountID)
	options.AuthToken = strings.TrimSpace(options.AuthToken)
	options.WorkerName = strings.TrimSpace(options.WorkerName)
	options.Cookie = strings.TrimSpace(options.Cookie)
	options.SyncToken = strings.TrimSpace(options.SyncToken)
	options.SyncUUID = strings.TrimSpace(options.SyncUUID)
	if options.SyncUUID != "" && options.SyncToken == "" {
		return options, errors.New("未配置 cloudflare.sphCookieSyncToken")
	}
	if (options.SyncUUID == "") != (options.SyncPassword == "") {
		return options, errors.New("cloudflare.sphCookieSyncUUID 和 cloudflare.sphCookieSyncPassword 必须同时填写或同时留空")
	}
	options.Credential = strings.TrimSpace(options.Credential)
	options.RepositoryDir = strings.TrimSpace(options.RepositoryDir)
	options.APIBaseURL = strings.TrimRight(strings.TrimSpace(options.APIBaseURL), "/")
	if options.APIBaseURL == "" {
		options.APIBaseURL = default_api_base_url
	}
	if options.AccountID == "" {
		return options, errors.New("未配置 cloudflare.accountId")
	}
	if options.AuthToken == "" {
		return options, errors.New("未配置 cloudflare.apiToken")
	}
	if options.WorkerName == "" {
		return options, errors.New("未配置 cloudflare.sphWorkerName")
	}
	if options.Credential == "" {
		return options, errors.New("未配置 cloudflare.sphCredential")
	}
	if options.RepositoryDir == "" {
		return options, errors.New("项目根目录不能为空")
	}
	return options, nil
}

func build_icon_module(icon_bytes []byte) []byte {
	icon_base64 := base64.StdEncoding.EncodeToString(icon_bytes)
	return []byte("export default " + strconv.Quote(icon_base64) + ";")
}

func notify_progress(options DeployOptions, stage DeployStage, message string) {
	if options.Progress != nil {
		options.Progress(DeployProgress{Stage: stage, Message: message})
	}
}
