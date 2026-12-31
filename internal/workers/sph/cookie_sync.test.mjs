import assert from "node:assert/strict";
import test from "node:test";
import { createCipheriv } from "node:crypto";
import { updateCookies } from "./cookie_sync.js";

const target = new URL("https://yuanbao.tencent.com/api/weixin/get_parse_result");
const token = { name: "hy_token", value: "new", domain: ".tencent.com", path: "/", httpOnly: true };
const env = { CF_ACCOUNT_ID: "test", SPH_WORKER_NAME: "sph", COOKIE_SYNC_TOKEN: "writer", COOKIE: "hy_token=old" };
function sync(cookies, options = env, override = {}) {
  return updateCookies(new Request("https://example.test/api/cookies/update", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ crypto_type: "none", data: JSON.stringify(cookies), domains: ["tencent.com"], ...override }),
  }), options, target);
}

test("dm 同步只更新指定 Worker 的元宝 Secret，重复提交跳过写入", async t => {
  const send = t.mock.method(globalThis, "fetch", async (url, init) => Response.json({ success: true }));
  const cookies = [{ ...token, name: "hy_user", value: "user" }, { ...token, name: "unrelated" }, token];
  const result = await sync(cookies);
  assert.equal(result.updated, true);
  assert.equal(result.count, 2);
  const [url, init] = send.mock.calls[0].arguments;
  assert.equal(url, "https://api.cloudflare.com/client/v4/accounts/test/workers/scripts/sph/secrets");
  assert.equal(init.method, "PUT");
  assert.equal(init.headers.Authorization, "Bearer writer");
  const text = "hy_token=new; hy_user=user";
  assert.deepEqual(JSON.parse(init.body), { name: "COOKIE", type: "secret_text", text });
  assert.equal((await sync(cookies.reverse(), { ...env, COOKIE: text })).updated, false);
  assert.equal(send.mock.callCount(), 1);
});

test("无效上传不覆盖旧值，Cloudflare 失败不泄露响应", async t => {
  const send = t.mock.method(globalThis, "fetch", async () => Response.json({ success: false, message: "sensitive" }));
  assert.equal((await sync([token], {})).status, 503);
  for (const cookies of [[], [{ ...token, expirationDate: 1 }], [{ ...token, path: "/chat" }],
    [{ ...token, hostOnly: true }], [{ ...token, domain: "evil-tencent.com" }], [{ ...token, value: "a; b=c" }]]) {
    assert.ok((await sync(cookies)).status >= 400);
  }
  assert.equal(send.mock.callCount(), 0);
  const result = await sync([token]);
  assert.equal(result.status, 502);
  assert.doesNotMatch(JSON.stringify(result), /sensitive|writer|hy_token=new/);
});

test("配置 AES 后拒绝明文和 UUID 不匹配的请求", async t => {
  const send = t.mock.method(globalThis, "fetch", async () => Response.json({ success: true }));
  const config = { ...env, COOKIE_PUSH_UUID: "sync", COOKIE_PUSH_KEY: "0123456789abcdef" };
  const cipher = createCipheriv("aes-128-cbc", config.COOKIE_PUSH_KEY, Buffer.alloc(16));
  const data = Buffer.concat([cipher.update(JSON.stringify([token])), cipher.final()]).toString("base64");
  const payload = { crypto_type: "aes-128-cbc-fixed", uuid: "sync", data };
  assert.equal((await sync([token], config)).status, 400);
  assert.equal((await sync([], config, { ...payload, uuid: "other" })).status, 400);
  assert.equal((await sync([], config, payload)).status, 200);
  assert.equal(send.mock.callCount(), 1);
});
