import unittest
from unittest.mock import Mock, patch

import wecom_message_webhook as bridge


class ForwardTest(unittest.TestCase):
    def test_web_password(self):
        with patch.object(bridge.http.client, "HTTPConnection") as http:
            conn = http.return_value
            response = conn.getresponse.return_value
            response.status = 401
            response.getheader.return_value = 'Basic realm="wecom-ipad"'
            self.assertIsNone(bridge.request(18765, "/api/accounts"))
            with self.assertRaises(SystemExit):
                bridge.request(18765, "/api/accounts", password="wrong")
            response.status = 200
            response.read.return_value = b"[]"
            self.assertEqual(bridge.request(18765, "/api/accounts", password="test"), [])
            self.assertEqual(conn.request.call_args.kwargs["headers"],
                             {"X-WeCom-View": "1", "Authorization": "Basic d2Vjb206dGVzdA=="})

    def test_new_shares(self):
        link = "http://xhslink.com/a/abc"
        rows = [{"seq": str(i), "time": 100, "text": "聊天", "mine": False} for i in range(1, 34)]
        rows[0]["text"] = link
        rows[1].update(export_id="export/abc", cover_url="/api/finder-cover", text=link)
        rows[2].update(mine=True, text=link)
        rows[3].update(text="https://xhslink.com.fake/example")
        rows[4].update(article_url="https://mp.weixin.qq.com/s/post", picture_post=True)
        rows[-1].update(text=f"备注 {link}，打开小红书", sender_id="private")
        head = iter([1, 33, 33, 33])

        def api(endpoint, **params):
            if endpoint == "sessions":
                return {"sessions": [{"id": "12", "type": 0, "seq": str(next(head))}]}
            return rows[params["from"] - 1:params.get("seq", 34) - 1][-30:]

        accepted = {"data": {"id": "test"}}
        submit = Mock(side_effect=[accepted, None, accepted, accepted])
        with patch.object(bridge.time, "time", return_value=100), patch.object(bridge.time, "sleep"):
            with self.assertRaises(StopIteration):
                bridge.listen(api, submit)
        picture = {"article_url": "https://mp.weixin.qq.com/s/post", "picture_post": True}
        self.assertEqual([call.args[0] for call in submit.call_args_list],
                         [{"export_id": "export/abc"}, picture, picture, {"text": link}])
