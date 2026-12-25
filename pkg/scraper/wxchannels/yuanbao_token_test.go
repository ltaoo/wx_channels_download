package wxchannels

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

type token_transport func(*http.Request) (*http.Response, error)

func (f token_transport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestYuanbaoTokenRefresh(t *testing.T) {
	c := &Client{sph_cookie: "hy_token=local"}
	check := func(want string) {
		t.Helper()
		got, err := c.resolve_sph_cookie()
		if err != nil || got != want {
			t.Fatalf("got %q, error %v", got, err)
		}
	}
	check("hy_token=local")
	status := 200
	body := `{"hy_token":"fresh","hy_user":"first","expires":4102444800}`
	client := &http.Client{Transport: token_transport(func(req *http.Request) (*http.Response, error) {
		if req.URL.String() != "https://script.findrss.cloud/api/cookies/yuanbao" || req.Header.Get("Authorization") != "Bearer fixture" {
			t.Fatal("wrong endpoint or credential")
		}
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	pull := func() error { return c.pull_yuanbao_token(context.Background(), client, "fixture") }
	if err := pull(); err != nil {
		t.Fatal(err)
	}
	check("hy_token=fresh; hy_user=first")
	for _, invalid := range []string{`{"hy_token":"missing-user"}`, `{"hy_token":"old","hy_user":"first","expires":1}`, `{"hy_token":"bad; injected=1","hy_user":"first"}`, `{}`, "not json"} {
		body = invalid
		if pull() == nil {
			t.Fatal("accepted invalid response")
		}
		check("hy_token=fresh; hy_user=first")
	}
	body = `{"hy_token":"next","hy_user":"second"}`
	status = 401
	if pull() == nil {
		t.Fatal("accepted unauthorized response")
	}
	check("hy_token=fresh; hy_user=first")
	status = 200
	if err := pull(); err != nil {
		t.Fatal(err)
	}
	check("hy_token=next; hy_user=second")
	c.yuanbao_token.Store(&yuanbao_token{Value: "expired", User: "first", Expires: 1})
	check("hy_token=local")
}
