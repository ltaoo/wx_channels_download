package system

import (
	"strings"
	"testing"
)

func TestProxyConflicts(t *testing.T) {
	const expected = "127.0.0.1:2023"
	const httpOK = "HTTPEnable : 1\nHTTPProxy : 127.0.0.1\nHTTPPort : 2023\n"
	const httpsOK = "HTTPSEnable : 1\nHTTPSProxy : 127.0.0.1\nHTTPSPort : 2023\n"
	for _, tc := range []struct {
		raw    string
		before bool
		want   string
	}{
		{httpOK + httpsOK, false, ""},
		{"HTTPEnable : 0\nHTTPSEnable : 0", true, ""},
		{httpOK + "HTTPSEnable : 0", false, "HTTPS"},
		{httpOK + strings.ReplaceAll(httpsOK, "2023", "7890"), false, "127.0.0.1:7890"},
		{strings.ReplaceAll(httpOK, "2023", "7890") + httpsOK, true, "HTTP"},
		{httpOK + httpsOK + "SOCKSEnable : 1\nSOCKSProxy : 127.0.0.1\nSOCKSPort : 7890", false, "SOCKS"},
		{httpOK + httpsOK + "ProxyAutoConfigEnable : 1", false, "PAC"},
	} {
		got := proxy_conflicts(tc.raw, expected, tc.before)
		if tc.want == "" && got != "" || !strings.Contains(got, tc.want) {
			t.Errorf("want %q in %q", tc.want, got)
		}
	}
}
