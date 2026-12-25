package cmd

import (
	"net/url"
	"testing"

	"github.com/spf13/viper"
	"wx_channel/internal/config"
)

func TestConfiguredAPIURLPreservesEncodedCredentials(t *testing.T) {
	previous_config := Cfg
	Cfg = &config.Config{}
	t.Cleanup(func() { Cfg = previous_config })
	for key, value := range map[string]any{"api.protocol": "http", "api.hostname": "0.0.0.0", "api.port": 2022, "api.username": "owner", "api.password": "s:e@cret"} {
		previous_value := viper.Get(key)
		config_key := key
		t.Cleanup(func() { viper.Set(config_key, previous_value) })
		viper.Set(key, value)
	}
	address, err := url.Parse(configured_api_base_url())
	if err != nil {
		t.Fatal(err)
	}
	password, has_password := address.User.Password()
	if address.Host != "127.0.0.1:2022" || address.User.Username() != "owner" || !has_password || password != "s:e@cret" {
		t.Fatal("configured API address lost the local address or credentials")
	}
}

func TestServerCommandSetsRuntimeMode(t *testing.T) {
	previous_config := Cfg
	Cfg = &config.Config{}
	t.Cleanup(func() { Cfg = previous_config })
	for _, key := range []string{"proxy.skipInstallRootCert", "proxy.enabled", "proxy.system"} {
		config_key := key
		previous_value := viper.Get(key)
		t.Cleanup(func() { viper.Set(config_key, previous_value) })
	}
	if Cfg.ServerMode {
		t.Fatal("normal startup must allow local file actions")
	}
	apply_server_config_defaults()
	if !Cfg.ServerMode {
		t.Fatal("server startup must identify itself to the frontend")
	}
}
