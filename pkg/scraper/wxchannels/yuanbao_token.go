package wxchannels

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

type yuanbao_token struct {
	User    string `json:"hy_user"`
	Value   string `json:"hy_token"`
	Expires int64  `json:"expires"`
}

func (t yuanbao_token) valid() bool {
	if t.Value == "" || t.User == "" || (t.Expires != 0 && t.Expires <= time.Now().Unix()) {
		return false
	}
	return strings.IndexFunc(t.Value+t.User, func(r rune) bool {
		return r < 0x21 || r > 0x7e || r == ';'
	}) == -1
}

func (c *Client) pull_yuanbao_token(ctx context.Context, client *http.Client, token string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "https://script.findrss.cloud/api/cookies/yuanbao", nil)
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+token)
	resp, err := client.Do(req)
	if err != nil {
		return errors.New("FindRSS request failed")
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("FindRSS HTTP %d", resp.StatusCode)
	}
	const limit = 16 * 1024
	data, err := io.ReadAll(io.LimitReader(resp.Body, limit+1))
	var next yuanbao_token
	if err != nil || len(data) > limit || json.Unmarshal(data, &next) != nil || !next.valid() {
		return errors.New("invalid or expired FindRSS hy_token")
	}
	c.yuanbao_token.Store(&next)
	return nil
}

// SyncYuanbaoToken keeps the last valid cookie in memory until the adapter stops.
func (c *Client) SyncYuanbaoToken(ctx context.Context, token string, report func(error)) {
	client := &http.Client{Timeout: 15 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
	ticker := time.NewTicker(5 * time.Minute)
	defer ticker.Stop()
	for {
		err := c.pull_yuanbao_token(ctx, client, token)
		if ctx.Err() != nil {
			return
		}
		report(err)
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}
