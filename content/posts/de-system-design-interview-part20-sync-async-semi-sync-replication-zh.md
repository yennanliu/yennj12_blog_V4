---
title: "DE 系統設計面試指南 Part 20：同步、非同步與半同步複寫——什麼時候才算寫入成功"
date: 2026-12-02T07:10:00+08:00
draft: false
weight: 20
description: "複寫方式的差別只有一個問題：主節點在什麼時候回覆客戶端「寫入成功」。本篇比較同步、非同步、半同步與 Quorum 複寫的延遲、RPO 與可用性，整理 PostgreSQL、MySQL、Kafka、Aurora 等系統的實際設定，並說明複寫延遲與故障轉移對 CDC 管線和下游資料的影響。"
categories: ["all", "engineering", "architecture"]
tags: ["RKK", "Interview", "Data Engineering", "System Design", "Replication", "High Availability", "PostgreSQL", "MySQL", "Kafka", "CDC", "Consistency"]
authors: ["yen"]
readTime: "9 min"
series: ["de-system-design-interview"]
---

> 多數人被問「同步和非同步複寫差在哪」，會回答「同步比較安全，非同步比較快」。  
> 面試官接著問：「安全是指什麼？快多少？副本掛了，主節點的寫入會怎樣？」  
> 所有差別都來自同一個問題：**主節點在什麼時候回覆「寫入成功」**。  
> 回覆得越早，延遲越低、可用性越高，但回覆過的資料越有可能在故障時消失。

[Part 19](/posts/de-system-design-interview-part19-idempotent-upsert-patterns-zh/) 處理的是「同一筆資料寫兩次」。本篇處理相反的問題：**一筆已經回覆成功的資料，會不會在故障之後不見**。這也是 [Part 21](/posts/de-system-design-interview-part21-cap-pacelc-data-systems-zh/) 談 CAP 時的基礎：一個系統偏向一致還是偏向可用，很大程度上就是由它的複寫方式決定的。

---

## 面試情境

> **面試官**：「訂單資料庫的主節點凌晨當機，自動故障轉移到副本。早上對帳時發現兩件事：第一，資料庫裡少了當機前最後幾秒的訂單，但客戶當時都收到了『下單成功』；第二，資料湖裡反而有幾筆資料庫查不到的訂單。這是怎麼發生的？你會怎麼改？」

這題同時考複寫的機制和它對資料管線的影響。第二個現象是 DE 特有的：CDC 從舊主節點讀到了後來被丟掉的寫入。

---

## 一、核心問題：回覆成功的時機

### 1.1 同步複寫

主節點**和副本都寫入**之後，才回覆客戶端成功。

```
Client        Primary          Replica
  │── write ──►│                 │
  │            │── replicate ───►│
  │            │                 │ 寫入並持久化
  │            │◄──── ACK ───────│
  │◄── OK ─────│                 │

延遲 = 主節點寫入 + 一次網路來回 + 副本寫入
```

### 1.2 非同步複寫

主節點**自己寫入**之後就回覆成功，副本之後再追上。

```
Client        Primary          Replica
  │── write ──►│                 │
  │◄── OK ─────│                 │
  │            │── replicate ───►│（背景進行，落後幾毫秒到幾分鐘）

延遲 = 主節點寫入
```

一句話對照：同步是「大家都存好了才算成功」，非同步是「我存好就算成功，副本晚點跟上」。

### 1.3 用兩個指標描述差別

- **RPO（Recovery Point Objective）**：故障時**最多能接受**遺失多少資料，通常以時間表示。它是目標，不是實際值：系統實際可能遺失的範圍要小於它，目標才算達成。
- **寫入延遲**：客戶端從送出到收到成功的時間。

| | 同步 | 非同步 |
|---|---|---|
| 故障時可能遺失的範圍 | 0：回覆成功的寫入至少存在兩個節點 | 故障當下還沒送到副本的部分，大約等於當時的複寫延遲 |
| 寫入延遲 | 加上一次到副本的網路來回 | 只有主節點本身 |
| 副本故障時 | 寫入卡住或失敗 | 主節點照常寫入 |
| 吞吐量 | 受最慢的副本限制 | 不受副本影響 |
| 讀副本 | 能讀到最新資料（視設定而定） | 可能讀到舊資料 |

---

## 二、延遲的數字：距離決定代價

同步複寫的代價幾乎全部來自網路來回時間（RTT）。以典型雲端環境的數量級估算：

| 副本位置 | 典型 RTT | 單筆提交延遲（本地 1 ms） | 單一連線依序提交的上限 |
|---|---|---|---|
| 非同步（不等副本） | — | ~1 ms | ~1,000 筆/秒 |
| 同區域、不同可用區（AZ） | 1–2 ms | ~2–3 ms | ~400 筆/秒 |
| 同一洲、不同區域 | 30–70 ms | ~30–70 ms | ~15–30 筆/秒 |
| 跨洲 | 100–200 ms | ~100–200 ms | ~5–10 筆/秒 |

「單一連線依序提交的上限」是 `1000 ms ÷ 單筆延遲`，代表一個逐筆提交的程式最多能跑多快。實際系統會用多條連線與 group commit（多筆交易共用一次 flush 與確認）提高總吞吐，但**每一筆交易的延遲**不會變短。

這張表直接說明了業界的常見組合：AZ 之間只多 1–2 ms，值得用同步換取 RPO = 0；跨區域每筆多 30 ms 以上，通常不值得，改用非同步。

---

## 三、介於兩者之間的做法

### 3.1 半同步複寫（Semi-synchronous）

只要**至少一個副本**確認收到，就回覆成功，其他副本非同步跟上。

- **MySQL semi-sync**：等待副本把交易寫進 relay log 並回覆確認（是「收到」，不是「已套用」）。MySQL 5.7 起預設的 `AFTER_SYNC` 模式在等到確認之後才讓交易對其他連線可見，避免主節點當機時出現「別人讀到了、但副本沒有」的幻讀。
- **逾時退回非同步**：等待超過逾時設定（預設 10 秒），MySQL 會自動降級成非同步，等副本追上再恢復。參數名稱依外掛而定：MySQL 8.0.26 起的新外掛是 `rpl_semi_sync_source_timeout`，5.7 與舊外掛是 `rpl_semi_sync_master_timeout`。這是**可用性優先**的設計，但降級期間回覆成功的寫入仍可能在故障轉移時遺失。

### 3.2 PostgreSQL：用一個參數調整等待的深度

PostgreSQL 串流複寫預設是非同步。設定 `synchronous_standby_names` 之後變成同步，而 `synchronous_commit` 決定要等副本做到哪一步：

| `synchronous_commit` | 主節點等到… | 主節點當機時 | 讀副本能否立即看到 |
|---|---|---|---|
| `off` | 不等本地 WAL 落盤 | 本機也可能遺失最近的交易 | 否 |
| `local` | 本地 WAL 落盤 | 副本可能沒有 | 否 |
| `remote_write` | 副本收到並寫入作業系統快取 | 副本機器也當機才會遺失 | 否 |
| `on`（設定同步副本時） | 副本 WAL 落盤 | 不遺失（升級的是已確認的副本時） | 否 |
| `remote_apply` | 副本已套用 | 不遺失（同上） | 是，但只限已確認的副本 |

副本清單有兩種寫法：

```
synchronous_standby_names = 'FIRST 1 (s1, s2)'  # 優先等 s1，掛了改等 s2
synchronous_standby_names = 'ANY 1 (s1, s2)'    # 任一個確認即可
```

「不遺失」有一個前提：**故障轉移時升級的必須是確認過這筆交易的副本**。以 `FIRST 1 (s1, s2)` 為例，s1 確認了，s2 可能還落後；如果故障轉移選中 s2，已回覆成功的交易一樣會消失。故障轉移工具（例如 Patroni）要依 WAL 位置挑選最新的同步副本，或只允許升級同步副本。

和 MySQL 不同，**PostgreSQL 不會自動降級**：同步副本全部失聯時，主節點的提交會一直等待。這是一致性優先的設計，所以通常至少配置兩個候選副本。

### 3.3 Quorum（多數決）複寫

N 個副本中，寫入要 **W** 個確認、讀取要問 **R** 個；只要 **W + R > N**，讀到的節點集合和寫入的節點集合一定有交集。

```
N = 3，W = 2，R = 2

寫入 X=5    ┌──────┐  ┌──────┐  ┌──────┐
           │ A: 5 │  │ B: 5 │  │ C: 舊 │   ← 兩個確認即回覆成功
           └──────┘  └──────┘  └──────┘
讀取                  ┌──────┐  ┌──────┐
                     │ B: 5 │  │ C: 舊 │   ← 任兩個節點必含一個新值
                     └──────┘  └──────┘
                     比較版本，回傳 5
```

例子：

- **Cassandra**：N = 3 時讀寫都用 `QUORUM`（W = 2、R = 2）。
- **Amazon Aurora**：儲存層 6 份副本分散在 3 個 AZ，寫入需 4/6、讀取需 3/6；可以承受整個 AZ 失效仍繼續寫入。
- **Raft / Paxos**（etcd、CockroachDB、Spanner、Kafka KRaft 的 metadata）：多數節點確認即提交。

W + R > N 是必要條件，不是全部。Cassandra 這類無主節點系統在並行寫入、部分寫入失敗、或使用 hinted handoff 時，仍可能出現短暫的異常；要真正的線性一致，需要共識協定或輕量交易（LWT）。

### 3.4 Kafka：ISR 與 acks

Kafka 的 partition 有一個 leader 和一組 in-sync replicas（ISR）。生產者用 `acks` 決定等多少確認：

| 設定 | 行為 | Leader 當機時 |
|---|---|---|
| `acks=0` | 不等任何確認 | 可能遺失 |
| `acks=1` | 只等 leader 寫入 | leader 還沒複寫就當機會遺失 |
| `acks=all` + `min.insync.replicas=2` | 等所有 ISR 確認，且 ISR 至少 2 個 | 不遺失；ISR 不足時寫入直接失敗（NotEnoughReplicas） |

關鍵資料管線的標準組合是 `replication.factor=3`、`min.insync.replicas=2`、`acks=all`，並保持 `unclean.leader.election.enable=false`（預設值），避免不在 ISR 裡、資料落後的副本被選成 leader。

---

## 四、非同步複寫的三個問題

### 4.1 故障轉移時遺失資料

```
t1  Primary 寫入訂單 X，回覆客戶「成功」
t2  Primary 當機（X 還沒送到 Replica）
t3  Replica 升級為新 Primary → X 消失
```

這就是面試情境的第一個現象：客戶收到成功，資料庫卻沒有。遺失的量等於故障當下的複寫延遲，平常可能只有幾毫秒，但在大批次寫入或網路壅塞時可能是幾十秒。

**對策：** 關鍵資料改用同步或半同步；監控複寫延遲並設告警；保留 WAL / binlog 封存，事後用來對帳和補救。

### 4.2 腦裂（Split Brain）

網路分區時，舊主節點以為自己還是主節點，新主節點也已經被選出，兩邊都接受寫入，資料就分歧了。

**對策：** 用共識協定選主（Raft、ZooKeeper、etcd）；用 fencing token 讓儲存層拒絕舊主節點的寫入；或用 STONITH（Shoot The Other Node In The Head）直接把舊節點關掉。

### 4.3 讀到舊資料

非同步副本落後時，從副本讀取會出現三種異常：

| 異常 | 情境 | 對策 |
|---|---|---|
| **讀不到自己剛寫的資料**（read-your-writes） | 使用者改完個人檔案，重新整理後從副本讀到舊資料 | 寫入後一段時間內讀主節點；或記住寫入的 LSN，等副本追上再讀 |
| **時間倒退**（monotonic reads） | 第一次讀到新資料，第二次打到更慢的副本，讀到舊資料 | 同一個使用者固定讀同一個副本 |
| **因果順序錯亂**（consistent prefix） | 先看到「回覆」，才看到「問題」 | 有因果關係的寫入放在同一個分區，或使用因果一致性 |

---

## 五、對資料管線的影響

回到面試情境的第二個現象：資料湖裡有資料庫查不到的訂單。

```
         舊 Primary                新 Primary（原 Replica）
       ┌────────────────┐             ┌────────────────┐
X ────►│ binlog: X      │── 未送達 ─✗ │ 沒有 X         │
       └───────┬────────┘             └────────────────┘
               │ CDC 已讀到 X
               ▼
       ┌────────────────┐
       │ Kafka → 資料湖 │ ← X 已經寫進下游
       └────────────────┘

t3 故障轉移後：資料庫沒有 X，資料湖有 X → 兩邊不一致
```

CDC 讀的是主節點的交易日誌。主節點把 X 寫進 binlog 並回覆成功，CDC 也把它送進了 Kafka，但副本還沒收到就發生故障轉移。新主節點上沒有 X，下游卻有。

要注意，**改成同步複寫也不能完全排除這種情況**：CDC 讀取日誌的速度可能比副本確認還快，在副本確認之前就把變動送出去。要從根本上擋住，必須讓 CDC 只讀到副本已經確認的位置，例如 PostgreSQL 17 的 `synchronized_standby_slots`，讓邏輯複寫等指定的實體副本確認後才送出變動；做不到時，就靠故障轉移後的對帳。

DE 需要處理的地方：

| 問題 | 做法 |
|---|---|
| CDC 讀到後來被丟掉的寫入 | 讓 CDC 只讀副本已確認的位置（PG 17 `synchronized_standby_slots`）；否則故障轉移後以新主節點為準對帳主鍵與加總，下游保留 `source_lsn` 以便追查 |
| 故障轉移後 CDC 的位置不連續 | MySQL 用 GTID 讓 connector 在新主節點找到對應位置；PostgreSQL 的邏輯複寫槽在 PG 17 之前不會跟著故障轉移，需要重建槽並重新快照或補資料 |
| 從讀副本做 ETL | 副本可能落後，增量擷取的上界要預留緩衝（見 [Part 23](/posts/de-system-design-interview-part23-incremental-load-cdc-watermark-zh/)） |
| Kafka 作為管線的持久層 | `acks=all`、`min.insync.replicas=2`、`replication.factor=3`，並關閉 unclean leader election |
| 跨區域複寫的資料（S3 CRR、倉儲 DR 副本） | 視為有延遲的副本；下游讀取前檢查複寫狀態，並定期比對筆數與加總 |

面試情境的完整回答：第一個現象是**非同步複寫會遺失已回覆成功的寫入**，訂單這類資料應該在區域內改用同步或 quorum（半同步要留意逾時降級），並讓故障轉移只升級已確認的副本；第二個現象是**CDC 比副本更早看到寫入**，能讓 CDC 等副本確認就這樣設定，否則在故障轉移後以新主節點為準做一次對帳，把下游多出來的資料標記或修正。

---

## 六、實際系統的預設與選項

| 系統 | 預設 | 可調整成 |
|---|---|---|
| PostgreSQL 串流複寫 | 非同步 | `synchronous_standby_names` 同步或 quorum |
| MySQL | 非同步 | semi-sync；Group Replication 用 Paxos 多數決 |
| Amazon RDS Multi-AZ（單一備援執行個體） | 同步到備援 | Read Replica 是非同步 |
| Amazon Aurora | 儲存層 4/6 quorum | Global Database 跨區域非同步，延遲通常在 1 秒內 |
| Kafka | 由生產者的 `acks` 決定 | `acks=all` + `min.insync.replicas` |
| Cassandra | 每次請求指定一致性等級 | `ONE` 到 `ALL`，跨資料中心用 `LOCAL_QUORUM` |
| MongoDB | `w: "majority"`（5.0 起的預設；含 arbiter 的部署可能預設 `w: 1`，建議明確設定） | `w: 1` 只等 primary |
| Redis | 非同步 | `WAIT` 可等副本確認，但故障轉移仍可能遺失 |
| ClickHouse ReplicatedMergeTree | 非同步 | `insert_quorum` |
| Spanner / CockroachDB | 共識協定（同步多數決） | 副本位置決定延遲 |
| S3 跨區域複寫（CRR） | 非同步，多數物件在 15 分鐘內完成 | Replication Time Control 承諾 99.99% 物件在 15 分鐘內 |

---

## 七、怎麼選

| 考量 | 選同步、半同步或 Quorum | 選非同步 |
|---|---|---|
| 能否容忍遺失資料 | 不能（RPO = 0）：同步或 quorum，且故障轉移只升級已確認的副本。MySQL semi-sync 逾時會退回非同步，單靠它達不到 | 可以容忍幾秒到幾分鐘 |
| 寫入延遲要求 | 可接受多 1–2 ms（同區域） | 要求最低延遲 |
| 副本距離 | 同區域、不同 AZ | 跨區域、跨洲 |
| 資料類型 | 金流、訂單、庫存、帳務 | 日誌、點擊流、分析資料、快取 |
| 副本用途 | 高可用、自動故障轉移 | 分擔讀取、報表、災難復原 |

業界最常見的組合是兩層：

```
        同一區域（AZ 間 1–2 ms）                 跨區域（30 ms 以上）
Primary ─同步/quorum─► AZ-b、AZ-c 副本 ─非同步─► DR 區域副本
        不遺失，自動故障轉移                     可能遺失數秒，抵禦區域失效
```

---

## 八、為什麼選 X 不選 Y

| 選擇 | 選 X 的理由 | 不選 Y 的理由 | 什麼時候改選 Y |
|---|---|---|---|
| 區域內同步 vs 非同步 | 多 1–2 ms 換 RPO = 0 | 非同步在故障轉移時會遺失已回覆的寫入 | 資料可重建（日誌、快取），或寫入延遲是硬性要求 |
| 跨區域非同步 vs 同步 | 不必每筆多付 30–200 ms | 同步跨區域會讓延遲與可用性都受最遠副本限制 | 監管要求跨區域 RPO = 0，且業務能接受高延遲（通常改用共識型資料庫） |
| Quorum（ANY 1 of 2）vs 指定單一同步副本 | 任一副本失效都不阻塞寫入 | 只指定一個同步副本，它一掛主節點就卡住 | 只有一個副本可用的小型部署 |
| MySQL semi-sync vs Group Replication | 改動小、延遲低 | Group Replication 要多數決，延遲較高、運維較複雜 | 需要多主寫入或自動、無資料遺失的選主 |
| Kafka `acks=all` vs `acks=1` | Leader 當機不遺失 | `acks=1` 在 leader 切換時會丟訊息 | 遙測、指標等可接受少量遺失的高流量資料 |

---

## 九、系統效應

| 指標 | 全部非同步 | 區域內同步 + 跨區域非同步 |
|---|---|---|
| 單筆寫入延遲 | ~1 ms | ~2–3 ms |
| AZ 故障時可能遺失的資料 | 數毫秒到數十秒 | 0 |
| 區域故障時可能遺失的資料 | 數秒 | 數秒 |
| 單一副本故障時的寫入 | 不受影響 | 不受影響（有第二個候選副本時） |
| CDC 下游出現「幽靈資料」的機會 | 每次故障轉移都可能 | 大幅降低；要完全排除還需讓 CDC 等副本確認 |

一句話總結：同步複寫用**延遲和可用性**換**不遺失和強一致**；非同步複寫用**可能遺失和讀到舊資料**換**低延遲和高可用**。實務上多採折衷：**區域內用同步或 quorum，跨區域用非同步**，再依資料的重要程度調整每一條寫入路徑的等級。

---

## 十、系列導航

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
- **Part 20：同步、非同步與半同步複寫——什麼時候才算寫入成功**（本篇）
- [Part 21：CAP 與 PACELC——別急著替資料倉儲貼 CP 或 AP 標籤](/posts/de-system-design-interview-part21-cap-pacelc-data-systems-zh/)
- [Part 22：Avro、Parquet 與 ORC——依讀寫模式選檔案格式](/posts/de-system-design-interview-part22-avro-parquet-orc-file-formats-zh/)
- [Part 23：增量更新——擷取、套用與水位線](/posts/de-system-design-interview-part23-incremental-load-cdc-watermark-zh/)

**延伸閱讀**

- PostgreSQL 文件：High Availability — Synchronous Replication；`synchronous_commit`
- MySQL 文件：Semisynchronous Replication
- Apache Kafka 文件：Replication；`min.insync.replicas`
- Martin Kleppmann，《Designing Data-Intensive Applications》第 5 章 Replication
