"""A standalone, loopback-only review demo. No Muse SDK or database required."""
import json
import sys
import urllib.request
from http.server import HTTPServer, BaseHTTPRequestHandler
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "local-server"))
from translate import translate_text

HOST = "127.0.0.1"
PORT = 8765
ORIGIN = f"http://{HOST}:{PORT}"


class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        # No request/translation logging in the review demo.
        pass

    def send_body(self, status, data, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def send_json(self, status, data):
        self.send_body(status, json.dumps(data, ensure_ascii=False).encode("utf-8"),
                       "application/json; charset=utf-8")

    def local_request(self):
        # Reject DNS rebinding / cross-origin requests. Only the stated loopback URL is supported.
        return self.headers.get("Host") == f"{HOST}:{PORT}" and (
            self.headers.get("Origin") in (None, ORIGIN)
        )

    def do_GET(self):
        if not self.local_request():
            self.send_json(403, {"error": "Local requests only"})
        elif self.path == "/":
            self.send_body(200, (HERE / "index.html").read_bytes(), "text/html; charset=utf-8")
        elif self.path == "/api/health":
            try:
                with urllib.request.urlopen("http://127.0.0.1:8080/health", timeout=3) as resp:
                    online = json.load(resp).get("status") == "ok"
            except (OSError, ValueError, AttributeError):
                online = False
            self.send_json(200, {"online": online})
        else:
            self.send_json(404, {"error": "Not found"})

    def do_POST(self):
        if not self.local_request():
            self.send_json(403, {"error": "Local requests only"})
            return
        if self.path != "/api/translate":
            self.send_json(404, {"error": "Not found"})
            return
        if self.headers.get_content_type() != "application/json":
            self.send_json(415, {"error": "JSONを指定してください。"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 65536:
                self.send_json(413, {"error": "入力が長すぎます。"})
                return
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise ValueError
            text = body.get("text")
            target = body.get("target")
            if not isinstance(text, str) or not text.strip() or len(text) > 4000:
                raise ValueError
            if target not in (None, "en", "ja"):
                raise ValueError
        except (ValueError, UnicodeError):
            self.send_json(400, {"error": "1〜4000文字の原文と正しい翻訳方向を指定してください。"})
            return
        try:
            result = translate_text(text, target)
        except (OSError, ValueError, KeyError, IndexError, TypeError):
            self.send_json(502, {"error": "翻訳できませんでした。llama-server の起動とモデルを確認してください。"})
            return
        self.send_json(200, result)


if __name__ == "__main__":
    print(f"確認用デモ: {ORIGIN} （終了: Ctrl+C）", flush=True)
    with HTTPServer((HOST, PORT), Handler) as server:
        server.serve_forever()
