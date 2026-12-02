---
title: "DE 系統設計面試指南 Part 22：Avro、Parquet 與 ORC——依讀寫模式選檔案格式"
date: 2026-12-02T07:30:00+08:00
draft: false
weight: 22
description: "Avro 是列式（row-oriented）的序列化格式，Parquet 與 ORC 是欄式（columnar）的分析格式。本篇從資料在磁碟上的排列方式講起，說明 Avro 為什麼適合 Kafka 與 schema 演進、Parquet 與 ORC 怎麼靠欄位裁剪與統計資訊少讀資料，用一個 10 TB 的查詢算出差距，並整理分層選格式、小檔案與表格式的常見追問。"
categories: ["all", "engineering", "architecture"]
tags: ["RKK", "Interview", "Data Engineering", "System Design", "Avro", "Parquet", "ORC", "File Format", "Schema Registry", "Data Lake", "Spark"]
authors: ["yen"]
readTime: "9 min"
series: ["de-system-design-interview"]
---

> 多數人被問「Avro、Parquet、ORC 怎麼選」，會回答「Avro 給串流，Parquet 給分析」。  
> 面試官接著問：「為什麼？Raw 層存什麼？Parquet 和 ORC 又差在哪？」  
> 答案藏在資料在磁碟上**怎麼排列**：一次寫一整筆的工作適合列式，一次讀幾個欄位的工作適合欄式。  
> 選格式不是比較格式本身，而是比較**誰寫、誰讀、怎麼讀**。

[Part 9](/posts/de-system-design-interview-part9-storage-query-efficiency-zh/) 談過 Parquet 檔案內的跳過層次，[Part 16](/posts/de-system-design-interview-part16-ecommerce-realtime-requirements-architecture-zh/) 在電商題裡選了 Parquet。本篇把三種格式放在一起比較，回答「什麼情況下選哪一個、為什麼」。

---

## 面試情境

> **面試官**：「我們的訂單、付款和瀏覽事件每天約 1 TB，從各服務送進 Kafka，再落地到 S3，經過 Spark 清洗後給分析師用 Athena 查詢。Kafka 裡的事件、S3 的 Raw、Silver、Gold 各層，你分別會用什麼格式？為什麼？」

好的回答會依每一層的**寫入方式**和**讀取方式**分別決定，而不是整條管線用同一種格式。

---

## 一、核心問題：列式還是欄式

同一張訂單表：

| order_id | customer_id | amount | status |
|---|---|---|---|
| 1001 | 10 | 500 | paid |
| 1002 | 20 | 800 | pending |
| 1003 | 30 | 300 | paid |

兩種排列方式：

```
列式（Avro）：一筆資料的所有欄位放在一起
┌─────────────────────┬────────────────────────┬─────────────────────┐
│ 1001, 10, 500, paid │ 1002, 20, 800, pending │ 1003, 30, 300, paid │
└─────────────────────┴────────────────────────┴─────────────────────┘
  寫入一筆：在尾端追加一段
  讀取一個欄位：仍要掃過每一筆的全部欄位

欄式（Parquet / ORC）：同一個欄位的值放在一起
┌──────────────────┬────────────┬───────────────┬──────────────────────┐
│ 1001, 1002, 1003 │ 10, 20, 30 │ 500, 800, 300 │ paid, pending, paid  │
└──────────────────┴────────────┴───────────────┴──────────────────────┘
  讀取 amount：只讀這一段
  同類型的值相鄰：壓縮與編碼效果好
```

這張圖決定了後面所有的結論：

- **一次寫一整筆、一次讀一整筆**（事件傳輸、訊息佇列）→ 列式。
- **一次讀很多筆、但只要幾個欄位**（分析查詢、聚合）→ 欄式。

| 比較項目 | Avro | Parquet | ORC |
|---|---|---|---|
| 排列方式 | 列式 | 欄式 | 欄式 |
| 主要用途 | 序列化、資料交換 | 分析 | 分析 |
| 欄位裁剪 | 不適用 | 有 | 有 |
| 統計資訊與資料跳過 | 無 | Row group、page 層級 | Stripe、row group 層級 |
| Schema 演進 | 最成熟（讀寫 schema 解析） | 支援部分情境，通常交給表格式管理 | 支援部分情境 |
| 寫入單筆的成本 | 低 | 高（要累積成 row group） | 高（要累積成 stripe） |
| 常見生態 | Kafka、Schema Registry、RPC | Spark、Athena、Trino、各家倉儲 | Hive、Trino、Spark |

---

## 二、Avro：為傳輸與演進設計

### 2.1 Avro 怎麼編碼

Avro 是以 schema 驅動的二進位格式。資料本身不存欄位名稱，只依 schema 的欄位順序寫值，所以比 JSON 小，解析也不需要處理文字。讀取時需要兩份 schema：

- **寫入者 schema**：資料寫入時用的版本。
- **讀取者 schema**：消費端現在期望的版本。

Avro 依欄位名稱比對兩份 schema，缺的欄位用讀取者 schema 的預設值補，多的欄位忽略。這就是 Avro schema 演進的機制。

寫入者 schema 放在哪裡，依使用情境而定：

```
Avro 容器檔（.avro）             Kafka 訊息（Confluent 線上格式）
┌────────────────────────┐       ┌──────┬───────────┬──────────────┐
│ Header：完整 schema    │       │ 0x00 │ schema ID │ Avro 二進位值│
├────────────────────────┤       │ 1 B  │ 4 B       │              │
│ Block 1（多筆，可壓縮）│       └──────┴─────┬─────┴──────────────┘
│ sync marker            │                    │
│ Block 2                │                    ▼
│ sync marker            │             Schema Registry
└────────────────────────┘             用 ID 取回寫入者 schema
schema 隨檔案保存                每筆訊息只多 5 bytes
sync marker 讓檔案可切分
```

### 2.2 為什麼 Avro 適合 Kafka

| 需求 | Avro 提供什麼 |
|---|---|
| 訊息小、解析快 | 二進位、不含欄位名稱 |
| 生產者與消費者約定格式 | schema 即契約，註冊在 Schema Registry |
| 生產者與消費者分開升級 | 讀寫 schema 解析，加上 Registry 的相容性檢查；升級順序由相容性模式決定（`BACKWARD` 先升級消費者、`FORWARD` 先升級生產者、`FULL` 順序不限） |
| 一次處理一筆 | 列式，序列化與反序列化都是整筆 |

新增欄位是最常見的演進。只要帶預設值，舊資料就能被新的消費者讀取：

```json
{
  "type": "record",
  "name": "Order",
  "fields": [
    {"name": "order_id", "type": "long"},
    {"name": "amount",   "type": "double"},
    {"name": "currency", "type": ["null", "string"], "default": null}
  ]
}
```

但「支援演進」不代表任何變更都安全。Schema Registry 的相容性模式決定哪些變更會被擋下（預設是 `BACKWARD`：新的 schema 必須能讀舊資料）：

| 變更 | 是否相容 |
|---|---|
| 新增有預設值的欄位 | 相容 |
| 刪除有預設值的欄位 | 相容 |
| 新增**沒有**預設值的欄位 | 不向後相容：新的讀取者讀不了舊資料 |
| 把 `int` 改成 `long` | `BACKWARD` 下允許（Avro 的型別提升）：新消費者讀得了舊的 int，但舊消費者讀不了新的 long，所以要先升級消費者 |
| 把 `string` 改成 `int`、改欄位名稱而不加別名 | 不相容 |

完整的相容性規則與變更流程見 [Part 8](/posts/de-system-design-interview-part8-schema-evolution-zh/)。

### 2.3 Avro 的限制

- 查詢只要一個欄位時，仍要解碼整筆資料，大規模分析的 I/O 遠高於欄式格式。
- 沒有欄位統計，引擎無法依條件跳過資料區塊。
- 需要管理 schema（Registry 或檔頭），這是優點也是運維成本。

---

## 三、Parquet：為分析設計

### 3.1 檔案結構

```
orders.parquet
├── Row Group 1（例如 128 MB）
│   ├── Column Chunk: order_id     ── Page, Page, …   統計：min / max / null 數
│   ├── Column Chunk: customer_id  ── Page, Page, …
│   ├── Column Chunk: amount       ── Page, Page, …
│   └── Column Chunk: status       ── Page, Page, …   字典：paid=0, pending=1
├── Row Group 2
│   └── …
└── Footer：schema、每個 row group 與 column chunk 的位置和統計
```

| 層次 | 說明 |
|---|---|
| Row group | 一組資料列，水平切分的單位；Spark 預設約 128 MB |
| Column chunk | 某個 row group 內某一個欄位的資料 |
| Page | Column chunk 內的編碼與壓縮單位，通常約 1 MB |
| Footer | 讀取時先讀它，決定要讀哪些 chunk |

### 3.2 Parquet 怎麼少讀資料

引擎讀 Parquet 時，依序用四層機制縮小要讀的範圍：

1. **欄位裁剪**：只讀查詢用到的 column chunk。
2. **Row group 跳過**：用 footer 裡的 min / max 統計，跳過不可能符合條件的 row group。
3. **Page 跳過**：有 page index 時，在 row group 內再跳過不符合的 page。
4. **Bloom filter**（可選）：對高基數欄位的等值查詢，判斷某個值「一定不在」這個 row group。

第 2、3 層的效果取決於資料怎麼排列。資料**依查詢欄位排序或叢集**時，每個 row group 的 min / max 範圍窄，大部分都能跳過；資料隨機分布時，min / max 通常涵蓋大部分範圍，能跳過的很少（只有剛好不含該範圍的 row group，例如查一個罕見的值）。排序不是前提，但決定了這兩層能省多少。

### 3.3 編碼與壓縮

同一欄的值相鄰，所以能用針對資料型態的編碼：低基數字串用**字典編碼**，重複值用 **RLE**，遞增數字用 **delta 編碼**；編碼之後再用 Snappy 或 ZSTD 壓縮。這是欄式格式通常比列式格式小的原因。

### 3.4 算一次：10 TB 的查詢讀多少

分析師常跑的查詢：

```sql
SELECT customer_id, SUM(amount)
FROM orders
WHERE order_date >= DATE '2026-11-01'
  AND order_date <  DATE '2026-12-01'
GROUP BY customer_id;
```

假設 `orders` 共 10 TB、100 個欄位、各欄寬度相近，涵蓋 2026 年 12 個月且各月資料量相同，依 `order_date` 按月分區，查詢只讀 11 月一個分區，Athena 依掃描量計價（每 TB 5 美元）：

| 格式與設計 | 需要讀的資料 | 單次查詢費用 |
|---|---|---|
| Avro，未分區 | 全部 10 TB | ~50 美元 |
| Parquet，未分區 | 3 個欄位 ≈ 10 TB × 3/100 = 300 GB | ~1.5 美元 |
| Parquet，按月分區 | 再乘以 1/12 ≈ 25 GB | ~0.13 美元 |

這還沒算欄式壓縮通常更好的效果。數量級的差距來自兩個乘數：**欄位比例**和**分區比例**。列式格式拿不到第一個乘數，這就是分析層不用 Avro 的原因。

---

## 四、ORC：同為欄式，生態不同

### 4.1 檔案結構

```
orders.orc
├── Stripe 1（Hive 預設約 64 MB）
│   ├── Index Data：每 10,000 列一組 min / max（row index），可選 bloom filter
│   ├── Row Data：各欄位的資料 stream
│   └── Stripe Footer
├── Stripe 2
│   └── …
├── File Footer：schema、各 stripe 位置、檔案層級統計
└── Postscript：壓縮方式、footer 長度
```

ORC 有三層統計：檔案、stripe、以及 stripe 內每 10,000 列一組的 row index，引擎可以在每一層跳過資料。

### 4.2 Parquet 和 ORC 怎麼選

兩者都是欄式，都有欄位裁剪、統計資訊、謂詞下推、字典與 RLE 編碼。**不能一概說哪一個比較快或比較小**，差距取決於資料分布、引擎的讀取器實作與設定。

| 比較面向 | Parquet | ORC |
|---|---|---|
| 組織單位 | Row group / column chunk / page | Stripe / stream / row index |
| 統計資訊 | Row group、page index | 檔案、stripe、每 10,000 列 |
| 生態支援 | 最廣：Spark、Athena、Trino、各家倉儲與表格式 | Hive 最成熟；Trino、Spark 支援良好 |
| 特殊用途 | 表格式（Delta、Iceberg、Hudi）的預設資料檔 | Hive ACID 交易表要求 ORC |

選擇原則：

- **新建的 Spark + S3 資料湖**：通常選 Parquet，因為生態最廣，表格式也以它為預設。
- **既有的 Hive + ORC 平台**：沿用 ORC。要遷移，先用實際查詢做 benchmark，確認效益大於重寫資料與改動下游的成本。
- **避免兩者混用**：同一個平台維護兩種格式，會讓工具、調校與排錯的成本加倍。

---

## 五、分層選格式

回到面試題的管線：

```
Service ─► Kafka ─► S3 Raw ─► Spark ─► S3 Silver ─► Spark ─► S3 Gold ─► Athena
          Avro     Avro 或            Parquet                Parquet
                   Parquet            （表格式）             （表格式）
```

| 層 | 建議 | 理由 |
|---|---|---|
| Kafka 事件 | **Avro** + Schema Registry | 逐筆傳輸、生產者與消費者的契約、相容性檢查 |
| S3 Raw | **Avro** 或 Parquet | 要原樣保存事件、方便重放：Avro（schema 隨檔案）；Raw 也常被直接查詢：Parquet |
| S3 Silver | **Parquet**（Delta / Iceberg） | 清洗後要 join、MERGE，需要欄式讀取與 ACID |
| S3 Gold | **Parquet**（Delta / Iceberg） | 聚合結果供 Athena 與看板查詢，查詢模式固定、欄位少 |
| 既有 Hive 倉儲 | **ORC** | 延續既有生態，避免轉換成本 |

Raw 層沒有標準答案，這正是面試官想聽你推理的地方：Raw 的主要讀者是**重放與回補的管線**還是**分析師**，決定它該是哪一種。

---

## 六、三個常見追問

### 6.1 「存成 Parquet 就有 ACID 了嗎？」

沒有。Parquet 和 ORC 只是**檔案格式**：

```
s3://bucket/orders/
    part-0001.parquet
    part-0002.parquet
```

這樣一個目錄沒有原子提交、沒有並行寫入控制，也不能逐列 Upsert。寫到一半失敗，讀者會看到半套檔案。需要這些能力時，在 Parquet 之上加一層**表格式**：

```
s3://bucket/orders/
├── part-0001.parquet      ← 資料：仍是 Parquet
├── part-0002.parquet
└── _delta_log/            ← 交易日誌：哪些檔案屬於哪個版本
    ├── 00000.json
    └── 00001.json
```

Delta Lake、Iceberg、Hudi 負責版本、交易、schema 管理與時間旅行，Parquet 負責儲存資料。詳見 [Part 4](/posts/de-system-design-interview-part4-storage-warehouse-lakehouse-zh/)。

### 6.2 「Spark Streaming 寫了一堆小檔案怎麼辦？」

每分鐘一個 micro-batch、每批寫 100 個檔案：

```
100 檔 × 60 分 × 24 小時 = 144,000 檔 / 天
```

小檔案會讓 S3 listing、查詢規劃和開檔的成本暴增，每個檔案的 footer 與統計也都要讀一次。做法：

1. 寫入前減少寫入 task 數（`repartition` 依表的分區欄位重分，讓同一個表分區集中在少數 task；`coalesce` 只合併、不 shuffle）。
2. 拉長 trigger 間隔，讓每批資料變多。
3. 定期壓實（compaction）：Delta 的 `OPTIMIZE`、Iceberg 的 `rewrite_data_files`。
4. 目標檔案大小約 128 MB 到 1 GB。

`coalesce(20)` 限制的是 Spark 的分區數，也就是寫入的 task 數，**不是檔案數**：一個 task 的資料若落在多個表分區，每個表分區各產生一個檔案，超過檔案大小上限還會再切。它也不保證每個檔案的大小合理。寫完要檢查實際的檔案數與大小，或交給壓實作業。

### 6.3 「Parquet 的 schema 演進怎麼做？」

Parquet 檔案自帶 schema，不同檔案的 schema 可以不同（例如新檔案多一個欄位），引擎讀取時合併。但**改欄位名稱、改型別、刪欄位**在純 Parquet 目錄上很難安全處理，因為檔案是依名稱或位置對應欄位。Iceberg 用欄位 ID 對應，改名不需要重寫資料；Delta 也支援欄位對應模式。這是資料湖需要表格式的另一個原因。

---

## 七、為什麼選 X 不選 Y

| 選擇 | 選 X 的理由 | 不選 Y 的理由 | 什麼時候改選 Y |
|---|---|---|---|
| Kafka 用 Avro vs JSON | 小、快、有 schema 契約與相容性檢查 | JSON 每筆帶欄位名稱；沒有搭配 JSON Schema 與 Registry 時，型別靠約定，演進沒有檢查 | 對外開放的 API、除錯優先的小流量主題，或已經用 JSON Schema + Registry 管理相容性 |
| Kafka 用 Avro vs Protobuf | 動態 schema 解析、與資料湖生態整合好 | Protobuf 依欄位編號，需要產生程式碼 | 服務之間已大量使用 gRPC，想共用同一套定義 |
| 分析層用 Parquet vs Avro | 欄位裁剪與資料跳過，掃描量差一到兩個數量級 | Avro 每次查詢都要讀完整資料 | 幾乎每次都讀整筆資料，例如重放事件 |
| 新資料湖用 Parquet vs ORC | 生態最廣，表格式預設 | ORC 在 Hive 以外的引擎最佳化程度不一 | 平台以 Hive 為核心，或需要 Hive ACID 表 |
| Parquet + 表格式 vs 純 Parquet 目錄 | 原子提交、MERGE、schema 管理、時間旅行 | 純目錄寫到一半失敗會被讀到，無法 Upsert | 只追加、單一寫入端、讀者能容忍不完整的一次性資料集 |

---

## 八、系統效應

| 指標 | 整條管線都用 JSON | Avro → Parquet + 表格式 |
|---|---|---|
| Kafka 訊息大小 | 含欄位名稱與文字數字 | 只有值，加 5 bytes schema ID |
| Schema 變更 | 下游解析失敗才發現 | Registry 在發佈前擋下不相容變更 |
| 分析查詢掃描量（上例） | 全部 10 TB | 約 25 GB |
| 單次查詢費用（上例） | ~50 美元 | ~0.13 美元 |
| 失敗寫入對讀者的影響 | 看到半套檔案 | 看不到未提交的版本 |

一句話記憶：

- **Avro**：讓資料容易被傳輸、序列化與演進。
- **Parquet**：讓資料容易被分析、掃描與壓縮。
- **ORC**：讓 Hive 生態中的分析資料有效儲存與查詢。

最重要的選型原則：不要只比較格式本身，要一起考慮**生產者、處理引擎、儲存與查詢引擎**的整體效能與相容性。

---

## 九、系列導航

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
- **Part 22：Avro、Parquet 與 ORC——依讀寫模式選檔案格式**（本篇）
- [Part 23：增量更新——擷取、套用與水位線](/posts/de-system-design-interview-part23-incremental-load-cdc-watermark-zh/)

**延伸閱讀**

- Apache Avro 文件：Specification — Schema Resolution；Object Container Files
- Apache Parquet 文件：File Format；Page Index；Bloom Filter
- Apache ORC 文件：ORC Specification v1
- Confluent 文件：Schema Registry — Schema Evolution and Compatibility
