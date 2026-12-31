"""Forward new wecom-ipad shares to a local download automation."""
import argparse
import base64
import getpass
import http.client
import json
import os
import re
import time
from urllib.parse import quote, urlencode


def request(port, path, payload=None, token=None, *, password=None):
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=30)
    try:
        if payload is None:
            headers = {"X-WeCom-View": "1"}
            if password:
                auth = base64.b64encode(("wecom:" + password).encode()).decode("ascii")
                headers["Authorization"] = "Basic " + auth
            conn.request("GET", path, headers=headers)
        else:
            conn.request("POST", path, json.dumps(payload), {
                "Authorization": "Bearer " + token, "Content-Type": "application/json",
            })
        response = conn.getresponse()
        body = response.read()
        if response.status == (200 if payload is None else 202):
            return json.loads(body)
        if payload is None and response.status == 401 and response.getheader("WWW-Authenticate", "").startswith("Basic "):
            if path == "/api/accounts" and password is None:
                return None
            raise SystemExit("wecom-ipad Web 访问密码不正确，请检查 WECOM_WEB_PASSWORD")
        if response.status == 400 and payload is not None:
            if any(reason in body.decode() for reason in ("已有进行中的执行", "自动化运行队列已满")):
                return None
        if response.status >= 500:
            raise ConnectionError(f"HTTP {response.status}")
        raise SystemExit(f"本机端口 {port} 返回 HTTP {response.status}，请检查企微登录、规则 ID 和令牌")
    finally:
        conn.close()


def share(msg):
    if msg["mine"]:
        return
    if msg.get("export_id"):
        return {"export_id": msg["export_id"]}
    if msg.get("article_url"):
        return {"article_url": msg["article_url"], "picture_post": msg.get("picture_post", False)}
    if msg.get("author") or msg.get("cover_url"):
        return
    links = re.findall(r"https?://[a-z0-9._~:/?#\[\]@!$&'()*+,;=%-]+", msg["text"], re.I)
    links = [url for url in links if re.match(
        r"https?://(?:[\w-]+\.)?(?:(?:ies)?douyin\.com|xiaohongshu\.com|xhslink\.(?:com|cn))/", url, re.I)]
    if links:
        return {"text": " ".join(links)}


def messages(api, key, after, started):
    params = {"type": key[0], "id": key[1], "from": after + 1}
    pending = {}
    while True:
        rows = api("messages", **params)
        page = {int(m["seq"]): m for m in rows if int(m["seq"]) > after
                and ("seq" not in params or int(m["seq"]) < params["seq"])}
        pending.update(page)
        if len(rows) < 30 or not page or min(page) == after + 1 or page[min(page)]["time"] < started:
            break
        params["seq"] = min(page)
    return sorted(pending.items())


def listen(api, submit):
    def sessions():
        return {(row["type"], row["id"]): int(row["seq"]) for row in api("sessions")["sessions"]}

    started = int(time.time())
    seen = sessions()
    print("正在监听企微新消息，按 Ctrl+C 停止", flush=True)
    while True:
        time.sleep(2)
        try:
            for key, latest in sessions().items():
                after = seen.get(key, 0)
                if latest <= after:
                    continue
                for seq, msg in messages(api, key, after, started):
                    payload = share(msg) if msg["time"] >= started else None
                    if payload:
                        result = submit(payload)
                        if result is None:
                            break
                        print("Webhook 已接收", result["data"]["id"], flush=True)
                    seen[key] = seq
        except (OSError, http.client.HTTPException) as err:
            print(f"本机请求中断，稍后重试 ({type(err).__name__})", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("rule_id", help="Webhook 路径最后一段")
    parser.add_argument("--account", help="企微账号 ID，多账号时必填")
    parser.add_argument("--ipad-port", type=int, default=18765)
    parser.add_argument("--port", type=int, default=2022)
    args = parser.parse_args()
    accounts = request(args.ipad_port, "/api/accounts")
    web_password = None
    if accounts is None:
        web_password = os.environ.get("WECOM_WEB_PASSWORD") or getpass.getpass("wecom-ipad Web 密码: ")
        accounts = request(args.ipad_port, "/api/accounts", password=web_password)
    if not args.account and len(accounts) == 1:
        args.account = accounts[0]["id"]
    if not any(row["id"] == args.account for row in accounts):
        for row in accounts:
            print(row["id"], row["name"])
        raise SystemExit("请先登录 wecom-ipad，再用 --account 选择账号")
    token = os.environ.get("WECOM_DOWNLOAD_TOKEN") or getpass.getpass("Webhook Token: ").strip()
    if not token:
        raise SystemExit("缺少 Webhook Token")
    path = "/api/v1/automation/webhook/" + quote(args.rule_id, safe="")

    def api(endpoint, **params):
        path = "/api/" + endpoint + "?" + urlencode(dict(params, account=args.account))
        return request(args.ipad_port, path, password=web_password)

    try:
        listen(api, lambda payload: request(args.port, path, payload, token))
    except KeyboardInterrupt:
        pass
