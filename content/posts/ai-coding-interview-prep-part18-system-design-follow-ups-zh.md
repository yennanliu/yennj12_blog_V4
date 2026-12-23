---
title: "AI Coding 面試準備 - Part 18 - System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行"
date: 2026-12-03T21:00:00+08:00
draft: false
description: "AI coding 面試的後半段常常從你剛寫的程式轉成 system design。以 task runner 為例，四個追問各用兩分鐘回答：GraphStore 與資料庫、多人編輯的樂觀鎖、真正執行任務的平行與重試、為什麼現在不能水平擴展。每題都照「現況 → 改法 → 代價 → 什麼時候才做」回答。"
categories: ["all", "ai", "architecture"]
tags: ["Interview", "AI Coding", "System Design", "Optimistic Locking", "Idempotency", "Scalability"]
authors: ["yen"]
readTime: "14 min"
weight: 18
series: ["ai-coding-interview-prep"]
---

> 多數候選人把 system design 追問當成一道新題目，從白板上的空方框開始畫。\
> 厲害的候選人從剛寫完的程式碼出發：「現在這一行是注入點，DB 就接在這裡。」\
> 多數候選人一口氣講出 Kafka、Kubernetes、分散式鎖。\
> 厲害的候選人先講現在的限制，再講最小的改法，最後才講什麼規模需要更多。

[Part 13](/posts/ai-coding-interview-prep-part13-task-runner-retro-what-worked-zh/) 結尾留了一個問題：task runner 用不可變 snapshot 解決了併發，但代價是「仍然是單一 process」。面試官聽到這句話，下一個問題幾乎一定是「那要怎麼擴展？」

這不是巧合。[`task_runner_with_dep`](https://github.com/yennanliu/ai_experiment/tree/main/dev/task_runner_with_dep) 的 spec 裡有一張 Roadmap 表：DB、執行紀錄、登入、多人編輯、超大圖、部署、真正執行任務。**你寫在「Out」和「Roadmap」裡的東西，就是面試後半段的題目。**

本篇的論點：**system design 追問考的不是你知道多少元件，而是你能不能從現在的程式碼出發，說出最小的下一步和它的代價。每一題都用同一個結構回答：現況 → 改法 → 代價 → 什麼時候才值得做。**

---

## 一、回答的結構：四步，兩分鐘

```
  ┌──────────┐    ┌──────────┐    ┌──────────┐    ┌──────────────┐
  │ 現況     │───▶│ 改法     │───▶│ 代價     │───▶│ 什麼時候才做  │
  │ 指著程式 │    │ 最小的   │    │ 新增的   │    │ 規模或需求    │
  │ 碼的哪裡 │    │ 下一步   │    │ 複雜度   │    │ 的觸發條件    │
  └──────────┘    └──────────┘    └──────────┘    └──────────────┘
     ~20 秒          ~50 秒          ~30 秒           ~20 秒
```

第一步最常被跳過，卻最有說服力。「現在 `current_graph()` 是唯一的注入點」這句話證明了兩件事：你理解自己的程式碼（不是 AI 寫完就算了），而且你的設計已經為下一步留了位置。

最後一步則是區分資深與否的地方。「用 Postgres」誰都會說；「圖少於 1,000 個節點時，一列 JSONB 就夠了，邊要拆成獨立的表是在需要跨圖查詢的時候」才是判斷。

下面四題，依面試官最可能的提問順序排。

---

## 二、追問 1：「要怎麼把圖存起來？」

### 現況

```python
_current = TaskGraph(DEFAULT_GRAPH)       # 模組層級變數，在 process 記憶體裡

def current_graph() -> TaskGraph:         # 所有 route 透過 Depends 拿圖
    return _current
```

重啟就消失，而且只有一張圖。但 `current_graph()` 已經是唯一的注入點，測試也已經在用 `app.dependency_overrides` 換掉它。

### 改法：先抽介面，再換實作

```
            routes（不用改）
                  │  Depends(current_graph)
                  ▼
        ┌──────────────────────┐
        │  GraphStore（介面）   │   get(graph_id) -> TaskGraph
        │                      │   put(graph_id, graph, version) -> version
        └──────────┬───────────┘
          ┌────────┼─────────────────┐
          ▼        ▼                 ▼
   InMemoryStore  SqliteStore     PostgresStore
   （今天的行為） （單機持久化）     （多台共用）
```

順序很重要：**第一個 PR 只做 `InMemoryGraphStore`**，把 `_current` 包進去，行為完全不變，現有的 2,029 個測試應該全過。第二個 PR 才加 SQLite。這樣每一步都可以單獨驗證。

資料表的第一版：

```sql
CREATE TABLE graphs (                -- 每張圖一列：名字與目前版本
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  version    INTEGER NOT NULL         -- 追問 2 會用到
);

CREATE TABLE graph_versions (        -- 只新增、不修改：每個版本一列
  graph_id   TEXT NOT NULL REFERENCES graphs(id),
  version    INTEGER NOT NULL,
  body       JSONB NOT NULL,          -- 整張圖：{"A": ["B", "C"], ...}
  created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (graph_id, version)
);
```

（以上用 Postgres 的型別寫；SQLite 沒有 `TIMESTAMPTZ` 和 `now()`，那一版用 `TEXT` 存 JSON 與時間、改用 `CURRENT_TIMESTAMP`。）

為什麼版本要各自一列，而不是覆蓋 `body`？因為一個執行可能讀的是版本 7，而執行過程中有人存了版本 8。如果 8 覆蓋了 7，server 重啟或快取被淘汰之後，就再也拿不到那個執行用的圖了。spec Roadmap 裡的「執行紀錄」（記下 graph id 與版本）也要靠這張表才查得回來。

### 代價

- 每次 `/run` 要讀 DB。不過 `TaskGraph` 是不可變的，可以用 `(id, version)` 當 key 快取在記憶體裡，版本沒變就不用重建。
- 多了 migration、連線池、測試要能跑在真的 DB 上。

### 什麼時候改設計

整張圖存成一列 JSONB，在現在的上限（1,000 個節點、10,000 條邊）下沒問題：假設平均節點名稱 10 個字元，10,000 條邊約 100～200 KB，讀一次是毫秒等級。要把邊拆成 `edges(graph_id, src, dst)` 表，是在需要**跨圖查詢**（「哪些圖用到了 `deploy` 這個任務？」）或圖大到不能整張讀進記憶體的時候。沒有這種需求之前，拆表只是增加 join。

---

## 三、追問 2：「兩個人同時改同一張圖怎麼辦？」

### 現況

`PUT /graph` 直接覆蓋。Alice 和 Bob 都讀了版本 1，Alice 先存，Bob 再存，Alice 的修改就無聲無息地消失了。這叫 lost update。

### 改法：版本號 + 樂觀鎖

```mermaid
sequenceDiagram
    participant A as Alice
    participant B as Bob
    participant S as API
    participant D as DB
    A->>S: GET /graphs/g1
    S-->>A: body, version=7
    B->>S: GET /graphs/g1
    S-->>B: body, version=7
    A->>S: PUT /graphs/g1 (base_version=7)
    S->>D: UPDATE ... WHERE id='g1' AND version=7
    D-->>S: 1 row updated
    S-->>A: 200, version=8
    B->>S: PUT /graphs/g1 (base_version=7)
    S->>D: UPDATE ... WHERE id='g1' AND version=7
    D-->>S: 0 rows updated
    S-->>B: 409 Conflict, current version=8
```

核心是一個 transaction 裡的兩行 SQL：

```sql
UPDATE graphs SET version = version + 1
WHERE id = $1 AND version = $2;          -- $2 = 客戶端讀到的版本
-- 影響 0 列 → 有人先存了 → rollback，回 409，附上目前的版本

INSERT INTO graph_versions (graph_id, version, body, created_at)
VALUES ($1, $2 + 1, $3, now());          -- 舊版本保留，不覆蓋
```

（為了讓圖和流程對得上，上面的時序圖把它簡化成一個 `UPDATE`。）

同一個概念還解決了另一個問題：**執行時讀哪個版本？** `/run` 開始時讀一個固定的 `(id, version)`，整個執行過程都用它；因為 `graph_versions` 只新增不修改，這個版本之後永遠查得到。這其實就是 Part 13 的不可變 snapshot，只是從「一個 process 裡的物件」變成「DB 裡的一列」。

### 為什麼不用悲觀鎖

悲觀鎖（編輯前先鎖住圖）在使用者開著編輯頁面去吃午餐時會卡住所有人，還要處理鎖的逾時。圖的編輯頻率低、衝突少，樂觀鎖讓絕大多數的存檔幾乎沒有額外成本，只在真的衝突時讓一個人重試。

### 什麼時候改設計

如果衝突變得頻繁（例如十幾個人同時編輯一張大圖），409 會讓人一直重試。那時才需要更細的粒度：每個節點各自有版本，或改用操作式的修改（「加一條邊 A→E」而不是「整張圖換成這個」）。這和 [Part 8](/posts/ai-coding-interview-prep-part8-mock-nl-bi-editing-reports-zh/) 讓 LLM 輸出小 patch 而不是整份重新生成，是同一個想法。

---

## 四、追問 3：「如果每個任務是真的要執行的指令呢？」

### 現況

「執行」只是把節點名稱 append 到 list。Kahn 的 `ready` deque 一次只拿一個。

### 改法：ready queue 天生就是平行的

Kahn 演算法裡，`ready` 裡的任務彼此之間沒有依賴，可以同時跑。換成真正的執行：

```
              ┌───────────────────────────────┐
              │ Scheduler                      │
              │ indegree 表 + ready queue      │
              └───────┬───────────────▲────────┘
        ready 的任務   │               │ 完成事件：把後續任務的
        （彼此獨立）   ▼               │ indegree 減一，歸零就入隊
              ┌─────────────────────────────┐
              │ Worker pool（N 個）          │
              │  w1: lint    w2: test   ... │
              └─────────────────────────────┘

  diamond 範例：A 跑完 → B、C 同時進 ready → 兩個 worker 平行跑
               → B、C 都完成，D 的 indegree 歸零 → D 入隊
```

每個任務需要一個狀態機：

```
  PENDING ──▶ READY ──▶ RUNNING ──▶ SUCCEEDED
                           │
                           ├──▶ FAILED ──▶（重試次數 < 上限）──▶ READY
                           │                 （用完）──▶ 下游全部 SKIPPED
                           └──▶ TIMED_OUT ──▶ 同 FAILED
```

### 代價：三件一定要講的事

| 問題 | 為什麼會發生 | 做法 |
|---|---|---|
| **重試會重複執行** | worker 跑完了但回報前斷線，scheduler 以為失敗 | 任務的**效果**要冪等：同一個 `(run_id, task)` 執行兩次，對外部世界的影響和一次相同（不只是回傳值相同）。做不到時，用 `(run_id, task)` 當去重 key，而且「記錄已執行」和「產生效果」要在同一個 transaction 裡，否則兩步之間當掉還是會重複 |
| **失敗要不要擋下游** | `test` 失敗，`deploy` 還要跑嗎？ | 預設擋，下游標 `SKIPPED`；少數任務標 `allow_failure` |
| **scheduler 自己掛掉** | 狀態只在記憶體裡 | 每次狀態變化寫進 DB（`task_runs` 表），重啟後從 DB 恢復 |

冪等那一列是面試官最常追問的。[Part 9](/posts/ai-coding-interview-prep-part9-mock-reviewing-ai-pr-zh/) 審查的金流 webhook，考的就是同一件事：**「至少一次」的投遞加上冪等的處理，才等於「效果上恰好一次」。**

### 什麼時候才做

單機上用 `concurrent.futures.ThreadPoolExecutor` 就能平行跑，不需要任何新元件。需要多台 worker、跨機器的佇列（Redis、SQS 這類）是在單機的 CPU 或記憶體不夠、或任務要跑在不同的環境裡的時候。再往上，Airflow、Temporal 這類工作流引擎已經做好了狀態機、重試、排程；如果需求是「穩定地跑 DAG」，用現成的通常比自己寫划算。**能說出「這時候我不會自己寫」也是一個答案。**

---

## 五、追問 4：「為什麼現在不能開兩台？」

### 現況

```
                    Load balancer
                    ┌─────┴─────┐
                    ▼           ▼
              ┌──────────┐ ┌──────────┐
              │ server 1 │ │ server 2 │
              │ _current │ │ _current │
              │ = 圖 v2  │ │ = 預設圖 │   ← PUT 打到 server 1
              └──────────┘ └──────────┘
                    │           │
          /run → 新圖的答案   /run → 舊圖的答案

  同一個使用者連續兩個請求，可能得到兩張不同圖的答案。
```

狀態在 process 記憶體裡。這也是為什麼 spec 的 Known issues 第一條就是它，而 Part 13 的 snapshot 只解決了**同一個 process 裡**的併發。

### 改法

狀態搬出 process，server 變成無狀態：

```
                    Load balancer
                    ┌─────┴─────┐
                    ▼           ▼
              ┌──────────┐ ┌──────────┐
              │ server 1 │ │ server 2 │   無狀態：任何一台都能處理任何請求
              │ 快取     │ │ 快取     │   本地快取 key = (graph_id, version)
              └────┬─────┘ └────┬─────┘
                   └──────┬─────┘
                          ▼
                 ┌─────────────────┐
                 │ Postgres        │   唯一的真實來源（追問 1、2）
                 └─────────────────┘
```

本地快取為什麼不會不一致？因為 key 裡有 version。版本變了，key 就不同，舊的快取不會被讀到，只是過一陣子被淘汰。**不可變的資料讓快取失效變得簡單**，這又是 snapshot 的同一個想法。

### 代價

- 每個請求至少要查一次 DB 確認目前的版本（可以用很短的 TTL 減少，代價是幾秒鐘內可能讀到舊版本，要跟面試官確認能不能接受）。
- 部署變複雜：容器、DB、健康檢查、log 與 metrics。spec 的 Roadmap 寫的是 App Runner 或 ECS Fargate 加 RDS Postgres，設定從環境變數讀。

### 什麼時候才做

一台機器能處理多少？假設 `/run` 在 1,000 個節點的圖上花幾毫秒（Part 13 的併發測試就是靠「每次執行花幾毫秒」來增加 race 的機率），單一 process 每秒可以處理數百個請求。在流量真的超過之前，開第二台的主要理由是**可用性**（一台掛了還有另一台），不是效能。這個區分值得說出來。

---

## 六、把四題串成一個故事

面試官通常不會照順序問，但四題其實是一條線：

```
  現在                                                        之後
  ─────────────────────────────────────────────────────────────────▶

  單一 process        GraphStore         版本 + 409         無狀態 server
  記憶體裡的圖   ──▶  介面 + SQLite  ──▶  樂觀鎖        ──▶  + Postgres
  （snapshot 解決                        （執行讀固定版本）    + 版本快取
   process 內併發）                                              │
                                                                ▼
                                                        Scheduler + workers
                                                        狀態機、重試、冪等

  每一步的觸發條件：
  重啟會遺失 ─▶ 多人會覆蓋 ─▶ 需要多台（可用性/流量）─▶ 任務要真的執行
```

如果只有 5 分鐘，就講這張圖：**每一步都由一個具體的問題觸發，每一步都沿用前一步的想法（不可變的版本）。** 這比列出十個元件更能說明你的設計有一條主線。

### 常見的扣分答案

| 扣分的說法 | 問題在哪 | 更好的說法 |
|---|---|---|
| 「用 Kafka 做任務佇列」 | 沒說為什麼需要，也沒說單機版本哪裡不夠 | 「單機用 thread pool；多台 worker 時才需要外部佇列」 |
| 「加一個分散式鎖」 | 樂觀鎖就能解決，分散式鎖多了逾時和死鎖問題 | 「版本號 + 409，衝突少的時候沒有成本」 |
| 「用圖資料庫」 | 1,000 個節點的圖不需要 | 「一列 JSONB 就夠；需要跨圖查詢時才拆表」 |
| 「上 Kubernetes」 | 跟問題無關 | 「先讓 server 無狀態，部署平台是之後的選擇」 |

---

## 七、怎麼準備

這四題都可以在寫程式之前就準備好，因為它們來自你自己的 spec：

1. **把 spec 的 Out 和 Roadmap 每一項都想過一次「現況 → 改法 → 代價 → 什麼時候」**。四句話就夠，不用畫完整的架構圖。
2. **在程式碼裡找到注入點**。task runner 的 `current_graph()`、`TaskGraph` 的不可變性，都是你可以指著說「下一步從這裡開始」的地方。如果找不到，那可能是你的程式碼還沒準備好擴展，這也值得在面試裡誠實說。
3. **每題準備一個數字**：圖的大小上限、一次執行的時間、JSONB 的大小。有數字的「什麼時候才做」比沒有數字的可信得多。

[Part 17](/posts/ai-coding-interview-prep-part17-git-history-and-decision-log-zh/) 的決策紀錄在這裡也用得上：「為什麼不加鎖而用 snapshot」的那條紀錄，幾乎就是追問 2 和追問 4 的開場。

---

## 重點整理

- 你寫在 spec **Out 和 Roadmap** 裡的東西，就是面試後半段的題目。事先準備好。
- 每題用同一個結構回答：**現況（指著程式碼）→ 改法 → 代價 → 什麼時候才做**，大約兩分鐘。
- 存檔：**先抽 `GraphStore` 介面、行為不變**，再換實作；一列 JSONB 在 1,000 個節點內就夠。
- 多人編輯：**版本號 + 樂觀鎖 + 409**；執行時讀固定版本，就是 snapshot 的 DB 版。
- 真正執行：Kahn 的 ready queue **天生可以平行**；要講冪等、失敗傳遞、scheduler 狀態持久化，也要說出「什麼時候用現成的工作流引擎」。
- 水平擴展：狀態搬出 process，**快取 key 帶版本**，不可變的資料讓快取失效變簡單。第二台機器的第一個理由通常是可用性，不是效能。

下一篇 Part 19 是系列收尾：怎麼把這兩個真實專案整理成經得起追問的 STAR 故事，以及面試官怎麼反過來用它出題。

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
- [Part 10：模擬面試實錄：帶著 Agent 在陌生 codebase 除錯](/posts/ai-coding-interview-prep-part10-mock-agent-unfamiliar-codebase-zh/)

**真實專案覆盤（Part 11–14）**

- [Part 11：專案覆盤：NL BI 工具（上）：2 小時 20 分、25 個 PR 做對了什麼](/posts/ai-coding-interview-prep-part11-project-retro-what-worked-zh/)
- [Part 12：專案覆盤：NL BI 工具（下）：930 多個測試全過，真實呼叫卻全部失敗](/posts/ai-coding-interview-prep-part12-project-retro-what-went-wrong-zh/)
- [Part 13：專案覆盤：Task Runner（上）：93 分鐘、9 個 commit，驗證做對了什麼](/posts/ai-coding-interview-prep-part13-task-runner-retro-what-worked-zh/)
- [Part 14：專案覆盤：Task Runner（下）：邊的方向反了、範圍從 1 個模式長成 3 個](/posts/ai-coding-interview-prep-part14-task-runner-retro-what-went-wrong-zh/)

**面試方法（Part 15–18）**

- [Part 15：開頭 5 分鐘：用最小的例子把需求語意問清楚](/posts/ai-coding-interview-prep-part15-clarifying-requirements-zh/)
- [Part 16：60 分鐘操作流程：SCOPE → SLICE → GROW → PROVE](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/)
- [Part 17：Git 紀錄與決策紀錄：讓面試官看見你怎麼用 AI](/posts/ai-coding-interview-prep-part17-git-history-and-decision-log-zh/)
- **Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行**（本篇）

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
