@echo off
chcp 65001 >nul
cd /d "%~dp0"

where python >nul 2>nul
if errorlevel 1 (
  echo 找不到 Python。你也可以直接雙擊 index.html 開啟系統。
  pause
  exit /b 1
)

echo 影像辨識系統已啟動：http://localhost:8000
echo 要停止時，關閉這個視窗即可。
echo （這個伺服器會送出 COOP / COEP 標頭，CPU 模式才能用多個執行緒。）
start "" "http://localhost:8000/"
python serve.py 8000
