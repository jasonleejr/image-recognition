# 影像辨識系統 v2.2

在瀏覽器裡執行的影像辨識系統，電腦、手機、平板都能開。首頁的五種模式，影像只在你的裝置上處理，不會上傳到任何伺服器，也不需要 API 金鑰。
v2.0 把所有模型換成「目前能在瀏覽器執行、而且實際執行的檔案經過實測」的最強公開模型，並新增兩種辨識方式（共 5 種）。
v2.1 讓物件偵測認得 365 類（原本 80 類），攝影機的框會黏著物體移動，手機上開攝影機就是全螢幕掃描畫面。
v2.2 新增「雲端辨識」頁（`scan.html`）：按下快門，把那一張畫面交給 Claude 模型，不限類別，還能用中文追問。
**這一頁是唯一會把影像傳出去的地方**，而且只在你按快門時才傳；其他五種模式仍然全部在你的裝置上運算。

## 雲端辨識（scan.html）

首頁的五種模式都在裝置上運算，認得的東西受限於模型訓練時的清單（最多 365 類）。
雲端辨識換了做法：把畫面交給大型的多模態模型，所以不限類別，也能回答「這是什麼、怎麼用、上面寫什麼」。

**使用方式**：打開 `scan.html`（首頁導覽列的「雲端辨識」）→ 第一次要貼上 API 金鑰 → 對準東西按快門 →
名稱與說明會一個字一個字出現 → 可以在下方再問一句，或按「繼續掃描」。也可以按「相簿」選一張照片。

**需要你自己準備的**：一把 Anthropic 的 API 金鑰（到 [Anthropic Console](https://platform.claude.com/) 建立；
這和 Claude 的聊天訂閱是分開計費的，要另外儲值）。建議在 Console 替這把金鑰所在的工作區設定每月花費上限。

**什麼會被傳出去**：只有你按下快門、從相簿選照片、或對那張畫面追問時，那一張畫面（送出前縮到最長邊 1280 像素）和你輸入的問題。每次追問都會再送一次畫面，也會再計費一次。
接收的只有 `api.anthropic.com`。沒按快門時不會傳任何東西。

**費用**：依用量計費，每次辨識結束後畫面上會顯示這一次實際用了多少 token、大約多少美元（依下表的官方定價換算，2026-11-03 的資料）。

| 模型 | 每百萬 token（輸入／輸出） | 說明 |
|------|---------------------------|------|
| Claude Opus 5.5（預設） | 4 美元／20 美元 | 最準 |
| Claude Sonnet 5.5 | 2 美元／10 美元 | 比較快，費用約一半 |
| Claude Haiku 5.5 | 0.1 美元／0.5 美元 | 最快、最便宜，細節比較容易看錯 |

**金鑰怎麼保管**：

- 預設存在這台裝置瀏覽器的 `localStorage`（下次不必再貼）；設定裡取消「記住在這台裝置」的話，只留到關掉這一頁。
  金鑰只放進送往 `api.anthropic.com` 的請求標頭，不寫進網址、不印到 console、不顯示在畫面上。
- 這一頁被別的網站用 iframe 嵌入時不會顯示（避免被誘導按下快門、花掉你的額度）。
- 這一頁不載入任何第三方程式（沒有 SDK、沒有 CDN），並用 CSP 限制只能執行本站自己的程式、只能連到官方 API。
  沒有用官方 SDK 的原因：這個網站沒有建置步驟，SDK 的瀏覽器版本只能從 CDN 載入一份動態打包的檔案，
  沒辦法做完整性驗證，還會再載入其他第三方模組。
- 限制：`localStorage` 是整個網域共用的，同一個網域下的其他頁面（包括首頁）執行的程式讀得到它；
  拿到這台裝置而且能解鎖的人也看得到。所以請用額度有上限的金鑰，不用時可以在設定裡刪除。
- 沒有後端伺服器：每個使用者都要貼自己的金鑰。如果想讓別人不必有金鑰也能用，需要另外架一個代理伺服器來保管金鑰。

**還沒驗證的**：這一頁是用模擬的 API 回應測試的（流程、串流顯示、追問、錯誤提示都跑過），
**還沒有用真的金鑰打過真的 API**。請求與串流的格式照官方文件（Messages API 版本 `2026-10-21`）；
第一次用如果失敗，畫面會顯示原因。

## 功能一覽

| # | 分頁 | 做什麼 | 預設模型（最強） | 公開評測分數 | 輕量替代 |
|---|------|--------|------------------|--------------|----------|
| 01 | 物件偵測 | 框出 365 類日常物件，中文名稱 | D-FINE-X（Objects365） | Objects365 AP 49.5 | D-FINE-M，AP 38.6 |
| 02 | 用文字找物件 | 輸入「杯子=cup」，把它框出來，不限類別 | OWLv2 L/14（ST+FT） | LVIS 稀有類別 APr 44.0 | OWLv2 B/16，APr 40.5 |
| 03 | 影像分類 | ImageNet 1000 類（英文名稱） | EVA-02-L/14（448） | ImageNet Top-1 90.0% | ConvNeXt V2-L，88.2% |
| 04 | 自訂文字分類 | 自己寫候選類別，不必收集樣本 | SigLIP 2 g/16（384；影像 4-bit） | ImageNet 零樣本 85.0% | SigLIP 2 B/16，78.2% |
| 05 | 自訂辨識 | 收集樣本、訓練自己的分類器 | DINOv3 ViT-B/16（原始精度）特徵 + KNN | Oxford-Hard 檢索 58.5；本系統 KNN 實測 75/100 | 同一模型的 4-bit 版，實測 77/100 |

每個分頁上方的「模型」選單會顯示：評測分數、下載量與實際使用的檔案精度、授權。頁面最下方的「模型與資料來源」
列出所有分數的出處、發表時間，以及評估過但沒有採用的模型與原因。

物件偵測預設用 Objects365 訓練的 D-FINE，認得 365 類（COCO 只有 80 類，眼鏡、鞋子、安全帽、筆、插座、水龍頭這些都不在裡面）。
Objects365 類別多、比較難，同一個模型在上面的 AP 一定比在 COCO 上低，**兩個資料集的分數不能互相比較**。
只需要 COCO 那 80 類、想要 COCO 上最高分數時，可以在「模型」選單改選 80 類版（D-FINE-X，COCO AP 59.3；D-FINE-M，55.1）。

## 如何啟動

**建議：雙擊 `start.bat`**，瀏覽器會開啟 <http://localhost:8000>（需要已安裝 Python）。
`start.bat` 執行的是專案裡的 `serve.py`：和 `python -m http.server` 一樣只提供這個資料夾、只綁 127.0.0.1，
另外送出 `Cross-Origin-Opener-Policy` 與 `Cross-Origin-Embedder-Policy` 兩個標頭。
沒有顯示卡加速時，這兩個標頭讓 CPU 模式能用多個執行緒（最多 4 個），而且運算在背景執行、畫面不會卡住。

也可以直接雙擊 `index.html`。這時 CPU 模式只有 1 個執行緒，而且只能在前景執行（瀏覽器不允許 `file://` 頁面建立需要的背景 Worker），
有顯示卡加速的電腦不受影響。

**瀏覽器**：Chrome 或 Edge（建議最新版）。有 WebGPU 時用顯示卡執行，沒有時自動改用 CPU。
顯示卡不支援半精度運算（shader-f16）時，只有需要它的模型（OWLv2，以及 SigLIP 2 的文字模型）改用 CPU，其他模型照樣用顯示卡。
畫面上方的狀態列會寫出實際的執行方式，例如「GPU（WebGPU）」或「CPU · 背景執行 · 4 執行緒」。

### 手機、平板與記憶體較少的電腦

手機與平板的瀏覽器分頁能用的記憶體比電腦少很多，最強版（最大 2.2 GB）很可能讓分頁當掉。
所以系統偵測到以下任一情況時，**每個分頁預設改用輕量版（物件偵測用更小的手機版）**，下載確認框也會說明原因；需要時仍可在「模型」選單改用最強版：

- 瀏覽器回報這是行動裝置（Chrome / Edge 的 `navigator.userAgentData.mobile`），或 User-Agent 是 Android、iPhone、iPad；
- iPad（iPadOS 的 Safari 會偽裝成 Mac，用觸控點數分辨）；
- Android Chrome 開了「電腦版網站」（會偽裝成 Linux 電腦，用觸控點數分辨；觸控 Chromebook 不算）；
- 瀏覽器回報的記憶體在 4 GB 以下（`navigator.deviceMemory`：只有 Chrome / Edge 提供、只在 `https://` 或 `localhost` 提供，
  而且會四捨五入、最多回報 8 GB。用區域網路的 `http://` 網址開啟時，只能靠前面幾項判斷）。

判斷邏輯在 `js/core/catalog.js` 的 `isConstrainedDevice`，有單元測試。版面在小手機（320 px）、手機（375 px）、平板（768 px）、桌機寬度都不會出現橫向捲動。

這類裝置另外還會：

- **一次只留一個模型**：切換模式時先釋放上一個模型，再載入新的（電腦上最多留兩個）。
- **物件偵測改用手機版，在專用的背景執行緒裡執行**：iOS 上的瀏覽器（Safari、Chrome 都一樣是 WebKit）
  給每個分頁的記憶體比電腦少很多，超過時系統會直接把分頁關掉重新載入，網頁收不到任何錯誤。
  實體 iPhone（Chrome）的經過：用顯示卡載入 D-FINE-M（fp32，79 MB）後，按按鈕或開攝影機頁面就會自己重新整理；
  改用 CPU 後不再跳掉，但每張約 5 秒，而且攝影機畫面本身也會卡。所以現在手機上的物件偵測：
  - **在專用的背景執行緒裡執行**（`js/app/detect-worker.js`）：主執行緒只負責畫攝影機畫面。
    ONNX Runtime 自己的背景執行只支援 CPU，所以另外開這個執行緒，在裡面可以用顯示卡；
    函式庫沿用主執行緒依 SRI 驗證過的 blob 網址，不會另外下載未驗證的程式。
  - 能用顯示卡時用 **D-FINE-S · 365 類**（fp32 42 MB，計算量約 D-FINE-M 的一半，Objects365 AP 31.0）；
    只能用 CPU、或在顯示卡上被系統關掉過時用 **D-FINE-N · 80 類**（8-bit 5 MB，計算量約 D-FINE-M 的八分之一，COCO AP 42.8；
    官方沒有 Objects365 版，所以只認得 80 類）。D-FINE-N 給的分數普遍偏低（同一張街景照片上，清楚的行人只有 55～59%，
    D-FINE-S 是 90% 以上），所以它的信心門檻預設是 35%，其他模型是 50%。
  - 載入時先暖機（用空白影像跑一次），顯示卡第一次執行要編譯好幾秒的時間在「載入中」就先花掉，打開攝影機第一張就出結果。
  - 手機上的畫布最長邊 960。

  準確率的代價照實標在分數上；需要更準時可以在「模型」選單改用輕量版。兩個手機版的分數取自官方 GitHub，
  8-bit 版沒有在本系統的 COCO 照片上實測（80 類的 D-FINE-X 與 D-FINE-M 的 8-bit 實測與 fp32 相同；
  365 類版的 8-bit 只用一張街景照片確認過能正常偵測）。
  其他模式在 iPhone／iPad 一律用 CPU 背景執行，CPU 版 400 MB 以上的最強版不能選。
  判斷在 `catalog.isAppleMobile`、`catalog.deviceFor`、`catalog.defaultModel`。
- **開攝影機就是全螢幕掃描畫面**（`js/app/live-view.js`）：畫面鋪滿螢幕，上方是即時讀數，下方列出辨識到的東西與數量，
  中間的大圓鈕是「定格」。預設用**後鏡頭**（辨識的是眼前的東西，而且不鏡像），右上角可以切換前後鏡頭；
  開頭的大按鈕在手機上直接開攝影機。電腦上按工具列的「全螢幕」進入、Esc 離開。
- **「上次跳掉」保護**（`js/core/crashguard.js`）：載入模型或辨識之前先在 localStorage 記一筆「正在做什麼」，做完就清掉。
  如果分頁在這期間被系統關掉，下次開頁會讀到這筆紀錄：在顯示卡上當掉的話之後改用 CPU，在 CPU 上也當掉的話
  之後每次下載模型前都先問，並在畫面上說明上次是在哪個模型、哪一步被關掉的。使用者自己關掉分頁時會清掉紀錄，不會誤判。
- 拿掉毛玻璃、大光暈與大陰影這些吃繪圖記憶體的效果（`.is-lite`）。

已驗證：在 Chromium 的手機模擬（Android、375×812）與平板模擬（768×1024）裡，版面正常，物件偵測輕量版可以正確辨識。
實體 iPhone（Chrome）：原本會自己重新整理；改用 CPU 後不再跳掉，但攝影機的框框更新太慢、認得的東西太少。
v2.1 的做法（365 類、依速度調整輸入大小、框的追蹤、全螢幕掃描畫面）在電腦上用 Chrome 模擬 iPhone 確認過，
**實體 iPhone 上的速度與穩定度還要再確認**——畫面上方的讀數會顯示每秒辨識幾次、每次幾毫秒、輸入多大，回報問題時請一併附上。
另外，相機與顯示卡加速只能在 `https://` 或 `localhost` 的網址使用，
用區域網路的 `http://192.168.x.x` 從手機開啟時，只能上傳照片、只能用 CPU。

### 攝影機為什麼看起來是即時的

模型每秒只能辨識幾次，攝影機每秒有 30 格。v2.1 用三件事把落差補起來（都只在攝影機播放中啟用，圖片與暫停的畫面不受影響）：

1. **依速度調整輸入大小**（`js/core/pacing.js`）：D-FINE 訓練時吃 640×640，但模型本身接受其他邊長。
   系統量每次辨識花的時間，太慢就把輸入縮小一級（640 → 576 → 512 → 448 → 384），夠快再放大回來。
   寬高照畫面本身的比例：直拿的手機是 9:16，等級 384 時實際是 288×512（像素數和 384×384 一樣）。
   硬壓成正方形的話每個物體都會被拉寬成 1.8 倍——實測同一張直的街景，D-FINE-N 用 384×384 找到 6 個物件、
   用 288×512 找到 18 個，花的時間差不多（323 對 351 毫秒）。
   輸入小，速度快，但小的物體比較容易漏掉，所以只有攝影機連續辨識時才縮；**按暫停（定格）會用完整的 640 再辨識一次**。
   最小只到 384：實測 320 時每個物體的分數掉很多，偵測到的東西明顯變少（同一段會左右平移的街景，384 時找到 12～13 個、320 時只有 3 個），
   速度卻只快兩成左右（單獨量模型時 D-FINE-S 在 320 是 200 毫秒、416 是 268 毫秒）。
2. **框跟著物體移動**（`js/core/motion.js`、`js/core/tracks.js`、`js/app/box-tracker.js`）：每一格把畫面縮成 160 點寬的灰階圖，
   量每個框裡的東西移動了多少，讓框黏在物體上；辨識結果回來時，再補上「辨識期間物體移動的量」，框不會被拉回舊位置。
   實測鏡頭平移 100 點的過程中，框與物體的誤差約 3 點。
3. **變化都用滑的**：位置的修正在 0.14 秒內滑完、新的框淡入、消失的框淡出；模型偶爾漏掉一次時框先留 0.3 秒，不會一閃一閃。
   同一個物體被兩個相近的類別各框一次時（汽車／跑車），只留分數高的。

另外，攝影機有新的一格才重畫（每秒 30 次而不是 60 次），省下來的顯示卡時間留給辨識。

實測（2026-11-28，開發用電腦：8 個邏輯核心、Intel 第 9 代內建顯示卡，比近幾年的 iPhone 弱；每個數字是 5 次的中位數）：

| 模型與裝置 | 640 | 480 | 416 | 320 |
|------------|-----|-----|-----|-----|
| D-FINE-N，CPU 1 個執行緒（GitHub Pages 上就是這樣） | 1055 毫秒 | 658 | 533 | 385 |
| D-FINE-N，CPU 4 個執行緒（`start.bat`） | 517 | 342 | — | 216 |
| D-FINE-N，顯示卡 | 296 | 155 | 128 | 104 |
| D-FINE-S，顯示卡 | 449 | 322 | 268 | 200 |

在同一台電腦上模擬 iPhone（D-FINE-S · 365 類，背景執行緒用顯示卡，輸入自動降到 384）：每次辨識約 0.36～0.45 秒，
畫面維持每秒 57～60 格，打開攝影機後 1.1 秒出第一個結果。

## 第一次使用：模型下載量

| 模型 | 有 WebGPU | 只有 CPU |
|------|-----------|----------|
| D-FINE-X / D-FINE-M（365 類版與 80 類版一樣大） | 252 MB / 79 MB（fp32） | 65 MB / 21 MB（8-bit） |
| D-FINE-S · 365 類 / D-FINE-N · 80 類（手機版） | 42 MB / 15 MB（fp32） | 11 MB / 5 MB（8-bit） |
| OWLv2 L/14 / B/16 | 870 MB / 307 MB（fp16） | 453 MB / 163 MB（8-bit） |
| EVA-02-L/14 / ConvNeXt V2-L | 1.2 GB（fp32）/ 156 MB（4-bit） | 同左 |
| SigLIP 2 g/16 / B/16 | 2.2 GB / 628 MB（影像 4-bit、文字 fp16） | 2.2 GB / 906 MB（影像、文字都是 4-bit） |
| DINOv3 ViT-B / ViT-B 4-bit | 343 MB（fp32）/ 56 MB（4-bit） | 同左 |

超過 100 MB 的模型，系統會先顯示確認框，你按「下載並使用」才開始下載，也可以一鍵改用輕量版。
下載後存在瀏覽器快取，下次開啟不必重新下載。

### 為什麼用這些精度（精度實測）

論文分數是原始精度（fp32）的成績；瀏覽器實際執行的檔案如果經過量化，準確率可能掉很多，所以每一種都實測過。
量測資料：本機的 238 張 COCO val2017 照片與官方標註（2026-11-27，Node.js 26 + Transformers.js 4.3.2；
DINOv3 用瀏覽器 CPU 模式同一套 ONNX Runtime Web（WASM）執行，其餘用 ONNX Runtime 的 CPU 版）。

| 能力 | 測什麼 | 結果 | 決定 |
|------|--------|------|------|
| 04 自訂文字分類 | 100 個物件裁切（10 類 × 10 個），候選是 COCO 全部 80 類英文名稱，看第 1 名對不對 | SigLIP 2 B/16：fp32 **61/100**、4-bit **61/100**、8-bit **36/100**（文字 8-bit＋影像 4-bit 58/100）；g/16 4-bit：Top-1 **73/100**（Top-5 94/100），明顯高於 B/16 | 影像一律 4-bit（只量化權重、運算仍是 fp32）；文字在 CPU 用 4-bit、在顯示卡用 fp16（4-bit 文字模型在 WebGPU 上建立失敗）。不再用 8-bit 與 q4f16 |
| 05 自訂辨識 | 同樣 100 個裁切，用本系統的 KNN（K=5）逐一留一個當測試 | ViT-B fp32 **75/100**、ViT-B 4-bit 77/100、ViT-L fp32 65/100；ViT-H+ 4-bit 沒有量完（WASM 上每個裁切超過 1 分鐘） | 預設改為 ViT-B 原始精度（論文檢索分數較高的 L、H+ 在這個用法上反而較差；ViT-B 與 ViT-L 的差距配對檢定 p = 0.03，ViT-B fp32 與 4-bit 的差距 p = 0.75，視為相同） |
| 01 物件偵測 | 前 40 張照片，信心 ≥ 0.5，同類別且 IoU ≥ 0.5 算找到 | D-FINE-X fp32 找到 200/227 個標註物件；8-bit 也是 200/227 | CPU 繼續用 8-bit（65 MB） |

在顯示卡上出過錯的格式不用：D-FINE 的 fp16 / q4f16 在 WebGPU 上一個物件都偵測不到、ConvNeXt V2 的 fp16 輸出 NaN（headless Edge、Intel 內建顯示卡實測）。
也有 SigLIP 2 g/16 的 q4f16 把兩隻貓的照片排成「汽車」第一的報告（我沒有重現），所以它的影像模型用 q4。
另外兩個瀏覽器限制也是實測出來的：單一個超過 2 GB 的檔案無法載入（SigLIP 2 g/16 合併版 2.19 GB），
SigLIP 2 的 4-bit 文字模型在 WebGPU 上建立失敗（operation does not support unaligned accesses），所以影像、文字兩個模型分開載入，文字模型在顯示卡上用 fp16。

### 沒有顯示卡加速（WebGPU）時

系統會改用 CPU（WebAssembly）。實測數字（同一張 640×480 照片，Edge 158，8 個邏輯核心的電腦，直接開 `index.html`，1 個執行緒）：

| 模型 | 每張影像 |
|------|----------|
| D-FINE-X（物件偵測，預設） | 約 15 秒 |
| D-FINE-M（物件偵測，輕量） | 約 5 秒 |
| EVA-02-L、SigLIP 2 g/16（大型模型） | 在 Node 用 4 個執行緒約 3 分鐘；1 個執行緒會更久 |

- **用 `start.bat` 開啟**：運算在背景執行，畫面、按鈕、分頁都能照常操作；執行緒最多 4 個。
- **直接開 `index.html`**：運算在前景執行，**計算時整個頁面會停住**（上表就是停住的時間），大型模型可能停住好幾分鐘，
  瀏覽器會跳出「網頁沒有回應」。大型模型的確認框會先講清楚，並提供「改用輕量版」。
- **記憶體**：所有模型共用最多 4 GB 的 WebAssembly 記憶體。系統一次只留一個大型模型；
  但實測發現，用過 EVA-02-L 之後再開 1.9 GB 以上的模型，即使已釋放前者，仍可能因記憶體太零碎而載入失敗。
  這時畫面會提示兩個做法：改用輕量版；或先匯出自訂模型與辨識紀錄，再按 F5 重新整理並直接切到要用的分頁。

### 資料不會自動保存

自訂辨識的類別與樣本、辨識紀錄都只存在這個分頁的記憶體裡，**重新整理或關閉頁面就會清空**。
需要保留時，請先按「匯出模型」與「匯出 CSV」。還有資料時，重新整理或關閉前瀏覽器會先問「確定要離開嗎？」。

## 使用方式

### 01 物件偵測
開啟攝影機或上傳圖片。可調整信心門檻與最多偵測數量。預設的模型認得 365 類（Objects365），名稱是中文；
「模型」選單裡另有只認 COCO 80 類、但在那 80 類上分數較高的版本。
攝影機播放中，框會跟著物體移動，右上角顯示每秒辨識幾次、每次花多久、這次的輸入多大（例如 288×512）；
按「暫停」會把這一格用完整大小再辨識一次。手機上開攝影機會直接進入全螢幕掃描畫面，電腦上按「全螢幕」。

### 02 用文字找物件
在文字框每行寫一個「中文=english」，例如 `杯子=cup`，按「套用」。這個模型只懂英文，
沒有附英文的行會被略過。運算量大，適合圖片；攝影機畫面會更新得比較慢。

### 03 影像分類
判斷整張畫面最像 ImageNet 1000 類中的哪一類，列出前 5 名。

### 04 自訂文字分類
每行一個候選類別，英文可省略（例：`珍珠奶茶=bubble tea` 或 `珍珠奶茶`）。
模型對每個類別各自打分，所以分數加起來不一定是 100%；畫面裡東西很多時數值常常都很小，請看排名。附上英文通常更準：
論文的分數是用英文類別量的，中文沒有官方分數。

### 05 自訂辨識
1. 輸入類別名稱後按「新增」，至少建立兩個類別。
2. 開啟攝影機並**按住**「按住收集」，或用「加入圖片」選取多張照片。每類建議 20 張以上。
3. 收集完成後，畫面會即時顯示辨識結果。
4. 「匯出模型」會記錄使用的特徵模型；匯入時系統會自動切換到同一個特徵模型。

v1.0（MobileNet）匯出的模型檔無法沿用，因為特徵向量完全不同，需要重新收集樣本。

## 為什麼選這些模型

選型規則（每一項能力都一樣）：

1. 只考慮能在 Chrome / Edge 內執行、權重公開、有 ONNX 版本的模型。
2. 在其中選該能力最常用公開評測上分數最高的，作為預設。
3. 論文分數只代表原始精度。瀏覽器實際執行的檔案如果經過量化，要實測沒有明顯變差；變差的話，改用實測較好的那一個。
4. 另外提供較小的版本，給沒有獨立顯示卡的電腦。

分數更高、但沒有採用的模型（查詢日期 2026-11-27。這是我查到的、包含各能力目前公開權重最高分的模型，不是全世界所有模型的清單）：

| 能力 | 沒有採用 | 公開分數 | 原因 |
|------|----------|----------|------|
| 物件偵測 | Co-DINO ViT-L（Objects365 預訓練） | COCO val AP 65.9／test-dev 66.0 | 目前公開權重中最高（MIT），但只有 PyTorch／MMDetection 版，需要 mmcv 的 CUDA 自訂運算子；Hugging Face 上沒有 ONNX 版，瀏覽器無法執行。見下方「想要更強的物件偵測」 |
| 物件偵測 | Co-DINO Swin-L（多種設定） | COCO val AP 60.0–64.1 | 同上 |
| 物件偵測 | RF-DETR-2XL | COCO AP 60.1 | 要先註冊 Roboflow 並接受 PML 1.0；瀏覽器能用的只有授權標示錯誤的第三方轉檔 |
| 物件偵測 | RF-DETR-L / M | 56.5 / 54.7 | 低於 D-FINE-X / D-FINE-M |
| 物件偵測 | COCO-SSD（v1.0） | mAP 22 | 2018 年的模型 |
| 找物件 | OWLv2 L/14 ensemble | LVIS APr 42.6 | 官方 checkpoint 表中低於 ST+FT 的 44.0 |
| 找物件 | Grounding DINO-T | LVIS minival AP rare 18.1 | 遠低於 OWLv2 的 44.0（評測切分不同，只看量級）；更新的 Grounding DINO 1.5／DINO-X 只有雲端 API |
| 影像分類 | CoCa（微調） | ImageNet 91.0% | Google 沒有釋出權重 |
| 影像分類 | ViT-G/14 model soups | ImageNet 90.94% | 以 Google 內部 JFT 資料預訓練，權重沒有公開 |
| 影像分類 | CoAtNet-7 | ImageNet 90.88% | 以 JFT-3B 預訓練，權重沒有公開 |
| 影像分類 | InternImage-G | ImageNet 90.1% | 權重公開；但 30 億參數（fp32 約 12 GB，超過瀏覽器 4 GB 記憶體），核心運算 DCNv3 是自訂 CUDA 運算子，ONNX Runtime Web 沒有實作 |
| 影像分類 | BEiT-L/16 512、ConvNeXt V2-H | 88.6% / 88.9% | 低於 EVA-02-L |
| 影像分類 | MobileNet v2（v1.0） | 約 72% | 手機用的小模型 |
| 文字分類 | PE-Core G/14-448（Meta） | 零樣本 85.4% | 比 SigLIP 2 g/16 高 0.4；但沒有 ONNX 版，約 23.5 億參數，Transformers.js 4.3.2 也不支援 |
| 文字分類 | PE-Core L/14-336、CLIP L/14 | 83.5% / 75.5% | 低於 SigLIP 2 g/16 |
| 自訂辨識 | DINOv3 ViT-7B/16 | Oxford-Hard 72.8 | 同一張表中最高；但 67 億參數，唯一的 ONNX 檔是第三方的 13.4 GB，瀏覽器載入不了 |
| 自訂辨識 | DINOv3 ViT-H+/16 | Oxford-Hard 64.5 | fp32 檔 3.4 GB，瀏覽器跑不動；4-bit 版的實測沒有跑完。比它小、沒有量化的 ViT-L 已經輸給 ViT-B（65 對 75），H+ 每張影像的運算量又約是 ViT-B 的 10 倍 |
| 自訂辨識 | DINOv3 ViT-L/16 | Oxford-Hard 63.1 | 原始精度檔（1.2 GB）瀏覽器跑得動，但實測 65/100，低於 ViT-B 的 75/100（配對檢定 p = 0.03），下載量又是 3.5 倍 |
| 自訂辨識 | DINOv2 ViT-L、SigLIP 2 L | Oxford-Hard 55.7 / 21.4 | 低於 DINOv3 ViT-B（58.5） |
| 全部 | Google Cloud Vision / Gemini API | 未公布標準評測 | 影像須上傳雲端、需金鑰與帳單，無法用同一把尺證明比較強 |

「最強」的意思是：**在能在瀏覽器裡執行、權重公開的模型中**，該能力最常用的公開評測分數最高，而且實際執行的檔案實測沒有明顯變差。

### 想要更強的物件偵測（不在瀏覽器裡）

如果你有 NVIDIA 顯示卡、願意自己架 Python 環境，目前公開權重中 COCO 分數最高的是
**Co-DINO ViT-L**（val AP 65.9、test-dev 66.0，比本系統的 D-FINE-X 高 6.6），MIT 授權，權重放在 Hugging Face，不必註冊：

- 原始碼與分數表：<https://github.com/Sense-X/Co-DETR>（依 README 安裝 MMDetection 環境）
- 權重：<https://huggingface.co/zongzhuofan>

我沒有實際安裝或執行它。RF-DETR-2XL（AP 60.1）比 Co-DINO 低，而且要先註冊 Roboflow、接受 PML 1.0 條款
（<https://github.com/roboflow/rf-detr_plus/blob/main/LICENSE>，第 1、2、4 條；商用自架需要 Enterprise 方案），所以不建議優先考慮。

## 安全性

- **從 CDN 執行的程式檔都有 SRI 檢查**：函式庫本體（Transformers.js 4.3.2）與 ONNX Runtime Web 的 `.mjs`、`.wasm` 三個檔案，
  固定版本並記錄 SHA-384（`js/core/catalog.js` 的 `RUNTIME`）。系統用 `fetch(網址, { integrity })` 下載，
  雜湊不符時瀏覽器直接拒絕；通過後才轉成 blob 網址執行。背景 Worker 與多執行緒 Worker 也都從這些 blob 網址建立，
  不會再向 CDN 抓一份沒驗證過的。
- **模型檔固定在 commit**：每個模型（含 processor、tokenizer、EVA-02 用的類別名稱設定檔）都從 `catalog.js` 記錄的
  Hugging Face commit 下載，對方之後在 main 重新匯出也不會在背後換成沒驗證過的檔案。
- 頁面裡的文字一律用 `textContent` 產生，沒有 `innerHTML`。

## 主要來源

- D-FINE：論文 <https://arxiv.org/abs/2410.13842>，分數表 <https://github.com/Peterande/D-FINE>
- Co-DETR／Co-DINO：論文 <https://arxiv.org/abs/2211.12860>，分數表與授權 <https://github.com/Sense-X/Co-DETR>
- RF-DETR：論文 <https://arxiv.org/abs/2511.09554>，分數表 <https://github.com/roboflow/rf-detr>
- OWLv2：論文 <https://arxiv.org/abs/2306.09683>，官方 checkpoint 分數表 <https://github.com/google-research/scenic/tree/main/scenic/projects/owl_vit>；Grounding DINO：<https://arxiv.org/abs/2303.05499>
- EVA-02：論文 <https://arxiv.org/abs/2303.11331>，timm 分數總表 <https://github.com/huggingface/pytorch-image-models/blob/main/results/results-imagenet.csv>，ONNX 檔（第三方匯出、固定 commit）<https://huggingface.co/dnth/eva02_large_patch14_448>
- CoCa <https://arxiv.org/abs/2205.01917>；model soups <https://arxiv.org/abs/2203.05482>；CoAtNet <https://arxiv.org/abs/2106.04803>；InternImage <https://github.com/OpenGVLab/InternImage>
- BEiT：<https://github.com/microsoft/unilm/tree/master/beit>；ConvNeXt V2：<https://github.com/facebookresearch/ConvNeXt-V2>
- SigLIP 2：<https://arxiv.org/abs/2502.14786>；PE-Core：<https://arxiv.org/abs/2504.13181>
- DINOv3：論文 <https://arxiv.org/abs/2508.10104>，各尺寸 Ox.-H 分數表（模型卡）<https://huggingface.co/facebook/dinov3-vith16plus-pretrain-lvd1689m>，授權 <https://ai.meta.com/resources/models-and-libraries/dinov3-license>
- Transformers.js：<https://huggingface.co/docs/transformers.js>；ONNX 權重皆來自 <https://huggingface.co/onnx-community>、<https://huggingface.co/Xenova> 與上面列出的第三方匯出
- Subresource Integrity：<https://developer.mozilla.org/en-US/docs/Web/Security/Subresource_Integrity>
- 資料集：COCO <https://cocodataset.org/>、Objects365 <https://www.objects365.org/>、ImageNet <https://www.image-net.org/>、LVIS <https://www.lvisdataset.org/>

完整清單（含每個模型的授權與發表時間）在頁面最下方「模型與資料來源」，資料定義在 `js/core/catalog.js`。

## 專案結構

```
index.html              首頁：五種在裝置上運算的辨識模式
scan.html               雲端辨識頁：按快門把畫面交給 Claude 模型（需要自己的 API 金鑰）
css/                    樣式（黑色儀器面板風格，只用系統內建字型）
  style.css               設計變數、按鈕與表單、提示訊息
  hero.css                導覽列、開頭與辨識掃描場、模式捷徑、頁尾
  workbench.css           工作台：分頁、影像畫面、下載確認、設定面板、信心度量表
  live.css                全螢幕掃描畫面：上方讀數、下方結果卡與定格鈕
  scan.css                雲端辨識頁
  sheets.css              辨識紀錄、模型與資料來源、表格
js/core/                純邏輯，不碰 DOM，可在 Node 測試
  catalog.js              模型目錄：repo、commit、精度、下載量、評測分數、來源、未採用的模型；CDN 程式檔的 SRI 雜湊
  detr.js                 D-FINE 輸出解碼（sigmoid + top-k）、座標轉換
  prompts.js              「中文=english」候選類別解析
  pixels.js               直接執行 ONNX 時的像素轉換、softmax、記憶體不足判斷
  scanfield.js            開頭動畫的計算：可重現的亂數、點陣與網格、掃描光帶、鎖定框
  crashguard.js           「上次跳掉」保護：記錄載入／辨識中的步驟，分頁被系統關掉後改用更省記憶體的做法
  cloud.js                雲端辨識：組出 Claude API 的請求、讀取串流、錯誤說明、費用估算
  pacing.js               攝影機辨識的輸入大小：依每次花的時間縮小或放大
  motion.js               量畫面上的一塊東西在兩格之間移動了多少（區塊比對）
  tracks.js               攝影機畫面上的框：跟著移動、補上辨識花掉的時間、淡入淡出
  labels.js               類別的中文名稱（COCO 80 類、Objects365 365 類）
  detection.js  geometry.js  knn.js  history.js  metrics.js  media.js
js/app/                 DOM 與模型整合
  models.js               以 SRI 驗證載入 Transformers.js 與 ONNX Runtime、各模型的 WebGPU/CPU 選擇、CPU 背景執行、下載確認、記憶體管理
  model-picker.js         各分頁的模型選單與規格列
  mode-detect.js  mode-find.js  mode-classify.js  mode-describe.js  mode-custom.js
  sources-panel.js        「模型與資料來源」表格
  hero.js                 開頭的辨識掃描場動畫（畫面捲走或要求減少動態時停止）與模式捷徑
  detect-worker.js        手機、平板的物件偵測專用背景執行緒（可用顯示卡）
  detect-client.js        主執行緒這一側：建立背景執行緒、把縮小的影像交給它
  box-tracker.js          擷取小張灰階畫面，讓框跟著物體移動
  live-view.js            全螢幕掃描畫面
  ui.js  source.js  stage.js  history-panel.js  main.js
js/scan/app.js          雲端辨識頁的畫面與網路（鏡頭、快門、串流顯示、追問、金鑰設定）
tests/                  js/core 的單元測試（npm test）
serve.py                start.bat 用的本機伺服器（多送 COOP / COEP 標頭）
start.bat               Windows 啟動腳本
LICENSE                 程式碼授權（MIT）
CONTRIBUTING.md         參與貢獻的方式
```

### 為什麼影像分類的 EVA-02-L 不走 Transformers.js 的 pipeline

EVA-02-L 是能在瀏覽器執行的公開權重中 ImageNet 分數最高的（timm 收錄的模型中第 1 名，90.054%），但沒有 Transformers.js 的設定檔。
這裡直接載入一個第三方用 timm 官方權重匯出的 ONNX 檔（固定在某個 commit），影像先拉伸成 448×448、
轉成 0–255 的 RGB 平面再送進去，輸出自己做 softmax；類別名稱取自 ConvNeXt V2 的 config.json（同為 ImageNet-1k 標準順序）。

### 為什麼自訂文字分類不用 Transformers.js 內建的 pipeline

內建的 zero-shot pipeline 會把 SigLIP 的文字補到 tokenizer 設定的最大長度，而 SigLIP 2 的設定檔寫的是 1e30，
結果直接當掉（Invalid array length）。這裡照 SigLIP 2 官方說明，固定補到 64 個 token，並把類別名稱轉成小寫。

### 為什麼物件偵測不用 Transformers.js 內建的 pipeline

內建的 `object-detection` pipeline 用原始 DETR 的後處理：softmax，並把最後一個類別當成背景丟掉。
D-FINE 是用 sigmoid 訓練、沒有背景類別，套用那套邏輯會永遠偵測不到「牙刷」（COCO 第 80 類），
而且信心度會失真。`js/core/detr.js` 改用 D-FINE 官方的 sigmoid + top-k 解碼。

前處理也不用函式庫的：它固定把影像縮成 640×640，而攝影機連續辨識時要能用比較小的輸入。
D-FINE 的前處理只有「縮放、乘 1/255」（不正規化、不補邊；六個模型的 `preprocessor_config.json` 在固定的 commit 上都一樣），
所以由 `js/core/pixels.js` 的 `rgbaToPlanar` 自己轉。

## 開發

```bash
npm test              # js/core 的單元測試（Node.js 內建的 node:test）
npm run test:server   # serve.py 的測試（Python 內建的 unittest）
npm run coverage      # 覆蓋率
```

不需要安裝任何套件，頁面本身也沒有建置步驟。需要 Node.js 22 以上（`package.json` 的 `engines`）與 Python 3.9 以上。

`serve.py` 只綁 127.0.0.1，不提供資料夾列表，「.」開頭的路徑（`.git`、`.env` 等）一律回 404。

ONNX Runtime Web 固定在一個開發版（`js/core/catalog.js` 的 `RUNTIME.ortVersion`），版本必須等於 Transformers.js 內建的版本，
並以 SHA-384 驗證；要升級時，三個 CDN 檔案的版本與雜湊要一起更新，並在瀏覽器實測。

## 參與貢獻

歡迎回報問題或送出修改，做法見 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 授權

**本專案的程式碼**（HTML、CSS、JavaScript、Python、批次檔與測試）採用 [MIT 授權](LICENSE)。

**AI 模型不包含在這個專案裡**：頁面執行時才從 Hugging Face 下載，各模型有自己的授權，使用前請自行確認，特別是商業用途：

| 模型 | 授權 | 注意 |
|------|------|------|
| D-FINE-X、D-FINE-M、D-FINE-S（365 類版與 80 類版） | Apache-2.0 | 以 Objects365 訓練或預訓練，另受該資料集條款約束；商用前請確認 |
| D-FINE-N | Apache-2.0 | 只用 COCO 訓練 |
| OWLv2 L/14、B/16 | Apache-2.0 | |
| EVA-02-L/14 | MIT（timm 權重） | ONNX 檔由第三方匯出 |
| ConvNeXt V2-L（03 的輕量版） | CC-BY-NC 4.0 | **僅限非商業用途** |
| SigLIP 2 g/16、B/16 | Apache-2.0 | |
| DINOv3 ViT-B/16 | DINOv3 License（Meta 自訂授權） | 不是 Apache／MIT，使用前請閱讀 <https://ai.meta.com/resources/models-and-libraries/dinov3-license> |

執行時從 CDN 載入的函式庫：Transformers.js（Apache-2.0）、ONNX Runtime Web（MIT）。
評測與實測用到的資料集（COCO、Objects365、ImageNet、LVIS）只用來比較分數，沒有包含在專案裡。
