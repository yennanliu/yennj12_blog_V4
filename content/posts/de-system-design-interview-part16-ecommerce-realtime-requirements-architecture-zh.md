---
title: "DE 系統設計面試指南 Part 16：電商即時分析追問演練（一）——需求、估算與架構選型"
date: 2026-12-01T09:00:00+08:00
draft: false
weight: 16
description: "一場 Senior DE 面試的逐題追問：每天 10 億筆電商事件、尖峰每秒 5 萬筆、95% 一分鐘內可查。從需求釐清、容量估算、Parquet 與分區，到 Kafka、Spark、ClickHouse 的選型，逐題對照「第一反應」與「更好的回答」差在哪裡。"
categories: ["all", "engineering", "architecture"]
tags: ["RKK", "Interview", "Data Engineering", "System Design", "Mock Interview", "E-commerce", "Kafka", "Spark Structured Streaming", "ClickHouse", "Parquet", "AWS"]
authors: ["yen"]
readTime: "16 min"
series: ["de-system-design-interview"]
---

> 多數人被問「Kafka 還是 Kinesis」時，會回答兩者的功能差異。  
> 面試官要聽的其實是：**哪一個需求、哪一個數字，讓你選了它**——以及什麼條件下你會改選另一個。  
> 第一反應通常不是錯的，只是停在「工具會做什麼」，沒有走到「這個系統需要什麼」。  
> 這三篇把一場真實的追問逐題拆開，對照第一反應與更好的回答，差距就是 Senior 的分數。

[Part 10](/posts/de-system-design-interview-part10-mock-interview-scenarios-zh/) 示範了一場由候選人主導節奏的 45 分鐘模擬面試。Part 16 到 Part 18 換一種形式：同一類電商即時分析平台，但由**面試官逐題追問**，每一題都先列出候選人的第一反應，再說明哪裡不夠、更好的回答長什麼樣子。三篇分工如下：

| 篇 | 主題 | 對應的面試回合 |
|---|---|---|
| **Part 16（本篇）** | 需求釐清、容量估算、儲存格式與分區、架構選型 | 第 1–3 回合 |
| [Part 17](/posts/de-system-design-interview-part17-ecommerce-checkpoint-dual-write-correctness-zh/) | Checkpoint、雙寫失敗、交付語意、去重、晚到與退款 | 第 4–6 回合 |
| [Part 18](/posts/de-system-design-interview-part18-ecommerce-serving-consistency-backfill-schema-zh/) | 資料模型、歷史回補、S3 Gold 與 ClickHouse 一致性、Schema 演進 | 第 7–9 回合 |

基本概念請回到 [Part 3（串流）](/posts/de-system-design-interview-part3-streaming-realtime-zh/)、[Part 4（儲存與 Lakehouse）](/posts/de-system-design-interview-part4-storage-warehouse-lakehouse-zh/) 與 [Part 9（儲存與查詢效率）](/posts/de-system-design-interview-part9-storage-query-efficiency-zh/)，本篇只談它們在這一題裡怎麼被追問。

---

## 面試情境

> **面試官**：「我們是一家電商，想建一個即時事件分析平台：瀏覽、加入購物車、下單、退款等事件都要收進來，支援即時營收看板、轉換漏斗分析和分析師的 ad-hoc 查詢。請你設計。」

和 Part 10 一樣，題目只有一句話。不同的是，這位面試官會在你每一個回答之後追問「為什麼」與「如果失敗了呢」。

---

## 一、這一題在考什麼：追問式面試的評分方式

追問式面試不看你畫出多完整的架構圖，而看你**每一個決定能被追問幾層**。同一個回答，在不同深度停下來，分數差很多：

```
 depth   what the candidate says                      signal
 ─────   ──────────────────────────────────────────   ───────────────
   1     "I'd use Kafka."                              knows tools
   2     "...because we need replay and consumer       knows features
          groups."
   3     "...because the freshness SLA is 1 min and    ties to a
          two sinks must recover independently."       requirement
   4     "...and I'd switch to Kinesis if the team     knows the
          has no Kafka ops and only AWS consumers."    flip condition
```

這張表的重點是第 3、4 層：**把工具連回需求**，以及**說出翻轉條件**。本篇每一題的「更好的回答」都是把第一反應從第 1–2 層推到第 3–4 層。

這一題的三個主軸：

1. **正確性分級**：瀏覽事件可以暫時不準，營收不行。同一條管線要服務兩種準確度。
2. **新鮮度預算**：95% 事件一分鐘內可查。這個數字會直接否決某些「層數很漂亮」的架構。
3. **失敗後的一致性**：多個系統之間沒有共同的交易邊界，怎麼保證「不靜默遺失」。這是 Part 17、18 的重點。

---

## 二、第 1 回合：需求釐清

> **面試官**：「開始設計之前，你想問我什麼？」

### 2.1 第一反應

> **候選人**：「我想問：資料需要多新鮮？誰會用這些資料？資料怎麼被使用，是看趨勢還是要非常準確？功能和非功能需求是什麼？還有其他限制嗎？」

**哪裡不夠**：五個問題方向都對，但太籠統。「功能和非功能需求是什麼」等於把設計丟回給面試官；而且漏了**量級**（每天多少筆、尖峰多少）、**保留期**、**能否遺失資料**這三個會直接改變架構的數字。

### 2.2 更好的問法：每個問題都對應一個設計決定

| 面向 | 具體問題 | 它會決定什麼 |
|---|---|---|
| 量級 | 每天多少事件？尖峰是平均的幾倍？平均大小？ | 分區數、shard 數、叢集大小 |
| 新鮮度 | 多久內要能查到？看板多久刷新？ | 串流還是微批次、管線層數 |
| 消費者 | 誰在用？用 SQL、看板，還是 API？ | 服務層引擎、並發量 |
| 正確性 | 哪些指標必須精確？可以事後修正嗎？ | 去重層級、preview 與 finalized 分離 |
| 保留 | 原始資料留多久？聚合資料呢？ | 儲存格式、生命週期、成本 |
| 可靠性 | 能接受遺失嗎？能接受重複嗎？ | 交付語意、對帳機制 |
| 演進 | 事件格式多久改一次？誰改？ | Schema registry、相容規則 |
| 限制 | 偏好受管服務嗎？預算？團隊熟悉什麼？ | Kafka vs Kinesis、Spark vs Flink |

面試官的回答整理如下：

| 需求 | 目標 |
|---|---|
| 每日事件 | 10 億筆 |
| 尖峰 | 每秒 50,000 筆 |
| 平均事件大小 | 約 1 KB |
| 新鮮度 | 95% 事件一分鐘內可查；部分看板每 30–60 秒刷新 |
| 消費者 | 分析師（ad-hoc SQL）、主管（即時看板）、資料工程師（管線監控與資料品質） |
| 用途 | 轉換漏斗、即時營收看板、商品熱門度與使用者行為 |
| 正確性 | 營收必須準確；瀏覽數可接受短暫誤差 |
| 保留 | 2 年 |
| 可靠性 | 不可**靜默**遺失 |
| 限制 | 偏好受管雲端服務、維運負擔低、成本合理、需支援未來的 schema 變更 |

### 2.3 從回答裡讀出「正確性分級」

> **候選人**：「我注意到營收和瀏覽數的準確度要求不同。我會把它當成兩個 SLA：瀏覽與點擊走低延遲、允許暫時誤差的路徑；下單與退款除了即時顯示之外，還要有一份通過完整性檢查、可追溯的 finalized 版本供財務報表使用。」

**評註**：這句話是第 1 回合最有價值的一句。它預告了後面三個設計決定——兩條路徑、preview 與 finalized 分離、只對營收做嚴格的去重與對帳——而且全部是從面試官的回答推出來的，不是背出來的。「不可靜默遺失」也要特別注意：它不是「零遺失」，而是「遺失了一定要被發現」，這把對帳機制變成正式需求。

---

## 三、第 2 回合：容量估算

> **面試官**：「平均每秒多少事件？每天多少原始資料？兩年要多少儲存？」

### 3.1 第一反應與常見算錯

> **候選人**：「10 億除以 86,400，約 10⁹ / 10⁵ = 10⁴，所以約每秒一萬筆。每天 10 億 × 1 KB = 10⁹ KB，約 1,000 GB。一年就是 1,000 GB × 24 × 365……」

這裡有兩個問題：

1. **把每日量再乘 24**：1 TB 已經是「每天」的量，再乘 24 小時會高估 24 倍。估算時把單位寫出來（`TB/day × day/year`），這種錯誤會自己現形。
2. **10⁹ / 10⁵ 的近似**：86,400 比 10⁵ 小 14%，所以真實值是 11,574/s 而不是 10,000/s。估算可以用近似，但要知道偏差方向，並在說出結論時修正回來。

### 3.2 更好的回答

```
events/day             = 1,000,000,000
avg events/s           = 1e9 / 86,400              ≈ 11,600 /s
peak events/s          = 50,000 /s                 (peak/avg ≈ 4.3x)
avg bytes/s            = 11,600 × 1 KB             ≈ 11.6 MB/s
peak bytes/s           = 50,000 × 1 KB             ≈ 50 MB/s

raw/day                = 1e9 × 1 KB                = 1 TB/day
raw/2 years            = 1 TB × 365 × 2            = 730 TB

Parquet + ZSTD (assume 8x vs raw JSON)
  per layer/day        = 1 TB / 8                  ≈ 125 GB/day
  per layer/2 years    = 730 TB / 8                ≈ 91 TB
  Bronze + Silver      = 2 × 91 TB                 ≈ 182 TB
  Gold (aggregates)    = < 1 GB/day                → negligible
```

> **候選人**：「三個結論。第一，尖峰 50 MB/s 不是吞吐量難題，一個中型的 Kafka 叢集和 Spark 叢集就處理得了；設計要以尖峰而不是平均來配置，差了 4.3 倍。第二，原始 JSON 兩年 730 TB，換成 Parquet 加 ZSTD 以 8 倍壓縮估計約 91 TB 一層；保留 Bronze 和 Silver 兩層約 182 TB。第三，Gold 聚合資料小到可以忽略，所以儲存成本幾乎全在前兩層，生命週期策略要針對它們。」

8 倍是假設值：結構化的 JSON 事件轉成 Parquet，欄位名稱不再逐筆重複、低基數欄位會被字典編碼，壓縮比 5–10 倍很常見，但要以真實資料抽樣驗證。

### 3.3 成本數量級

以 S3 Standard 約 $0.023/GB-月、S3 Glacier Instant Retrieval 約 $0.004/GB-月的牌價估算（us-east-1，未計請求費與分級折扣，以官方定價頁為準），兩年累積滿之後的每月儲存成本：

```
raw JSON, all Standard     730,000 GB × 0.023   ≈ $16,800 /month
Parquet B+S, all Standard  182,000 GB × 0.023   ≈  $4,200 /month
Parquet B+S, tiered        hot 90 d:  22,500 GB × 0.023 ≈ $520
                           cold:     159,500 GB × 0.004 ≈ $640
                                                 total  ≈  $1,160 /month

 raw JSON   ████████████████████████████████████ $16,800
 Parquet    █████████                             $4,200
 tiered     ██▌                                   $1,160
```

**評註**：數字本身不必精確，重要的是**數量級的差距**：格式選擇帶來 4 倍，生命週期再帶來近 4 倍。分級的代價是讀取冷資料要付取回費（Glacier IR 約 $0.03/GB），這在 [Part 18](/posts/de-system-design-interview-part18-ecommerce-serving-consistency-backfill-schema-zh/) 談歷史回補時會再出現。

---

## 四、第 2 回合續：格式、壓縮與分區

> **面試官**：「你會壓縮嗎？用什麼格式？S3 要不要分區、怎麼分？」

### 4.1 第一反應：把格式和壓縮混在一起

> **候選人**：「要壓縮，我會用 gzip，壓縮率好、速度快、生態系支援廣。」

**哪裡不夠**：gzip 是**壓縮編碼**（codec），不是**檔案格式**。這一題真正的選擇有兩層：

| 層次 | 選項 | 決定的事 |
|---|---|---|
| 檔案格式 | CSV、JSON、Avro、Parquet、ORC | 資料怎麼排列：逐列還是逐欄 |
| 壓縮編碼 | gzip、Snappy、ZSTD、LZ4 | 位元組怎麼壓 |

而且 gzip 壓縮整個 JSON 檔案有一個分析場景的硬傷：**gzip 串流不能從中間切開**，一個 1 GB 的 `.json.gz` 只能由一個 task 從頭讀到尾，平行度被檔案數量鎖死。Parquet 則是在檔案內部以 row group 與 page 為單位壓縮，檔案可以依 row group 切分給多個 task。

### 4.2 更好的回答

> **候選人**：「分析負載我會用 Parquet 加 ZSTD（或 Snappy）。四個理由：欄式儲存讓查詢只讀需要的欄位；每個 row group 存了 min/max 統計，篩選條件可以下推、跳過不相關的 row group；欄內資料型別一致，壓縮比高；可以依 row group 平行讀取。ZSTD 比 Snappy 壓得更小、解壓稍慢，對讀多寫少的分析資料通常划算；寫入延遲敏感的熱路徑可以用 Snappy。」

一個典型的分析查詢只讀 30 個欄位中的 3 個，又只命中一天的分區：

```
 query: SUM(amount) WHERE event_date = '2026-12-01' AND event_type = 'purchase'

 JSON.gz, no partitions   read 730 TB × all columns          (full scan)
 Parquet, no partitions   read  91 TB × 3/30 columns ≈ 9.1 TB
 Parquet + date partition read 125 GB × 3/30         ≈ 12.5 GB
 + event_type partition   read 1.25 GB × 3/30        ≈ 125 MB  (purchase ≈ 1%)
```

這張表就是「為什麼要分區」最直接的答案，也引出第二個常見誤解。

### 4.3 分區的目的是讓查詢跳過資料，不是平均分布

> **第一反應**：「我會用 `/yyyy/mm/dd/hash(user_id)` 這類 key，讓資料平均分布、避免熱點。」

**哪裡不夠**：分區的主要目的是**讓查詢可以略過不需要的檔案**（partition pruning）。用 `hash(user_id)` 分區，幾乎沒有查詢會以 hash 值當篩選條件，所以它無法減少讀取量；同時它讓每天的分區數乘上 bucket 數，加劇小檔問題。資料平均分布是**寫入時**的問題，要用 repartition、bucketing 或 clustering 處理，和目錄結構是兩件事。

**更好的回答**：分區 key 從**最常見的查詢條件**推出來，並避開高基數欄位：

```
s3://lake/silver/events/
    event_date=2026-12-01/
        event_type=page_view/       ~70% of rows
        event_type=add_to_cart/
        event_type=purchase/        ~1%  of rows
        event_type=refund/
```

- **為什麼是 `event_date`**：營收、漏斗、熱門度幾乎都以日期區間查詢。
- **為什麼加 `event_type`**：營收查詢只碰 purchase 與 refund，佔不到 2% 的資料。若事件類型有上百種且多數很小，就不要放進目錄，改成檔案內排序（讓 min/max 統計生效）。
- **為什麼不用 `user_id`**：千萬級的使用者會產生千萬個目錄；查單一使用者的需求交給服務層或檔案內排序。
- **Bronze 用到達日期，Silver 用事件日期**：Bronze 只追加，依 `ingest_date` 分區讓晚到事件永遠寫進「今天」，不必改寫舊分區；Silver 依 `event_date` 分區，讓查詢語意正確。晚到事件從 Bronze 移到 Silver 的對應日期，是 [Part 17](/posts/de-system-design-interview-part17-ecommerce-checkpoint-dual-write-correctness-zh/) 的主題。

若用 Iceberg，可以宣告 `days(event_time)` 的 hidden partitioning，查詢者直接篩選 `event_time` 就能被剪枝，不必知道分區欄位叫什麼。

### 4.4 小檔問題的數量級

> **面試官**：「Spark 每分鐘寫一次 S3，會有什麼問題？」

```
trigger                     = every 60 s       → 1,440 micro-batches/day
files per batch             = 20 event_types × 10 tasks = 200 files
files/day                   = 1,440 × 200      = 288,000 files
avg file size               = 125 GB / 288,000 ≈ 430 KB
after compaction (256 MB)   = 125 GB / 256 MB  ≈ 490 files/day
```

> **候選人**：「每天 28 萬個 430 KB 的檔案，查詢規劃要列出與開啟的檔案數多了近 600 倍。我會做三件事：寫入前依分區欄位 repartition，讓每個 task 只寫少數分區；熱路徑接受小檔，但每小時對前一小時的分區做 compaction，目標 256–512 MB；用 Iceberg 或 Delta 的話，compaction 是一次原子提交，進行中的查詢不受影響。」

---

## 五、第 3 回合：高階架構與新鮮度預算

> **面試官**：「請畫出整體架構。」

### 5.1 第一反應：層數漂亮，但趕不上一分鐘

> **候選人**：

```
Producers → Kafka → Spark Streaming → S3 raw
                  → Spark Streaming → S3 intermediate
                  → Spark Streaming → S3 curated
                  → ClickHouse → Dashboard
(plus a periodic Spark batch: S3 raw → intermediate → curated)
```

分層的想法是對的（第 6 節會談 Bronze / Silver / Gold），問題在**新鮮度預算**。每一跳串流都要等一次 trigger、處理一個微批次、提交到 S3，再被下一跳讀到：

```
 hop                              p95 latency (assumed)
 ───────────────────────────────  ─────────────────────
 producer buffer + Kafka           ~5 s
 Spark: Kafka → raw (trigger 30s)  ~45 s   ████████▌
 Spark: raw → intermediate         ~45 s   ████████▌
 Spark: intermediate → curated     ~45 s   ████████▌
 load curated → ClickHouse         ~30 s   ██████
 ───────────────────────────────  ─────────────────────
 total                            ~170 s   > 60 s SLA ✗
```

> **面試官**：「95% 一分鐘內可查，這個架構做得到嗎？」

這是第一反應最容易被問倒的地方。**層數是正確性與可重放性的工具，不是新鮮度的工具**；每多一層串流就多一次 trigger 與提交延遲。

### 5.2 更好的回答：兩條路徑，各自只有一個 sink

> **候選人**：「我會把一分鐘的 SLA 和完整的分層拆開。即時路徑只有一跳：從 Kafka 讀、解析、驗證、在一個有界的時間範圍內去重，直接寫進 ClickHouse 的事件表，看板查它。湖倉路徑由另一個獨立的 Spark query（各自的 checkpoint 記錄 offset）把原始事件追加進 Bronze，Silver 與 Gold 用每小時或每天的批次產生，因為它們的消費者是分析師與財務報表，要的是完整與正確，而不是秒級。」

```
                    ┌─────────────────────────────┐
                    │ Producers (web, app, order  │
                    │ service, payment service)   │
                    └──────────────┬──────────────┘
                                   │ ~50 MB/s peak
                                   ▼
                    ┌─────────────────────────────┐
                    │ Kafka (MSK), RF=3, 7 days   │
                    │ key = user_id / session_id  │
                    └──────┬───────────────┬──────┘
           query: realtime │               │ query: lake
                           ▼               ▼
            ┌───────────────────┐  ┌───────────────────┐
            │ Spark job A       │  │ Spark job B       │
            │ parse, validate,  │  │ append raw +      │
            │ dedup (1 h wm)    │  │ envelope, by      │
            │ trigger 15 s      │  │ ingest_date       │
            └─────────┬─────────┘  └─────────┬─────────┘
                      │ p95 ~30 s            ▼
                      │            ┌───────────────────┐
                      │            │ S3 Bronze (Iceberg)│
                      │            └─────────┬─────────┘
                      │                      │ hourly Spark batch
                      │                      ▼
                      │            ┌───────────────────┐
                      │            │ S3 Silver: dedup, │
                      │            │ typed, event_date │
                      │            └─────────┬─────────┘
                      │                      │ daily + late replay
                      │                      ▼
                      │            ┌───────────────────┐
                      │            │ S3 Gold: GMV,     │
                      │            │ funnel, facts     │
                      │            └─────────┬─────────┘
                      ▼                      │ sync by committed batch
            ┌──────────────────────────────────────────┐
            │ ClickHouse: events_rt (preview)          │
            │             gold_* (finalized)           │
            └──────────────────────┬───────────────────┘
                                   ▼
                     Dashboards · ad-hoc SQL · DQ monitors
```

> **候選人**：「這張圖有三個刻意的選擇。一，兩個 Spark job 各自只寫一個 sink、各自有 checkpoint，任何一邊失敗都可以獨立從 Kafka 重放，不會產生雙寫不一致——這點面試官等一下應該會追問。二，即時路徑的結果是 preview：看板上的營收在幾分鐘內可能因晚到與重複而略有誤差；finalized 數字來自 Gold，經過完整去重與對帳。三，Gold 同步到 ClickHouse 是另一條以『已提交批次』為單位的管線，而不是 Spark 同時寫兩個地方。」

即時路徑的預算：生產端緩衝與 Kafka 約 5 秒，trigger 15 秒加處理約 10 秒，ClickHouse 每個微批次一次大批量寫入約 1–2 秒，p95 約 30 秒，留了一半的餘裕給尖峰與重啟。ClickHouse 偏好少量的大批次寫入，每 15 秒一批正好符合；每筆事件一次寫入會產生大量的小 part，背景合併跟不上。

### 5.3 三個演進階段

```
╔══════════════════════════════════════════════════════════════╗
║  Phase 1  POC: managed delivery, no streaming code           ║
╚══════════════════════════════════════════════════════════════╝
 Producers → Kinesis Firehose (buffer, → Parquet) → S3 → Athena
 freshness: minutes (buffer + query)   ops: ~0   dedup: none

╔══════════════════════════════════════════════════════════════╗
║  Phase 2  Target: two paths, single sink each (diagram 5.2)  ║
╚══════════════════════════════════════════════════════════════╝
 Kafka → Spark A → ClickHouse (preview, p95 ~30 s)
       → Spark B → Bronze → Silver → Gold → ClickHouse (final)

╔══════════════════════════════════════════════════════════════╗
║  Phase 3  Scale & governance                                 ║
╚══════════════════════════════════════════════════════════════╝
 + schema registry & contract tests   + late-event replay
 + batch ledger & reconciliation      + PII tokenization
 + Glacier IR tiering after 90 days   + cost per team/topic
```

| | Phase 1 | Phase 2 | Phase 3 |
|---|---|---|---|
| 滿足一分鐘 SLA | 否（緩衝加查詢延遲） | 是，p95 約 30 秒 | 是 |
| 營收正確性 | 無去重，靠事後 SQL | preview + finalized | 加上對帳與自動修補 |
| 新增元件 | Firehose、Athena | Kafka、2 個 Spark job、ClickHouse、Iceberg | Registry、ledger、replay、對帳 |
| 解決的問題 | 有資料可以查 | 新鮮度、可重放、獨立失敗 | 靜默遺失可被發現、schema 變更不弄壞管線 |
| 仍存在的問題 | 不即時、重複、晚到算錯日 | 晚到與退款修正、跨 sink 一致性 | 維運元件數約翻倍，需要平台團隊 |

**評註**：Phase 1 不是錯的答案，它是**正確的起點**——如果面試官說「先做給一個團隊看」，它一週就能上線。說出它在哪個需求上失敗（一分鐘 SLA、去重），比直接跳到 Phase 3 更有說服力。

---

## 六、第 3 回合續：四個選型追問

### 6.1 擷取：Kafka、Kinesis Data Streams 還是 Firehose

> **第一反應**：「用 Kafka，因為可以設定 consumer group、保留期、ack，還能重新消費；如果全部在 AWS 上，Kinesis 也可以。」

**哪裡不夠**：列出了功能，但沒有連回需求；而且沒有區分 Kinesis 的兩個服務，這是很常見的混淆：

| 服務 | 本質 | 能否多個下游各自重放 | 適合 |
|---|---|---|---|
| Kafka（MSK） | 分散式 log | 能，每個 consumer 記錄自己的 offset | 多個下游、需要重放、團隊熟 Kafka 生態 |
| Kinesis Data Streams | 受管的串流（shard） | 能，保留期內依序號重讀；enhanced fan-out 讓多個 consumer 各有獨立頻寬 | 全在 AWS、想把維運降到最低 |
| Kinesis Data Firehose（現名 Amazon Data Firehose） | 受管的**傳遞**服務 | 否，它把資料送到目的地就結束 | 只需要把事件落到 S3 / Redshift |

> **更好的回答**：「我選 Kafka，具體是 MSK。原因有三個，都來自需求：一，處理層用 Spark，Spark 官方維護 Kafka source（`spark-sql-kafka-0-10`），而 Kinesis 要靠 Databricks、EMR 或 AWS 開源的 connector；二，兩個 Spark query 各自以自己的速度消費、各自在 checkpoint 記錄 offset、各自重放，Kafka 的保留期與分區模型正好支援——這點 Kinesis 其實也做得到，所以真正的決勝點是第一點；三，『偏好受管服務』用 MSK 滿足。翻轉條件：如果團隊沒有人維運過 Kafka、處理層改用 Flink 或 Lambda，而且下游只有 AWS 服務，我會改選 Kinesis Data Streams；以尖峰 50 MB/s 估計約需 50 個 shard（每個 shard 寫入上限 1 MB/s 或 1,000 筆/s），或直接用 on-demand 模式。Firehose 我只會用在 Phase 1，它不是 Kafka 的替代品。」

Kafka 的大小：7 天保留，平均 11.6 MB/s × 86,400 × 7 ≈ 7 TB，三副本約 21 TB 原始磁碟需求；生產端開啟 ZSTD 壓縮後實際會小很多。分區數由消費端平行度決定：兩個 Spark job 各希望有 48–64 個 task，取 64 個分區，尖峰時每個分區不到 1 MB/s，遠低於單分區的上限。

### 6.2 處理：Spark Structured Streaming 還是 Flink

> **第一反應**：「先用 Spark，因為我們不用事件做即時決策，不需要 Flink，而且比較多工程師熟悉 Spark。」

**哪裡不夠**：方向對，但「不需要 Flink」需要一個量化的理由，也需要說出 Spark 的代價。

| 面向 | Spark Structured Streaming | Flink |
|---|---|---|
| 處理模型 | 以微批次為主 | 逐筆的原生串流 |
| 典型延遲 | 秒到分鐘 | 毫秒到秒 |
| 有狀態處理 | 支援（RocksDB state store） | 更強，timer、細緻的狀態 TTL |
| 事件時間 | watermark | watermark，晚到資料可導到 side output |
| 批次與串流共用 | 同一套 DataFrame API 與程式碼 | 也支援，但批次生態較小 |

> **更好的回答**：「新鮮度 SLA 是一分鐘，微批次 15 秒的 p95 約 30 秒，已經足夠，所以 Flink 的毫秒級延遲在這一題買不到東西。Spark 的好處是即時路徑與每小時、每天的批次用同一套 API 和同一份轉換程式碼，回補時不必維護兩份邏輯。代價是：Spark 的 watermark 不會把被丟掉的晚到事件交給你，晚到處理要自己做一條分支（Part 17 會談）。翻轉條件：若出現秒級以下的需求，例如即時詐欺攔截或依事件觸發推播，或需要大量依事件設定 timer 的複雜狀態，我會把那一段改用 Flink。」

### 6.3 分層：Raw / Intermediate / Curated 要放什麼

> **第一反應**：「Raw 是原始事件；Intermediate 是篩選與基本轉換後的資料；Curated 是進一步轉換、聚合、建模，給業務使用者用的資料。」

**哪裡不夠**：定義正確，但沒有說每一層**保證什麼、為誰存在**。用 Medallion（Bronze / Silver / Gold）的語言講，並說出每一層的契約：

| 層 | 內容 | 契約（下游可以假設什麼） | 為誰存在 |
|---|---|---|---|
| Bronze | 原始 payload + `event_id`、`event_time`、`ingest_time`、來源與 schema 版本 | 不改寫、只追加，可以從這裡重建一切 | 重放、稽核、除錯 |
| Silver | 驗證過的型別、以 `event_id` 去重、依事件日期分區 | 一個事件一列；壞資料已隔離到 DLQ | 分析師 ad-hoc、Gold 的輸入 |
| Gold | GMV、訂單數、漏斗、fact / dimension | 指標定義固定、有版本、已對帳 | 看板、財務報表 |

最重要的一句話是：**Bronze 是 source of truth，Gold 是查詢最佳化的結果**。只要 Bronze 在，Silver 和 Gold 的任何錯誤都可以重算修正；這是 [Part 18](/posts/de-system-design-interview-part18-ecommerce-serving-consistency-backfill-schema-zh/) 回補的前提。

### 6.4 服務層：ClickHouse、Redshift 還是 Athena

> **第一反應**：「ClickHouse，因為 IO 快、適合即時看板、時間範圍的剪枝與切片；複雜 JOIN 的話可以用 Redshift。」

**更好的回答**要從三種消費者的查詢型態出發：

| 消費者 | 查詢型態 | 並發 | 延遲期望 | 適合 |
|---|---|---|---|---|
| 主管看板 | 固定的時間序列聚合，每 30–60 秒刷新 | 高 | < 1 秒 | ClickHouse |
| 分析師 | ad-hoc、多表 JOIN、掃描範圍不定 | 低 | 數秒到數分鐘 | Athena / Redshift / ClickHouse |
| 資料工程師 | 管線延遲、計數、品質指標 | 低 | 秒級 | ClickHouse |

> **候選人**：「看板是主要負載。一個 10 個圖塊、每分鐘刷新的看板，每個圖塊掃描今天約 1 GB，一天 10 小時就是 10 × 60 × 10 × 1 GB = 6 TB 的掃描量；用 Athena 以每 TB 約 $5 計價約 $30 一天，而且這只是一個人看一個看板，延遲也難保證在一秒內。ClickHouse 的 MergeTree 依排序鍵存放、用稀疏索引跳過資料，這種固定的時間聚合通常在百毫秒級完成，成本是固定的叢集費用。分析師的 ad-hoc 查詢我會讓 Athena 直接查 Silver 與 Gold 的 Iceberg 表，不必把兩年的明細都搬進 ClickHouse。Redshift 的翻轉條件是：如果主要負載變成大量多表 JOIN 的 BI 報表、團隊已經在用 Redshift，它會比 ClickHouse 更省事。」

ClickHouse 的熱資料保留多久也要說：事件明細保留 30–90 天（TTL 自動刪除），Gold 聚合保留兩年，更久的明細回到 S3 查。

---

## 七、症狀 → 診斷：架構層的常見訊號

| 你看到的訊號 | 可能原因 | 去哪裡看 |
|---|---|---|
| 看板 p95 新鮮度從 30 秒升到 3 分鐘，只在尖峰 | Spark 微批次處理時間超過 trigger 間隔 | Streaming query progress 的 `batchDuration` 與 `inputRowsPerSecond` |
| Consumer lag 持續上升，但處理時間正常 | Kafka 分區數少於 Spark task 需求，或某個 key 傾斜 | 各分區 lag、各 task 輸入筆數 |
| Athena 查一天的資料要掃好幾 TB | 查詢沒帶分區欄位，或用了 Bronze 的 `ingest_date` 篩事件日期 | 查詢計畫的掃描量、分區欄位定義 |
| 查詢規劃很慢，掃描量卻不大 | 小檔：單一分區上萬個檔案 | 每個分區的檔案數與平均大小 |
| ClickHouse 出現 "Too many parts" | 寫入批次太小、太頻繁 | `system.parts` 的 active part 數、每次 insert 的列數 |
| S3 帳單逐月等比例成長 | 沒有生命週期規則，兩層都留在 Standard | S3 Storage Lens 依前綴與儲存類別 |

---

## 八、本篇各回合的分數差在哪

| 回合 | 第一反應 | 更好的回答 | 關鍵差異 |
|---|---|---|---|
| 需求 | 五個方向性問題 | 每個問題對應一個設計決定，並讀出正確性分級 | 問題要能改變設計 |
| 估算 | 近似後多乘 24 | 寫出單位、修正近似、算到成本 | 單位與數量級 |
| 格式 | gzip | Parquet + ZSTD，說明可切分與欄位裁剪 | 格式 ≠ 壓縮 |
| 分區 | hash(user_id) 讓資料平均 | 從查詢條件推分區，Bronze 與 Silver 分區欄位不同 | 分區是為了剪枝 |
| 架構 | 三跳串流 + ClickHouse | 即時一跳、湖倉批次，各自單一 sink | 新鮮度預算 |
| 選型 | 列出功能 | 連回需求並說出翻轉條件 | 第 3、4 層深度 |

---

## 九、為什麼選 X 不選 Y

| 決定 | 選 X 的理由 | 不選 Y 的理由 | 翻轉條件 |
|---|---|---|---|
| Parquet + ZSTD vs JSON.gz | 欄位裁剪、統計下推、可切分，約 8 倍壓縮 | gzip 串流不可切分、每次讀全部欄位 | Bronze 若必須保留原始位元組做稽核，可另存一份壓縮 JSON |
| `event_date` + `event_type` vs `hash(user_id)` | 符合 95% 查詢的篩選條件，可剪枝 | hash 無法剪枝，分區數乘上 bucket 數 | 若主要查詢是單一使用者的歷程，改用排序或服務層索引 |
| 兩條單一 sink 路徑 vs 三跳串流 | p95 約 30 秒，兩邊獨立失敗、獨立重放 | 每多一跳加一次 trigger 與提交延遲，約 170 秒 | 新鮮度放寬到 15 分鐘以上時，可改成單一路徑的增量批次 |
| MSK vs Kinesis Data Streams | Spark 官方維護的 Kafka source | Kinesis 在開源 Spark 需額外 connector | 團隊無 Kafka 經驗、處理層不是 Spark、只有 AWS 下游 |
| Spark vs Flink | 一分鐘 SLA 下微批次足夠，批次與串流共用程式碼 | Flink 的毫秒延遲用不到，多一套技術棧 | 出現秒級以下需求或大量 timer 型狀態 |
| ClickHouse vs Athena（看板） | 百毫秒級、固定成本、高並發 | 依掃描量計價，每分鐘刷新的看板成本與延遲不可控 | 看板很少人看、刷新間隔一小時以上 |

---

## 十、系統效應與系列導航

| 指標 | 第一反應的架構 | 更好的回答 |
|---|---|---|
| 看板 p95 新鮮度 | 約 170 秒（不符 SLA） | 約 30 秒 |
| 兩年儲存（每月） | 原始 JSON 約 $16,800 | Parquet + 分級約 $1,160 |
| 營收查詢掃描量 | 數 TB（無分區或錯誤分區） | 約 125 MB |
| 每日檔案數 | 約 28.8 萬個 430 KB 小檔 | compaction 後約 490 個 |
| 單一 sink 失敗的影響 | 其他層一起停或不一致 | 只影響該路徑，獨立重放 |
| 營收準確度 | 即時數字即最終數字 | preview 與 finalized 分離 |

**本篇重點**

- 需求問題要能改變設計；從回答中讀出「正確性分級」與「不可靜默遺失」，它們決定後面一半的架構。
- 估算時寫出單位，算到成本的數量級：格式帶來 4 倍、生命週期再帶來近 4 倍。
- 檔案格式與壓縮編碼是兩件事；分區是為了讓查詢跳過資料，不是為了平均分布。
- 層數是正確性的工具，不是新鮮度的工具：一分鐘 SLA 用一跳的即時路徑，完整分層走批次。
- 每個選型都說到第四層：連回需求，並說出翻轉條件。

下一篇 [Part 17](/posts/de-system-design-interview-part17-ecommerce-checkpoint-dual-write-correctness-zh/) 進入面試官最愛的失敗情境：Spark 寫了一半就 crash，checkpoint 到底保證了什麼？

**DE 系統設計面試指南**

- [Part 1：答題框架與資料系統基本功](/posts/de-system-design-interview-part1-framework-fundamentals-zh/)
- [Part 2：批次管線、資料擷取與可重跑設計](/posts/de-system-design-interview-part2-batch-pipeline-ingestion-zh/)
- [Part 3：串流與即時系統](/posts/de-system-design-interview-part3-streaming-realtime-zh/)
- [Part 4：儲存、倉儲與 Lakehouse 設計](/posts/de-system-design-interview-part4-storage-warehouse-lakehouse-zh/)
- [Part 5：誰在查、要多新鮮、要多準——依新鮮度選架構](/posts/de-system-design-interview-part5-freshness-sla-tiers-zh/)
- [Part 6：重跑一次結果會一樣嗎——冪等、確定性與回補策略](/posts/de-system-design-interview-part6-idempotency-rerun-backfill-zh/)
- [Part 7：重複、亂序與晚到——事件正確性的處理策略](/posts/de-system-design-interview-part7-dedup-ordering-late-data-zh/)
- [Part 8：Schema 演進——契約、相容性與變更流程](/posts/de-system-design-interview-part8-schema-evolution-zh/)
- [Part 9：儲存與查詢效率——讀得少、算得少、存得巧](/posts/de-system-design-interview-part9-storage-query-efficiency-zh/)
- [Part 10：完整模擬面試與常見情境](/posts/de-system-design-interview-part10-mock-interview-scenarios-zh/)
- [Part 11：支付業案例——帳本、對帳與可稽核的資料平台](/posts/de-system-design-interview-part11-payments-ledger-reconciliation-zh/)
- [Part 12：廣告業案例——點擊計費、預算控制與歸因](/posts/de-system-design-interview-part12-adtech-click-billing-attribution-zh/)
- [Part 13：叫車業案例——即時位置、供需與行程資料](/posts/de-system-design-interview-part13-ride-hailing-geo-realtime-zh/)
- [Part 14：影音串流案例——觀看事件、特徵平台與實驗指標](/posts/de-system-design-interview-part14-streaming-media-feature-platform-zh/)
- [Part 15：資安 SaaS 案例——多租戶威脅偵測儀表板](/posts/de-system-design-interview-part15-cybersecurity-saas-dashboard-zh/)
- **Part 16：電商即時分析追問演練（一）——需求、估算與架構選型**（本篇）
- [Part 17：電商即時分析追問演練（二）——Checkpoint、雙寫與事件正確性](/posts/de-system-design-interview-part17-ecommerce-checkpoint-dual-write-correctness-zh/)
- [Part 18：電商即時分析追問演練（三）——服務層一致性、回補與 Schema 演進](/posts/de-system-design-interview-part18-ecommerce-serving-consistency-backfill-schema-zh/)
- [Part 19：冪等 Upsert——五個前提與八種寫法](/posts/de-system-design-interview-part19-idempotent-upsert-patterns-zh/)
- [Part 20：同步、非同步與半同步複寫——什麼時候才算寫入成功](/posts/de-system-design-interview-part20-sync-async-semi-sync-replication-zh/)
- [Part 21：CAP 與 PACELC——別急著替資料倉儲貼 CP 或 AP 標籤](/posts/de-system-design-interview-part21-cap-pacelc-data-systems-zh/)
- [Part 22：Avro、Parquet 與 ORC——依讀寫模式選檔案格式](/posts/de-system-design-interview-part22-avro-parquet-orc-file-formats-zh/)
- [Part 23：增量更新——擷取、套用與水位線](/posts/de-system-design-interview-part23-incremental-load-cdc-watermark-zh/)

**延伸閱讀**

- Apache Parquet 文件：File Format（row group、page 與統計資訊）
- Apache Spark 文件：Structured Streaming Programming Guide — Kafka Integration
- AWS 文件：Amazon Kinesis Data Streams quotas and limits；Amazon MSK best practices
- ClickHouse 文件：MergeTree table engine、Bulk inserts 的建議批次大小
