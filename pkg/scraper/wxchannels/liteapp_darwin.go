package wxchannels

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"

	"github.com/fatih/color"
	"github.com/rs/zerolog"
)

type wechat_client struct {
	name string
	home string
}

func (c wechat_client) profiles_root() string {
	return filepath.Join(c.home, "Library", "Containers", "com.tencent.xin"+c.name, "Data", "Documents", "app_data", "radium", "web", "profiles")
}

// Both apps have identically named processes. Match the enclosing app bundle,
// including Chromium helpers that can outlive the main process.
func (c wechat_client) in_use(processes string) bool {
	for _, path := range strings.Split(processes, "\n") {
		if strings.Contains(path, "/"+c.name+".app/Contents/MacOS/") ||
			(c.name == "WeChat" && strings.Contains(path, "/微信.app/Contents/MacOS/")) {
			return true
		}
	}
	return false
}

func (c wechat_client) cache_in_use(ctx context.Context) (bool, error) {
	check_ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	output, err := exec.CommandContext(check_ctx, "/bin/ps", "-axww", "-o", "comm=").Output()
	if err != nil {
		return false, fmt.Errorf("检查微信进程失败: %w", err)
	}
	return c.in_use(string(output)), nil
}

func StartLiteAppCacheCleanup(ctx context.Context, fallback_version string, logger *zerolog.Logger) {
	home, err := os.UserHomeDir()
	if err != nil {
		color.Yellow("无法检查微信 LiteApp SDK 缓存：%v", err)
		return
	}
	for _, name := range []string{"WeChat", "WeChat2"} {
		client := wechat_client{name: name, home: home}
		root := client.profiles_root()
		if _, err := os.Lstat(root); os.IsNotExist(err) {
			continue
		}
		version := client.version(ctx, []string{"/Applications", filepath.Join(home, "Applications")})
		if version == "" {
			version = fallback_version
			logger.Debug().Str("client", name).Msg("using downloader version for LiteApp cache")
		}
		start_liteapp_cache_cleanup(ctx, name, version, logger, root, client.cache_in_use, prepare_liteapp_sdk_cache)
	}
}

func (c wechat_client) version(ctx context.Context, dirs []string) string {
	names := []string{c.name}
	if c.name == "WeChat" {
		names = append(names, "微信")
	}
	for _, dir := range dirs {
		for _, name := range names {
			plist := filepath.Join(dir, name+".app", "Contents", "Info.plist")
			if _, err := os.Stat(plist); err != nil {
				continue
			}
			id, err := plutil_string(ctx, "CFBundleIdentifier", plist)
			if err != nil || id != "com.tencent.xin"+c.name {
				continue
			}
			for _, key := range []string{"WeChatBundleVersion", "CFBundleShortVersionString"} {
				if version, err := plutil_string(ctx, key, plist); err == nil && version != "" {
					return version
				}
			}
		}
	}
	return ""
}

func plutil_string(ctx context.Context, key, plist string) (string, error) {
	read_ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	output, err := exec.CommandContext(read_ctx, "/usr/bin/plutil", "-extract", key, "raw", "-o", "-", plist).Output()
	if read_ctx.Err() != nil {
		return "", read_ctx.Err()
	}
	if err != nil {
		return "", err
	}
	return strings.TrimSpace(string(output)), nil
}
