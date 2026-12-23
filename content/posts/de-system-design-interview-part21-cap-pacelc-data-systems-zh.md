---
title: "DE 系統設計面試指南 Part 21：CAP 與 PACELC——別急著替資料倉儲貼 CP 或 AP 標籤"
date: 2026-12-02T07:20:00+08:00
draft: false
weight: 21
description: "CAP 描述的是網路分區發生時的取捨，不是資料庫的分類表。本篇先釐清 CAP 三個字母的精確意義、CAP 的 C 和 ACID 的 C 有什麼不同，再逐一看 Cassandra、DynamoDB、MongoDB、Spanner、ClickHouse 的實際行為，說明為什麼 Redshift、Snowflake 這類倉儲不宜直接標成 CP 或 AP，以及用 PACELC 補上「沒有分區時」的延遲取捨。"
categories: ["all", "engineering", "architecture"]
tags: ["RKK", "Interview", "Data Engineering", "System Design", "CAP Theorem", "PACELC", "Consistency", "Cassandra", "DynamoDB", "Distributed Systems"]
authors: ["yen"]
readTime: "8 min"
series: ["de-system-design-interview"]
---

> 多數人被問「Redshift 是 CP 還是 AP」，會回答「它支援 ACID 交易，所以是 CP」。  
> 面試官接著問：「CAP 的 C 和 ACID 的 C 是同一件事嗎？網路分區的時候，Redshift 會怎麼做？」  
> CAP 不是資料庫的分類表，而是**網路分區發生時，系統要拒絕請求還是回傳可能過時的資料**。  
> 能說出某個系統「在什麼設定下、面對什麼故障、選了哪一邊」，比背出一張標籤表有用得多。

[Part 20](/posts/de-system-design-interview-part20-sync-async-semi-sync-replication-zh/) 說明了複寫方式如何決定「回覆成功」的時機。本篇往上一層：當副本之間的網路斷了，系統要怎麼選。這一題在 DE 面試中常以「請用 CAP 分類這幾個資料庫」的形式出現，而好的回答通常從**拒絕直接分類**開始。

---

## 面試情境

> **面試官**：「請你用 CAP 定理把 Redshift、Cassandra、MongoDB 和 Snowflake 分類，並說明這個分類對你設計資料管線有什麼影響。」

這題的陷阱是題目本身：其中兩個系統用 CAP 分類並不恰當。先把 CAP 講精確，再逐一回答，最後說明真正影響管線設計的是什麼。

---

## 一、核心問題：CAP 在說什麼

### 1.1 三個字母的精確意義

| 特性 | 意義 |
|---|---|
| **C**onsistency | 每次讀取都看到最近一次成功寫入的結果，就像只有一份資料（形式上是**線性一致**，linearizability） |
| **A**vailability | 每一個送到**未故障節點**的請求，都會收到非錯誤的回應 |
| **P**artition tolerance | 節點之間的訊息遺失或延遲（網路分區）時，系統仍能繼續運作 |

CAP 定理說的是：**網路分區發生時**，系統不可能同時保證 C 和 A。

### 1.2 P 不是可以放棄的選項

對跨多台機器的系統來說，網路分區一定會發生，系統只能決定分區時怎麼反應：

```
        正常狀態                          網路分區發生
┌────────┐     ┌────────┐         ┌────────┐  ╳╳╳  ┌────────┐
│ Node A │◄───►│ Node B │         │ Node A │  ╳╳╳  │ Node B │
│ X = 1  │     │ X = 1  │         │ X = 2  │  ╳╳╳  │ X = 1  │ ← 客戶端讀 X
└────────┘     └────────┘         └────────┘       └────────┘

                        CP：Node B 拒絕回應或等待，不回傳可能過時的 1
                        AP：Node B 回傳 1，分區恢復後再同步
```

所以實務上討論的是 **CP 或 AP**。所謂「CA」只描述沒有分區的情況，等於單機或不考慮網路故障的系統。

### 1.3 CAP 的 C 不是 ACID 的 C

這是這一題最常見的混淆：

| | CAP 的 Consistency | ACID 的 Consistency |
|---|---|---|
| 關心的問題 | 多個副本對外是否像一份資料 | 交易前後是否滿足資料約束（主鍵、外鍵、業務規則） |
| 範圍 | 分散式系統的副本之間 | 單一資料庫的交易 |
| 違反時的樣子 | 從副本讀到過時的值 | 餘額變成負數、外鍵指向不存在的列 |

**支援 ACID 交易不代表是 CP 系統**，反過來也一樣。Cassandra 有輕量交易（LWT），整體仍以 AP 設計為主；Delta Lake 提供 ACID 表交易，但它的底層物件儲存並不因此變成 CP 系統。

---

## 二、逐一看實際系統

下表是常見的傾向，**不是所有設定下的絕對分類**。同一個系統換一組參數，行為就可能換邊。

| 系統 | 常見傾向 | 決定行為的關鍵 |
|---|---|---|
| Cassandra | AP | 每次請求的一致性等級（`ONE`、`QUORUM`、`ALL`） |
| DynamoDB | 依讀取模式而定 | `ConsistentRead`；Global Tables 的設定 |
| MongoDB Replica Set | CP | 單一 primary 寫入；`w: "majority"` |
| Spanner、CockroachDB | CP | 共識協定（Paxos / Raft） |
| HBase | CP | 每個 region 同一時間只由一台 RegionServer 服務 |
| ClickHouse（ReplicatedMergeTree） | 讀取偏 AP，單一標籤不準確 | 預設非同步複寫，副本可能讀到舊資料；連不上 Keeper 時拒絕寫入。`insert_quorum` 會改變取捨 |
| Redshift、Snowflake、BigQuery | 不宜直接標記 | 見第三節 |

### 2.1 Cassandra：AP，但一致性可調

Cassandra 沒有主節點，每個副本都可以接受寫入。分區發生時，兩側的節點只要滿足請求的一致性等級，就繼續服務，資料暫時分歧，恢復後再透過 read repair 和 anti-entropy repair 同步。

但它可以逐請求調整：

```
Replication Factor = 3
Write Consistency  = QUORUM   → 需要 2 個副本確認
Read Consistency   = QUORUM   → 需要 2 個副本回應
W + R = 4 > 3                 → 讀寫集合必有交集
```

交集保證讀取至少會碰到一個有新寫入的副本，但**不等於線性一致**。Cassandra 用每筆寫入的時間戳決定哪個值勝出（最後寫入者勝），時間戳由客戶端或協調節點的時鐘產生；時鐘偏差時，較晚確認的寫入可能帶著較小的時間戳，讀取就會回傳較早的值。並行寫入與寫入部分失敗也會造成類似的短暫異常。需要真正的線性一致時，要用輕量交易（LWT，`IF` 條件加 `SERIAL` 一致性等級），代價是多輪 Paxos 的延遲。

代價是分區時，少數派那一側湊不到 2 個副本，請求就會失敗。也就是說，**用 QUORUM 的 Cassandra 在分區時的行為更接近 CP**。說 Cassandra 是 AP，指的是它預設常用的 `ONE` 等級與無主節點的設計。

### 2.2 DynamoDB：依讀取模式而定

| 讀取模式 | 行為 |
|---|---|
| 最終一致讀取（預設） | 可能讀到稍舊的資料，延遲與成本較低 |
| 強一致讀取（`ConsistentRead=True`） | 反映讀取前所有已成功的寫入；成本是最終一致讀取的兩倍 |

```python
table.get_item(Key={"order_id": "1001"}, ConsistentRead=True)
```

注意兩個限制：全域次要索引（GSI）不支援強一致讀取；Global Tables 跨區域預設是非同步複寫，以最後寫入者勝解決衝突。所以 DynamoDB 的答案是「看你用哪一種讀取、哪一種部署」。

### 2.3 MongoDB Replica Set：CP 傾向

一個 primary 負責寫入，secondary 複寫 primary。分區發生時，primary 若無法和多數成員通訊就會退位，少數派一側不再接受寫入，直到多數派選出新的 primary。

```
       分區前                               分區後
    ┌─────────┐                ┌──────────┐  ╳  ┌────────────┐
    │ Primary │                │ 舊Primary│  ╳  │ Secondary  │
    └──┬───┬──┘                │ （退位） │  ╳  │ Secondary  │
       │   │                   └──────────┘  ╳  │ → 選出新的 │
  ┌────┘   └────┐               少數派：     ╳  │   Primary  │
┌──────────┐ ┌──────────┐       停止寫入        └────────────┘
│Secondary │ │Secondary │                       多數派：繼續寫入
└──────────┘ └──────────┘
```

搭配 `w: "majority"`，已確認的寫入在選主後不會被回滾。MongoDB 5.0 起多數部署的預設就是 majority，但**含 arbiter 的副本組（例如 primary + secondary + arbiter）預設可能是 `w: 1`**，所以關鍵寫入應該明確設定。用 `w: 1` 時，舊 primary 上尚未複寫的寫入在選主後會被回滾，一致性保證就弱很多。

寫入端之外還有讀取端：選主期間，讀 primary 的請求可能還打到即將退位的舊 primary，讀到比新 primary 舊的資料。要符合 CAP 定義的線性一致讀取，需要 `readConcern: "linearizable"`，它只適用於單一文件的讀取，而且延遲較高。

### 2.4 Spanner 與 CockroachDB：CP

兩者都用共識協定：寫入要多數副本同意才提交。多數派無法達成時，交易等待或失敗，不會為了可用性接受可能衝突的寫入。

Eric Brewer 在 2017 年一篇討論 Spanner 的文章中有一個常被引用的說法：它技術上是 CP，但由於底層網路的分區極少，實際可用性高到使用者幾乎可以把它當成 CA 系統。這正好說明 CAP 標籤無法描述系統在**正常時**的表現。

### 2.5 ClickHouse：預設非同步，讀取偏 AP

`ReplicatedMergeTree` 寫入任一副本即回覆成功，再透過 Keeper 協調、非同步地把資料片段複製到其他副本。剛寫完就讀另一個副本，可能讀到舊資料。

但寫入並不是「任何一側都能繼續」：`INSERT` 需要 Keeper，連不上 Keeper 時會丟出例外，`SELECT` 則不經過 Keeper，仍可回傳本地（可能過時）的資料。所以單一的 AP 標籤只描述了讀取那一半。

開啟 `insert_quorum` 會要求多個副本確認後才回覆，搭配 `select_sequential_consistency` 讀取，取捨就往一致性移動，分區時寫入也可能因此失敗。

---

## 三、資料倉儲：為什麼不宜直接標 CP 或 AP

Redshift、Snowflake、BigQuery 都支援交易，但「支援 ACID」推論不出它們在網路分區時的選擇。更根本的原因是：**它們是單一區域內的託管服務，內部的複寫與故障處理對使用者不透明**，使用者也沒有一個可以選擇 C 或 A 的旋鈕。

```
          Redshift                   Snowflake
    ┌──────────────┐          ┌──────────────────────┐
    │ Leader Node  │          │ Cloud Services       │ 中繼資料、交易
    └──────┬───────┘          ├──────────────────────┤
  ┌────────┼────────┐         │ Virtual Warehouses   │ 運算，可多個叢集
  ▼        ▼        ▼         ├──────────────────────┤
┌───────┐┌───────┐┌───────┐   │ Storage（物件儲存）  │ 資料
│Compute││Compute││Compute│   └──────────────────────┘
└───────┘└───────┘└───────┘
 MPP：Leader 協調、平行處理    儲存與運算分離
```

對資料倉儲，面試時更值得談的是這幾件事：

| 問題 | 為什麼重要 |
|---|---|
| 交易隔離等級 | Redshift 支援 SERIALIZABLE 與 SNAPSHOT 隔離；Snowflake 標準表是 READ COMMITTED；BigQuery 多語句交易用快照隔離。決定並行寫入會不會互相干擾 |
| 資料可見性 | 載入完成後，查詢多快看得到；物化視圖、快取是否落後 |
| 跨區域複寫 | 災難復原用的跨區域副本通常是非同步的，有 RPO |
| 故障時的行為 | 叢集或倉儲故障時，查詢是失敗、重試，還是切到備援 |

所以對這三個系統，比較好的回答是：「我不會直接標 CP 或 AP。它們是託管的分析型倉儲，我會改問它們的隔離等級、資料可見性和跨區域複寫的保證。」

Delta Lake 與 Iceberg 也是同樣道理。它們是**表格式**，不是和 Cassandra 同一層級的資料庫服務：ACID 來自交易日誌或中繼資料指標的原子提交，而這個原子性又依賴底層儲存或 catalog 提供的條件寫入。

---

## 四、PACELC：補上沒有分區的時候

CAP 只描述分區發生時。但分區很少見，系統大部分時間在正常運作，這時仍然有取捨：**要等副本確認（一致），還是直接回覆（低延遲）**。PACELC 把兩種情況放在一起：

```
if Partition:   選 Availability 或 Consistency     （P → A / C）
Else:           選 Latency 或 Consistency          （E → L / C）
```

| 系統 | 分區時 | 正常時 | 寫法 |
|---|---|---|---|
| Cassandra（`ONE`）、DynamoDB 最終一致讀取 | A | L | PA/EL |
| Spanner、CockroachDB | C | C | PC/EC |
| MongoDB（`w: "majority"` + `readConcern: "linearizable"`，單一文件） | C | C | PC/EC |
| PostgreSQL 主節點 + 非同步副本，讀副本 | 視故障轉移策略 | L | —/EL |

PACELC 和 [Part 20](/posts/de-system-design-interview-part20-sync-async-semi-sync-replication-zh/) 直接對應：同步複寫就是 EC（正常時也為一致付出延遲），非同步複寫就是 EL。

---

## 五、對資料管線設計的影響

回到面試題的後半段：分類對管線設計有什麼影響？

| 情境 | 影響 | 做法 |
|---|---|---|
| 從 AP 系統（Cassandra、DynamoDB 最終一致讀取）抽資料 | 快照可能漏掉剛寫入的資料 | 優先改用 CDC（DynamoDB Streams、Cassandra CDC）。只能讀表時，上界留緩衝只能**降低**風險，因為最終一致沒有保證的延遲上限；還要有回溯重讀與對帳，接住超過緩衝的延遲 |
| 從讀副本抽資料 | 副本落後 | 監控複寫延遲，延遲過大時暫停或延後執行 |
| 下游寫入 AP 傾向的服務層（ClickHouse） | 剛寫完的資料，另一個副本不一定看得到 | 看板容忍秒級延遲；對帳要兩端一起處理：寫入用 `insert_quorum`，讀取加 `select_sequential_consistency`，或指定讀確定有資料的副本。只做寫入端 quorum，對帳查詢仍可能打到落後的副本而誤報缺資料 |
| 跨區域的倉儲副本 | 非同步，落後時間沒有硬性上限 | RPO 是目標，不是保證：監控實際落後時間，超過目標時暫停下游或標示資料不完整 |
| 需要讀到自己剛寫的資料（例如 WAP 的稽核步驟） | 最終一致的讀取會誤判 | 稽核步驟用強一致讀取，或讀同一個提交的快照 |

一個通用的原則：**每一個資料來源都問一次「我讀到的可能落後多少」**，再決定擷取的上界、對帳的頻率和下游能承諾的新鮮度。

---

## 六、為什麼選 X 不選 Y

| 選擇 | 選 X 的理由 | 不選 Y 的理由 | 什麼時候改選 Y |
|---|---|---|---|
| CP 傾向（Spanner、MongoDB majority）vs AP 傾向（Cassandra ONE） | 不會讀到過時或衝突的資料 | AP 在分區時可能讓兩側各自接受衝突的寫入 | 寫入量極大、跨區域、可以接受最後寫入者勝的資料（例如使用者活動紀錄） |
| Cassandra QUORUM vs ONE | 讀取一定會碰到有新寫入的副本（時鐘偏差時仍可能回傳舊值） | ONE 在副本落後時讀到舊值 | 延遲比正確性重要，且資料之後會被覆寫 |
| DynamoDB 強一致讀取 vs 最終一致讀取 | 讀到最新寫入 | 最終一致可能讀到舊值 | 讀多寫少、可接受秒級延遲的讀取：成本減半 |
| 用 CAP 回答倉儲問題 vs 用隔離等級與可見性回答 | — | CAP 標籤無法描述單一區域託管服務的行為 | 題目是自建的分散式資料庫時，CAP 才是合適的框架 |

---

## 七、自我檢查

**Q1. Cassandra 預設偏向 AP，代表什麼？**  
分區發生時優先維持可用性，可能暫時回傳不一致的資料。它仍然有複寫，也可以用 QUORUM 取得較強的一致性。

**Q2. Redshift 支援 ACID 交易，所以它是 CP？**  
不是。ACID 描述交易，CAP 描述分區時副本的取捨，兩者的 C 不是同一件事。

**Q3. Cassandra 讀寫都用 QUORUM，分區時會怎樣？**  
需要足夠的副本回應；少數派一側湊不到 quorum，請求會失敗。它換到了一致性，失去了那一側的可用性。

---

## 八、系統效應

| 回答方式 | 面試官聽到的 |
|---|---|
| 「Redshift 是 CP，Cassandra 是 AP」 | 背過標籤，但不確定標籤的意義 |
| 「Cassandra 預設 AP，但 QUORUM 會換到一致性；MongoDB 靠 majority 選主所以偏 CP」 | 理解標籤背後的機制與設定 |
| 「Redshift、Snowflake 我不會用 CAP 分類，我會看隔離等級、資料可見性和跨區域複寫」 | 知道框架的適用範圍，能把問題轉成對設計有用的問題 |
| 「再加上 PACELC：正常時要不要為一致性付延遲」 | 能把分散式理論連回日常的延遲與成本 |

一句話總結：CAP 是理解分散式系統**在故障時怎麼取捨**的工具，不是替資料倉儲排名的標籤。選型時看的是一致性、可用性、延遲和成本的實際需求，再加上 PACELC 提醒的那一點：沒有分區的時候，一致性同樣有代價。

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
- **Part 21：CAP 與 PACELC——別急著替資料倉儲貼 CP 或 AP 標籤**（本篇）
- [Part 22：Avro、Parquet 與 ORC——依讀寫模式選檔案格式](/posts/de-system-design-interview-part22-avro-parquet-orc-file-formats-zh/)
- [Part 23：增量更新——擷取、套用與水位線](/posts/de-system-design-interview-part23-incremental-load-cdc-watermark-zh/)

**延伸閱讀**

- Seth Gilbert、Nancy Lynch，"Brewer's Conjecture and the Feasibility of Consistent, Available, Partition-Tolerant Web Services"（2002）
- Daniel Abadi，"Consistency Tradeoffs in Modern Distributed Database System Design"（IEEE Computer, 2012）——PACELC
- Apache Cassandra 文件：Consistency levels
- Amazon DynamoDB 文件：Read consistency
- MongoDB 文件：Write Concern；Replica Set Elections
