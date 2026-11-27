"""serve.py 的測試：python -m unittest discover -s tests -p "test_*.py"

在暫存資料夾啟動真的伺服器（隨機連接埠），確認：
- 一般檔案照常提供，並帶 cross-origin isolation 標頭；
- 「.」開頭的路徑（.git、.arena、.claude 等）一律 404；
- 不提供資料夾列表。
"""

import functools
import http.client
import sys
import tempfile
import threading
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import serve  # noqa: E402


class QuietHandler(serve.IsolatedHandler):
    """測試時不印存取紀錄。"""

    def log_message(self, *args):
        pass


class ServeTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        root = Path(cls.tmp.name)
        (root / "index.html").write_text("<!doctype html><title>t</title>", encoding="utf-8")
        (root / "js").mkdir()
        (root / "js" / "app.js").write_text("console.info(1);", encoding="utf-8")
        (root / ".arena").mkdir()
        (root / ".arena" / "secret.md").write_text("x", encoding="utf-8")
        (root / ".env").write_text("TOKEN=x", encoding="utf-8")
        handler = functools.partial(QuietHandler, directory=str(root))
        cls.server = serve.http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.tmp.cleanup()

    def get(self, path):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request("GET", path)
            response = conn.getresponse()
            body = response.read()
            return response.status, response.msg, body  # response.msg 的標頭名稱不分大小寫
        finally:
            conn.close()

    def test_serves_files_with_isolation_headers(self):
        status, headers, _ = self.get("/")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Cross-Origin-Opener-Policy"), "same-origin")
        self.assertEqual(headers.get("Cross-Origin-Embedder-Policy"), "credentialless")
        status, headers, _ = self.get("/js/app.js")
        self.assertEqual(status, 200)
        self.assertEqual(headers.get("Content-Type"), "text/javascript")

    def test_browser_revalidates_every_time(self):
        # 更新網頁後，瀏覽器不能沿用快取裡的舊檔；no-cache 代表每次都先問伺服器（沒變就回 304，不必重新下載）
        for path in ("/", "/js/app.js"):
            with self.subTest(path=path):
                _, headers, _ = self.get(path)
                self.assertEqual(headers.get("Cache-Control"), "no-cache")

    def test_hidden_paths_are_not_found(self):
        for path in ("/.arena/secret.md", "/.arena/", "/.env", "/js/../.env", "/%2Earena/secret.md", "/js/.hidden.js"):
            with self.subTest(path=path):
                status, _, body = self.get(path)
                self.assertEqual(status, 404)
                self.assertNotIn(b"TOKEN", body)

    def test_no_directory_listing(self):
        status, _, body = self.get("/js/")
        self.assertEqual(status, 404)
        self.assertNotIn(b"app.js", body)

    def test_is_hidden_path(self):
        self.assertTrue(serve.is_hidden_path("/.git/config"))
        self.assertTrue(serve.is_hidden_path("/a/.b/c?x=1"))
        self.assertTrue(serve.is_hidden_path("/%2egit/config"))
        self.assertFalse(serve.is_hidden_path("/"))
        self.assertFalse(serve.is_hidden_path("/js/core/catalog.js?v=2"))
        self.assertFalse(serve.is_hidden_path("/css/style.css"))


if __name__ == "__main__":
    unittest.main()
