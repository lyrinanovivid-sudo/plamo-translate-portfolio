import http.client
import json
import sys
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "demo"))
import server


class DemoHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.httpd = server.HTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_port
        cls.config = patch.multiple(server, PORT=cls.port, ORIGIN=f"http://127.0.0.1:{cls.port}")
        cls.config.start()
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.thread.join()
        cls.config.stop()

    def request(self, method, path, body=None, headers=None):
        with_headers = {"Content-Type": "application/json", **(headers or {})}
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            c.request(method, path, body=json.dumps(body) if body is not None else None, headers=with_headers)
            r = c.getresponse()
            return r.status, r.read()
        finally:
            c.close()

    def test_index(self):
        status, body = self.request("GET", "/")
        self.assertEqual(status, 200)
        self.assertIn("ローカル確認用デモ".encode(), body)

    def test_external_origin_rejected(self):
        status, _ = self.request("POST", "/api/translate", {"text": "Hello"}, {"Origin": "https://example.com"})
        self.assertEqual(status, 403)

    def test_unexpected_host_rejected(self):
        status, _ = self.request("GET", "/", headers={"Host": "example.com"})
        self.assertEqual(status, 403)

    def test_invalid_request(self):
        for body in ({"text": ""}, {"text": "hi", "target": "fr"}, [], {"text": "x" * 4001}):
            with self.subTest(body=str(body)[:40]):
                self.assertEqual(self.request("POST", "/api/translate", body)[0], 400)

    @patch.object(server, "translate_text", return_value={"translated_text": "こんにちは", "target_lang": "ja", "total_seconds": 0.1, "per_sentence": []})
    def test_translation_response(self, fn):
        status, body = self.request("POST", "/api/translate", {"text": "Hello", "target": "ja"})
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["translated_text"], "こんにちは")
        fn.assert_called_once_with("Hello", "ja")

    @patch.object(server, "translate_text", side_effect=OSError("offline"))
    def test_model_failure(self, fn):
        self.assertEqual(self.request("POST", "/api/translate", {"text": "Hello"})[0], 502)


if __name__ == "__main__":
    unittest.main()
