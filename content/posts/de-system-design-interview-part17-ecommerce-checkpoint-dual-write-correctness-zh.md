---
title: "DE 系統設計面試指南 Part 17：電商即時分析追問演練（二）——Checkpoint、雙寫與事件正確性"
date: 2026-12-01T10:00:00+08:00
draft: false
weight: 17
description: "Spark 把 1 萬筆寫進 S3 後寫 Kafka 失敗並 crash，重啟後會重跑嗎？S3 會重複嗎？本篇拆解 checkpoint 的 offset log 與 commit log、雙寫為何不原子、at-least-once 加冪等寫入、以 watermark 去重的邊界，以及晚到退款如何正確修正 GMV。"
categories: ["all", "engineering", "architecture"]
tags: ["RKK", "Interview", "Data Engineering", "System Design", "Mock Interview", "E-commerce", "Spark Structured Streaming", "Checkpoint", "Exactly-once", "Deduplication", "Late Data", "Kafka"]
authors: ["yen"]
readTime: "15 min"
series: ["de-system-design-interview"]
---

> 多數人被問「Spark crash 了怎麼辦」，會回答「有 checkpoint，重啟後從上次的位置繼續」。  
> 面試官接著問：「那這 1 萬筆已經寫進 S3 了，重跑之後 S3 裡是 1 萬筆還是 2 萬筆？」  
> Checkpoint 只保證**進度可以恢復**，不保證**效果只發生一次**；後者要靠 sink 的冪等寫入，而發現兩邊不一致要靠對帳。  
> 把這三件事分開講清楚，是這一回合唯一的得分點。

[Part 16](/posts/de-system-design-interview-part16-ecommerce-realtime-requirements-architecture-zh/) 談完需求與架構，本篇進入面試官最愛的失敗情境：一個微批次寫到一半 crash、兩個 sink 一邊成功一邊失敗、重複事件、晚了兩小時才到的退款。概念的完整版本在 [Part 6（冪等與回補）](/posts/de-system-design-interview-part6-idempotency-rerun-backfill-zh/) 與 [Part 7（重複、亂序與晚到）](/posts/de-system-design-interview-part7-dedup-ordering-late-data-zh/)，本篇示範它們在追問中怎麼被一層層拆開。

---

## 面試情境

> **面試官**：「假設你目前的 pipeline 是這樣：Spark 從 Kafka A 讀 10,000 筆事件，先寫 S3，再寫 Kafka Topic B。這一次 S3 寫入成功，Kafka B 寫入失敗，接著 Spark crash。請回答：
>
> 1. Spark 重新啟動後，這 10,000 筆會不會重新處理？為什麼？
> 2. 如果重新處理，S3 會不會出現重複資料？
> 3. Kafka B 寫入失敗，如何避免 S3 和 Kafka B 之間不一致？
> 4. 你會用 at-least-once、at-most-once 還是 exactly-once？
> 5. 如果你是 Tech Lead，會怎麼重新設計這條 pipeline？」

```
          ┌──────────┐
          │ Kafka A  │ offsets 1000..10999
          └────┬─────┘
               ▼
     ┌───────────────────┐
     │ Spark micro-batch │ batchId = 42
     └────┬─────────┬────┘
   ① write│         │② write
          ▼         ▼
     ┌────────┐ ┌──────────┐
     │  S3    │ │ Kafka B  │
     │  ✓ ok  │ │ ✗ failed │ → ③ Spark crashes
     └────────┘ └──────────┘
```

---

## 一、核心問題：三個機制，回答三個不同的問題

這一回合的五個子題，其實都在測同一件事：你能不能分清楚下面三個機制。

| 機制 | 回答的問題 | 沒有它會怎樣 | 它**不能**做的事 |
|---|---|---|---|
| Checkpoint | 重啟後從哪裡繼續？ | 從頭或從最新位置開始，重複或遺失 | 保證 sink 不重複 |
| 冪等寫入 | 同一批寫兩次，結果一樣嗎？ | 重試就重複 | 發現另一個系統漏了資料 |
| 對帳 | 兩個系統現在一致嗎？ | 不一致時沒人知道（靜默遺失） | 讓資料不出錯 |

Part 16 讀出的需求「不可靜默遺失」，需要三者同時存在：checkpoint 讓失敗後能繼續，冪等讓繼續時不重複，對帳讓漏掉的一定會被發現。

---

## 二、第 4 回合 Q1：重啟後會不會重新處理

### 2.1 第一反應

> **候選人**：「會，因為寫 Kafka B 失敗了，所以這 10,000 筆會被重新處理。」

**哪裡不夠**：結論在這個情境下大致對，但理由錯了。Spark 不知道「Kafka B 失敗了」，它只知道**這個 batch 有沒有被記錄為完成**。正確答案是「取決於 checkpoint 的 commit log」。

### 2.2 Checkpoint 實際保存什麼

Structured Streaming 的 checkpoint 目錄裡有幾個關鍵部分：

```
checkpoint/
├── metadata        query id
├── offsets/        write-ahead log: batch N will read offsets [a, b)
│   ├── 41
│   └── 42          ← written BEFORE batch 42 runs
├── commits/        batch N finished all sinks
│   └── 41          ← no "42": batch 42 never completed
├── sources/        source-specific info
└── state/          state store (dedup keys, window aggregates)
```

一個微批次的生命週期是：**先寫 offset log，再執行並寫入 sink，最後寫 commit log**。

```mermaid
sequenceDiagram
    participant S as Spark driver
    participant CP as Checkpoint (S3)
    participant K as Kafka A
    participant O as Sinks (S3, Kafka B)
    S->>CP: offsets/42 = [1000, 11000)
    S->>K: read offsets 1000..10999
    S->>O: write S3 ✓
    S->>O: write Kafka B ✗
    Note over S: crash — commits/42 never written
    S->>CP: restart: read latest offsets (42) and commits (41)
    S->>K: re-read SAME offsets 1000..10999
    S->>O: re-run batch 42 against both sinks
    S->>CP: commits/42
```

### 2.3 更好的回答

> **候選人**：「會重新處理，原因是 checkpoint 的機制而不是 Kafka B 失敗本身。Spark 在執行 batch 42 之前已經把它的 offset 範圍寫進 offset log，但 commit log 裡沒有 42，因為 batch 沒有跑完。重啟時 Spark 發現最後一個 offset 項目沒有對應的 commit，就用**同一個 offset 範圍**重跑 batch 42。所以這 10,000 筆會被重新讀一次，而且是完全相同的 10,000 筆。
>
> 反過來說，如果 crash 發生在 commit log 寫入之後，就不會重跑。Spark 不會去檢查 sink 裡實際有什麼。」

**評註**：兩個常被忽略的細節。第一，Spark 的 Kafka source 把進度存在自己的 checkpoint，**不依賴 Kafka 的 consumer group committed offset**；所以「Kafka offset」和「Spark checkpoint」是兩個不同的東西，監控 lag 時要知道看哪一個。第二，「用同一個 offset 範圍重跑」是 Spark 冪等寫入的基礎：只要 batch 的輸入固定，`batchId` 就可以當成冪等鍵。

---

## 三、第 4 回合 Q2、Q3：S3 會重複嗎？兩邊怎麼一致

### 3.1 S3 會不會重複

> **第一反應**：「看寫入 S3 的邏輯。如果沒有防止重寫的機制，例如主鍵或整批取代，S3 就會有重複。」

方向正確，但可以更精確地說出**每一種 sink 的實際行為**：

| 寫法 | 重跑 batch 42 時 | 保證 |
|---|---|---|
| Spark 內建 file sink（獨立的 streaming query 以 `format("parquet")` 寫出） | 寫出新檔案；`_spark_metadata` log 只記錄一次 batch 42 的檔案 | 對**讀 `_spark_metadata` 的 Spark** 是 exactly-once；直接列目錄的 Athena 會看到兩份。在 `foreachBatch` 裡寫 Parquet 不會產生 `_spark_metadata`，沒有這個保證 |
| `foreachBatch` 自己寫 S3 | 再寫一次，除非你用 `batchId` 判斷 | at-least-once |
| `foreachBatch` 寫 Delta，帶 `txnAppId` + `txnVersion=batchId` | Delta 發現此版本已提交，略過 | 冪等，等同 exactly-once 效果 |
| `foreachBatch` 寫 Iceberg，把 `batchId` 寫進 snapshot 屬性並先檢查 | 已存在就略過 | 冪等（需自行實作檢查） |
| Spark Kafka sink | 再送一次 | at-least-once，Kafka B 會有重複 |

> **更好的回答**：「如果用 Spark 內建的 file sink，Spark 自己讀回時不會重複，因為 `_spark_metadata` 只承認一次提交；但 Athena 這類直接列 S3 目錄的引擎會看到重複的檔案，這是很常見的陷阱。我會改用 Delta 或 Iceberg 這種有交易提交的表格式，並在 `foreachBatch` 中以 `batchId` 作為冪等鍵：同一個 batch 再寫一次，表格式會辨識出來並略過。」

```python
def write_batch(df, batch_id):
    (df.write.format("delta")
       .option("txnAppId", "events-to-silver")   # stable per query
       .option("txnVersion", batch_id)           # skip if already committed
       .mode("append")
       .save(silver_path))

query = (events.writeStream
           .foreachBatch(write_batch)
           .option("checkpointLocation", ckpt_path)
           .trigger(processingTime="30 seconds")
           .start())
```

`txnAppId` 在同一個 checkpoint 的生命週期內必須保持不變；一旦刪除並重建 checkpoint，就**必須換一個新的** `txnAppId`——否則新 query 的 `batchId` 從 0 重新開始，會被 Delta 誤判為已經寫過而略過。

### 3.2 兩個 sink 之間的一致性

> **第一反應**：「加一個邏輯：只有 Kafka 寫入成功，才寫 S3；反過來也一樣。」

**哪裡不夠**：調整順序不能產生原子性。不論誰先寫，crash 都可能發生在兩次寫入之間：

| 第一個 sink | 第二個 sink | 結果 | 重跑後 |
|---|---|---|---|
| ✓ | ✓ | 一致 | 兩邊都可能重複（若非冪等） |
| ✓ | ✗ | 不一致 | 第一個 sink 重複 |
| ✗ | — | 都沒寫 | 正常重寫 |
| ✓ | crash 前 ✓，但 client 逾時 | 不知道 | 兩個 sink 都可能重複（若非冪等） |

核心事實是：**S3 和 Kafka 之間沒有共同的交易邊界**，沒有任何寫入順序能讓它們「一起成功或一起失敗」。

> **更好的回答**：「兩個不同系統沒有共同的 transaction coordinator，所以我不會試圖讓這兩次寫入原子化，而是改變問題：
>
> 1. 選一個 durable 的 source of truth，這裡是 Kafka A，它保留 7 天、可以重放。
> 2. 每個 sink 由**各自的** consumer 消費，各自有 checkpoint、各自重試。
> 3. 每個 sink 自己負責冪等：S3 用表格式加 `batchId`，Kafka B 的消費者以 `event_id` 去重。
> 4. 用對帳 job 比對兩邊的計數與金額，發現差異就從 source of truth 重放。」

---

## 四、第 4 回合 Q4、Q5：交付語意與重新設計

### 4.1 交付語意

> **第一反應**：「用 at-least-once，因為不會遺失，再在 ClickHouse 等下游去重。不選 exactly-once 是因為它需要冪等寫入加上兩階段提交，producer 和 consumer 都要設計得很好，太費工、難維護。」

**哪裡不夠**：選擇是對的，但「exactly-once 需要 2PC」不正確。Exactly-once 指的是**效果只發生一次**，可以用很多種方式達成：

| 方法 | 機制 | 例子 |
|---|---|---|
| 冪等寫入 | 同一個鍵寫兩次結果相同 | upsert / MERGE by `event_id`；Delta `txnVersion` |
| 交易式 sink | source offset 與輸出在同一個交易提交 | Kafka transactions（read-process-write 都在 Kafka 內） |
| 交易式表格式 | 原子的 snapshot 提交 | Iceberg、Delta 的 commit |
| 兩階段提交 | coordinator 協調多方 pre-commit 與 commit | Flink `KafkaSink`（`DeliveryGuarantee.EXACTLY_ONCE`，基於 checkpoint 的兩階段提交） |

> **更好的回答**：「我會說得更精確：**at-least-once 交付，加上冪等的 sink，達成 exactly-once 的效果**。上游保證不漏——Kafka producer 用 `acks=all`、`enable.idempotence=true`、replication factor 3、`min.insync.replicas=2`；Spark 用 checkpoint 保證失敗後重讀。下游保證不重——每個 sink 用它最便宜的冪等方式。這比在 Spark 和多個外部系統之間做分散式交易簡單得多，也是業界最常見的做法。」

一個細節：Kafka 的冪等 producer 只能消除**同一個 producer session 內**因重試造成的重複。App 逾時後重新送出同一筆下單事件、或 producer 重啟換了 session，Kafka 都會把它當成新訊息。所以 producer 冪等不能取代下游以 `event_id` 去重。

### 4.2 Tech Lead 的重新設計

> **第一反應**：「讓 Spark 只寫 Kafka B，另一個 Spark 從 Kafka B 寫 S3。S3 寫入失敗時，可以從同一個 Kafka topic 重新處理。」

這其實是一個好答案，它把「一個 job 寫兩個 sink」變成「每個 job 只寫一個 sink」。需要補上的是：寫 Kafka B 本身仍是 at-least-once，所以 B 會有重複，下游仍需以 `event_id` 去重。

> **更好的回答**：「我會依 Kafka B 是否有其他消費者，在兩種設計中選一個：」

```
 Option A: fan-out from source           Option B: processed topic
 (B only feeds S3)                       (B has many consumers)

        ┌─────────┐                             ┌─────────┐
        │ Kafka A │                             │ Kafka A │
        └──┬───┬──┘                             └────┬────┘
   query1  │   │ query2                              ▼
           ▼   ▼                             ┌───────────────┐
   ┌───────┐   ┌───────┐                     │ Spark: clean, │
   │Spark 1│   │Spark 2│                     │ enrich        │
   └───┬───┘   └───┬───┘                     └───────┬───────┘
       ▼           ▼                                 ▼ at-least-once
   ┌───────┐   ┌───────────┐                 ┌───────────────┐
   │  S3   │   │ ClickHouse│                 │ Kafka B       │
   └───────┘   └───────────┘                 └──┬─────────┬──┘
                                                ▼         ▼
                                          ┌────────┐ ┌──────────┐
                                          │ → S3   │ │ → others │
                                          └────────┘ └──────────┘
 + no extra hop, lowest latency          + clean/enrich logic once
 - clean logic runs twice                - one more hop (~15-30 s)
```

> **候選人**：「如果 Kafka B 只是為了餵 S3，我選 A：兩個獨立的 Spark query 從 A 各讀各的（各自的 checkpoint 記錄 offset），沒有額外的一跳，也是 Part 16 架構圖的形狀。如果清洗與擴充的邏輯昂貴、而且有三個以上的團隊要消費清洗後的資料，我選 B，讓 B 成為一個有 schema 契約的 processed topic。不論哪一種，原則相同：**一個 job 只寫一個 sink，source of truth 可以重放，每個 sink 冪等**。」

---

## 五、第 5 回合：去重

> **面試官**：「你會在哪一層去重？Kafka、Spark、S3、ClickHouse，還是多層？」

### 5.1 第一反應：去重鍵的選擇

> **候選人**：「在 Spark 和 ClickHouse 兩層做。去重鍵用 `event_id + user_id + event_type`。Kafka 和 S3 很難去重，第一階段先不做。」

**哪裡不夠**：兩個問題。

1. **去重鍵不應該隨意加欄位**。如果 `event_id` 全域唯一，它本身就是鍵。把 `event_type` 加進去，等於宣告「同一個 `event_id` 但不同類型是兩個不同的事件」——而這通常是 producer 的 bug，應該被偵測到，而不是被當成兩筆合法資料放過。只有在不同 producer 可能產生相同 ID 時，才用 `(source_id, event_id)` 這類有定義的複合鍵。
2. **「S3 很難去重」只對 Bronze 成立**。Bronze 刻意保留原始重複，Silver 和 Gold 恰恰是最適合精確去重的地方，因為它們用批次處理、可以看到完整的一天。

### 5.2 更好的回答：每一層做它最便宜的那一種

```
 layer        what it removes                      exact?   bounded by
 ───────────  ───────────────────────────────────  ───────  ─────────────
 Producer /   broker-level retries in one session  yes      producer session
 Kafka        (enable.idempotence)
 Spark (rt)   dups within the watermark            yes*     1 h of state
 S3 Bronze    nothing — keep raw for audit/replay  —        —
 S3 Silver    all dups in the day being rebuilt    yes      batch scope
 ClickHouse   dups with same sort key, eventually  no**     merge timing
 ───────────  ───────────────────────────────────  ───────  ─────────────
 *  only for duplicates that arrive within the watermark
 ** ReplacingMergeTree dedups on merge; use FINAL or argMax for exact reads
```

> **候選人**：「我先定義事件身分：`event_id` 由 producer 在事件**產生時**建立，例如 UUID，重送時沿用同一個值。然後每一層各做一部分：即時路徑的 Spark 以一小時的 watermark 去重，處理絕大多數的重送；Silver 每天以 `event_id` 做精確去重，這是 finalized 數字的依據；ClickHouse 用 ReplacingMergeTree 吸收即時路徑漏掉的重複。Bronze 不去重，保留原始資料做稽核與重放。」

### 5.3 `dropDuplicates` 加 watermark 的限制

> **面試官**：「`dropDuplicates(event_id)` 有什麼限制？」

```python
# Without watermark: state grows forever
df.dropDuplicates(["event_id"])

# With watermark: event_time must be part of the key for state to expire
(df.withWatermark("event_time", "1 hour")
   .dropDuplicates(["event_id", "event_time"]))

# Spark 3.5+: dedup on event_id only, state expires by watermark
(df.withWatermark("event_time", "1 hour")
   .dropDuplicatesWithinWatermark(["event_id"]))
```

> **候選人**：「三個限制。第一，沒有 watermark 時，Spark 必須永遠記住每一個看過的 `event_id`，state 無限成長。第二，加了 watermark 之後，傳統的 `dropDuplicates` 必須把事件時間欄位放進鍵，state 才能過期；這代表重送時 `event_time` 必須完全相同。Spark 3.5 的 `dropDuplicatesWithinWatermark` 解決了這個問題，只用 `event_id` 當鍵。第三，比 watermark 還舊的事件會被去重運算子**直接丟棄**（計入 `numRowsDroppedByWatermark`），不論它是重複還是第一次出現的晚到事件。所以串流去重只能是第一道防線，晚到事件要靠 Bronze 補回來。」

State 的大小也要估一下：

```
watermark                 = 1 h
keys in state (avg)       = 11,600/s × 3,600   ≈ 42 M
keys in state (peak)      = 50,000/s × 3,600   ≈ 180 M
bytes per key (assumed)   ≈ 100 B (key + timestamp + RocksDB overhead)
state size (peak)         ≈ 180 M × 100 B      ≈ 18 GB  → RocksDB state store
```

18 GB 放在 executor 記憶體裡會很吃緊，所以要用 RocksDB state store。若把 watermark 拉到 24 小時，state 會變成約 100 GB（一天 10 億個鍵 × 100 B），這時應該承認串流去重不划算，把長尾交給 Silver 的批次去重。

---

## 六、第 5 回合續：晚到兩小時的事件

> **面試官**：「同一筆事件晚了兩小時才到，Spark 已經完成之前的聚合，怎麼辦？」

### 6.1 第一反應

> **候選人**：「可以用另一個 Kafka topic 或 S3 bucket 收集晚到的事件，再用 replay pipeline 重新處理並更新聚合。或者把資料分成 preview 和 finalized：preview 是現有的即時結果，finalized 會被晚到事件更新。」

**哪裡不夠**：兩個想法都對，但漏了最關鍵的一步——**晚到事件要怎麼被抓到**。Spark 的 watermark 不會把被丟掉的事件交給你，而且它的行為依運算子而不同：

| 運算子 | 事件比 watermark 還舊時 |
|---|---|
| 無狀態的 select / filter / 寫檔 | **不會被丟**，照常寫出 |
| 視窗聚合（append 模式） | 對已關閉的視窗會被丟；Spark 只保證不丟「延遲在門檻內」的資料 |
| `dropDuplicates` 加 watermark | 比 watermark 舊的列會被丟棄（包括非重複的晚到事件） |
| stream-stream join | 超過 watermark 的列可能找不到對象 |

所以「watermark 會丟掉晚到資料」不是普遍成立的，必須說出是哪一個運算子。可觀測的訊號是 streaming progress 中各 state 運算子的 `numRowsDroppedByWatermark`。

### 6.2 更好的回答：讓 Bronze 成為晚到事件的倉庫

> **候選人**：「Part 16 的架構裡，湖倉路徑的 Spark job 是無狀態的追加，它不套 watermark，所以**每一筆事件，不論多晚，都會依到達日期進入 Bronze**。這樣我不需要另一個 topic 去收晚到事件，只需要知道哪些事件日期被晚到資料影響了：」

```
 Bronze (partitioned by ingest_date)         affected event dates
 ┌────────────────────────────────┐
 │ ingest_date = 2026-12-03       │   SELECT DISTINCT event_date
 │   event_date = 2026-12-03 98%  │   FROM bronze
 │   event_date = 2026-12-02  2%  │──▶ WHERE ingest_date = '2026-12-03'
 │   event_date = 2026-11-28  ε   │     AND event_date < '2026-12-03'
 └────────────────────────────────┘
                                         → {2026-12-02, 2026-11-28}
                                                     │
                                                     ▼
                         rebuild Silver + Gold for those dates only
                         (partition overwrite, idempotent)
```

> **候選人**：「每天的批次先查出『今天到達、但事件日期是過去』的日期集合，只重建那幾天的 Silver 與 Gold，用分區覆寫所以重跑是冪等的。即時路徑的去重運算子會丟掉超過 1 小時 watermark 的事件，所以 preview 只涵蓋 watermark 內的資料，超過的部分由 Bronze 經每日重建反映到 finalized。若要更即時，可以在即時 job 的去重**之前**加一個分支：`kafka_timestamp - event_time` 超過門檻的事件另外寫一份到 late 表，觸發小時級的重算。」

決定「多晚算晚」要看分佈，而不是拍腦袋。先量測 `ingest_time - event_time`：

```
 lateness distribution (assumed, mobile-heavy traffic)
 ≤ 10 s     ██████████████████████████████████▎ 95.0%
 ≤ 1 min    ███████████████████████████████████▋ 99.0%
 ≤ 1 h      ████████████████████████████████████ 99.9%
 ≤ 3 days   ████████████████████████████████████ 99.99%  (offline apps)
```

這個分佈支持一小時的串流 watermark（涵蓋 99.9%），剩下的 0.1% 交給每日重建；兩者合起來就是 preview 與 finalized 的分界。注意 **finalized 不代表永遠不變**：三天後才到的退款仍然要修正三天前的數字，finalized 的意思是「已經通過既定的完整性 SLA」。

---

## 七、第 5 回合續：退款與 GMV

> **面試官**：「一筆購買已經算進 GMV，後來收到退款，怎麼確保 GMV 正確？」

### 7.1 第一反應

> **候選人**：「檢查退款事件是否也在 OLAP 裡，然後用前面的更新機制更新 finalized 資料集，確保最終正確。」

**哪裡不夠**：太抽象，而且跳過了兩個必須先回答的問題：**GMV 的定義**，以及**退款要算在哪一天**。這兩個是業務決定，技術上兩種都做得到，但結果完全不同。

### 7.2 更好的回答：不可變的事件帳本

> **候選人**：「我不會去『修改』那筆購買，而是把購買和退款都當成不可變的事件：購買是正數，退款是負數，GMV 是加總。」

| event_id | order_id | 類型 | 事件時間 | 金額 |
|---|---|---|---|---:|
| E001 | O100 | purchase | 2026-12-01 10:00 | +1,000 |
| E002 | O100 | refund | 2026-12-03 14:00 | −300 |

退款事件至少要有 `event_id`、`order_id`、`event_time`、`refund_amount`、`currency`，以及指回原始交易的參照；沒有 `order_id` 就無法歸屬，也無法做「退款金額不得大於購買金額」的品質檢查。

接著是歸屬日期，這是要請業務方決定的問題：

| 歸屬方式 | 12/01 的淨 GMV | 12/03 的淨 GMV | 優點 | 代價 |
|---|---:|---:|---|---|
| 依**退款日** | 1,000（不變） | −300 | 已結算的日期不會再變，符合會計慣例 | 單日數字可能為負，cohort 分析不準 |
| 依**購買日** | 700（被改寫） | 0 | 每筆訂單的最終價值正確 | 歷史數字會一直變動，報表需標示版本 |

```sql
-- Net GMV by refund date: closed days never change
-- (refund amounts are stored as negative numbers)
SELECT CAST(event_time AS DATE) AS day,
       SUM(amount)              AS net_gmv
FROM silver_orders
WHERE event_type IN ('purchase', 'refund')
GROUP BY 1;

-- Net GMV by purchase date: join refunds back to their order's day
SELECT p.purchase_day AS day,
       SUM(p.amount) + COALESCE(SUM(r.amount), 0) AS net_gmv
FROM (SELECT order_id, CAST(event_time AS DATE) AS purchase_day, amount
      FROM silver_orders WHERE event_type = 'purchase') p
LEFT JOIN (SELECT order_id, sum(amount) AS amount
           FROM silver_orders WHERE event_type = 'refund'
           GROUP BY order_id) r USING (order_id)
GROUP BY 1;
```

> **候選人**：「我會建議財務報表依退款日歸屬，讓已結算的月份不變；產品分析另外提供依購買日歸屬的版本。兩者都從同一份 Silver 帳本計算，只是 GROUP BY 不同。另外 gross GMV 與 net GMV 要分開命名，部分退款、全額退款、chargeback 是否扣除，都要寫進指標定義。」

### 7.3 修正歷史聚合：覆寫，不要累加

依購買日歸屬時，12/03 到達的退款會改變 12/01 的數字。修正的方式是**重算受影響的分區並覆寫**，而不是把差額加上去：

```
 wrong:  gold[12/01] = gold[12/01] + delta        ← retry → double count
 right:  gold[12/01] = recompute(silver[12/01])   ← retry → same result
```

累加在第一次執行時看起來正確，但只要重試一次就會重複扣款；覆寫則天生冪等。這是 [Part 6](/posts/de-system-design-interview-part6-idempotency-rerun-backfill-zh/) 的核心原則，在營收資料上代價特別高。每次覆寫還要記錄 `processing_version` 與新舊數字的差異，讓財務可以追溯「這個數字為什麼變了」。

---

## 八、症狀 → 診斷

| 你看到的訊號 | 可能原因 | 去哪裡看 |
|---|---|---|
| Athena 算出的筆數比 Spark 多，Spark 自己讀卻正確 | Athena 直接列目錄，讀到 file sink 未提交或重跑的檔案 | 對照 `_spark_metadata` 的檔案清單與 S3 實際檔案 |
| Kafka B 的筆數略多於 S3，差異集中在某幾個時段 | Spark 在寫完 B、寫 commit log 前 crash，batch 重跑 | Driver 重啟時間、`commits/` 缺漏的 batchId |
| 重建 checkpoint 後，Silver 少了一段資料 | Delta 的 `txnVersion` 從 0 重新開始，被誤判為已寫過 | 表的交易紀錄中 `txnAppId` 的最大版本 |
| Executor OOM，發生在流量尖峰 | 去重 state 在記憶體 state store 中成長 | State 運算子的 `numRowsTotal`、`memoryUsedBytes` |
| `numRowsDroppedByWatermark` 持續大於 0 | 晚到事件超過 watermark，去重或視窗聚合把它丟了 | 晚到分佈；決定拉長 watermark 或交給批次重建 |
| 某天的淨 GMV 為負數 | 依退款日歸屬，且當天退款大於購買（例如促銷後） | 指標定義；確認不是退款重複計算 |
| 重跑回補後 GMV 變成兩倍 | 回補用累加而不是覆寫 | 回補 job 的寫入模式 |

---

## 九、為什麼選 X 不選 Y

| 決定 | 選 X 的理由 | 不選 Y 的理由 | 翻轉條件 |
|---|---|---|---|
| at-least-once + 冪等 sink vs 分散式交易 | 每個 sink 用自己最便宜的冪等方式，元件獨立 | Spark 與 S3、Kafka、ClickHouse 之間沒有共同 coordinator | 全部輸入輸出都在 Kafka 內時，Kafka transactions 很划算 |
| 每個 job 單一 sink vs 一個 job 寫兩個 sink | 失敗與重放互不影響 | 順序寫入不是原子，必然出現單邊成功 | 兩個 sink 是同一個交易系統（同一個資料庫的兩張表） |
| 表格式 + `batchId` vs 內建 file sink | 所有讀取引擎都看到一致的提交 | file sink 的保證只對讀 `_spark_metadata` 的 Spark 成立 | 下游只有 Spark，且不需要 MERGE 或 compaction |
| `event_id` vs `event_id + user_id + event_type` | 身分清楚，ID 衝突會被當成 bug 偵測 | 多加欄位會把 producer bug 當成合法資料 | 多個 producer 的 ID 空間會重疊時，用 `(source_id, event_id)` |
| Bronze 依到達日 + 每日重建 vs 另建 late topic | 不漏任何事件，不需要額外元件 | 另一個 topic 多一個要監控的失敗點 | 晚到資料需要小時內反映到 finalized 數字 |
| 退款依退款日歸屬 vs 依購買日 | 已結算日期不變，符合會計慣例 | 改寫歷史需要版本化報表 | 產品 cohort 與 LTV 分析需要訂單的最終價值 |

---

## 十、系統效應與系列導航

| 指標 | 第一反應的設計 | 更好的回答 |
|---|---|---|
| Crash 後 S3 重複率 | 每次 crash 重複一個 batch（約 1 萬筆） | 0（`batchId` 冪等） |
| S3 與 Kafka B 不一致 | 常態，且沒人知道 | 各自重放，由對帳發現殘餘差異 |
| 串流去重的覆蓋率 | 誤以為 100% | 明確為 watermark 內的 99.9%，其餘由 Silver 處理 |
| 去重 state | 不設上限，尖峰 OOM | 1 小時約 18 GB，RocksDB |
| 晚到事件 | 被視窗聚合靜默丟棄 | 全部進 Bronze，每日只重建受影響日期 |
| 退款後 GMV | 定義不清、重試會重複扣 | 帳本加總、歸屬規則明確、覆寫冪等 |

**本篇重點**

- Checkpoint 恢復進度、冪等防止重複、對帳發現不一致——三者回答不同的問題，缺一不可。
- 重啟會不會重跑，取決於 commit log 有沒有那個 batch；重跑時讀的是同一段 offset，所以 `batchId` 可以當冪等鍵。
- 兩個系統沒有共同的交易邊界，調整寫入順序不會產生原子性；改成每個 job 單一 sink、從可重放的 source 各自消費。
- 去重先定義事件身分；串流去重受 watermark 限制，精確去重放在批次的 Silver。
- 退款用不可變帳本處理，歸屬日期是業務決定；修正歷史用覆寫，永遠不要累加。

下一篇 [Part 18](/posts/de-system-design-interview-part18-ecommerce-serving-consistency-backfill-schema-zh/) 處理最後三個回合：要不要保留原始資料、三個月前的 GMV 算錯了怎麼回補、S3 Gold 寫成功但 ClickHouse 逾時怎麼辦，以及 schema 變了怎麼不弄壞管線。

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
- **Part 17：電商即時分析追問演練（二）——Checkpoint、雙寫與事件正確性**（本篇）
- [Part 18：電商即時分析追問演練（三）——服務層一致性、回補與 Schema 演進](/posts/de-system-design-interview-part18-ecommerce-serving-consistency-backfill-schema-zh/)
- [Part 19：冪等 Upsert——五個前提與八種寫法](/posts/de-system-design-interview-part19-idempotent-upsert-patterns-zh/)
- [Part 20：同步、非同步與半同步複寫——什麼時候才算寫入成功](/posts/de-system-design-interview-part20-sync-async-semi-sync-replication-zh/)
- [Part 21：CAP 與 PACELC——別急著替資料倉儲貼 CP 或 AP 標籤](/posts/de-system-design-interview-part21-cap-pacelc-data-systems-zh/)
- [Part 22：Avro、Parquet 與 ORC——依讀寫模式選檔案格式](/posts/de-system-design-interview-part22-avro-parquet-orc-file-formats-zh/)
- [Part 23：增量更新——擷取、套用與水位線](/posts/de-system-design-interview-part23-incremental-load-cdc-watermark-zh/)

**延伸閱讀**

- Apache Spark 文件：Structured Streaming Programming Guide — Recovering from Failures with Checkpointing、Streaming Deduplication、Handling Late Data and Watermarking
- Delta Lake 文件：Idempotent table writes in foreachBatch（`txnAppId` / `txnVersion`）
- Apache Kafka 文件：Producer configs — `enable.idempotence`、`acks`；Broker configs — `min.insync.replicas`
- Apache Iceberg 文件：Spark Writes — `snapshot-property` 寫入選項
