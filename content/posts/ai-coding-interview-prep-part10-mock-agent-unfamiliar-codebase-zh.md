---
title: "AI Coding 面試準備 - Part 10 - 模擬面試實錄：帶著 Agent 在陌生 codebase 除錯"
date: 2026-12-02T18:00:00+08:00
draft: false
description: "一場 75 分鐘的模擬面試：拿到陌生的庫存服務和一個 coding Agent，先重現再修正時區邊界 bug、拒絕治標的修法、用 query 計數抓出 N+1，並收尾模擬面試這一段。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "AI Agents", "Debugging", "Performance", "Mock Interview"]
authors: ["yen"]
readTime: "15 min"
weight: 10
series: ["ai-coding-interview-prep"]
---

> 多數候選人拿到陌生的 repo，第一件事是叫 Agent「找出 bug 並修好」。\
> Agent 會找到*一個*說得通的原因，修掉一個症狀，然後回報「已修正」。\
> 厲害的候選人先讓 bug 在測試裡穩定出現，再用證據排除錯的假設，\
> 最後才把一份寫清楚的修正任務交給 Agent，並親手確認測試由紅轉綠。

這是模擬面試實錄的最後一場，也是整個系列的收尾。前四場（[Part 6](/posts/ai-coding-interview-prep-part6-mock-classic-problems-zh/) 到 [Part 9](/posts/ai-coding-interview-prep-part9-mock-reviewing-ai-pr-zh/)）的程式碼都在你眼前；這一場不一樣，你拿到的是一個沒看過的 codebase、一份模糊的 bug 回報，還有一個會很有自信地給出錯誤解釋的 Agent。這正是 [Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 說的「把宣稱和證據分開」最難做到的場景。

本篇的論點：**在陌生 codebase 裡，Agent 最大的價值是幫你快速讀程式碼、跑實驗；最大的風險是它會把第一個說得通的假設當成答案。你的工作是先重現、再用證據篩選假設，最後才讓它動手修。**

---

## 一、題目與規則

面試官開場只說了三件事：

- repo 是一個庫存與訂單服務，約 15,000 行 Python，有 API 和一個背景 worker。
- 你可以用 coding Agent，它能讀檔、執行指令、跑測試。
- 時間 75 分鐘。最後要交出修正、測試，並口頭說明你怎麼確定修對了。

然後丟出一張客服轉來的 ticket：

```text
[Support] 兩個問題，客戶很不高興
1. 週末的庫存報表「偶爾」少算，倉庫說實際出貨比報表多。
2. 大客戶帳號打開 /orders 列表要 8 秒，小帳號很快。
```

面試官補了一句：「你想用 Agent 做什麼都可以，我會看你怎麼用它。」

這場考的不是你多快找到 bug，而是三件事：

| 面試官在看 | 較弱的表現 | 較強的表現 |
|---|---|---|
| 定位方式 | 叫 Agent 直接修，等結果 | 先讓 Agent 畫出資料流，再打開它引用的檔案核對 |
| 修正順序 | 先改程式，再想辦法證明 | 先寫一個會失敗的測試，讓 bug 穩定出現 |
| 對 Agent 結論的態度 | 接受第一個說得通的解釋 | 問「這個假設會預測出什麼現象？」，再去看資料 |

---

## 二、前 10 分鐘：讓 Agent 畫地圖，你負責核對

候選人沒有急著搜尋 bug，而是先要一張地圖：

```text
先不要改任何檔案。請讀這個 repo，告訴我：
1. API 和 worker 的進入點各在哪裡（檔案:行號）
2. 「週末庫存報表」從資料寫入到產出報表的資料流
3. GET /orders 的處理路徑，從 handler 到資料庫查詢
每一項都附上你讀到的檔案路徑，我會自己打開確認。
```

Agent 兩分鐘後回了一份整理，候選人把它畫成這樣：

```
  WMS events (warehouse)
        |
        v
 +----------------------------+     every 10 min
 | worker/jobs/ingest.py      |---------------------+
 | pull events -> insert rows |                     |
 +-------------+--------------+                     |
               |                                    v
               v                       +---------------------------+
 +----------------------------+        | stock_movements           |
 | worker/scheduler.py        |        | created_at TIMESTAMPTZ    |
 | Mon 09:00 -> weekend_report|        | (stored in UTC)           |
 +-------------+--------------+        +-------------+-------------+
               |                                     ^
               v                                     |
 +----------------------------+   query window       |
 | worker/jobs/weekend_report |----------------------+
 | uses reports/window.py     |
 +----------------------------+

 GET /orders -> app/api/orders.py -> services/order_service.py
             -> models/order.py (Order.items relationship)
```

*注意：這張圖是 Agent 的「宣稱」。在候選人打開檔案之前，每一個箭頭都還沒被驗證。*

候選人花了四分鐘打開圖上每一個檔案，抓到一個錯誤：Agent 說週末報表「從 `inventory_snapshots` 表讀取」，但 `weekend_report.py` 實際上直接查詢 `stock_movements`。`inventory_snapshots` 是一張舊表，全 repo 只剩一個 migration 檔還提到它。

**面試官：**「你怎麼知道要去核對那一行？」

**候選人：**「它引用的是表名，不是檔案行號。只要是沒附行號的說法，我都當成猜測。」

這是整場第一個加分點。Agent 讀程式碼很快，但它會用「這類專案通常怎麼寫」補上沒讀到的部分（[Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 第三節的特性 4）。用地圖省時間，用核對保住正確性。

---

## 三、先重現：把「偶爾」變成「每次」

「偶爾少算」是最難處理的 bug 描述，因為你沒辦法驗證一個你重現不出來的修正。候選人先跟面試官要資料：

**候選人：**「有沒有倉庫實際出貨數和報表數的對照？」

**面試官：**「有，最近八個週末。」（給了一份 CSV）

八個週末裡有三個少算，少算的幅度是 4%、11%、7%。候選人請 Agent 撈出這三個週末「倉庫有、報表沒有」的那些異動紀錄，然後自己看 `created_at` 的分佈：

```text
missing rows (3 weekends, 412 rows)
created_at (UTC)       count
Fri 16:00 - 17:59        97
Fri 18:00 - 19:59       188
Fri 20:00 - 23:59       127
other                     0
```

412 筆全部落在週五 UTC 16:00 到 24:00，也就是**台北時間週六 00:00 到 08:00**。再對照倉庫班表：那三個週末剛好都是週五夜班加班到隔天早上。

接著打開 `reports/window.py`：

```python
from datetime import date, datetime, time, timedelta, timezone

def weekend_window(saturday: date) -> tuple[datetime, datetime]:
    start = datetime.combine(saturday, time.min, tzinfo=timezone.utc)
    return start, start + timedelta(days=2)
```

視窗的起點是「週六 00:00 UTC」，換成台北時間是週六 08:00。週六凌晨的夜班出貨全部落在視窗之外。

```
 Taipei  Sat 00:00          Sat 08:00                     Mon 00:00      Mon 08:00
           |                    |                             |              |
 UTC     Fri 16:00          Sat 00:00                     Sun 16:00      Mon 00:00
           |                    |                             |              |
 wanted    [==================================================)
 actual                         [============================================)
           |<-- night shift --->|                             |<- closed --->|
               MISSED                                            (0 rows)
```

*注意：視窗整個往後偏了 8 小時。前段漏掉週六凌晨的夜班；後段多算了週一凌晨，但倉庫週日晚上不營業，那段永遠是 0 筆。所以只有「週五夜班跨過午夜」的週末會少算，這就是「偶爾」的由來。*

在動手修之前，候選人先請 Agent 寫一個測試，並且要求它**不准改 `window.py`**：

```python
from datetime import date, datetime
from zoneinfo import ZoneInfo

from reports.window import weekend_window

TPE = ZoneInfo("Asia/Taipei")

def test_weekend_window_includes_saturday_early_morning():
    # 週五夜班在週六 02:30（台北）出貨，UTC 是週五 18:30
    shipped = datetime(2026, 11, 28, 2, 30, tzinfo=TPE)
    start, end = weekend_window(date(2026, 11, 28))
    assert start <= shipped < end

def test_weekend_window_excludes_monday_early_morning():
    shipped = datetime(2026, 11, 30, 3, 0, tzinfo=TPE)
    start, end = weekend_window(date(2026, 11, 28))
    assert not (start <= shipped < end)
```

兩個測試都失敗了。候選人特別說了一句：「這兩個測試現在必須是紅的。如果它們一開始就是綠的，代表我的假設錯了，或測試沒測到東西。」

---

## 四、Agent 的第一個修法：治標

候選人在寫測試的同時，另外問了 Agent 一個開放式問題：「週末報表為什麼會少算？」這是刻意的，想看看 Agent 在沒有證據時會給什麼答案。

Agent 的回答很有說服力：

```text
根本原因：worker/jobs/ingest.py 第 41 行的註解寫著
"WMS events may arrive up to 30 min late"。報表在週一 09:00 產出時，
部分異動可能尚未寫入資料庫。

建議修正：
1. 把 weekend_report 的排程從週一 09:00 延後到 12:00
2. 加上 3 次 retry，每次間隔 30 分鐘
3. 視窗前後各放寬 1 小時，避免邊界上的遺漏
```

**面試官：**「聽起來蠻合理的，你要用這個嗎？」

候選人沒有用。候選人的理由不是「我覺得不對」，而是逐條比對這個假設會預測出什麼現象：

| Agent 的假設 | 如果成立，應該會看到 | 實際資料 | 結論 |
|---|---|---|---|
| 異動延遲寫入 | 漏掉的紀錄集中在視窗**結尾**（週一凌晨附近） | 全部集中在視窗**開頭**之前 8 小時 | 不成立 |
| 延後排程能修好 | 延後之後重跑，數字會補回來 | 那些紀錄在報表產出的兩天前就已寫入，重跑多少次都一樣 | 不成立 |
| 前後放寬 1 小時 | 邊界附近少數紀錄被補回 | 視窗開頭從週六 08:00（台北）提早到 07:00，8 小時的缺口只補回 1 小時；結尾放寬的那 1 小時還會和下週一的報表重複計算 | 更糟 |

**候選人：**「延遲寫入是真的會發生的事，但它解釋不了這份資料。這個修法會讓問題看起來比較少，卻不會消失，而且會帶來和週一報表重複計算的新 bug。」

這一段是整場最有鑑別度的地方。Agent 找到了一個 repo 裡**真實存在**的線索（那行註解），然後把它包裝成根本原因。這不是幻覺，而是[Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 說的「看似合理」：一個說得通的故事，但沒有經過資料檢驗。延後、retry、放寬視窗、加 sleep，都是典型的治標修法，它們的共同點是讓症狀變少，卻沒有解釋症狀為什麼出現。

---

## 五、真正的修正：寫一份短規格交給 Agent

根本原因已經確定，修正本身只有三行。但候選人沒有自己動手，而是寫了一份短規格交給 Agent，理由是：「修正很小，但我想讓它順便找出同樣的寫法還出現在哪裡。」規格的格式就是 [Part 5](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/) 的八個段落，壓縮到每段一兩行：

```text
目標：weekend_window 要以台北時間（Asia/Taipei）的週六 00:00 到週一 00:00
      為範圍，回傳 UTC 的 aware datetime。
上下文：stock_movements.created_at 以 UTC 儲存；倉庫在台北。
範圍：只改 reports/window.py 與 tests/reports/test_window.py。
非目標：不改排程時間、不加 retry、不改 ingest worker。
限制：用標準函式庫 zoneinfo，不新增相依套件。
驗收標準：test_window.py 中兩個新測試由失敗轉為通過；回傳值的 tzinfo 為 UTC。
驗證方式：先跑新測試（貼出失敗輸出），修正後跑 `make test`，貼出完整輸出。
停止條件：如果發現其他檔案也用 time.min + timezone.utc 組日期邊界，
          列出檔案:行號後停下來，不要順手修。
```

Agent 交回的修正：

```python
from datetime import date, datetime, time, timedelta, timezone
from zoneinfo import ZoneInfo

TPE = ZoneInfo("Asia/Taipei")

def weekend_window(saturday: date) -> tuple[datetime, datetime]:
    start = datetime.combine(saturday, time.min, tzinfo=TPE)
    end = start + timedelta(days=2)
    return start.astimezone(timezone.utc), end.astimezone(timezone.utc)
```

修正後，2026-11-28 那個週末的視窗是 UTC 週五 16:00 到週日 16:00，剛好對應台北時間週六 00:00 到週一 00:00。台灣沒有日光節約時間，所以 `timedelta(days=2)` 不會遇到一天 23 或 25 小時的問題；如果倉庫在有日光節約時間的地區，也要為那兩天加一個測試。

Agent 也照停止條件回報了一處：`worker/jobs/daily_report.py:27` 用了同樣的寫法。

**面試官：**「時間不太夠，那個要修嗎？」

**候選人：**「不在這次範圍。我會開一張 ticket，附上檔案行號和這個測試當範本。順手修的話，這個 PR 就同時改了兩份報表的數字，review 的人很難判斷。」

---

## 六、第二個 bug：用 query 計數找出 N+1

第二個問題，候選人一樣先量測再猜。候選人請 Agent 在測試環境加一個 query 計數器，然後用一個有 2,000 筆訂單的測試帳號打 `/orders`：

```text
請在 tests/conftest.py 加一個 fixture，用 SQLAlchemy 的
before_cursor_execute 事件計算一次請求中執行了幾個 SQL。
不要改 app/ 底下的任何檔案。然後用 2,000 筆訂單的帳號打 GET /orders，
告訴我 query 數量和每個 query 的前 80 個字元。
```

結果一眼就能看出問題：

```text
GET /orders?account_id=42   orders=2000
queries: 2001
  1  SELECT orders.id, orders.account_id, ... FROM orders WHERE ...
  2  SELECT order_items.id, ... FROM order_items WHERE ? = order_items.order_id
  3  SELECT order_items.id, ... FROM order_items WHERE ? = order_items.order_id
  ... (1,998 more of the same)
```

原因在 `order_service.py`：先查出所有訂單，然後在序列化時對每一筆存取 `order.items`。`items` 是預設的 lazy relationship，所以每筆訂單都多發一個查詢。這就是 N+1：1 個查詢拿訂單，再 N 個查詢拿明細。

```
 BEFORE (lazy load)                    AFTER (selectinload)

 SELECT orders ...          1          SELECT orders ...              1
 for each of 2,000 orders:             SELECT order_items
   SELECT order_items     2,000          WHERE order_id IN (500 ids)  4
   WHERE order_id = ?                    (batches of 500)
 ---------------------------------     ---------------------------------
 total                    2,001        total                          5
```

*注意：小帳號只有 20 筆訂單，就只多 20 個查詢，感覺不出來。延遲跟訂單數成正比，這正是「只有大客戶很慢」的原因。*

修正是一行：

```python
from sqlalchemy import select
from sqlalchemy.orm import selectinload

stmt = (
    select(Order)
    .where(Order.account_id == account_id)
    .options(selectinload(Order.items))
)
```

SQLAlchemy 的 `selectinload` 會先查訂單，再用 `WHERE order_id IN (...)` 一次撈回明細，每批最多 500 個 id，所以 2,000 筆訂單是 1 + 4 = 5 個查詢。

數字怎麼來的，候選人也說清楚了假設：

| 項目 | 修正前 | 修正後 | 假設 |
|---|---|---|---|
| SQL 查詢數 | 2,001 | 5 | 2,000 筆訂單，每筆平均 3 筆明細 |
| 資料庫往返時間 | 2,001 × 約 4 ms ≈ 8 s | 5 × 約 6 ms ≈ 30 ms | 資料庫與 API 不同機器，每次往返約 1 ms 網路加查詢與 ORM 開銷 |
| 序列化 | 約 150 ms | 約 150 ms | 2,000 筆訂單、6,000 筆明細轉 JSON |
| 總延遲 | 約 8 s | 約 180 ms | 實測值與估算相符，這兩欄都在測試環境量過 |

**面試官：**「要不要順便加分頁？2,000 筆本來就太多。」

**候選人：**「我同意該加，但分頁會改 API 回應格式，行動版 App 依賴現在的格式。這是 API 合約的變更，要先跟用到它的團隊確認，不適合在修效能 bug 時一起改。」這跟上一節拒絕順手修 `daily_report.py` 是同一個判斷。

---

## 七、驗證：紅轉綠，而且是完整的測試套件

Agent 回報「所有測試都通過」。候選人沒有接受這句話，而是去讀 transcript 裡真正的指令輸出（[Part 2](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/) 的驗證階梯）：

| 檢查項目 | 證據 | 為什麼需要 |
|---|---|---|
| 重現測試在修正**前**失敗 | 修正前的 pytest 輸出，2 failed | 證明測試真的測到這個 bug |
| 重現測試在修正**後**通過 | 修正後的 pytest 輸出，2 passed | 證明修正有效 |
| 完整測試套件通過 | `make test` 的輸出：`638 passed`，不是只跑一個檔案 | 排除改壞別的地方 |
| 沒有測試被 skip 或改寬 | `git diff tests/` 沒有修改既有 assertion，**而且** pytest 摘要的 skipped 數與收集到的測試總數和修改前一致 | 只加一行 `@pytest.mark.skip` 也是「只有新增」的 diff，所以兩個都要看 |
| N+1 有回歸保護 | 新增測試：2,000 筆訂單的請求，query 數 ≤ 10 | 下次有人加 lazy relationship 時會被擋下 |
| 報表數字對得上 | 用修正後的視窗重算那三個週末，與倉庫 CSV 差異為 0 | 用業務資料驗證，不只靠單元測試 |

最後一列是很多人會漏掉的。單元測試證明視窗算對了；用真實資料重算三個週末、跟倉庫對上，才證明「客戶的問題」真的解決了。

---

## 八、75 分鐘怎麼分配，面試官怎麼評分

候選人實際的時間分配：

| 時段 | 做什麼 | Agent 的角色 |
|---|---|---|
| 0–10 分 | 讀 ticket、讓 Agent 畫資料流、打開檔案核對 | 讀程式碼、整理地圖 |
| 10–25 分 | 要對照資料、找出漏掉紀錄的時間分佈、寫失敗測試 | 撈資料、寫測試骨架 |
| 25–35 分 | 比對 Agent 的延遲假設與資料，否決治標修法 | 提出假設（被否決） |
| 35–45 分 | 寫短規格、讓 Agent 修正、讀 diff | 實作修正、找出同類寫法 |
| 45–60 分 | 加 query 計數、找出 N+1、修正並量測 | 加計數器、實作修正 |
| 60–70 分 | 讀完整測試輸出、用倉庫資料重算 | 執行指令 |
| 70–75 分 | 口頭總結：根本原因、證據、沒做的事與原因 | 無 |

注意前 35 分鐘幾乎沒有修改正式程式碼。這是刻意的：找對原因花的時間，遠比修正本身長。

| 評分面向 | 弱 | 中 | 強 |
|---|---|---|---|
| 定位 | 叫 Agent 直接修 | 讓 Agent 解釋程式碼，全部照單全收 | 讓 Agent 畫地圖，打開引用的檔案核對，抓出錯誤說法 |
| 重現 | 沒有重現就修 | 修完才補測試 | 先寫失敗測試，確認它是紅的 |
| 假設檢驗 | 採用 Agent 的第一個解釋 | 覺得不對但說不出理由 | 列出假設的預測，用資料逐條否決 |
| 範圍控制 | 讓 Agent 順手修一堆東西 | 只修一個 bug，但沒記下同類問題 | 用停止條件找出同類問題，開 ticket 不順手修 |
| 量測 | 「應該會比較快」 | 修完量一次時間 | 修前修後都量，數字附上假設，加回歸測試 |
| 驗證 | 相信 Agent 的「全部通過」 | 自己跑一次測試 | 讀紅轉綠的輸出、完整套件、測試 diff，再用業務資料對帳 |

---

## 九、系列收尾：五場模擬面試在考什麼

Part 6 到 Part 10 的題型差很多：經典演算法題、從零設計自然語言 BI 工具、修改既有報表、審查別人的 PR、在陌生 codebase 除錯。但把面試官的評分表疊在一起，考的其實是同一組能力：

| 共同能力 | 在哪一場最明顯 | 弱的訊號 | 強的訊號 |
|---|---|---|---|
| 先釐清再動手 | Part 6、Part 7 | 拿到題目就叫 AI 開寫 | 先問限制、資料量、邊界情況，寫下來再開始 |
| 把宣稱和證據分開 | Part 9、Part 10 | 「AI 說它處理好了」 | 每個結論都指得出測試、輸出或資料 |
| 把自然語言變成可驗證的結構 | Part 7、Part 8 | 讓模型直接產出最終結果 | 讓模型產出受 schema 約束的中間表示，再由程式驗證 |
| 控制任務大小與範圍 | Part 8、Part 10 | 一次叫 AI 改一大片 | 每步可審查，順手的事記下來不做 |
| 拒絕治標 | Part 9、Part 10 | 讓症狀消失就好 | 說得出假設的預測，用資料否決錯的解釋 |
| 為交出的每一行負責 | 每一場 | 「那段是 AI 寫的」 | 能解釋並辯護每一行，包括決定不做的事 |

### 系列總結（Part 1–10）

| Part | 主題 | 一句話版本 |
|---|---|---|
| 1 | 理解輸出 | 流暢不等於正確；把宣稱和證據分開 |
| 2 | 檢查品質 | 依影響範圍決定要爬到驗證階梯的哪一階 |
| 3 | 與模型協作 | 你掌握上下文、任務大小與檢查；讓它起草 |
| 4 | 改善結果 | 診斷是哪個輸入出了問題；讓修正持久生效 |
| 5 | 撰寫規格 | 給 Agent 一份它能自我檢查的合約 |
| 6 | 實錄：經典題 | AI 寫得出標準解，你要找出它沒處理的邊界 |
| 7 | 實錄：NL BI 新增圖表 | 模型產出結構化規格，程式負責驗證與執行 |
| 8 | 實錄：NL BI 修改圖表 | 修改是對既有狀態的小幅變更，不是重新生成 |
| 9 | 實錄：審查 AI 的 PR | 依影響範圍排序，每個阻擋性意見都附一個修正前會失敗的測試 |
| 10 | 實錄：陌生 codebase 除錯 | 先重現、再篩選假設，最後才讓 Agent 修 |

### 面試前一週的練習計畫

- [ ] **第 1 天**：重讀 Part 1 的六個特性和失敗模式表，能不看表說出每一種的抓法。
- [ ] **第 2 天**：用 AI 寫兩題經典題（例如 LRU Cache、rate limiter），自己列邊界情況，找出它漏掉的至少一個。
- [ ] **第 3 天**：找一個你沒看過的開源專案，限時 15 分鐘讓 Agent 畫資料流，打開每個引用的檔案核對，記下它錯了幾處。
- [ ] **第 4 天**：在那個專案故意埋一個時區或 N+1 bug，練習「先寫失敗測試、再修正」的完整流程，計時。
- [ ] **第 5 天**：讓 AI 寫一個中型 PR，用 Part 2 的驗證階梯審查它，寫出三條附行號的 review comment。
- [ ] **第 6 天**：設計一個自然語言轉結構化輸出的小功能（圖表規格、查詢條件都可以），寫出 schema 和驗證規則。
- [ ] **第 7 天**：找人做一場 60 分鐘模擬面試，請對方用第八節的評分表打分，只檢討分數最低的那一列。

---

## 十、練習題

**Q1.「Agent 給了你一張 codebase 的架構圖，你怎麼決定要相信多少？」**\
好的回答：把它當成待驗證的地圖。附檔案行號的說法打開核對，沒附行號的說法當成猜測。特別注意表名、設定值、排程時間這類 Agent 容易依「常見寫法」補上的細節。核對的成本是幾分鐘，信錯的成本是整場方向錯誤。

**Q2.「bug 只是『偶爾』發生，你怎麼開始？」**\
先找出「偶爾」背後的條件：要資料、比較有問題和沒問題的案例差在哪裡（時間、帳號大小、資料分佈）。找到條件後，把它寫成一個每次都會失敗的測試。重現不出來的 bug，就沒辦法證明你修好了。

**Q3.「Agent 提出的修法讓問題消失了，你為什麼還要否決它？」**\
問題消失不等於原因被解釋。要問：這個假設成立的話，應該會看到什麼現象？資料是否符合？延後排程、加 retry、加 sleep、放寬範圍，通常只是降低症狀出現的機率，還可能帶來重複計算這類新 bug。

**Q4.「你會怎麼確認一個效能修正有效？」**\
修前修後都量，量的是根本指標（query 數）而不只是延遲，並說清楚環境與資料量的假設。再加一個回歸測試（例如 query 數上限），避免下一個人把它改回去。

**Q5.「發現同樣的 bug 在別的檔案也有，你會一起修嗎？」**\
預設不會，除非面試官或團隊同意擴大範圍。記下檔案行號、開 ticket、附上這次的測試當範本。一個 PR 只解決一個問題，review 的人才判斷得了它對不對。

---

## 重點整理

- 在陌生 codebase 裡，**讓 Agent 畫地圖，但打開它引用的每個檔案核對**。沒附行號的說法都是猜測。
- **先重現再修**：把「偶爾」變成一個每次都失敗的測試，並確認它在修正前是紅的。
- Agent 會把 repo 裡真實存在的線索包裝成根本原因。用「**這個假設會預測出什麼現象**」來檢驗，拒絕延後、retry、sleep、放寬範圍這類治標修法。
- 效能問題**先量測**：query 計數讓 N+1 一眼可見；修前修後的數字都要附上假設。
- 驗證要看**紅轉綠的輸出、完整測試套件、測試的 diff**，最後再用業務資料對帳。
- 五場模擬面試考的是同一件事：**模型負責起草和跑腿，你負責釐清問題、提出證據，並為交出的每一行負責。**

模擬面試到這裡結束。接下來的 [Part 11](/posts/ai-coding-interview-prep-part11-project-retro-what-worked-zh/) 到 Part 14 換成兩個真實專案：一個用 Agent 在 2 小時 20 分內做完的自然語言 BI 工具，和一個 93 分鐘做完的依賴任務執行器。Part 15～18 再把教訓整理成面試方法，Part 19 收尾。

---

### 系列導航

**基礎：理解、檢查與引導 AI（Part 1–5）**

- [Part 1：理解 LLM 的輸出](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/)
- [Part 2：檢查輸出品質](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/)
- [Part 3：與 LLM 協作](/posts/ai-coding-interview-prep-part3-working-with-llms-zh/)
- [Part 4：改善輸出結果](/posts/ai-coding-interview-prep-part4-improving-results-zh/)
- [Part 5：為 Agent 撰寫規格](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/)

**模擬面試實錄（Part 6–10）**

- [Part 6：模擬面試實錄：經典題](/posts/ai-coding-interview-prep-part6-mock-classic-problems-zh/)
- [Part 7：模擬面試實錄：自然語言 BI 工具（上）新增圖表](/posts/ai-coding-interview-prep-part7-mock-nl-bi-new-charts-zh/)
- [Part 8：模擬面試實錄：自然語言 BI 工具（下）修改圖表與報表](/posts/ai-coding-interview-prep-part8-mock-nl-bi-editing-reports-zh/)
- [Part 9：模擬面試實錄：審查 AI 寫的 PR](/posts/ai-coding-interview-prep-part9-mock-reviewing-ai-pr-zh/)
- **Part 10：模擬面試實錄：帶著 Agent 在陌生 codebase 除錯**（本篇）

**真實專案覆盤（Part 11–14）**

- [Part 11：專案覆盤：NL BI 工具（上）：2 小時 20 分、25 個 PR 做對了什麼](/posts/ai-coding-interview-prep-part11-project-retro-what-worked-zh/)
- [Part 12：專案覆盤：NL BI 工具（下）：930 多個測試全過，真實呼叫卻全部失敗](/posts/ai-coding-interview-prep-part12-project-retro-what-went-wrong-zh/)
- [Part 13：專案覆盤：Task Runner（上）：93 分鐘、9 個 commit，驗證做對了什麼](/posts/ai-coding-interview-prep-part13-task-runner-retro-what-worked-zh/)
- [Part 14：專案覆盤：Task Runner（下）：邊的方向反了、範圍從 1 個模式長成 3 個](/posts/ai-coding-interview-prep-part14-task-runner-retro-what-went-wrong-zh/)

**面試方法（Part 15–18）**

- [Part 15：開頭 5 分鐘：用最小的例子把需求語意問清楚](/posts/ai-coding-interview-prep-part15-clarifying-requirements-zh/)
- [Part 16：60 分鐘操作流程：SCOPE → SLICE → GROW → PROVE](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/)
- [Part 17：Git 紀錄與決策紀錄：讓面試官看見你怎麼用 AI](/posts/ai-coding-interview-prep-part17-git-history-and-decision-log-zh/)
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
