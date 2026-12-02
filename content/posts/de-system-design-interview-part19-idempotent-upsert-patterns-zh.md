---
title: "DE 系統設計面試指南 Part 19：冪等 Upsert——五個前提與八種寫法"
date: 2026-12-02T07:00:00+08:00
draft: false
weight: 19
description: "「重試的時候怎麼不重複？」答案不是一句 ON CONFLICT。本篇拆開冪等 Upsert 的五個前提（穩定的鍵、批次內去重、版本守衛、確定性轉換、原子提交），逐一比較 MERGE、ON CONFLICT、Delete+Insert、分區覆寫、重建切換、條件寫入、追加後合併與批次帳本八種寫法，以及各自在什麼情況下會失效。"
categories: ["all", "engineering", "architecture"]
tags: ["RKK", "Interview", "Data Engineering", "System Design", "Idempotency", "Upsert", "MERGE", "Delta Lake", "ClickHouse", "PostgreSQL", "Eventual Consistency"]
authors: ["yen"]
readTime: "12 min"
series: ["de-system-design-interview"]
---

> 多數人被問「重試怎麼不重複」，會回答「用 Upsert，主鍵衝突就更新」。  
> 面試官接著問：「同一批裡有兩筆 1001 呢？上週的批次重跑，把今天的狀態蓋回去呢？」  
> Upsert 只是一個語法；**冪等**是五個前提一起成立的結果，少一個，重跑就會悄悄改錯資料。  
> 能說出每一種寫法**在什麼條件下會失效**，才是這一題的分數。

[Part 6](/posts/de-system-design-interview-part6-idempotency-rerun-backfill-zh/) 從「重跑結果一樣嗎」的角度談冪等與回補，[Part 18](/posts/de-system-design-interview-part18-ecommerce-serving-consistency-backfill-schema-zh/) 用它解決 S3 Gold 與 ClickHouse 的一致性。Part 19 到 Part 23 是五個常被**單獨拿出來追問**的核心概念專題，本篇是第一個：把冪等 Upsert 拆到語法層級，看清楚每一種寫法保證了什麼、沒保證什麼。

---

## 面試情境

> **面試官**：「你的 Spark 管線把訂單狀態寫進下游表。任務失敗會自動重試，Kafka 是至少一次投遞，偶爾也要回補上個月的資料。你會怎麼寫入，才能保證不管重跑幾次，結果都一樣？下游如果是 ClickHouse 而不是 PostgreSQL，答案會變嗎？」

這題有三層：先定義冪等、再說明 Upsert 為什麼不等於冪等、最後依下游引擎選寫法。

---

## 一、核心問題：Upsert 是語法，冪等是性質

兩個詞常被混在一起，先分開：

- **Upsert**：依主鍵判斷，資料存在就 UPDATE，不存在就 INSERT。它描述的是**一次寫入做什麼**。
- **冪等（idempotent）**：同一批輸入執行一次或 N 次，目標表的最終狀態完全相同，也就是 `f(f(x)) = f(x)`。它描述的是**重複執行的結果**。

用 PostgreSQL 寫一筆訂單：

```sql
INSERT INTO orders (order_id, status, amount)
VALUES (1001, 'paid', 500)
ON CONFLICT (order_id) DO UPDATE
SET status = EXCLUDED.status,
    amount = EXCLUDED.amount;
```

這一句重跑三次，`orders` 裡仍然只有一筆 `1001 / paid / 500`，所以它是冪等的。但只要把 SET 改成 `amount = orders.amount + EXCLUDED.amount`，語法一樣是 Upsert，重跑三次金額就變成 1,500。**冪等取決於「寫進去的是最終值還是增量」，不取決於用了哪個關鍵字。**

為什麼資料管線一定要冪等？因為重複執行不是例外，是常態：

```
重複執行的來源                        沒有冪等時的後果
──────────────────────────────────────────────────────────
Spark task 失敗重試                    同一批寫兩次 → 筆數膨脹
Kafka 至少一次投遞（at-least-once）    同一事件消費兩次 → 金額重複
Streaming 重啟、checkpoint 回退        已寫過的 micro-batch 重放
排程重跑、人工回補                      舊批次覆蓋新狀態
寫入逾時但其實已成功                    「失敗」重試造成重複
```

最後一列最容易被忽略：客戶端看到逾時，不代表伺服器沒寫入。只要系統之間沒有共享交易，「不確定有沒有寫成功」就一定會發生，唯一安全的對策是讓重寫無害。

---

## 二、冪等 Upsert 的五個前提

不論下游是哪一種引擎，下面五件事都要成立。面試時先講這張表，後面選寫法才有依據。

| 前提 | 說明 | 沒做到會怎樣 |
|---|---|---|
| **1. 穩定的業務鍵** | 用自然鍵或由業務欄位算出的確定性雜湊，不用隨機 UUID 或自增 ID | 每次重跑產生新的鍵，Upsert 永遠走 INSERT，變成重複資料 |
| **2. 批次內去重** | 同一批中同一個鍵只留一筆（取最新版本） | MERGE 報錯，或結果取決於處理順序 |
| **3. 版本守衛** | 用 `version`、`updated_at` 或來源 LSN 比較，只讓較新的資料覆蓋 | 亂序或重跑舊批次時，舊值蓋掉新值 |
| **4. 確定性轉換** | 業務欄位不用 `now()`、`random()`、`uuid()` | 每次執行算出不同的值，重跑結果不同 |
| **5. 原子提交** | 一批要嘛全部生效，要嘛全部不生效 | 寫到一半失敗，重跑前讀者已看到半套資料 |

### 2.1 版本守衛為什麼必要

假設同一筆訂單有兩個事件：

| 事件 | order_id | status | event_version |
|---|---|---|---|
| E1 | 1001 | pending | 1 |
| E2 | 1001 | paid | 2 |

如果處理順序變成 E2 → E1，沒有守衛的 Upsert 會先寫 `paid`，再被晚到的 E1 改回 `pending`。每一次寫入本身都是冪等的，但結果是錯的。加上一個條件就能擋住：

```sql
INSERT INTO orders (order_id, status, event_version)
VALUES (1001, 'pending', 1)
ON CONFLICT (order_id) DO UPDATE
SET status        = EXCLUDED.status,
    event_version = EXCLUDED.event_version
WHERE EXCLUDED.event_version > orders.event_version;
```

條件不成立時，PostgreSQL 不會報錯，只是這一列不更新（影響 0 列）。注意比較用的是嚴格的 `>`：同一個版本重放時什麼都不做，這正是冪等需要的行為。

### 2.2 版本從哪裡來

版本欄位要能**反映來源的提交順序**，可靠程度由高到低：

```
來源 LSN / binlog 位置    ── 資料庫提交順序，最可靠（CDC 才拿得到）
業務版本號（每次 +1）     ── 由應用程式維護，可靠但要有紀律
updated_at               ── 常見，但有時鐘偏差、精度不足、同毫秒多筆
Kafka offset             ── 只在同一個 partition 內有序，跨 partition 不可比
處理時間（now()）         ── 不能用：重跑時會產生「更新」的假版本
```

`updated_at` 精度不足時，用 `(updated_at, lsn)` 這樣的組合當版本，讓平手也有確定的勝出者。注意**整個組合都要存進目標表，並在守衛裡整組比較**：批次內用 `(updated_at, lsn)` 排序、守衛卻只比 `updated_at`，同一毫秒的兩筆更新若分在兩個批次，較新的那筆會被擋下。

---

## 三、八種寫法

### 做法一：MERGE + 批次內去重 + 版本守衛

**適用：** Delta Lake、Iceberg、Snowflake、BigQuery、Databricks、Redshift 等支援 `MERGE` 的倉儲與表格式。

```sql
MERGE INTO silver.customers t
USING (
  -- ① 批次內去重：每個鍵只留最新一筆
  SELECT * FROM (
    SELECT *,
           ROW_NUMBER() OVER (PARTITION BY customer_id
                              ORDER BY updated_at DESC, lsn DESC) AS rn
    FROM staging.customers_delta
  ) WHERE rn = 1
) s
ON t.customer_id = s.customer_id
-- ② 版本守衛：(updated_at, lsn) 整組比較，只讓較新的版本生效
WHEN MATCHED AND (s.updated_at > t.updated_at
              OR (s.updated_at = t.updated_at AND s.lsn > t.lsn))
  THEN UPDATE SET
    name       = s.name,
    is_deleted = (s.op = 'D'),   -- ③ 刪除寫成墓碑，不真的刪掉
    updated_at = s.updated_at,
    lsn        = s.lsn
WHEN NOT MATCHED
  THEN INSERT (customer_id, name, is_deleted, updated_at, lsn)
       VALUES (s.customer_id, s.name, s.op = 'D', s.updated_at, s.lsn);
```

| 優點 | 缺點與失效條件 |
|---|---|
| 一個語句處理新增、更新、刪除 | 來源同一鍵有多筆時會報錯（Delta：multiple source rows matched），**一定要先去重** |
| 表格式與倉儲都提供整批原子性 | 大表 MERGE 要掃描目標表；`ON` 條件加上分區欄位才能裁剪 |
| 有版本守衛，重跑與亂序都安全 | Copy-on-write 模式下只改一列也要重寫整個檔案（寫入放大） |
| 主流平台都支援 | 多個寫入端同時 MERGE 同一張表，改到的檔案重疊時會提交衝突，需要重試 |

**為什麼刪除要寫成墓碑：** 如果真的刪掉這一列，目標表就不再記得它的版本。之後再收到一筆**更舊**的 INSERT 事件，它會走 `WHEN NOT MATCHED` 被插回來（資料「復活」）。保留一列 `is_deleted = true` 加上版本，舊事件就仍然會被守衛擋下。讀者透過 `WHERE NOT is_deleted` 的視圖查詢；墓碑可以在超過最大可能延遲之後再清除。

### 做法二：INSERT … ON CONFLICT（OLTP 資料庫）

**適用：** PostgreSQL、SQLite、CockroachDB；MySQL 對應語法是 `ON DUPLICATE KEY UPDATE`。

PostgreSQL 的寫法如 2.1 節。MySQL 沒有 `WHERE` 子句，守衛要寫進每一個欄位：

```sql
-- MySQL 8.0.19+：用列別名取代已棄用的 VALUES()
INSERT INTO customers (customer_id, name, updated_at)
VALUES (:id, :name, :updated_at) AS new
ON DUPLICATE KEY UPDATE
  name       = IF(new.updated_at > customers.updated_at,
                  new.name, customers.name),
  updated_at = GREATEST(customers.updated_at, new.updated_at);
-- MySQL 由左到右套用賦值，後面的式子看到的是已更新的值：
-- 用來比較的 updated_at 必須放在最後一個更新
```

| 優點 | 缺點與失效條件 |
|---|---|
| 單列原子性，資料庫原生支援 | 需要唯一索引或主鍵 |
| 延遲低，適合串流 sink 與 API | 大量資料時，效率不如一次批次 MERGE |
| PostgreSQL 可用 `WHERE` 做版本守衛 | 同一個 INSERT 的 VALUES 內有重複鍵時，PostgreSQL 會報錯（cannot affect row a second time） |
| | MySQL 的守衛寫法繞，欄位順序錯了就靜默出錯 |

### 做法三：交易內 Delete + Insert

先刪掉這批鍵的資料，再整批插入，包在同一個交易中：

```sql
BEGIN;
DELETE FROM dw.orders
WHERE order_id IN (SELECT order_id FROM staging.orders_batch_dedup);
INSERT INTO dw.orders SELECT * FROM staging.orders_batch_dedup;
COMMIT;
```

| 優點 | 缺點與失效條件 |
|---|---|
| 不支援 MERGE 的引擎也能做 | **必須在交易內**，否則讀者會看到「已刪、未插」的中間狀態 |
| 邏輯簡單，重跑結果相同 | **沒有版本守衛**：重跑上週的批次，會用舊值覆蓋新值 |
| 適合「以這一批為準」的情境 | 大量刪除會留下死列，需要 VACUUM；鎖與索引成本比單一 Upsert 高 |

### 做法四：分區覆寫（Partition Overwrite）

不逐列比對，直接用重算的結果**取代整個分區**：

```sql
-- Spark / Hive（Spark 需設定 spark.sql.sources.partitionOverwriteMode=dynamic
-- 或像這樣明確指定分區，否則可能覆寫整張表）
INSERT OVERWRITE TABLE gold.daily_sales PARTITION (dt = '2026-12-01')
SELECT ... FROM silver.orders WHERE dt = '2026-12-01';
```

```python
# Delta：用 replaceWhere 只取代指定範圍
(df.write.format("delta").mode("overwrite")
   .option("replaceWhere", "dt >= '2026-11-28' AND dt <= '2026-12-01'")
   .saveAsTable("gold.daily_sales"))
```

| 優點 | 缺點與失效條件 |
|---|---|
| **天生冪等**：輸出只取決於輸入分區 | 必須能從完整來源重算整個分區 |
| 回補最簡單：重跑那一天即可 | 只改一列也要重寫整個分區 |
| 不需要主鍵，也不用比對版本 | 同一個鍵會跨分區更新的資料（維度表）不適用 |

這是 Gold 層彙總表的首選。它的前提只有一個：**分區的上游輸入是完整而且固定的**。上游晚到資料還在進來時，重算出的分區會變，這時要搭配回溯視窗（見 [Part 23](/posts/de-system-design-interview-part23-incremental-load-cdc-watermark-zh/)）。

### 做法五：整表重建 + 原子切換

建一張完整的新表，驗證通過後再原子性地切換：

```sql
CREATE OR REPLACE TABLE dim_product_new AS SELECT ... ;
-- 資料品質檢查通過後
ALTER TABLE dim_product SWAP WITH dim_product_new;   -- Snowflake
-- 其他引擎：改 view 指向、交換表名，或 Iceberg 的 branch 發布
```

結果完全確定，也天然支援「寫入 → 稽核 → 發布」（write-audit-publish）；代價是成本隨整表大小成長，只適合小型維度表或每天全量重建的對照表。

### 做法六：條件寫入 / 最後寫入者勝（KV 與 NoSQL）

KV 儲存沒有 MERGE，靠**條件式寫入**或**寫入時間戳**讓舊版本失效：

```python
# DynamoDB：只在版本較新時寫入（put_item 會整筆取代）
table.put_item(
    Item={"pk": "user#123", "name": "Alice", "version": 42},
    ConditionExpression="attribute_not_exists(pk) OR version < :v",
    ExpressionAttributeValues={":v": 42},
)
# 條件不成立時拋出 ConditionalCheckFailedException：視為「已處理過」，忽略即可
```

```sql
-- Cassandra：用事件時間（微秒）當寫入時間戳，而不是處理時間
INSERT INTO users (id, name) VALUES (123, 'Alice')
USING TIMESTAMP 1764633600000000;
```

| 優點 | 缺點與失效條件 |
|---|---|
| 單筆原子性，延遲極低 | 只適用單一鍵的操作，沒有跨鍵交易 |
| 天然處理亂序與重複投遞 | 需要可靠的版本號或事件時間 |
| 適合串流 sink、線上特徵庫 | Cassandra 時間戳相同時，刪除優先、其次比較值的位元組大小，結果不直觀 |

### 做法七：只追加 + 合併或讀取時去重

不在寫入時 Upsert，而是把每個版本都追加進去，由引擎在背景合併，或在查詢時取最新版本。這是 ClickHouse 的主流做法，因為 MergeTree 家族不像 PostgreSQL 那樣就地更新資料列：

```sql
CREATE TABLE customers (
  customer_id UInt64,
  name        String,
  version     UInt64,
  is_deleted  UInt8
) ENGINE = ReplacingMergeTree(version, is_deleted)
ORDER BY customer_id;

-- 背景合併前可能同時存在多個版本；需要精確結果時：
SELECT * FROM customers FINAL
WHERE customer_id = 123 AND is_deleted = 0;

-- 或在查詢時依版本取最新值。name 和刪除旗標要取自同一個最新版本，
-- 再排除已刪除的鍵；先過濾 is_deleted 會讓較舊的版本浮上來
SELECT customer_id, name
FROM (
  SELECT customer_id,
         argMax(name, version)       AS name,
         argMax(is_deleted, version) AS is_deleted
  FROM customers
  GROUP BY customer_id
)
WHERE is_deleted = 0;
```

幾個常被問到的細節：

- `ORDER BY` 是 ClickHouse 的排序鍵，**不是唯一約束**；兩筆相同鍵的資料都會被接受。
- 去重只發生在**同一個分區**內的背景合併，時間不保證；`FINAL` 會在查詢時合併，有額外成本。
- `ALTER TABLE … UPDATE` 是重寫資料片段的 mutation，不適合高頻、即時的更新。
- 同類設計：Hudi 的 `precombine.field`、Paimon 主鍵表、StarRocks 主鍵模型。

| 優點 | 缺點與失效條件 |
|---|---|
| 寫入最快，重複寫入完全無害 | 合併是**最終一致**：查詢可能看到多個版本 |
| 寫入前不必先讀取目標表 | 查詢要加 `FINAL` 或改寫成 `argMax`，成本較高 |
| 適合高頻、串流寫入 | 版本欄位錯了，合併就會保留錯的那一筆 |
| | **不保留歷史**：背景合併後同一個鍵只剩最新版本；需要稽核歷史，另建只追加的歷史表 |

### 做法八：批次 ID 帳本（冪等鍵）

前七種讓「寫入動作」冪等；這一種讓「整個批次」冪等：記錄哪些批次已經處理過，和資料寫入**放在同一個交易**中。即使寫入本身是 append 或累加，整體也不會重複。

```sql
-- etl_batch_log 以 (pipeline, batch_id) 為主鍵
BEGIN;
INSERT INTO etl_batch_log (pipeline, batch_id, processed_at)
VALUES ('orders', :batch_id, now());
-- 主鍵衝突 → 這批已處理過：ROLLBACK 並跳過
INSERT INTO dw.order_events SELECT ... ;   -- 或 MERGE
COMMIT;
```

先寫帳本、靠主鍵擋重複，比「先 SELECT 檢查再寫入」安全：後者在兩個重試同時執行時，兩邊都可能檢查到「沒處理過」。

Spark Structured Streaming 寫 Delta 時有內建的版本：

```python
def write_batch(batch_df, batch_id):
    (batch_df.write.format("delta")
        .option("txnAppId", "orders_pipeline_v1")  # 同一個 checkpoint 內固定
        .option("txnVersion", batch_id)  # (appId, version) 已提交過就跳過
        .mode("append")
        .saveAsTable("silver.orders"))

(stream.writeStream
    .foreachBatch(write_batch)
    .option("checkpointLocation", "s3://chk/orders/")
    .start())
```

| 優點 | 缺點與失效條件 |
|---|---|
| 寫入動作不冪等時，整體仍然冪等 | 帳本與資料**必須在同一個交易**，否則毫無作用 |
| | 換新的 checkpoint 時 `batch_id` 會從 0 重算，`txnAppId` 必須跟著換，否則新資料會被當成已提交而略過；新 checkpoint 會不會重放舊輸入，要另外規劃 |
| 適合串流 micro-batch 與訊息消費 | 批次 ID 必須是確定性的：重跑要得到同一個 ID |
| Flink 兩階段提交、Kafka 交易是同樣原理 | 重跑時輸入資料變了（例如修正錯誤），會被誤判為「已處理過」而跳過 |

最後一列是回補時的陷阱。要修正一個已處理的批次，**光換一個新的批次 ID 不夠**：原批次的效果還在，修正後的批次會疊加上去，append 變成重複、累加變成加兩次。必須搭配能撤銷原效果的寫法：在同一個交易內刪掉原批次寫入的列再寫入（列上要記 `batch_id`）、寫一筆沖銷紀錄，或改用做法四重寫整個分區。

---

## 四、跨系統時：用冪等取代分散式交易

[Part 18](/posts/de-system-design-interview-part18-ecommerce-serving-consistency-backfill-schema-zh/) 的情境是 Spark 同時寫 S3 Gold 和 ClickHouse。兩個系統沒有共享交易，可能出現這樣的時間線：

```
時間        S3 Gold        ClickHouse
──────────────────────────────────────────
10:00:00    尚未寫入        尚未寫入
10:00:01    寫入成功        尚未寫入
10:00:02    已存在          逾時（實際可能已寫入）
10:00:03    已存在          重試
10:00:04    已存在          寫入成功  ← 冪等寫入：重試無害
```

在 10:00:02 到 10:00:04 之間，兩邊不一致。有兩種處理方式：

```
方式 A：分散式交易（2PC）            方式 B：冪等寫入 + 對帳
┌──────────────┐                    ┌──────────────┐
│ Coordinator  │                    │ Spark        │
└──┬────────┬──┘                    └──┬────────┬──┘
   │prepare │prepare                   │upsert  │upsert（失敗就重試）
   ▼        ▼                          ▼        ▼
┌─────┐  ┌──────┐                   ┌─────┐  ┌──────┐
│ S3  │  │ CH   │                   │ S3  │  │ CH   │
└─────┘  └──────┘                   └──┬──┘  └──┬───┘
兩邊都要支援 prepare/commit；          │        │
S3 與 ClickHouse 都不支援              └──對帳──┘ 定期比對筆數與加總
```

方式 A 在這組系統上根本做不到；即使做得到，每次寫入都要等兩邊協調。方式 B 接受**幾秒鐘的不一致**，換來簡單的架構與安全的重試，再用對帳補上「漏寫」這個重試無法發現的缺口：

| 步驟 | 作用 |
|---|---|
| 先寫 source of truth（S3 Gold） | 確定以誰為準 |
| 再寫衍生系統（ClickHouse） | 失敗就重試 |
| 冪等寫入 | 讓重試不產生重複 |
| 定期對帳 | 找出重試也救不回來的漏寫與版本衝突 |

這個取捨適不適合，取決於業務能不能接受短暫的不一致：

| 情境 | 冪等寫入 + 最終一致 |
|---|---|
| 分析看板、資料倉儲、S3 → ClickHouse 同步 | 適合 |
| 財務餘額、庫存扣減 | 不夠：需要交易、事件帳本與嚴格去重，不能只靠 Upsert |
| 即時交易授權 | 不適合：決策當下就必須正確 |

---

## 五、八個常見陷阱

**1. 非確定性的代理鍵**

```sql
-- ❌ 每次重跑都產生新的鍵
SELECT uuid() AS customer_sk, ...
-- ✅ 用業務鍵雜湊出確定性的鍵，而且編碼不能有歧義：
--    JSON 陣列會轉義分隔符號，NULL 也有明確的表示
SELECT sha2(to_json(array(source_system,
                          CAST(customer_id AS STRING))), 256)
         AS customer_sk, ...
-- ❌ concat_ws('||', a, b)：('a||b','c') 與 ('a','b||c') 得到同一個字串，
--    而且 concat_ws 會直接略過 NULL
```

**2. 累加不是冪等的。** `balance = balance + :amount` 重跑一次就多加一次。改成寫入最終值（加版本守衛），或把每筆變動寫進事件帳本，再從帳本加總。

**3. 沒有版本守衛。** 重跑上週的批次，用舊值蓋掉今天的新值。

**4. 批次內重複鍵。** 寫入前一定要用 `ROW_NUMBER()` 去重，排序要確定（`updated_at DESC, lsn DESC`），不然平手時結果隨機。

**5. `now()` 稽核欄位。** `loaded_at = now()` 每次重跑都會變。只當稽核用途可以接受，但不能拿來判斷版本或驅動業務邏輯。

**6. SCD Type 2 重跑產生多餘版本。** 資料沒變，重跑卻又關閉舊版本、插入新版本。用整列雜湊比較，只在內容真的變了才產生新版本：

```sql
WHEN MATCHED AND t.is_current AND t.row_hash <> s.row_hash THEN ...
```

**7. 刪除。** 時間戳式增量抓不到硬刪除，要靠 CDC 的 `op = 'D'` 或軟刪除旗標；刪除也要有版本守衛，避免較舊的刪除事件誤刪了之後重新建立的資料。

**8. 平行寫入衝突。** Delta 與 Iceberg 用樂觀並行控制，兩個任務同時 MERGE 同一張表，若改到的檔案或分區重疊，後提交的會因衝突而失敗（各自改不同分區時可以都成功）。讓不同任務寫不同分區，或由單一寫入端負責，並為衝突設定自動重試。

---

## 六、怎麼選

| 情境 | 建議寫法 |
|---|---|
| Lakehouse Silver 層、維度表（Delta / Iceberg） | **做法一**：MERGE + 去重 + 版本守衛 |
| 依日期分區的事實表、Gold 彙總表 | **做法四**：分區覆寫，最簡單也最安全 |
| 小型對照表、每天全量 | **做法五**：重建 + 原子切換 |
| PostgreSQL / MySQL 當目標 | **做法二**：ON CONFLICT + 版本條件 |
| DynamoDB、Cassandra、線上特徵庫 | **做法六**：條件寫入或事件時間戳 |
| ClickHouse 等高頻寫入的 OLAP | **做法七**：ReplacingMergeTree，加上插入去重 |
| Spark foreachBatch、Kafka 消費 | **做法八**：批次 ID 帳本，搭配做法一 |
| 不支援 MERGE 的舊系統 | **做法三**：交易內 Delete + Insert |

實務上通常是幾種組合在一起，各層用它最便宜的那一種：

```
來源（可能重複、亂序、晚到）
   │
   ▼  批次內去重：ROW_NUMBER() OVER (PARTITION BY key ORDER BY version DESC)
Staging
   │
   ▼  MERGE + 版本守衛 + 墓碑（做法一）
   │  串流時再加 txnAppId / txnVersion（做法八）
Silver
   │
   ▼  分區覆寫：每次重算最近 N 天（做法四）
Gold
   │
   ▼  ReplacingMergeTree + 插入去重（做法七）
ClickHouse（服務層，可從 Gold 重建）
```

---

## 七、為什麼選 X 不選 Y

| 選擇 | 選 X 的理由 | 不選 Y 的理由 | 什麼時候改選 Y |
|---|---|---|---|
| 冪等寫入 vs 分散式交易 | 重試安全、各系統獨立、不需要協調者 | 2PC 需要兩邊都支援 prepare；S3 與 ClickHouse 都不支援，延遲也高 | 業務不能接受任何短暫不一致，且所有參與者都在同一個交易型資料庫內 |
| 分區覆寫 vs MERGE | 天生冪等、不需要主鍵、回補簡單 | MERGE 要去重與版本守衛，寫錯條件就靜默出錯 | 變動分散在上百個分區，或同一個鍵會跨分區更新 |
| 嚴格 `>` 守衛 vs `>=` | 同版本重放什麼都不做，結果穩定 | `>=` 讓同版本重寫一次，若內容不同（同毫秒兩筆）結果取決於順序 | 幾乎不需要；同一個時間戳可能有多筆變動時兩者都不夠，要把 LSN 之類的序號加進版本一起比較 |
| 追加後合併 vs 寫入時 Upsert（ClickHouse） | MergeTree 擅長大批追加，合併在背景完成 | 用 mutation 模擬 Upsert 會重寫資料片段，頻繁執行會拖垮叢集 | 更新極少、但每次都要立即反映，例如偶爾修正一筆 |
| 帳本先寫 vs 先 SELECT 再寫 | 主鍵約束在交易內擋重複，沒有競態 | 先檢查再寫，兩個同時重試的任務都會通過檢查 | 永遠只有單一寫入端，而且由排程器保證不重疊 |

---

## 八、系統效應

| 指標 | 只用 INSERT | 用 Upsert，沒有守衛與去重 | 五個前提都成立 |
|---|---|---|---|
| 重試一次後的筆數 | 翻倍 | 正確 | 正確 |
| 晚到的舊事件 | 多一筆舊資料 | 蓋掉新狀態 | 被守衛擋下 |
| 回補上週資料 | 重複 | 舊值覆蓋新值 | 只更新真的較新的列 |
| 同批有重複鍵 | 重複 | MERGE 報錯或結果隨機 | 去重後確定 |
| 下游是否需要額外去重查詢 | 需要（`argMax` / `GROUP BY`） | 不一定 | 只有 ClickHouse 的合併前視窗需要 |

一句話總結：冪等 Upsert 的關鍵是**穩定的鍵、批次內去重、版本守衛、確定性轉換、原子提交**。能用分區覆寫就優先用，因為它天生冪等；需要逐列更新時用加了版本條件的 MERGE；串流或至少一次投遞的情境，再加上批次帳本。

---

## 系列導航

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
- [Part 18：電商即時分析追問演練（三）——服務層一致性、回補與 Schema 演進](/posts/de-system-design-interview-part18-ecommerce-serving-consistency-backfill-schema-zh/)
- **Part 19：冪等 Upsert——五個前提與八種寫法**（本篇）
- [Part 20：同步、非同步與半同步複寫——什麼時候才算寫入成功](/posts/de-system-design-interview-part20-sync-async-semi-sync-replication-zh/)
- [Part 21：CAP 與 PACELC——別急著替資料倉儲貼 CP 或 AP 標籤](/posts/de-system-design-interview-part21-cap-pacelc-data-systems-zh/)
- [Part 22：Avro、Parquet 與 ORC——依讀寫模式選檔案格式](/posts/de-system-design-interview-part22-avro-parquet-orc-file-formats-zh/)
- [Part 23：增量更新——擷取、套用與水位線](/posts/de-system-design-interview-part23-incremental-load-cdc-watermark-zh/)

**延伸閱讀**

- PostgreSQL 文件：INSERT — ON CONFLICT Clause
- MySQL 文件：INSERT … ON DUPLICATE KEY UPDATE Statement
- Delta Lake 文件：Upsert into a table using merge；Idempotent table writes in foreachBatch
- ClickHouse 文件：ReplacingMergeTree；Deduplicating Inserts on Retries
- Amazon DynamoDB 文件：Condition expressions
