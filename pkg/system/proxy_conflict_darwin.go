package system

import (
	"fmt"
	"os/exec"
	"strings"
)

// ProxyConflict checks the effective settings. The configured network service
// may differ from the active one, and HTTP and HTTPS can be overridden separately.
func ProxyConflict(_ string, expected string, beforeStart bool) (string, error) {
	output, err := exec.Command("/usr/sbin/scutil", "--proxy").Output()
	if err != nil {
		return "", err
	}
	return proxy_conflicts(string(output), expected, beforeStart), nil
}

func proxy_conflicts(output, expected string, beforeStart bool) string {
	settings := make(map[string]string)
	for _, line := range strings.Split(output, "\n") {
		key, value, ok := strings.Cut(line, " : ")
		if ok {
			settings[strings.TrimSpace(key)] = strings.TrimSpace(value)
		}
	}
	var conflicts []string
	for _, protocol := range []string{"HTTP", "HTTPS", "SOCKS"} {
		if settings[protocol+"Enable"] != "1" {
			if !beforeStart && protocol != "SOCKS" {
				conflicts = append(conflicts, protocol+" 已关闭")
			}
			continue
		}
		address := settings[protocol+"Proxy"] + ":" + settings[protocol+"Port"]
		if protocol == "SOCKS" || address != expected {
			conflicts = append(conflicts, fmt.Sprintf("%s → %s", protocol, address))
		}
	}
	if settings["ProxyAutoConfigEnable"] == "1" || settings["ProxyAutoDiscoveryEnable"] == "1" {
		conflicts = append(conflicts, "PAC 或自动代理发现已开启")
	}
	return strings.Join(conflicts, "，")
}
