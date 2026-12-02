---
title: "DE 系統設計面試指南 Part 23：增量更新——擷取、套用與水位線"
date: 2026-12-02T07:40:00+08:00
draft: false
weight: 23
description: "增量更新要回答兩個問題：怎麼找出變動的資料，以及怎麼把變動安全地寫進目標表。本篇比較時間戳水位線、自增 ID、日誌式 CDC、觸發器、平台內建變動追蹤、快照比對與檔案到達七種擷取方式，說明長交易漏資料、硬刪除、水位線更新時機等常見陷阱，並示範 dbt、Airflow 與 Spark 的實作。"
categories: ["all", "engineering", "architecture"]
tags: ["RKK", "Interview", "Data Engineering", "System Design", "Incremental Load", "CDC", "Watermark", "Batch Pipeline", "dbt", "Airflow", "Delta Lake"]
authors: ["yen"]
readTime: "10 min"
series: ["de-system-design-interview"]
---

> 多數人被問「怎麼做增量更新」，會回答「抓 `updated_at` 大於上次執行時間的資料」。  
> 面試官接著問：「一筆交易 10:00 開始、10:05 才提交，你 10:04 那次執行看得到嗎？下一次呢？刪掉的資料呢？」  
> 增量更新的難處不在「抓少一點」，而在**抓得完整、寫得冪等、可以回補**。  
> 每一種擷取方式都有它看不到的東西，好的設計是知道它看不到什麼，再補上。

[Part 2](/posts/de-system-design-interview-part2-batch-pipeline-ingestion-zh/) 簡短提過增量擷取的三個坑，[Part 19](/posts/de-system-design-interview-part19-idempotent-upsert-patterns-zh/) 整理了冪等寫入的八種寫法。本篇把兩者接起來：從來源找出變動、寫進目標表，並在失敗、重跑、回補時都保持正確。

---

## 面試情境

> **面試官**：「我們每天從 MySQL 把 `orders` 表全量抽到資料倉儲，表有 5 億筆，現在要跑 6 小時，而且越來越慢。請你改成增量更新。上線一個月後，財務說倉儲裡少了幾筆訂單，有些已取消的訂單也還在。可能是什麼原因？」

這題的前半是設計，後半是除錯：「少了幾筆」和「刪除的還在」分別對應兩個最常見的增量陷阱。

---

## 一、核心問題：全量與增量的取捨

| | 全量更新 | 增量更新 |
|---|---|---|
| 處理量 | 整份資料 | 只有變動的部分 |
| 成本與時間 | 隨**總資料量**成長 | 隨**變動量**成長 |
| 對來源的負擔 | 高 | 低 |
| 複雜度 | 低 | 高：水位線、刪除、晚到資料 |
| 正確性 | 天生正確 | 要小心設計 |

用面試情境的數字估算：5 億筆全量要 6 小時。假設每天新增與更新約 200 萬筆（0.4%），增量擷取只要處理原本的 1/250，加上 MERGE 的開銷，通常可以從數小時降到數分鐘。但這個收益只在擷取**完整**時成立。

增量更新要回答兩個問題：

```
           ① 擷取：哪些變了？              ② 套用：怎麼寫？
┌────────┐                    ┌──────────┐                  ┌────────┐
│ 來源   │───────────────────►│ 變動資料 │─────────────────►│ 目標表 │
│ (OLTP) │ 水位線/CDC/快照比對│ (staging)│ MERGE/分區覆寫   │ (倉儲) │
└────────┘                    └──────────┘                  └───┬────┘
     ▲                                                          │
     └────────── ③ 水位線：寫入成功後才前進 ◄───────────────────┘
```

---

## 二、擷取：七種找出變動的方法

### 2.1 時間戳水位線

用 `updated_at` 抓上次水位線之後的資料：

```sql
SELECT * FROM orders
WHERE updated_at >  :last_watermark
  AND updated_at <= :upper_bound;
-- 寫入目標成功後，才把 upper_bound 存成新的 last_watermark
```

| 優點 | 缺點 |
|---|---|
| 最常見，實作簡單 | **抓不到硬刪除**：資料直接消失，沒有 `updated_at` 可比 |
| 能抓到新增與更新 | 依賴應用程式**每次都正確更新** `updated_at` |
| 來源不需要額外設定 | **長交易**會漏資料（見第四節） |
| | `updated_at` 沒有索引時，每次都全表掃描 |

**適用：** 有可靠 `updated_at`、幾乎沒有硬刪除的業務表。

### 2.2 自增 ID 水位線

```sql
SELECT * FROM events WHERE id > :last_max_id ORDER BY id LIMIT 100000;
```

不受時鐘影響、走主鍵索引，但**只能抓新增**。另一個陷阱：ID 是在插入時分配的，不是在提交時。兩個並行交易拿到 101 和 102，若 102 先提交、101 晚提交，抓過 102 之後的 `id > 102` 就永遠看不到 101。

**適用：** 只追加的表，例如日誌、事件、交易流水。

### 2.3 日誌式 CDC

讀資料庫的交易日誌（MySQL binlog、PostgreSQL WAL、Oracle redo log），取得每一筆 INSERT、UPDATE、DELETE。工具有 Debezium、AWS DMS、Fivetran、Oracle GoldenGate 等。

| 優點 | 缺點 |
|---|---|
| **能抓到刪除**，資料完整 | 架構較複雜：connector、Kafka、Schema Registry |
| 不依賴 `updated_at`，對應用程式透明 | 需要資料庫權限與設定（MySQL `binlog_format=ROW`；PostgreSQL replication slot） |
| 依**提交順序**排序，沒有長交易問題 | 要銜接初始快照與之後的增量 |
| 不查詢資料表，來源負擔低 | PostgreSQL 的 slot 沒被消費時 WAL 會持續累積，可能塞滿磁碟（可用 `max_slot_wal_keep_size` 設上限） |
| 有完整變動歷史，可重建 SCD2 | DDL 變更要額外處理 |

**適用：** 核心業務資料庫、有刪除、需要高正確性或歷史。故障轉移對 CDC 的影響見 [Part 20](/posts/de-system-design-interview-part20-sync-async-semi-sync-replication-zh/)。

### 2.4 觸發器與稽核表

在來源表建觸發器，把每次變動寫進變動表，管線再增量讀取變動表。能抓到刪除、不需要讀日誌的權限，但**每次寫入都多一次寫入**，會拖慢線上系統，觸發器也容易被遺漏或停用。

**適用：** 舊系統無法開 CDC，且寫入量不大。

### 2.5 平台內建的變動追蹤

| 平台 | 功能 |
|---|---|
| SQL Server | Change Tracking、Change Data Capture |
| Snowflake | Streams |
| Delta Lake | Change Data Feed（CDF） |
| Iceberg | Snapshot 之間的增量讀取、changelog view |
| BigQuery | `APPENDS` / `CHANGES` 表值函數 |

```sql
-- Snowflake Streams：DML 交易提交後偏移量才前進，單純 SELECT 不會
CREATE STREAM orders_stream ON TABLE raw.orders;
MERGE INTO dw.orders t USING orders_stream s ON t.id = s.id ...;

-- Delta Change Data Feed：讀取從版本 105 起的變動
SELECT * FROM table_changes('silver.orders', 105);
```

平台原生、有交易保證、能抓刪除，最適合**倉儲或 lakehouse 內部各層之間**（Bronze → Silver → Gold）的增量傳遞。限制是綁定平台、需要事先開啟（例如 Delta 的 `delta.enableChangeDataFeed`），而且變動紀錄有保留期限，太久沒消費就會失效。

### 2.6 快照比對

每次抓完整快照，和上一次比對，找出新增、變更、刪除。用整列雜湊加速：

```sql
-- 新增或變更
SELECT n.* FROM snapshot_today n
LEFT JOIN snapshot_yesterday o ON n.id = o.id
WHERE o.id IS NULL OR n.row_hash <> o.row_hash;

-- 刪除
SELECT o.id FROM snapshot_yesterday o
LEFT JOIN snapshot_today n ON o.id = n.id
WHERE n.id IS NULL;
```

來源不需要任何欄位，也能抓到刪除；但每次仍要全量抽取，**來源負擔沒有減少**，而且只看得到兩次快照之間的最終狀態。

**適用：** 中小型表、SaaS API、外部廠商每天提供的完整檔案。

### 2.7 分區或檔案到達

依新到的分區或檔案處理：每天只處理 `dt = 昨天`，或物件儲存上新出現的檔案。工具有 Airflow 的資料區間、Spark 的 `trigger(availableNow=True)`、Databricks Auto Loader、S3 事件通知。

天生冪等（重跑某個分區即可）、回補容易，但只適合不可變的事件資料。晚到的事件會落到舊分區，要另外處理；也要避免讀到寫到一半的檔案（用 `_SUCCESS` 標記或 manifest 判斷）。

### 2.8 擷取方法總比較

| 方法 | 新增 | 更新 | 刪除 | 來源負擔 | 複雜度 | 主要風險 |
|---|---|---|---|---|---|---|
| 時間戳水位線 | ✅ | ✅ | ❌（除非軟刪除） | 中 | 低 | 長交易漏資料 |
| 自增 ID | ✅ | ❌ | ❌ | 低 | 低 | 提交順序與 ID 順序不同 |
| 日誌式 CDC | ✅ | ✅ | ✅ | 低 | 高 | 運維、slot 累積 |
| 觸發器 | ✅ | ✅ | ✅ | 高 | 中 | 拖慢線上寫入 |
| 平台內建追蹤 | ✅ | ✅ | ✅ | 低 | 低 | 保留期限 |
| 快照比對 | ✅ | ✅ | ✅ | 高 | 中 | 全量抽取的成本 |
| 分區 / 檔案到達 | ✅ | ❌ | ❌ | 低 | 低 | 晚到資料 |

---

## 三、套用：把變動寫進目標表

| 方法 | 優點 | 缺點 | 適用 |
|---|---|---|---|
| **Append** | 最快、最簡單 | 重跑產生重複；不能處理更新 | 不可變事件 |
| **分區覆寫** | 天生冪等，回補容易 | 變動分散在很多分區時成本高 | 依日期分區的事實表 |
| **Delete + Insert** | 沒有 MERGE 的引擎也能做 | 不在交易內時，中間狀態會被讀到 | 舊式倉儲 |
| **MERGE / Upsert** | 處理更新與刪除最完整 | 大表 MERGE 成本高，需要分區裁剪 | 維度表、會更新的事實表 |
| **SCD Type 2** | 保留完整歷史 | 邏輯複雜，表會變大 | 需要時間點正確的維度表 |

擷取到的變動最常用 MERGE 套用。下面是 CDC 變動的寫法：每筆變動帶有 `op`（I / U / D）和來源的 `lsn`。寫入前先去重，再用 `(updated_at, lsn)` 整組當版本守衛，刪除寫成墓碑：

```sql
MERGE INTO dw.orders t
USING (
  SELECT * FROM (
    SELECT *, ROW_NUMBER() OVER (PARTITION BY id
                                 ORDER BY updated_at DESC, lsn DESC) AS rn
    FROM staging.orders_delta
  ) WHERE rn = 1
) s
ON t.id = s.id
WHEN MATCHED AND (s.updated_at > t.updated_at
              OR (s.updated_at = t.updated_at AND s.lsn > t.lsn))
  THEN UPDATE SET
    status     = s.status,
    amount     = s.amount,
    is_deleted = (s.op = 'D'),
    updated_at = s.updated_at,
    lsn        = s.lsn
WHEN NOT MATCHED
  THEN INSERT (id, status, amount, is_deleted, updated_at, lsn)
       VALUES (s.id, s.status, s.amount, s.op = 'D',
               s.updated_at, s.lsn);
```

幾個條件各有用途：

- **版本整組比較**：只比 `updated_at` 時，同一毫秒的兩筆更新若分在兩個批次，較新的那筆會被擋下；`lsn` 必須存進目標表，才能跨批次比較。
- **刪除寫成墓碑**：真的刪掉這一列，目標表就不記得它的版本，之後重放一筆更舊的 INSERT 會走 `WHEN NOT MATCHED` 把它插回來。讀者透過 `WHERE NOT is_deleted` 的視圖查詢。

**水位線擷取沒有 `op` 與 `lsn`**，同一段 MERGE 不能直接用：版本只能用 `updated_at`（把 `lsn` 的部分拿掉），刪除則要靠來源的軟刪除旗標，把它當成一般欄位更新進來。每一個條件的細節見 [Part 19](/posts/de-system-design-interview-part19-idempotent-upsert-patterns-zh/)。

---

## 四、常見陷阱

### 4.1 長交易造成漏資料

這是面試情境「少了幾筆訂單」最可能的原因：

```
10:00:00  交易 A 開始，寫入 updated_at = 10:00:00（交易開始時間）
10:04:00  管線執行，抓 updated_at <= 10:04:00 → 交易 A 尚未提交，看不到
          水位線前進到 10:04:00
10:05:00  交易 A 提交，updated_at 仍是 10:00:00
10:09:00  下一次執行，抓 updated_at > 10:04:00 → 交易 A 永遠被跳過
```

`updated_at` 記的是**寫入的時間**，但資料**可見**的時間是提交的時間。兩者之間的落差，就是漏資料的窗口。

**解法：**

- 上界不用「現在」，改用「現在 − 安全緩衝」（例如 5–10 分鐘）。只有在來源的交易長度有**確定的上限**、而且緩衝大於它時，這才是保證；否則它只是降低風險，超過緩衝的長交易仍會漏，要靠回溯與對帳接住。
- 加上**回溯視窗**：每次多往回抓一段，再靠冪等寫入去重：

  ```sql
  WHERE updated_at > :last_watermark - INTERVAL '2 hours'
  ```

- 最根本的解法是改用日誌式 CDC，因為它依提交順序讀取。

從讀副本擷取時，副本的複寫延遲也要算進安全緩衝。

### 4.2 硬刪除

這是「已取消的訂單還在」的原因之一。時間戳方式完全看不到被刪除的列。

**解法：** 請來源改用軟刪除（`is_deleted`、`deleted_at`，並更新 `updated_at`）；改用 CDC；或定期做一次主鍵全量比對，找出目標有、來源沒有的鍵。

另一個可能：來源是用 `status = 'cancelled'` 表示取消，但更新狀態時沒有更新 `updated_at`。這是「依賴應用程式正確更新 `updated_at`」的典型失效。

### 4.3 邊界條件

- 下界用 `>`、上界用 `<=`，讓相鄰兩次執行的區間首尾相接、不重疊。
- 同一個時間戳可能有多筆資料，再加上回溯視窗，重複一定會發生，所以寫入端必須去重。
- 統一使用 **UTC**，並注意來源欄位的精度（秒、毫秒、微秒）；精度不一致會讓邊界上的資料被重複或跳過。

### 4.4 水位線更新的時機

```
❌ 錯誤順序                          ✅ 正確順序
1. 讀取變動                          1. 讀取變動
2. 更新水位線                        2. 寫入目標表（交易提交）
3. 寫入目標表 ← 這裡失敗              3. 更新水位線
   → 水位線已前進，這批永遠漏掉           → 失敗時水位線沒動，重跑即可
```

水位線要存在可靠的地方：控制表、排程器的資料區間、或表格式的 snapshot ID。更好的做法是**不另存水位線**：

- 從目標表推算：`SELECT MAX(updated_at) FROM target`，水位線和資料永遠一致。
- 用排程器的邏輯時間區間：每次執行對應固定的區間，重跑同一個區間結果相同。

### 4.5 回補與重跑

管線要能用參數指定區間（`start`、`end`），重跑同一個區間結果要一樣。搭配分區覆寫或 MERGE，才能安全地重跑和回補。

### 4.6 來源 schema 變更

來源新增欄位時，目標表要自動或手動跟上（Delta、Iceberg 支援 schema 演進）。不相容的變更應該讓管線失敗並告警，而不是默默寫錯。詳見 [Part 8](/posts/de-system-design-interview-part8-schema-evolution-zh/)。

### 4.7 誤差會累積

增量更新的每一次錯誤都會留在目標表裡，不會自己修正。定期（例如每週）對帳是增量管線必要的安全網，但要知道每一種比對能抓到什麼：

| 比對方式 | 能抓到 | 抓不到 |
|---|---|---|
| 筆數、金額加總 | 漏資料、重複的大部分情況 | 互相抵銷的錯誤：來源 [10, 20]、目標 [15, 15] 筆數與加總都相同 |
| 依主鍵比對整列雜湊 | 每一個缺少、多出或內容不同的鍵 | 幾乎沒有，但成本接近一次全量抽取 |

實務上先用便宜的筆數與加總每天檢查，再定期做主鍵層級的雜湊比對。找到差異之後還要**修復**：把有差異的鍵重新從來源抽取並 MERGE；差異太多時，直接全量重建那張表或那幾個分區。

---

## 五、工具中的實作

### dbt 增量模型

```sql
{{ config(
    materialized='incremental',
    unique_key='order_id',
    incremental_strategy='merge',
    on_schema_change='append_new_columns'
) }}

SELECT * FROM {{ source('raw', 'orders') }}
{% if is_incremental() %}
  -- 從目標表推算水位線並回溯 3 小時；目標表為空時從頭抓，
  -- 否則 MAX() 是 NULL，條件永遠不成立
  WHERE updated_at > (
    SELECT COALESCE(MAX(updated_at), TIMESTAMP '1900-01-01')
           - INTERVAL '3 hours'
    FROM {{ this }}
  )
{% endif %}
```

dbt 的增量策略有 `append`、`merge`、`delete+insert`、`insert_overwrite`（依分區），以及較新的 `microbatch`（依時間區間分批，每一批可以單獨重跑）。可用的策略依資料倉儲而定。

### Airflow：用資料區間

```python
from datetime import timedelta

LOOKBACK = timedelta(hours=2)   # 吸收長交易與晚提交的資料

@task
def extract(data_interval_start=None, data_interval_end=None):
    sql = """
        SELECT * FROM orders
        WHERE updated_at >  %(start)s
          AND updated_at <= %(end)s
    """
    params = {"start": data_interval_start - LOOKBACK,
              "end":   data_interval_end}
    ...   # 寫入端用 MERGE，回溯造成的重複由它去重
```

每次執行對應固定的區間，重跑與回補都是冪等的。但固定區間只解決重跑，**解決不了長交易**：10:00 寫入、10:05 才提交的資料，在結束於 10:04 的區間裡看不到，下一個區間又從 10:04 開始。所以仍要加回溯（上例的 `LOOKBACK`），或讓 DAG 在區間結束後延遲一段時間才執行。用參數化查詢，不要把時間直接拼進 SQL 字串。

### Spark：只處理新檔案

```python
(spark.readStream.format("cloudFiles")          # Databricks Auto Loader
   .option("cloudFiles.format", "json")
   .load("s3://raw/orders/")
   .writeStream
   .trigger(availableNow=True)                   # 處理完目前所有新檔案就停止
   .option("checkpointLocation", "s3://chk/orders/")
   .toTable("bronze.orders"))
```

Checkpoint 記錄了已處理的檔案，所以排程成批次執行也只會處理新檔案。

---

## 六、怎麼選

| 情境 | 建議 |
|---|---|
| 小表（例如千萬筆以下），每天一次 | **全量更新**：最簡單，也最不容易出錯 |
| 業務表有可靠的 `updated_at`、沒有硬刪除 | **時間戳水位線 + 安全緩衝 + 回溯視窗 + MERGE** |
| 只追加的日誌或事件表 | **自增 ID**，或**分區 / 檔案到達 + 分區覆寫** |
| 核心 OLTP 資料庫，有刪除、需要歷史 | **日誌式 CDC → Bronze changelog → MERGE / SCD2** |
| 第三方 API、外部完整檔案 | **快照比對** |
| Lakehouse 或倉儲內部各層 | **Delta CDF、Iceberg 增量讀取、Snowflake Streams** |
| 有晚到資料的事件 | **每次重算最近 N 天的分區** |

推薦的整體架構：

```
OLTP ──CDC──► Bronze（只追加的 changelog，保留所有變動）
                │  Delta CDF / Iceberg 增量讀取
                ▼
             Silver（MERGE：去重、版本守衛、處理刪除、SCD2）
                │  依分區增量計算，回溯 N 天
                ▼
             Gold（分區覆寫的彙總表）
                │
             每週主鍵層級對帳，修復差異或重建
```

面試情境的完整回答：用 CDC 取代 `updated_at` 擷取，從根本上解決長交易與硬刪除；如果短期內只能用時間戳，就加上安全緩衝、回溯視窗、MERGE 去重，請來源改用軟刪除，並每週用主鍵與金額做一次全量對帳。

---

## 七、為什麼選 X 不選 Y

| 選擇 | 選 X 的理由 | 不選 Y 的理由 | 什麼時候改選 Y |
|---|---|---|---|
| 日誌式 CDC vs 時間戳水位線 | 依提交順序、抓得到刪除、不依賴應用程式 | 時間戳有長交易與硬刪除兩個盲點 | 沒有日誌權限、表小、沒有硬刪除，且能接受回溯視窗的重複處理 |
| 增量 vs 全量 | 成本隨變動量而非總量成長 | 全量在大表上越來越慢，對來源負擔高 | 表在千萬筆以下，全量幾分鐘就跑完 |
| 從目標表推算水位線 vs 另存控制表 | 水位線與資料永遠一致，失敗時不會錯位 | 控制表與資料不在同一個交易時，可能一個成功一個失敗 | 目標表很大、`MAX()` 很貴，且控制表能和資料一起提交 |
| 回溯視窗 + 冪等寫入 vs 精準邊界 | 吸收長交易、時鐘偏差與晚到資料 | 精準邊界在任何延遲下都會漏資料 | 用 CDC 依 LSN 擷取時，邊界本身就是精準的 |
| 平台內建追蹤 vs 自建 CDC（lakehouse 內部） | 原生、有交易保證、不需要額外元件 | 自建要多維護一套 connector 與 Kafka | 跨平台傳遞，或需要比平台保留期限更長的變動歷史 |

---

## 八、系統效應

| 指標 | 每天全量 | 時間戳增量（無防護） | CDC 或時間戳 + 完整防護 |
|---|---|---|---|
| 每日執行時間（面試情境） | ~6 小時，持續變長 | 數分鐘 | 數分鐘 |
| 長交易漏資料 | 不會 | 會 | 依 LSN 不會；緩衝與回溯大幅降低，對帳兜底 |
| 硬刪除 | 反映 | 不反映 | 反映（CDC 或定期主鍵比對） |
| 重跑或回補 | 安全 | 可能重複 | 安全（MERGE / 分區覆寫） |
| 累積誤差 | 每天歸零 | 持續累積 | 每週主鍵層級對帳找出並修復 |

一句話總結：增量更新的關鍵不只是「抓少一點資料」，而是 **(1) 抓得完整**（包括刪除和晚到資料）、**(2) 寫得冪等**（重跑結果相同）、**(3) 可以回補**、**(4) 定期對帳**。能用 CDC 或平台內建的變動追蹤就優先用；只能用時間戳時，一定要加上**安全緩衝、回溯視窗和 MERGE 去重**。

---

## 九、系列導航

Part 19 到 Part 23 的五個核心概念彼此相連：增量擷取（Part 23）決定要寫什麼，冪等 Upsert（Part 19）決定怎麼寫，複寫（Part 20）與 CAP（Part 21）決定讀到的來源可能落後多少，檔案格式（Part 22）決定寫下去之後讀起來多便宜。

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
- [Part 19：冪等 Upsert——五個前提與八種寫法](/posts/de-system-design-interview-part19-idempotent-upsert-patterns-zh/)
- [Part 20：同步、非同步與半同步複寫——什麼時候才算寫入成功](/posts/de-system-design-interview-part20-sync-async-semi-sync-replication-zh/)
- [Part 21：CAP 與 PACELC——別急著替資料倉儲貼 CP 或 AP 標籤](/posts/de-system-design-interview-part21-cap-pacelc-data-systems-zh/)
- [Part 22：Avro、Parquet 與 ORC——依讀寫模式選檔案格式](/posts/de-system-design-interview-part22-avro-parquet-orc-file-formats-zh/)
- **Part 23：增量更新——擷取、套用與水位線**（本篇）

**延伸閱讀**

- Debezium 文件：MySQL connector；PostgreSQL connector
- Snowflake 文件：Introduction to Streams
- Delta Lake 文件：Change Data Feed
- dbt 文件：Incremental models；Incremental strategies
- Apache Airflow 文件：Data intervals
