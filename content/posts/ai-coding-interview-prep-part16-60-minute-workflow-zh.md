---
title: "AI Coding 面試準備 - Part 16 - 60 分鐘操作流程：SCOPE → SLICE → GROW → PROVE"
date: 2026-12-03T13:00:00+08:00
draft: false
description: "把一個 2 小時 20 分的真實 Agent 專案壓成 60 分鐘面試可以直接照做的流程：5 行規格、只讀不改的 READ、第 30 分鐘前用真實依賴打通最薄路徑、紅燈到 commit 的小步循環、迷你 eval 與收尾說明，附時間檢查點與依題型的調整。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "AI Agents", "TDD", "Workflow", "LLM Evaluation"]
authors: ["yen"]
readTime: "15 min"
weight: 16
series: ["ai-coding-interview-prep"]
aliases: ["/posts/ai-coding-interview-prep-part13-60-minute-workflow-zh/"]
---

> 多數候選人把 60 分鐘當成「盡量做多一點」：開場就叫 AI 開寫，最後 10 分鐘才第一次跑起來。\
> 厲害的候選人把 60 分鐘切成檢查點：第 8 分鐘有規格，第 30 分鐘有一條真的路徑，第 48 分鐘停止加功能。\
> 前者的風險全部堆在最後，後者每 15 分鐘就清掉一次。\
> 面試官看的不是你做完多少，而是你在哪一分鐘知道自己是對的。

[Part 11](/posts/ai-coding-interview-prep-part11-project-retro-what-worked-zh/) 和 [Part 12](/posts/ai-coding-interview-prep-part12-project-retro-what-went-wrong-zh/) 覆盤了一個用 Agent 在 2 小時 20 分內做完的專案：寫規格 → 定 contract → 先寫測試再實作 → **最後**才用真實模型整合 → 用 eval 改 prompt。[Part 13](/posts/ai-coding-interview-prep-part13-task-runner-retro-what-worked-zh/) 和 [Part 14](/posts/ai-coding-interview-prep-part14-task-runner-retro-what-went-wrong-zh/) 的 task runner 則是另一種失敗：5 分鐘就有 MVP，之後範圍卻一路長到 93 分鐘。[Part 15](/posts/ai-coding-interview-prep-part15-clarifying-requirements-zh/) 處理了開頭 5 分鐘的需求確認，這一篇接著分配剩下的時間。

面試只有 60 分鐘，不能照搬。這一篇把兩個專案的經驗壓成一份可以照著做的流程，原則只有一條：**保留做對的部分，修正做錯的部分。**

本篇的論點：**60 分鐘的 AI Coding 面試，關鍵不是做得多，而是把風險往前移：先定義「對」，第 30 分鐘前用真實依賴證明一條最薄的路徑，之後每一步都說出你的判斷。**

---

## 一、核心原則：保留三件事，修正三件事

| 保留（專案做對的） | 修正（專案踩過的坑） |
|---|---|
| 先定義什麼叫「對」：規格和測試 | 真實整合要**提前**，不要留到最後（#58：930 多個測試全過，真實呼叫全失敗） |
| 確定性的程式碼包住 AI：AI 只產生結構，邏輯由程式碼負責 | 每個 diff 都要看過、講出來，不要整包合併（千行 PR 六分鐘合併） |
| 用數字證明改進：eval 71% → 100%（#59） | 只用一個 Agent、一條主線，不要讓兩個 Agent 做重複的工作（#36 和 #37） |

把專案的時間軸和面試的時間軸並排，差別一眼就看得出來：

```
 the project (140 min)
 |<-- spec 31 -->|<--------- build offline 73 --------->|gap 8|<- real 19 ->|demo|
                                                               ^
                                                               first real call (after min 112)

 the interview (60 min)
 |SCOPE|READ |<---- SLICE ---->|<------ GROW ------>|PROVE|EXPLAIN|
 0     8    15                30                   48    55      60
                               ^
                               first real call, at the latest
```

*注意：專案第一次碰到真實依賴，是在過了 80% 的時間點之後（140 分鐘裡的第 112 分鐘以後）；面試要把它移到 50% 之前。後面所有的步驟，都是為了讓這件事做得到。*

---

## 二、第 1 步 SCOPE：定範圍（0–8 分）

**對應專案**：`spec.md` 和 `plan.md`，但從 789 行濃縮成 5 行。

1. 先問 3～5 個釐清問題：輸入和輸出是什麼？錯誤要怎麼處理？資料量多大？哪些不用做？
2. 在 README 或檔案開頭的註解寫下迷你規格：

```text
目標：一句話
語意：面試官確認過的最小例子（見 Part 15）
驗收條件：3 條，之後會變成測試
不做：例如版本控制、權限、UI 美化
風險：例如時區、重複計算、LLM 輸出格式
```

3. 主動砍範圍。

以自然語言 BI 題目為例，一份寫好的迷你規格長這樣：

```text
目標：使用者輸入一句話，回傳一張圖的資料（不做前端）。
語意：「last 3 months」= 最近 3 個完整的日曆月，不含本月。
驗收條件：
  1. "revenue by region last 3 months" -> 依 region 分組的營收，3 列
  2. 不存在的指標 -> 400，錯誤訊息列出可用的指標
  3. "revenue by product category" -> 拒絕（營收在訂單層級，會重複計算）
不做：修改圖表、版本、報表、權限、快取
風險：LLM 發明欄位、fan-out 重複計算、LLM API 對 schema 的限制
```

**說出來**：「這些我先不做，因為 60 分鐘內做不完。我會在最後說明上線前要補哪些。」

第三條驗收條件值得注意：它直接來自 [Part 11](/posts/ai-coding-interview-prep-part11-project-retro-what-worked-zh/) 的 #60。**把「系統應該拒絕什麼」寫進驗收條件**，是讓面試官印象深刻的最便宜方式。

---

## 三、第 2 步 READ：讀現有程式碼（8–15 分）

如果題目是在既有 codebase 上做，先讓 AI 只讀不改：

```text
先不要修改任何檔案。告訴我：進入點、和 <功能> 相關的資料流、
測試怎麼跑、專案的錯誤處理和命名慣例、你看到的可疑之處。
每一項附上檔案路徑和行號。
```

接著自己打開 AI 提到的 2～3 個關鍵檔案，親自確認。[Part 10](/posts/ai-coding-interview-prep-part10-mock-agent-unfamiliar-codebase-zh/) 示範過這一步為什麼重要：Agent 說報表「從 `inventory_snapshots` 讀取」，打開檔案才發現它查的是另一張表。

**說出來**：「AI 說錯誤處理統一在 `errors.py`，我確認一下……沒錯，我會要求它沿用。」

如果是從零開始的題目，這一步改成：確認環境能跑（測試指令、API key、資料庫連線），**在寫任何程式碼之前**。這是 #56 的教訓：缺 API key 時回原始 500，到最後 30 分鐘才發現。

---

## 四、第 3 步 SLICE：打通最薄的端到端路徑（15–30 分）

**這是整個流程最關鍵的修正**，對應的專案教訓就是 #58。

1. 先寫 1～2 個驗收測試（紅燈），把「對」定義清楚。
2. 讓 AI 只做最薄的一條路徑，例如「一個問題 → 一張圖」，不管其他情境。
3. **在第 30 分鐘前，用真實依賴跑一次**：真的 API、真的資料庫、真的指令。
4. 綠燈後馬上 commit。

prompt 範本：

```text
只做這一件事：<最小路徑>。先列出你要改的檔案和計畫，等我確認。
不要加抽象層、設定檔或我沒要求的功能。
```

「最薄」是什麼意思？以 NL BI 為例：

```
 the thinnest slice (one real request, end to end)

  "revenue by region      +-----------+    +-----------+    +-----------+
   last 3 months"  ------>| real LLM  |--->| validator |--->| compiler  |
                          | 1 metric, |    | 1 rule:   |    | 1 query   |
                          | 1 dim     |    | names     |    | shape     |
                          +-----------+    | exist     |    +-----+-----+
                                           +-----------+          |
                                                                  v
                                           +-----------+    +-----------+
                              3 rows  <----| checks:   |<---| real DB   |
                                           | none yet  |    | read-only |
                                           +-----------+    +-----------+

 every box is minimal, but every arrow is REAL
```

*注意：每個方塊都只做到最少，但每一個箭頭都是真的。#58 的 bug 就住在第一個箭頭上：LLM API 對 schema 的限制。只要這個箭頭在第 30 分鐘前被真的走過一次，那個 bug 就會在面試的前半段出現，而不是在你準備收尾的時候。*

**說出來**：「我先打通真實路徑。mock 會遮住整合問題，我以前就遇過 mock 測試全過、真實 API 卻因為 schema 限制全部失敗。」

如果到了第 30 分鐘還沒打通，不要繼續寫新功能。這時候唯一的工作就是讓這條路通。

---

## 五、第 4 步 GROW：小步擴充（30–48 分）

**對應專案**：每個 stage 都是 `test:` commit 在 `feat:` 之前。

每一步都跑完這個循環：

```
   +--> write ONE failing test (red)
   |          |
   |          v
   |    AI implements
   |          |
   |          v
   |    READ the diff, SAY what it does  <-- the step most people skip
   |          |
   |          v
   |    run tests (green)
   |          |
   |          v
   +---- commit
```

讀 diff 時，至少檢查這幾點：

| 檢查項目 | 例子 |
|---|---|
| 改了不該改的檔案嗎？ | 只要求改 `window.py`，diff 卻也動了 `ingest.py`（Part 10 用停止條件防的就是這個） |
| 用了不存在的 API 或參數嗎？ | 專案實例：`tool_choice` 和 `temperature` 被 API 拒絕（#54） |
| 為了讓測試通過而改了測試嗎？ | 看 `git diff tests/`，也看 skipped 數有沒有變 |
| 數字會不會看似合理但其實錯了？ | 專案實例：依產品拆營收會重複計算（#60） |

AI 連續兩次修不好時，停下來。自己讀程式碼、找出根因，再下更精準的指令。第三次叫它「再試一次」，通常只是在燒時間。

**說出來**：讀 diff 時把判斷講出聲：「這裡它把 filter 放在 `WHERE`，會讓沒有資料的分組整列消失，我要它放進 `SUM(CASE …)` 裡。」面試官聽不到你腦中的審查，只聽得到你說出來的。

---

## 六、第 5 步 PROVE 與第 6 步 EXPLAIN（48–60 分）

### PROVE：證明它是對的（48–55 分）

**對應專案**：golden set，以及系統會拒絕不該回答的問題。

1. 跑全部測試，加 2～3 個邊界測試：空資料、極端值、錯誤輸入。
2. 如果題目有 LLM 元件，建一個 5～10 題的迷你 eval，報告分數並**分類**失敗原因。不要只是一直改 prompt。
3. 主動說出這個證明的限制。

迷你 eval 不用框架，一個陣列和一個迴圈就夠了：

```python
CASES = [
    ("revenue by region last 3 months", {"metrics": ["revenue"], "dimensions": ["region"]}),
    ("how many orders yesterday",       {"metrics": ["order_count"]}),
    ("revenue by product category",     "REFUSE"),   # fan-out, must say no
    # ... 5-10 cases total
]

def run_eval(ask):
    failures = []
    for question, expected in CASES:
        got = ask(question)
        if not matches(got, expected):   # you write this; see below
            failures.append((question, expected, got))
    print(f"{len(CASES) - len(failures)}/{len(CASES)}")
    return failures   # classify these by root cause before touching the prompt


def matches(got, expected):
    if expected == "REFUSE":
        return got.get("intent") == "unsupported"
    spec = got.get("spec") or {}
    # compare only the fields the case pins down; extra fields are allowed
    return all(sorted(spec.get(k) or []) == sorted(v) for k, v in expected.items())
```

`matches` 故意只比對案例有寫的欄位：「營收依地區」不在乎模型有沒有多加排序。如果你的系統拒絕時用的意圖名稱不是 `unsupported`，改成你自己的。

**說出來**：「這 8 題全過，但我就是用這 8 題調 prompt 的，所以可能過擬合。上線前要另外準備一份沒用來調整的保留集。」這句話直接回應了 [Part 12](/posts/ai-coding-interview-prep-part12-project-retro-what-went-wrong-zh/) 的問題 4。

### EXPLAIN：收尾說明（55–60 分）

用這個格式講 1 分鐘：

```text
做了什麼：…
關鍵取捨：…（例如 AI 只產生 spec，SQL 由程式碼編譯，因為數字必須正確）
抓到的 AI 錯誤：…（1～2 個具體例子）
已知限制 / 上線前要補：…
```

「抓到的 AI 錯誤」這一欄如果是空的，面試官會懷疑你根本沒在看。60 分鐘內 AI 一定會錯幾次，記下來，最後講出來。

---

## 七、時間檢查點：貼在螢幕旁

| 時間 | 必須達成 | 沒達成就這樣做 |
|---|---|---|
| 8 分 | 迷你規格和驗收條件寫好 | 直接縮小範圍，砍到能寫完為止 |
| 30 分 | 真實的端到端路徑跑通，並 commit | 放棄次要功能，專心打通 |
| 48 分 | 主要功能完成 | 停止加功能，改成補測試 |
| 55 分 | 全部測試通過 | 失敗的是新功能：revert 那個功能的 commit；失敗的是新加的邊界測試：保留紅燈，說明它抓到什麼 |

最後一列是很多人做不到的：第 55 分鐘測試還是紅的，正確的做法不是在最後 5 分鐘賭一把。先看紅的是什麼：

- **新功能把東西改壞了**：revert 那個功能的 commit，回到上一個綠燈。**一個能跑、範圍較小的版本，永遠比一個做比較多但跑不起來的版本好。** GROW 階段每一步都 commit，就是為了讓這個 revert 有地方可以回去。
- **新加的邊界測試抓到一個早就存在的 bug**：不要 revert。回到上一個 commit 只會把測試刪掉、把 bug 留下，看起來是綠的，其實沒有更正確。保留那個紅燈（或標成 `xfail` 並寫明原因），在收尾時說「這個測試抓到一個我還沒修的 bug，影響是…，修法是…」。

---

## 八、依題型調整

同一份流程，不同題型的重點不一樣：

| 題型 | 重點調整 |
|---|---|
| **既有 codebase 加功能** | READ 加長到 10 分鐘，嚴格沿用既有慣例 |
| **Debug** | 跳過 SLICE，改成：重現問題 → 提出 2～3 個假設 → 用最小實驗驗證 → 先寫回歸測試再修（[Part 10](/posts/ai-coding-interview-prep-part10-mock-agent-unfamiliar-codebase-zh/)） |
| **Review AI 程式碼** | 用 GROW 的 diff 檢查表逐項掃，特別注意 mock 遮住的整合問題，以及看似合理的錯誤數字（[Part 9](/posts/ai-coding-interview-prep-part9-mock-reviewing-ai-pr-zh/)） |
| **打造 LLM 功能** | LLM 輸出結構化 schema → 驗證 → 修復一次 → 交給確定性的程式碼；另外加迷你 eval（[Part 7](/posts/ai-coding-interview-prep-part7-mock-nl-bi-new-charts-zh/)） |
| **帶回家作業 + 現場說明** | 可以完整走 spec → contract → TDD，但要另外準備：核心檔案的逐行說明、3 個 STAR 故事、保留集的分數（[Part 19](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)） |

Debug 題型的時間分配差最多，值得單獨畫出來：

```
 feature build      |SCOPE|READ |<-- SLICE -->|<-- GROW -->|PROVE|EXPLAIN|
                    0     8    15            30           48    55      60

 debug              |SCOPE|<-- READ -->|<- REPRODUCE ->|HYP|FIX|PROVE|EXPLAIN|
                    0     5           18              30  38  45    55      60
                                       ^ failing test   ^ 2-3 hypotheses,
                                         must be RED      kill with data
```

*注意：debug 題的前 30 分鐘幾乎不改正式程式碼。找對原因的時間遠比修正長，這是 Part 10 那一場的核心觀察。*

---

## 九、一頁小抄

```text
SCOPE   -> 5 行規格，主動砍範圍；把「系統要拒絕什麼」寫進驗收條件
READ    -> AI 只讀不改，自己確認 2～3 個檔案；從零開始就先確認環境能跑
SLICE   -> 第 30 分鐘前用真實依賴跑通最薄的路徑            <- 專案最大教訓
GROW    -> 紅燈 -> 實作 -> 讀 diff 並講出來 -> 綠燈 -> commit
PROVE   -> 邊界測試 + 迷你 eval，失敗先分類，主動說出限制
EXPLAIN -> 做了什麼 / 取捨 / 抓到的 AI 錯誤 / 上線前要補什麼
```

一句話：**先定義「對」，盡早用真實依賴證明，每一步都說出你的判斷。**

### 練習方式

- [ ] 用 60 分鐘、單一 Agent，只做「一個問題 → query spec → SQL → 一張圖」。前 8 分鐘寫規格，第 30 分鐘前要用真的模型跑通。
- [ ] 錄影。回看時只問三個問題：第一次真實呼叫在第幾分鐘？有幾個 diff 我沒有講出來就接受了？AI 錯了幾次、我抓到幾次？
- [ ] 第二次練習換一個題型（debug 或 review），用第八節的調整重跑一次。

---

## 十、練習題

**Q1.「為什麼要在第 30 分鐘前用真實依賴？mock 比較快啊。」**\
mock 快，但它只能驗證你已經知道的事。外部依賴對請求本身的限制（schema、認證、速率、格式）只有真的呼叫才會出現。越晚發現，留給你修的時間越少；在面試裡，最後 10 分鐘發現整合失敗，通常就是整場失敗。

**Q2.「你的規格只有 5 行，不怕漏東西嗎？」**\
一定會漏，所以「不做」和「風險」兩行很重要：它們讓漏掉的東西變成「刻意不做」或「已知風險」。60 分鐘內寫 789 行規格，就沒有時間寫程式了。

**Q3.「AI 連續兩次修不好，你為什麼要停下來？」**\
兩次失敗代表它對問題的理解有誤，再試一次只是在同一個錯誤的理解上換一種寫法。停下來自己讀程式碼、找出根因，再給更精準的指令，通常比第三次、第四次重試快。

**Q4.「第 55 分鐘測試還是紅的，你會怎麼做？」**\
先看紅的是什麼。如果是新功能改壞的，revert 到上一個綠燈的 commit；如果是新加的邊界測試抓到早就存在的 bug，就保留紅燈並說明影響。然後用剩下的時間說明：做到哪裡、卡在哪裡、如果有更多時間會怎麼修。一個能跑的小版本加上清楚的說明，比一個跑不起來的大版本好。

**Q5.「這份流程跟你平常工作的方式一樣嗎？」**\
骨架一樣，比例不同。平常工作可以花更多時間在規格和 review，可以用多個 Agent 並行；面試把每一段都壓縮，並且刻意把「真實整合」移到前面，因為面試沒有「下一個 sprint 再修」。

---

## 重點整理

- **保留三件事**：先定義「對」、確定性的程式碼包住 AI、用數字證明改進。
- **修正三件事**：真實整合提前、每個 diff 都講出來、只用一個 Agent。
- **SCOPE** 用 5 行規格，把「系統要拒絕什麼」寫進驗收條件。
- **SLICE** 是整個流程的關鍵：每個方塊都最少，但每個箭頭都是真的，而且在第 30 分鐘前走過一次。
- **GROW** 的每一步都 commit，讓第 55 分鐘的 revert 有地方可以回去。
- **PROVE** 的迷你 eval 要先分類失敗，並主動說出「這個分數只代表我調過的這幾題」。
- 依題型調整比例：debug 題的前 30 分鐘幾乎不改正式程式碼。

下一篇 Part 17 談這 60 分鐘留下的紀錄：commit 怎麼寫、怎麼拆、紅燈測試怎麼先於修正，以及一份記錄 AI 提議與你取捨的決策紀錄。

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
- **Part 16：60 分鐘操作流程：SCOPE → SLICE → GROW → PROVE**（本篇）
- [Part 17：Git 紀錄與決策紀錄：讓面試官看見你怎麼用 AI](/posts/ai-coding-interview-prep-part17-git-history-and-decision-log-zh/)
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
