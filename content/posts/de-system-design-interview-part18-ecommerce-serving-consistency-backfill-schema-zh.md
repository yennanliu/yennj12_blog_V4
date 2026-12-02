---
title: "DE 系統設計面試指南 Part 18：電商即時分析追問演練（三）——服務層一致性、回補與 Schema 演進"
date: 2026-12-01T11:00:00+08:00
draft: false
weight: 18
description: "S3 Gold 寫入成功、ClickHouse 卻逾時，重試後是漏了還是重複？本篇處理追問的最後三回合：為什麼要同時保留原始與聚合資料、三個月前的 GMV 算錯怎麼精準回補、用批次帳本與冪等寫入讓 ClickHouse 最終一致，以及欄位型別改變時怎麼不弄壞管線。"
categories: ["all", "engineering", "architecture"]
tags: ["RKK", "Interview", "Data Engineering", "System Design", "Mock Interview", "E-commerce", "ClickHouse", "Reconciliation", "Backfill", "Schema Evolution", "Iceberg"]
authors: ["yen"]
readTime: "15 min"
series: ["de-system-design-interview"]
---

> 多數人被問「S3 寫成功、ClickHouse 逾時怎麼辦」，會回答「重試，再加一個比對機制」。  
> 面試官接著問：「你怎麼知道 ClickHouse 現在寫到哪裡？逾時的那一次，其實已經寫進去了呢？」  
> 能回答的人，靠的不是更多重試，而是**一張記錄每個批次在每個系統裡狀態的帳本**，加上**重寫一次也不會重複的寫入方式**。  
> 服務層永遠是衍生的副本；只要它能從 source of truth 重建，它出錯就只是延遲，不是事故。

[Part 16](/posts/de-system-design-interview-part16-ecommerce-realtime-requirements-architecture-zh/) 定下了架構，[Part 17](/posts/de-system-design-interview-part17-ecommerce-checkpoint-dual-write-correctness-zh/) 處理了串流層的失敗與事件正確性。本篇是這場追問的最後三個回合：資料模型的取捨、歷史資料的回補、S3 Gold 與 ClickHouse 的一致性，以及原始筆記裡還沒作答的 schema 演進題。最後一節把三篇收斂成一張總架構圖與失敗情境速查表。

---

## 面試情境

> **面試官**：「某次 Spark pipeline 執行時：
>
> 1. Spark 成功把 10,000 筆寫進 S3 Gold。
> 2. 寫 ClickHouse 時逾時。
> 3. Spark 重試後，ClickHouse 可能已經寫入部分資料，也可能完全沒寫。
>
> 現在 S3 Gold 和 ClickHouse 可能不一致。請回答：你怎麼確保兩者最終一致？如果 ClickHouse 其實已經寫入成功、只是 Spark 以為失敗，重試時怎麼避免重複？你會讓 Spark 同時寫兩邊，還是先寫 S3 Gold 再由另一條 pipeline 同步？」

在這之前，面試官還會先問兩題資料模型的問題，作為這一回合的鋪墊。

---

## 一、核心問題：誰是 source of truth，誰是副本

這三個回合都建立在同一個區分上：

```
            source of truth                     derived / serving
 ┌─────────────────────────────────┐     ┌──────────────────────────┐
 │ S3 Bronze  raw, immutable       │     │ ClickHouse               │
 │    │ rebuild any time           │     │  events_rt  (preview)    │
 │    ▼                            │     │  gold_*     (finalized)  │
 │ S3 Silver  deduped, typed       │────▶│                          │
 │    │                            │sync │ can be dropped and       │
 │    ▼                            │     │ rebuilt from S3          │
 │ S3 Gold    metrics, versioned   │     │                          │
 └─────────────────────────────────┘     └──────────────────────────┘
   correctness lives here                 latency lives here
```

只要這條線畫清楚，很多追問的答案會自己出現：ClickHouse 漏了資料，從 Gold 補；Gold 算錯了，從 Silver 重算；Silver 錯了，從 Bronze 重建。**每一層的錯誤都可以由上一層修復，前提是上一層還在。**

---

## 二、第 7 回合：只留原始、只留聚合，還是都留

> **面試官**：「三種儲存模型：A 只保留原始事件，查詢時才聚合；B 只保留每日 GMV、訂單數這類聚合結果；C 兩者都保留。你選哪一個？」

### 2.1 第一反應

> **候選人**：「選 C，因為業務可以用低成本、高效率查聚合資料，同時保留原始資料做進一步分析、重放和 QA。A 的資料太多、沒經過篩選；B 失去原始資料，不能重放或換一種方式處理。」

**哪裡不夠**：選擇正確，但 A 的缺點說錯了重點。A 的問題不是「資料太多」，而是**每個看板每次刷新都要重新聚合**，重複計算的成本與延遲都高。而且沒有回答 C 的代價——它不是免費的。

### 2.2 更好的回答：帶數字的取捨

| 指標 | A：只留原始 | B：只留聚合 | C：兩者都留 |
|---|---|---|---|
| 兩年儲存（Parquet） | 約 91 TB | < 1 TB | 約 182 TB（B+S）+ < 1 TB |
| 看板查詢 | 每次掃描明細，秒到分鐘 | 毫秒級 | 毫秒級 |
| 新增一個指標 | 直接寫 SQL | **做不到**（明細已丟） | 從 Silver 計算後回補 |
| 發現歷史 bug | 重算即可 | **無法修正** | 從 Silver / Bronze 重算 |
| 維運 | 一層 | 一層 | 多條管線、要管一致性 |

> **候選人**：「我選 C，核心原則是：**原始資料是 source of truth，聚合資料是查詢最佳化的結果**。B 的致命傷是不可逆：今天算錯的數字，明天無法修正；業務明年想看的新指標，今天沒留明細就永遠算不出來。C 的代價是儲存與一致性管理，我用兩個方式控制：儲存用 Part 16 的生命週期分級，兩年累積後約每月 $1,160；一致性用接下來要談的批次帳本與對帳。另外 C 不代表每一層都要留同樣久：ClickHouse 的明細只留 90 天，S3 的 Bronze 留兩年。」

---

## 三、第 7 回合續：三個月前的 GMV 算錯了

> **面試官**：「業務發現三個月前的 GMV 計算邏輯有 bug，需要重算，你怎麼做？」

### 3.1 第一反應

> **候選人**：「修正程式碼，用小量資料跑過並驗證正確，再用修正後的程式碼重新處理受影響的時間與表格範圍，處理前先通知使用者。」

**評註**：這是一個合格的答案，順序也對。要拿到 Senior 的分數，還要補上四件事：**影響範圍怎麼找**、**新舊結果怎麼比**、**怎麼原子地發布**、**ClickHouse 怎麼跟上**。

### 3.2 更好的回答：八個步驟

```
 1. scope      lineage: which Gold tables and dashboards read the bug?
      │        → gold_gmv_daily, gold_funnel; 2026-09-01 .. 09-30
      ▼
 2. fix        code change + unit test that reproduces the bug
      ▼
 3. shadow     recompute into gold_gmv_daily__v2 (not the live table)
      ▼
 4. diff       old vs new per day: Δ amount, Δ %, rows changed
      │        → review with finance before publishing
      ▼
 5. publish    atomic swap per partition (overwrite / Iceberg commit)
      ▼
 6. sync       ClickHouse: REPLACE PARTITION for affected months
      ▼
 7. reconcile  S3 Gold vs ClickHouse totals for those partitions
      ▼
 8. notify     changelog: what changed, why, by how much, version tag
```

> **候選人**：「幾個重點。第一，用 lineage 找出 bug 影響哪些下游表，而不是只修 GMV 那一張。第二，先寫進 shadow 表，產生一份新舊差異報告，例如『9 月 12 日 GMV 從 4,820 萬修正為 4,795 萬，−0.5%』，讓財務先確認，而不是先覆寫再解釋。第三，發布時用分區覆寫或 Iceberg 的原子提交，讀者要嘛看到舊版、要嘛看到新版，不會看到一半。第四，絕不能用『舊值加差額』的方式修正，重試一次就會重複計算——這是 Part 17 談過的覆寫原則。」

成本也要估一下，因為三個月前的資料可能已經在冷儲存：

```
 bug in GMV logic only (Gold from Silver orders)
   purchase + refund rows ≈ 2% of 125 GB × 30 days ≈ 75 GB   → minutes

 bug in Silver dedup (must rebuild Silver from Bronze)
   Bronze for 30 days     ≈ 125 GB × 30           ≈ 3.75 TB
   Glacier IR retrieval   ≈ 3,750 GB × $0.03      ≈ $112
   Spark compute          ≈ hours, run off-peak
```

這個估算說明了一件事：**bug 在越上游，回補越貴**。GMV 邏輯錯只要重算 75 GB；去重邏輯錯要從 Bronze 重建 3.75 TB。這也是為什麼 Silver 的去重邏輯值得比 Gold 的指標邏輯投入更多測試。

---

## 四、第 8 回合：先寫 S3 Gold，再同步 ClickHouse

### 4.1 Q3 先答：為什麼不讓 Spark 同時寫兩邊

> **第一反應**：「我會先寫 S3 Gold，再由另一條 pipeline 同步到 ClickHouse，因為只需要維護一條鏈，從任何一個階段重新處理都比較容易，不用維護兩個寫入並確保同步。」

結論正確，理由可以說得更根本：

> **更好的回答**：「Spark 同時寫 S3 和 ClickHouse 是跨系統的雙寫，兩者沒有共同的交易邊界，Part 17 談過，任何順序都會出現單邊成功。改成先提交 S3 Gold、再由獨立的同步 pipeline 寫 ClickHouse，有三個好處：ClickHouse 出問題時不必重新消費 Kafka、不必重跑 Silver 到 Gold 的計算；同步的輸入是**已提交、不可變**的 Gold 批次，重試時讀到的一定是同一份資料；ClickHouse 整個掛掉也只是看板延遲，不影響 source of truth。代價是 finalized 數字多了一跳延遲，約一到幾分鐘，對每日或每小時更新的 Gold 完全可以接受。」

### 4.2 Q1：你怎麼知道兩邊各自寫到哪裡

> **第一反應**：「設定 Spark checkpoint，並實作一個比對機制，自動比較 S3 Gold 和 ClickHouse 的寫入進度；不一致時用 replay / catch-up pipeline 補上落後的一方。」

**哪裡不夠**：「比較寫入進度」需要一個可以比較的單位。Checkpoint 只記錄 Spark 讀到哪裡，不記錄 ClickHouse 實際有什麼。答案是：**每個批次一個 ID，以及一張記錄它在每個系統中狀態的帳本**。

```
 batch_ledger (one row per Gold batch)
 ┌──────────┬────────────┬────────┬─────────────┬───────────┬───────────┐
 │ batch_id │ partition  │ rows   │ amount_sum  │ s3_status │ ch_status │
 ├──────────┼────────────┼────────┼─────────────┼───────────┼───────────┤
 │ B001     │ 2026-12-01 │ 10,000 │ 4,812,300.0 │ COMMITTED │ LOADED    │
 │ B002     │ 2026-12-01 │ 10,000 │ 4,790,150.5 │ COMMITTED │ FAILED    │ ← retry
 │ B003     │ 2026-12-01 │  9,870 │ 4,701,002.0 │ COMMITTED │ LOADED    │
 │ B004     │ 2026-12-01 │ 10,000 │ 4,833,775.0 │ WRITING   │ —         │ ← wait
 └──────────┴────────────┴────────┴─────────────┴───────────┴───────────┘
   + source_offset_start/end, checksum, processing_version,
     created_at, updated_at
```

> **更好的回答**：「每個 Gold 批次在寫入時就拿到一個固定的 `batch_id`，帳本記錄它的筆數、金額加總、checksum、處理版本，以及在 S3 和 ClickHouse 各自的狀態。同步 pipeline 只做一件事：找出 `s3_status = COMMITTED` 且 `ch_status ≠ LOADED` 的批次，冪等地寫進 ClickHouse，成功後更新狀態。B002 失敗了，下一輪自動重試；B004 還在寫，同步 pipeline 不會碰它。」

這裡有一個常被忽略的細節：**S3 上的物件存在，不代表批次已經完整發布**。Spark 寫到一半 crash，S3 上會留下部分檔案。所以「已提交」必須有一個明確的訊號：

- 用 Iceberg 或 Delta 時，**表格式的提交本身**就是訊號，`batch_id` 可以直接對應 snapshot ID 或表版本。注意 Gold 以分區覆寫提交，屬於 overwrite snapshot，而 Iceberg 的增量讀取只支援 append snapshot；所以同步 pipeline 應依新 snapshot 的 summary（或帳本）找出受影響的分區，再整個分區讀出、`REPLACE PARTITION`。
- 用純 Parquet 時，在資料檔全部寫完之後**最後**寫一個 manifest（`{"batch_id": "B002", "status": "COMMITTED", "record_count": 10000, ...}`），同步 pipeline 只認 manifest。

### 4.3 Q2：逾時但其實寫成功了，重試怎麼不重複

```
 attempt 1:  INSERT batch B002 ──▶ ClickHouse writes it ✓
             client ◀── timeout ✗   (response lost)
 attempt 2:  INSERT batch B002 ──▶ ClickHouse writes it again ✓
 result:     B002 rows appear twice  → GMV doubled for that slice
```

> **第一反應**：「用 checkpoint 加上冪等寫入，透過交易、upsert 或 merge，以 `event_id` 或其他全域唯一鍵寫入 ClickHouse。」

**哪裡不夠**：方向對，但 ClickHouse 不是 OLTP 資料庫，沒有傳統的 unique constraint，upsert 和交易的語意也和 PostgreSQL 不同。要說出 ClickHouse 實際提供的三種機制，並依表的性質選用——這是下一節的內容。

---

## 五、ClickHouse 的三種冪等寫入

| 方式 | 機制 | 適合 | 限制 |
|---|---|---|---|
| Insert 去重 | Replicated*MergeTree 記錄最近 N 個寫入 block 的雜湊；相同 block 再寫一次會被略過。可用 `insert_deduplication_token` 指定 token | 明細事件表，批次重試 | 重試必須是**完全相同**的 block（同資料、同順序、同切法），或帶同一個 token；只涵蓋最近的視窗 |
| ReplacingMergeTree | 相同排序鍵的列在背景合併時只留一列（依 version 取最新） | 明細表的最後防線 | 合併是非同步的；不同分區之間不會合併；讀取要用 `FINAL` 或 `argMax` |
| Staging + `REPLACE PARTITION` | 先寫 staging 表、驗證後以分區為單位原子替換 | Gold 聚合表、回補 | 以分區為單位，分區設計要配合 |

### 5.1 Gold 聚合表：整個分區替換

Gold 表很小，最乾淨的做法是**不做增量寫入，直接替換整個分區**：

```sql
CREATE TABLE gold_gmv_daily
(
    day              Date,
    category         LowCardinality(String),
    gross_gmv        Decimal(18, 2),
    refunds          Decimal(18, 2),
    net_gmv          Decimal(18, 2),
    orders           UInt64,
    processing_ver   String
)
ENGINE = ReplicatedMergeTree
PARTITION BY toYYYYMM(day)
ORDER BY (day, category);

-- sync pipeline, for each affected month:
-- 1. load the month from S3 Gold into gold_gmv_daily_staging
-- 2. validate: rows and SUM(net_gmv) match the batch ledger
-- 3. atomically swap the partition
ALTER TABLE gold_gmv_daily
    REPLACE PARTITION 202612 FROM gold_gmv_daily_staging;
```

重試十次，結果都是「這個月的資料等於 S3 Gold 的這個月」，天生冪等。分區用月而不是日：一個月的 Gold 聚合只有幾萬列，整月重寫只要幾秒。日分區兩年約 730 個，仍可運作，但 ClickHouse 官方建議多數情況用月分區；分區越細，part 數越多、合併越碎。月分區讓 Gold 只有 24 個分區。

### 5.2 明細事件表：insert 去重加上 ReplacingMergeTree

```sql
CREATE TABLE events_rt
(
    event_date   Date,
    event_type   LowCardinality(String),
    event_id     String,
    user_id      String,
    amount       Decimal(18, 2),
    event_time   DateTime64(3),
    ingest_ver   UInt64
)
ENGINE = ReplicatedReplacingMergeTree(ingest_ver)
PARTITION BY toYYYYMM(event_date)
ORDER BY (event_date, event_type, event_id)
TTL event_date + INTERVAL 90 DAY;
```

> **候選人**：「即時路徑的每個微批次由多個 Spark task 平行寫入，每個 INSERT 帶 `insert_deduplication_token = '<query_id>-<batchId>-<partitionId>'`——token 必須包含 partition，否則同一批的第二個 INSERT 會被當成重複而丟掉。寫入前以確定性的方式 repartition，讓 Spark 重試同一個 batch 時每個 partition 的內容與 token 都相同，ClickHouse 直接略過。漏網的重複，例如 producer 重送、跨 batch 的重複，再由 ReplacingMergeTree 在合併時收斂。」

排序鍵的設計有一個陷阱：ReplacingMergeTree 以**整個排序鍵**判斷重複。只用 `ORDER BY (event_id)` 去重最直接，但看板最常用的 `event_date`、`event_type` 篩選就無法利用排序；把它們放在前面可以加速查詢，代價是兩筆重複必須在這些欄位上也完全相同——同一個 `event_id` 被 producer 送出時，`event_time` 落在不同日期（或 `event_type` 不同），就會變成兩列。所以 `event_date` 要從 producer 的事件時間取，而不是從到達時間。

看板讀明細時，若需要精確數字，用 `FINAL` 或以 `argMax` 聚合；只看趨勢的 preview 圖塊可以接受合併前的短暫重複。這正好對應 Part 16 的正確性分級：**營收的 finalized 數字讀 `gold_*`，不讀 `events_rt`**。

---

## 六、對帳：不要只相信 pipeline 回報成功

前面所有機制都可能有 bug，對帳是最後一道防線，也是「不可靜默遺失」這個需求的直接實作。

```
         ┌───────────────────────────────────────────┐
         │ reconcile job (every 15 min + daily full) │
         └──────────┬──────────────────────┬─────────┘
                    ▼                      ▼
        ┌───────────────────┐   ┌───────────────────┐
        │ S3 Gold / ledger  │   │ ClickHouse        │
        │ per partition:    │   │ per partition:    │
        │ rows, SUM(amount),│   │ rows, SUM(amount),│
        │ SUM(hash(id))     │   │ SUM(hash(id))     │
        └─────────┬─────────┘   └─────────┬─────────┘
                  └──────────┬────────────┘
                             ▼
                  ┌─────────────────────┐   match    ┌──────────┐
                  │ compare             │──────────▶ │ record ✓ │
                  └──────────┬──────────┘            └──────────┘
                             │ mismatch
                             ▼
              ┌──────────────────────────────┐
              │ mark ch_status = STALE       │
              │ → sync pipeline re-loads the │
              │   partition (REPLACE)        │
              │ → alert if it fails twice    │
              └──────────────────────────────┘
```

| 比對項目 | 抓到什麼 | 注意 |
|---|---|---|
| 每分區筆數 | 漏寫、重複寫 | 明細表要在 `FINAL` 之後比，否則合併前的重複會造成誤報 |
| 每分區金額加總 | 精度、型別轉換錯誤 | 營收的容忍度是 0；Decimal 對 Decimal，不要和 Float 比 |
| 每分區 `SUM(hash(event_id))` | 筆數剛好相同但內容不同 | 加總與順序無關；兩邊的雜湊函數與 NULL 處理要一致 |
| 批次帳本狀態 | 卡住的批次 | `COMMITTED` 超過 30 分鐘仍未 `LOADED` 就告警 |

> **候選人**：「對帳結果本身也是資料，要存起來做成看板：每天有幾個分區不一致、多久被自動修復。如果某天突然有 50 個分區不一致，那不是要逐一修復，而是同步 pipeline 有系統性的 bug。」

---

## 七、第 9 回合：Schema 演進與資料品質

原始筆記到這裡只列出了題目，沒有作答。以下是完整的追問與回答。

> **面試官**：「原本的事件是 `{event_id, user_id, event_type, amount}`。新版 producer 多送了 `currency: "TWD"` 和 `payment_method`，同時舊版 producer 還在送舊格式。」

### 7.1 Q1：Spark 怎麼同時處理新舊 schema

> **候選人**：「事件用 Avro 或 Protobuf 序列化，schema 登記在 schema registry，每筆訊息帶 schema ID。Registry 設成 BACKWARD 相容：新增的欄位必須有預設值，讓用新 schema 的 consumer 也能讀舊事件。Spark 解碼時依 schema ID 取對應版本，統一轉成最新的 reader schema；舊事件的 `payment_method` 就是 null。Silver 用 Iceberg 的話，新增欄位只是 metadata 變更，不需要重寫舊資料。」

然後要主動點出一個業務陷阱：

> **候選人**：「`currency` 的預設值不能隨便填。如果舊事件沒有幣別，我們不能假設它是 TWD——若平台有海外站，這會讓 GMV 靜默地算錯。正確做法是先和業務確認舊 producer 的幣別規則，例如依 `site_id` 推導，在 Silver 明確地補上，並記錄 `currency_source = 'inferred'`。GMV 在 Gold 一律換算成報表幣別，匯率表也要有版本。」

### 7.2 Q2：`amount` 從整數變成字串 `"unknown"`

> **候選人**：「這是不相容的變更，分兩種情況。有 registry 的話，它應該在 producer 的 CI 就被擋下來，根本不會上線。沒有 registry、是 JSON 的話，Spark 用明確的 schema 解析，`"unknown"` 轉型失敗，這筆事件**不能**被轉成 0 或 null 混進營收，也**不能**讓整條串流停下來。我會把它導到 DLQ。」

```
 parsed row ──▶ valid? ──yes──▶ Silver
                  │
                  no
                  ▼
 ┌────────────────────────────────────────────────┐
 │ DLQ (Iceberg table, partitioned by date+source)│
 │  raw_payload     original bytes                │
 │  error_reason    "amount: cannot cast 'unknown'"│
 │  source, producer_version, schema_id           │
 │  kafka topic / partition / offset              │
 └───────────────────────┬────────────────────────┘
                         │ invalid rate > 0.1% in 5 min → alert owner
                         ▼
             fix → replay DLQ rows into Silver (idempotent by event_id)
```

DLQ 的價值在於**可以重放**：保留原始位元組與 Kafka 位置，修正解析邏輯或 producer 補送正確資料之後，用 `event_id` 冪等地補回 Silver。告警門檻要依來源設定：一個每天只送幾千筆的來源，0.1% 可能只是幾筆；營收事件則應該任何一筆無效就告警。

### 7.3 Q3：怎麼避免 schema 變更弄壞 pipeline

| 防線 | 在哪裡 | 擋住什麼 |
|---|---|---|
| Registry 相容規則 | 寫入時 | 改型別；BACKWARD 擋住新增無預設值的欄位，FULL 再擋住刪除無預設值的欄位（BACKWARD 允許刪欄位，舊 consumer 可能因此壞掉） |
| Producer CI 的契約測試 | 合併前 | 程式改了事件格式卻沒更新 schema |
| 明確的 schema 版本 | 每筆訊息 | 不知道這筆資料是哪一版產生的 |
| 不相容變更走新 topic | 變更流程 | `events.v1` 與 `events.v2` 並行一段時間，消費者逐一遷移 |
| DLQ 與品質指標 | 處理時 | 漏網的壞資料被隔離，而不是被吞掉或讓管線停擺 |

完整的相容模式、各序列化格式的行為與變更流程，請見 [Part 8](/posts/de-system-design-interview-part8-schema-evolution-zh/)。

---

## 八、三篇收斂：總架構與失敗情境速查

```
                     Event producers (web, app, order, payment)
                                     │ Avro + schema registry
                                     ▼
                     ┌─────────────────────────────────┐
                     │ Kafka (MSK) RF=3, 7 days        │
                     └───────┬─────────────────┬───────┘
              query: realtime│                 │query: lake
                             ▼                 ▼
               ┌──────────────────┐  ┌──────────────────────┐
               │ Spark A          │  │ Spark B: append raw  │
               │ dedup (1 h wm)   │  │ by ingest_date       │
               └────────┬─────────┘  └──────────┬───────────┘
                        │ token per batch       ▼
                        │            ┌──────────────────────┐
                        │            │ S3 Bronze (Iceberg)  │─── invalid ──▶ DLQ
                        │            └──────────┬───────────┘
                        │                       ▼ hourly; late dates rebuilt
                        │            ┌──────────────────────┐
                        │            │ S3 Silver: deduped,  │
                        │            │ typed, by event_date │
                        │            └──────────┬───────────┘
                        │                       ▼ daily, overwrite
                        │            ┌──────────────────────┐
                        │            │ S3 Gold + batch      │
                        │            │ ledger (source of    │
                        │            │ truth for metrics)   │
                        │            └──────────┬───────────┘
                        │                       ▼ sync COMMITTED batches
                        ▼                       ▼ REPLACE PARTITION
               ┌────────────────────────────────────────────┐
               │ ClickHouse: events_rt (preview, 90 d TTL)  │
               │             gold_*    (finalized, 2 y)     │
               └─────────────────────┬──────────────────────┘
                                     ▼
                     Dashboards · ad-hoc SQL · DQ monitors
                                     ▲
                     reconcile job: S3 Gold ⇄ ClickHouse
```

| 失敗情境 | 處理方式 | 詳見 |
|---|---|---|
| Spark crash | Checkpoint 以同一段 offset 重跑 batch | Part 17 §2 |
| 重跑導致 sink 重複 | 表格式 + `batchId`；ClickHouse token | Part 17 §3、本篇 §5 |
| 一個 sink 成功、另一個失敗 | 每個 job 單一 sink，各自從 Kafka 重放 | Part 17 §4 |
| 重複事件 | `event_id` + 有界串流去重 + Silver 精確去重 | Part 17 §5 |
| 非常晚到的事件 | 進 Bronze，每日重建受影響日期 | Part 17 §6 |
| 退款修正 GMV | 不可變帳本、明確歸屬規則、覆寫 | Part 17 §7 |
| ClickHouse 逾時 | 批次帳本 + 冪等寫入 + 自動重試 | 本篇 §4、§5 |
| 兩邊數字對不上 | 對帳 job 標記並重新同步分區 | 本篇 §6 |
| 歷史邏輯 bug | Shadow 表、差異報告、原子發布、精準回補 | 本篇 §3 |
| Schema 變更 | Registry 相容規則、契約測試、新 topic | 本篇 §7 |
| 無效資料 | DLQ 保留原始位元組，可重放 | 本篇 §7 |
| 小檔過多 | 每小時 compaction 到 256–512 MB | Part 16 §4 |

三篇中最容易混淆、也最常被追問的概念：

| 概念 A | 概念 B | 差別 |
|---|---|---|
| Checkpoint | 冪等 | 恢復進度 vs 防止重複效果 |
| Watermark | 過濾器 | 管理事件時間的 state vs 篩選資料（多數運算子不會因此丟資料） |
| Parquet | Snappy / ZSTD | 檔案格式 vs 壓縮編碼 |
| Kafka ack | 下游處理成功 | broker 已接受 vs consumer 已完成 |
| S3 物件存在 | 批次已提交 | 有檔案 vs 完整發布的資料集 |
| 原始資料 | 聚合資料 | source of truth vs 查詢最佳化的結果 |
| Gross GMV | Net GMV | 銷售額 vs 扣除適用退款後的金額 |
| 分區 | Bucketing / 排序 | 查詢剪枝 vs 資料分布 |
| At-least-once | Exactly-once | 可能重複 vs 效果只發生一次 |

---

## 九、為什麼選 X 不選 Y

| 決定 | 選 X 的理由 | 不選 Y 的理由 | 翻轉條件 |
|---|---|---|---|
| 原始 + 聚合 vs 只留聚合 | 可修正歷史、可新增指標 | 只留聚合的錯誤不可逆 | 資料有法規上的刪除義務且不需重算（例如只需要匿名統計） |
| 先提交 Gold 再同步 vs Spark 雙寫 | 同步的輸入不可變，ClickHouse 故障不影響 source of truth | 雙寫沒有共同交易邊界 | ClickHouse 是唯一的 sink 時，直接寫入即可 |
| 批次帳本 vs 只靠 checkpoint | 知道每個批次在每個系統的狀態 | Checkpoint 只記錄讀到哪裡 | 只有一個 sink 且它本身支援交易 |
| `REPLACE PARTITION` vs 增量 insert（Gold） | 天生冪等，回補與日常同步同一套機制 | 增量 insert 重試會重複，修正要算差額 | 單一分區大到整個重寫要數十分鐘 |
| 月分區 vs 日分區（ClickHouse Gold） | 24 個分區，整月重寫只需數秒，符合官方建議 | 分區越細，part 越多、合併越碎 | 單月資料量大到重寫成本過高 |
| DLQ vs 轉成 0 / 停止管線 | 營收不被污染、管線不停、可重放 | 轉 0 靜默算錯；停止則所有資料延遲 | 契約明確要求「遇到無效資料就停」的金流對帳管線 |

---

## 十、系統效應與系列導航

| 指標 | 第一反應的設計 | 更好的回答 |
|---|---|---|
| ClickHouse 逾時後 | 可能漏、可能重複，沒人知道 | 帳本標記失敗，下一輪冪等重試 |
| 發現不一致的時間 | 業務看到數字不對才發現 | 對帳 job 15 分鐘內發現並自動修復 |
| 三個月前的 bug | 直接重跑覆寫，事後解釋 | Shadow 表 + 差異報告，財務確認後原子發布 |
| 回補成本 | 不知道 | GMV 邏輯約 75 GB；去重邏輯約 3.75 TB、取回費約 $112 |
| 欄位型別改變 | 管線停擺或營收被轉成 0 | Producer CI 擋下；漏網的進 DLQ，可重放 |
| 舊事件缺幣別 | 預設 TWD，海外 GMV 靜默算錯 | 依規則推導並標記來源，Gold 統一換算 |

**本篇重點**

- 服務層是衍生的副本：source of truth 在 S3，ClickHouse 出錯就從 S3 重建。
- 同時保留原始與聚合資料，因為只留聚合的錯誤不可逆；用生命週期與 TTL 控制成本。
- 歷史回補先找影響範圍、寫 shadow 表、出差異報告，再原子發布；永遠覆寫，不要累加。
- 「兩邊寫到哪裡」要靠批次帳本回答；「重試不重複」要靠 ClickHouse 的 insert token、ReplacingMergeTree 或分區替換。
- 不相容的 schema 變更在 CI 擋下，漏網的壞資料進 DLQ；預設值也是業務決定，幣別尤其如此。

Part 16 到 Part 18 走完了一場追問式面試的九個回合。回頭看，每一題「第一反應」與「更好的回答」的差距幾乎都是同一件事：**把工具的功能，連回這個系統的需求與失敗情境**。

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
- [Part 16：電商即時分析追問演練（一）——需求、估算與架構選型](/posts/de-system-design-interview-part16-ecommerce-realtime-requirements-architecture-zh/)
- [Part 17：電商即時分析追問演練（二）——Checkpoint、雙寫與事件正確性](/posts/de-system-design-interview-part17-ecommerce-checkpoint-dual-write-correctness-zh/)
- **Part 18：電商即時分析追問演練（三）——服務層一致性、回補與 Schema 演進**（本篇）
- [Part 19：冪等 Upsert——五個前提與八種寫法](/posts/de-system-design-interview-part19-idempotent-upsert-patterns-zh/)
- [Part 20：同步、非同步與半同步複寫——什麼時候才算寫入成功](/posts/de-system-design-interview-part20-sync-async-semi-sync-replication-zh/)
- [Part 21：CAP 與 PACELC——別急著替資料倉儲貼 CP 或 AP 標籤](/posts/de-system-design-interview-part21-cap-pacelc-data-systems-zh/)
- [Part 22：Avro、Parquet 與 ORC——依讀寫模式選檔案格式](/posts/de-system-design-interview-part22-avro-parquet-orc-file-formats-zh/)
- [Part 23：增量更新——擷取、套用與水位線](/posts/de-system-design-interview-part23-incremental-load-cdc-watermark-zh/)

**延伸閱讀**

- ClickHouse 文件：Deduplicating Inserts on Retries（`insert_deduplicate`、`insert_deduplication_token`）
- ClickHouse 文件：ReplacingMergeTree；ALTER TABLE … REPLACE PARTITION
- Apache Iceberg 文件：Spark Queries — Incremental read（`start-snapshot-id` / `end-snapshot-id`）
- Confluent 文件：Schema Registry — Schema Evolution and Compatibility
