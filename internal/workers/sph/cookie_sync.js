const names = ["hy_token", "hy_user"];
const maxBytes = 2 * 1024 * 1024;

async function readUpload(request) {
  if (!request.body || request.headers.get("Content-Type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    throw new Error("expected JSON");
  }
  const reader = request.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) throw new Error("upload too large");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel();
  }
  return JSON.parse(text + decoder.decode());
}

async function decodeCookies(body, env) {
  if (typeof body.data !== "string") throw new Error("missing data");
  if (!env.COOKIE_PUSH_KEY && body.crypto_type === "none") return JSON.parse(body.data);
  if (!env.COOKIE_PUSH_UUID || body.uuid !== env.COOKIE_PUSH_UUID || !env.COOKIE_PUSH_KEY) {
    throw new Error("invalid sync configuration");
  }
  let data = Uint8Array.from(atob(body.data), c => c.charCodeAt(0));
  let key = new TextEncoder().encode(env.COOKIE_PUSH_KEY);
  let iv = new Uint8Array(16);
  if (body.crypto_type === "legacy" || body.crypto_type === "aes-256-cbc") {
    if (new TextDecoder().decode(data.subarray(0, 8)) !== "Salted__") throw new Error("invalid salt");
    // CryptoJS 的 OpenSSL 兼容格式使用连续三轮 MD5 生成密钥和 IV。
    const salt = data.subarray(8, 16);
    const material = new Uint8Array(48);
    let previous = new Uint8Array();
    for (let i = 0; i < 48; i += 16) {
      previous = new Uint8Array(await crypto.subtle.digest("MD5", new Uint8Array([...previous, ...key, ...salt])));
      material.set(previous, i);
    }
    key = material.subarray(0, 32);
    iv = material.subarray(32);
    data = data.subarray(16);
  } else if (body.crypto_type !== "aes-128-cbc-fixed") {
    throw new Error("unsupported encryption");
  }
  const aes = await crypto.subtle.importKey("raw", key, "AES-CBC", false, ["decrypt"]);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-CBC", iv }, aes, data);
  return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
}

function selectCookies(cookies, target) {
  const selected = new Map();
  for (const cookie of cookies) {
    if (!cookie || typeof cookie.name !== "string" || typeof cookie.domain !== "string" ||
        typeof cookie.value !== "string") throw new Error("invalid cookie");
    if (!names.includes(cookie.name)) continue;
    const domain = cookie.domain.toLowerCase().replace(/^\./, "");
    if (domain !== target.hostname && !(domain === "tencent.com" && !cookie.hostOnly)) continue;
    const path = cookie.path ?? "/";
    if (typeof path !== "string" || !path.startsWith("/") ||
        (cookie.hostOnly !== undefined && typeof cookie.hostOnly !== "boolean") ||
        !/^[\x21-\x3A\x3C-\x7E]*$/.test(cookie.value) ||
        (cookie.expirationDate !== undefined && (!Number.isFinite(cookie.expirationDate) || cookie.expirationDate < 0))) {
      throw new Error("invalid cookie attributes");
    }
    if (target.pathname !== path && !target.pathname.startsWith(path.endsWith("/") ? path : path + "/")) continue;
    if (!cookie.value || (cookie.expirationDate && cookie.expirationDate <= Date.now() / 1000)) continue;
    const rank = path.length * 2 + Number(domain === target.hostname);
    if (!selected.has(cookie.name) || rank > selected.get(cookie.name).rank) {
      selected.set(cookie.name, { value: cookie.value, rank });
    }
  }
  return names.filter(name => selected.has(name)).map(name => name + "=" + selected.get(name).value);
}

export async function updateCookies(request, env, target) {
  if (!env.COOKIE_SYNC_TOKEN || !env.CF_ACCOUNT_ID || !env.SPH_WORKER_NAME) {
    return { status: 503, message: "未配置 cloudflare.sphCookieSyncToken" };
  }
  let cookies;
  try {
    const body = await readUpload(request);
    if (body.domains !== undefined && !(Array.isArray(body.domains) &&
        body.domains.some(d => ["*", "tencent.com", "yuanbao.tencent.com"].includes(d)))) {
      throw new Error("wrong scope");
    }
    const input = await decodeCookies(body, env);
    if (!Array.isArray(input)) throw new Error("invalid snapshot");
    cookies = selectCookies(input, target);
  } catch {
    return { status: 400, message: "请检查同步格式、加密配置和域名，上传上限为 2 MiB" };
  }
  if (!cookies.some(item => item.startsWith("hy_token="))) {
    return { status: 422, message: "未找到有效的 hy_token，请登录元宝并勾选 *.tencent.com" };
  }
  const text = cookies.join("; ");
  const result = { status: 200, count: cookies.length, code: 0, msg: "成功" };
  if (text === env.COOKIE) return { ...result, updated: false };

  const account = encodeURIComponent(env.CF_ACCOUNT_ID);
  const worker = encodeURIComponent(env.SPH_WORKER_NAME);
  try {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/scripts/${worker}/secrets`, {
      method: "PUT",
      redirect: "manual",
      headers: { Authorization: "Bearer " + env.COOKIE_SYNC_TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify({ name: "COOKIE", type: "secret_text", text }),
    });
    if (response.ok && (await response.json()).success === true) return { ...result, updated: true };
  } catch {
    // Cloudflare 错误正文和网络异常可能包含凭证。
  }
  return { status: 502, message: "Cloudflare 更新 COOKIE 失败，请检查同步令牌权限和 Worker 配置" };
}
