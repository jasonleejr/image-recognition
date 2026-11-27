"""影像辨識系統的本機伺服器（start.bat 會呼叫它）。

和 `python -m http.server` 一樣：只提供這個資料夾裡的檔案、只綁 127.0.0.1（別台電腦連不進來）。
差別是每個回應多送兩個標頭，讓頁面進入 cross-origin isolation：

    Cross-Origin-Opener-Policy: same-origin
    Cross-Origin-Embedder-Policy: credentialless

瀏覽器要有這兩個標頭才允許 SharedArrayBuffer，ONNX Runtime 的 CPU 模式才能用多個執行緒（最多 4 個）；
沒有的話只有 1 個。credentialless 不要求跨網域資源另加標頭，jsDelivr 與 Hugging Face 的下載本來就走 CORS，照常運作。
"""

import functools
import http.server
import sys
import urllib.parse
from http import HTTPStatus
from pathlib import Path

HOST = "127.0.0.1"
DEFAULT_PORT = 8000
ISOLATION_HEADERS = (
    ("Cross-Origin-Opener-Policy", "same-origin"),
    ("Cross-Origin-Embedder-Policy", "credentialless"),
)


class IsolatedHandler(http.server.SimpleHTTPRequestHandler):
    """一般的靜態檔案伺服器，加上 cross-origin isolation 標頭。"""

    # Windows 的登錄檔有時把 .js 對應成 text/plain，這裡固定下來
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".json": "application/json",
    }

    def end_headers(self) -> None:
        for name, value in ISOLATION_HEADERS:
            self.send_header(name, value)
        # 每次都先問伺服器檔案有沒有更新（沒變就回 304），更新網頁後才不會看到快取裡的舊版
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_head(self):  # GET 與 HEAD 都會經過這裡
        if is_hidden_path(self.path):
            self.send_error(HTTPStatus.NOT_FOUND)
            return None
        return super().send_head()

    def list_directory(self, path):  # 不提供資料夾列表
        self.send_error(HTTPStatus.NOT_FOUND)
        return None


def is_hidden_path(url_path: str) -> bool:
    """「.」開頭的路徑（.git、.arena、.claude、.env…）一律不提供；含「..」的路徑也一併擋掉。"""
    path = urllib.parse.unquote(urllib.parse.urlsplit(url_path).path)
    parts = path.replace("\\", "/").split("/")
    return any(part.startswith(".") for part in parts if part)


def parse_port(argv: list[str]) -> int:
    if len(argv) < 2:
        return DEFAULT_PORT
    try:
        port = int(argv[1])
    except ValueError:
        raise SystemExit(f"連接埠必須是數字：{argv[1]}")
    if not 1024 <= port <= 65535:
        raise SystemExit(f"連接埠必須在 1024 到 65535 之間：{port}")
    return port


def main() -> None:
    root = Path(__file__).resolve().parent
    handler = functools.partial(IsolatedHandler, directory=str(root))
    port = parse_port(sys.argv)
    with http.server.ThreadingHTTPServer((HOST, port), handler) as server:
        server.serve_forever()


if __name__ == "__main__":
    main()
