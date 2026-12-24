package wxchannels

import (
	"context"
	"encoding/binary"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestWeChatClients(t *testing.T) {
	home := t.TempDir()
	for _, name := range []string{"WeChat", "WeChat2"} {
		client := wechat_client{name: name, home: home}
		want := filepath.Join(home, "Library/Containers/com.tencent.xin"+name+"/Data/Documents/app_data/radium/web/profiles")
		if client.profiles_root() != want {
			t.Fatalf("wrong container for %s", name)
		}
		for _, app := range []string{"WeChat", "WeChat2"} {
			for _, suffix := range []string{"WeChat", "WeChatAppEx.app/Contents/MacOS/WeChatAppEx", "WeChatAppEx.app/Contents/Frameworks/WeChatAppEx Helper (GPU)"} {
				path := "/Applications/" + app + ".app/Contents/MacOS/" + suffix
				if client.in_use(path) != (app == name) {
					t.Fatalf("%s: unexpected process match for %s", name, path)
				}
			}
		}
		plist := filepath.Join(home, "Applications", name+".app/Contents/Info.plist")
		if err := os.MkdirAll(filepath.Dir(plist), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(plist, []byte(`<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>com.tencent.xin`+name+`</string><key>WeChatBundleVersion</key><string>version-`+name+`</string></dict></plist>`), 0600); err != nil {
			t.Fatal(err)
		}
		if got := client.version(context.Background(), []string{filepath.Join(home, "Applications")}); got != "version-"+name {
			t.Fatalf("version = %q", got)
		}
	}
}

func TestLiteAppRecreatedCache(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	primary := wechat_client{name: "WeChat", home: home}
	second := wechat_client{name: "WeChat2", home: home}
	var scans int
	run := func(client wechat_client, version string, busy bool, scanErr error) (liteapp_cache_result, error) {
		return prepare_liteapp_sdk_cache_for_version(client.profiles_root(), client.name, version, func() (liteapp_cache_result, error) {
			scans++
			if scanErr != nil {
				return liteapp_cache_result{}, scanErr
			}
			return prepare_liteapp_sdk_cache(client.profiles_root(), func() (bool, error) { return busy, nil })
		})
	}
	for _, c := range []wechat_client{primary, second} {
		if err := os.MkdirAll(filepath.Join(c.profiles_root(), "profile/Cache/Cache_Data"), 0700); err != nil {
			t.Fatal(err)
		}
		if _, err := run(c, "4.2.1", false, nil); err != nil {
			t.Fatal(err)
		}
		if _, err := os.Stat(filepath.Join(c.profiles_root(), liteapp_cache_version_filename)); !os.IsNotExist(err) {
			t.Fatal("marker written into WeChat")
		}
	}
	if _, err := run(primary, "4.2.1", false, os.ErrPermission); err != nil || scans != 2 {
		t.Fatalf("independent markers: scans=%d err=%v", scans, err)
	}
	cache := filepath.Join(second.profiles_root(), "profile/Cache/Cache_Data")
	write := func(name, key, body string) {
		t.Helper()
		header := make([]byte, 24)
		binary.LittleEndian.PutUint64(header, 0xfcfb6d1ba7725c30)
		binary.LittleEndian.PutUint32(header[8:], 5)
		binary.LittleEndian.PutUint32(header[12:], uint32(len(key)))
		if err := os.WriteFile(filepath.Join(cache, name), append(header, key+body...), 0600); err != nil {
			t.Fatal(err)
		}
	}
	key := "1/0/https://res.wx.qq.com/t/wx_fed/cdn_libs/res/libpag/4.3.48/libpag.min.js"
	write("aaaaaaaaaaaaaaaa_0", key, "original")
	write("bbbbbbbbbbbbbbbb_0", key, "window.__wxchannels_liteapp_rewrite__")
	write("cccccccccccccccc_0", "https://other.example/libpag.js", "original")
	future := time.Now().Add(time.Second)
	if err := os.Chtimes(cache, future, future); err != nil {
		t.Fatal(err)
	}
	if r, err := run(second, "4.2.1", true, nil); err != nil || !r.deferred || r.matched != 1 {
		t.Fatalf("busy client: %+v %v", r, err)
	}
	r, err := run(second, "4.2.1", false, nil)
	if err != nil || len(r.backup_dirs) != 1 {
		t.Fatalf("backup: %+v %v", r, err)
	}
	if _, err := os.Stat(filepath.Join(cache, "aaaaaaaaaaaaaaaa_0")); !os.IsNotExist(err) {
		t.Fatal("stale SDK still present")
	}
	for _, p := range []string{filepath.Join(r.backup_dirs[0], "aaaaaaaaaaaaaaaa_0"), filepath.Join(cache, "bbbbbbbbbbbbbbbb_0"), filepath.Join(cache, "cccccccccccccccc_0")} {
		if _, err := os.Stat(p); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := run(primary, "4.2.2", false, os.ErrPermission); !errors.Is(err, os.ErrPermission) {
		t.Fatal(err)
	}
	if _, err := run(primary, "4.2.2", false, nil); err != nil || scans != 6 {
		t.Fatalf("failed scan not retried: %d %v", scans, err)
	}
}
