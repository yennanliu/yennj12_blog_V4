---
title: "AI Coding 面試準備 - Part 5 - 為 Agent 撰寫規格"
date: 2026-12-02T13:00:00+08:00
draft: false
description: "如何寫出 coding Agent 能照著做、也能自我檢查的規格：明確目標、邊界、可執行的驗收標準，以及何時該停下來問人。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "AI Agents", "Spec Writing", "Requirements", "LLM"]
authors: ["yen"]
readTime: "12 min"
weight: 5
series: ["ai-coding-interview-prep"]
---

> 多數人丟給 Agent 一行字的 ticket，然後審查它交回來的東西。\
> ticket 沒講清楚的每個問題，Agent 都會自己猜，而且不會告訴你它猜了哪些。\
> 厲害的工程師交出去的是一份合約：目標、邊界、定義「完成」的檢查項目，\
> 以及什麼情況下 Agent 應該停下來問人。

前幾篇一路鋪陳到這裡。[Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 說明模型會用看似合理的猜測填補空白。[Part 3](/posts/ai-coding-interview-prep-part3-working-with-llms-zh/) 說明品質主要取決於上下文與任務大小。[Part 4](/posts/ai-coding-interview-prep-part4-improving-results-zh/) 把「規格模糊」列為輸出不佳的主因之一。規格（spec）就是在 Agent 開工前，一次解決這三件事的地方。

本篇的論點：**好的 Agent 規格是一份 Agent 能拿來自我檢查的合約：清楚的目標、明確的邊界、它能自己執行的驗收標準，以及停止條件。規格裡留下的任何模糊，最後都會變成你得審查、重做的程式碼。**

---

## 一、為什麼有了 Agent，規格更重要

在聊天介面裡，一個錯誤的猜測下一則回覆就會出現，修正一次就好。Agent 卻可能在錯誤猜測上跑了 20 分鐘、40 次工具呼叫，你才看到任何結果。

```
 需求中的模糊之處
          │
          ▼
 ┌──────────────────┐  聊天：1 則回覆，你立刻修正
 │ Model guesses    │        成本：1 則訊息
 └────────┬─────────┘
          │            Agent：猜測 → 計畫 → 改了 9 個檔案
          │                   → 依照猜測寫出測試
          ▼                   → 「所有測試通過」的摘要
 ┌──────────────────┐        成本：重新審查 + 重做
 │ Output looks     │
 │ finished         │  測試證實的是那個猜測，所以錯誤的
 └──────────────────┘  行為看起來反而像是驗證過的。
```

*注意：最糟的是最後一格。Agent 替自己錯誤的假設寫測試，你拿到的就是一組「證實錯誤行為」的通過測試（見 Part 2 第五節）。*

錯誤猜測的成本會隨著 **自主程度 × 模糊程度** 成長。你通常想要自主程度，所以只能降低模糊程度，而規格就是降低模糊的地方。

---

## 二、一份規格的組成

好的規格回答的，正是 Agent 原本會去猜的那些問題。八個段落幾乎涵蓋所有任務。小任務每段一兩行就夠，大任務則需要寫多一點。

| 段落 | 回答什麼 | 不好（Agent 用猜的） | 好（Agent 知道） |
|---|---|---|---|
| **目標** | 要什麼結果？為什麼？ | 「加上 rate limiting」 | 「避免單一 API key 耗盡資料庫連線；曾因此發生事故」 |
| **上下文** | 有哪些既有東西必須沿用？ | （沒寫） | 「Redis client 在 `infra/cache.py`；middleware 寫法參考 `api/middleware/auth.py`」 |
| **範圍** | 哪些檔案可以改？ | （隱含：什麼都能改） | 「`api/middleware/`、`config/`、測試。其他都不行。」 |
| **非目標** | 什麼事不要做，就算看起來有幫助？ | （沒寫） | 「不做每位使用者的限制；不要改 response body」 |
| **限制** | 版本、效能、相容性 | 「要快」 | 「p99 增加 < 2 ms；Python 3.12；不新增相依套件」 |
| **驗收標準** | 怎麼知道完成了？ | 「運作正確」 | 「60 秒內第 101 個請求回傳 429，並帶 `Retry-After`」 |
| **驗證方式** | 用哪些指令證明？ | （沒寫） | 「`make test`、`make typecheck`、`make lint` 全部通過；附上輸出」 |
| **停止條件** | 什麼時候該停下來問，而不是猜？ | （沒寫） | 「如果需要改 schema，或某條標準看起來有誤，停下來問」 |

其中兩個段落負責大部分的工作：

- **驗收標準**把「完成」從一種意見變成可以檢查的東西。Agent 能執行檢查，就能自我修正（見 Part 3 第五節）。
- **停止條件**讓 Agent 被允許不要猜。少了它，Agent 往往會硬著頭皮穿過模糊地帶，因為它被要求的就是把任務做完。

---

## 三、寫出 Agent 能檢查的驗收標準

判斷一條標準好不好：**兩個人（或 Agent 和你）有沒有可能對「是否達成」意見不同？** 有的話就改寫。

| 模糊 | 可檢查 |
|---|---|
| 「優雅地處理錯誤」 | 「Redis 逾時（> 50 ms）時記一筆 warning 並放行請求（fail open）」 |
| 「效能要好」 | 「在 `bench/rate_limit_bench.py` 以 1,000 req/s 測試，p99 增加延遲 < 2 ms」 |
| 「測試覆蓋率要夠」 | 「測試涵蓋：未達上限、剛好達上限、超過上限、時間窗重置、Redis 掛掉」 |
| 「不要弄壞東西」 | 「完整 `make test` 通過；沒有修改任何既有測試」 |
| 「程式碼要乾淨」 | 「`make lint` 與 `make typecheck` 通過，且沒有新增 ignore」 |

很好用的一種格式是 **Given / When / Then**，因為它可以直接對應到一個測試：

```
Given 某個 API key 在目前的 60 秒時間窗內已發出 100 個請求
When  它再發出一個請求
Then  回應是 429
 and  Retry-After = 距離下一個請求可被放行的整數秒數
 and  該請求完全不會進到 handler
```

**把邊界情況自己寫進標準裡**：空的情況、邊界值、相依服務失效。模型最常在這些地方填入「看似合理的預設」，所以這裡最需要由你來做決定。

---

## 四、完整範例

以下是一份針對擬真任務的完整規格，大小剛好適合一個 Agent session。情境與數字（事故日期、流量、replica 數量、延遲）都是為了舉例而虛構的。注意每一段都很短：精確比長度重要。

```markdown
# 規格：以 API key 為單位的 rate limiting

## 目標
避免單一 API key 耗盡資料庫連線。2026-11-20 有一個 key 送出
約 4,000 req/min，造成 12 分鐘的部分服務中斷。每個 key 限制為
每 60 秒時間窗 100 個請求，且所有 replica 共用這個計數。

## 上下文
- 負載平衡器後面有 12 個 API replica → 限制必須共用，
  不能放在單一 process 內。
- 使用既有的 Redis client：`infra/cache.py`（`get_redis()`）。
- 依照 `api/middleware/auth.py` 的 middleware 寫法。
- auth middleware 執行後，API key 可從 `request.state.api_key` 取得。

## 範圍
可以修改：`api/middleware/`（新檔案）、`api/app.py`（註冊 middleware）、
`config/settings.py`、`tests/middleware/`。
不可修改：其他任何檔案。

## 非目標
- 不做每位使用者或每個 endpoint 的限制。
- 不改變既有 endpoint 的 response body。
- 不做管理限制用的 admin UI。

## 限制
- Python 3.12，FastAPI 維持目前鎖定的版本。不新增相依套件。
- 增加的延遲 p99 < 2 ms（Redis 在同一 region，來回約 0.5 ms）。
- 上限與時間窗可由 settings 設定；預設 100 / 60 秒。

## 驗收標準
1. 時間窗內第 1–100 個請求照常成功。
2. 第 101 個請求回傳 429，並帶 header `Retry-After: <距離可再次請求的秒數>`；
   handler 不會被呼叫。
3. 計數在 replica 之間共用（用兩個 app instance 接同一個 Redis 測試）。
4. 時間窗重置：60 秒後請求可再次成功。
5. Redis 發生錯誤或超過 50 ms：放行請求，記一筆 WARNING，內容是
   key 的 ID（絕不記錄 key 本身）。Fail open。
6. 沒有 API key 的請求不受影響（由 auth middleware 處理）。

## 驗證方式
執行以下指令，並把輸出附在最後的報告中：
- `make test`（完整測試，不是其中一部分）
- `make typecheck`
- `make lint`
- `python bench/rate_limit_bench.py`（回報 p99 增加的延遲）

## 遇到以下情況請停下來問
- 要達成某條標準，似乎需要修改範圍以外的東西。
- 兩條標準互相衝突，或某一條看起來有誤。
- Redis client 缺少你需要的操作。
不要靠擴大範圍或放寬測試來繞過這些問題。

## 先提計畫
動手修改前，先回覆：你要用的演算法（fixed window 或 sliding window，
以及原因）、會改到的檔案、測試清單。等核准後再開始。
```

這份規格把一行 ticket 留下的空白都補上了：

- **單一 process 還是共用**：「12 個 replica」這個事實，直接排除 Part 4 提到的 dictionary cache 錯誤。
- **Fail open 還是 fail closed**：fail open 是依賴服務失效時放行請求，fail closed 則是直接拒絕。這是商業決策，不該由模型替你決定。這裡選擇可用性優先於嚴格；支付 API 可能會選相反的做法。
- **Logging**：「絕不記錄 key 本身」避免了看似合理的程式碼常犯的「把機密寫進 log」錯誤。
- **演算法選擇**：刻意留白，但 Agent 必須在計畫裡解釋它的選擇。「fixed 還是 sliding window」是真正的取捨（fixed window 在時間窗交界處最多可能放行 2 倍上限的請求），所以你會想在它動手前先看到它的推理。

---

## 五、規格在工作流程中的位置

規格不是寫完就丟過牆的文件。它和計畫、審查一起構成一個循環。

```mermaid
sequenceDiagram
    participant You as 你
    participant Agent
    You->>Agent: 規格（目標、範圍、標準、停止條件）
    Agent->>You: 計畫 + 問題 + 假設
    You->>Agent: 回答，核准計畫（更新規格）
    loop 每一步
        Agent->>Agent: 修改、執行檢查、修正失敗
    end
    Agent->>You: diff + 檢查輸出 + 各標準狀態
    You->>You: 逐條對照規格審查
    alt 有標準未達成或超出範圍
        You->>Agent: 指出是哪條標準，而不是換句話再說一次
    else 全部達成
        You->>You: 合併；把學到的寫進專案指示檔
    end
```

*注意：問題在寫任何程式碼之前就會回來，而你的審查是對照規格的驗收標準，不是「看起來 OK 嗎？」。出問題時，你指出是哪條標準沒過，這比重新描述一次問題精確得多。*

讓這個循環運作的兩個習慣：

- **要求最終報告附上標準檢查清單**：每條標準是否達成，以及證據（測試名稱或指令輸出）。這讓審查盡可能變成機械性的工作。
- **計畫改變規格時，就更新規格**。如果在規劃階段同意換一種演算法，就寫進規格。和實際工作不一致的規格，會誤導下一位審查者。

---

## 六、把工作拆給多個 Agent

多個 Agent 平行工作時，規格還要負責避免它們互相衝突。原則是：**沿著介面切分、先定義介面、每個 Agent 負責不同的檔案。**

```
                 ┌──────────────────────────────────────┐
                 │ Shared contract (written FIRST, by   │
                 │ you): API schema, types, events      │
                 └───┬───────────────┬──────────────┬───┘
                     │               │              │
          ┌──────────▼────┐  ┌───────▼───────┐  ┌───▼───────────┐
          │ Agent A       │  │ Agent B       │  │ Agent C       │
          │ backend/      │  │ frontend/     │  │ tests/e2e/    │
          │ implements    │  │ consumes      │  │ tests the     │
          │ the contract  │  │ the contract  │  │ contract      │
          └──────────┬────┘  └───────┬───────┘  └───┬───────────┘
                     │ separate branches / worktrees│
                     └───────────────┬──────────────┘
                                     ▼
                 ┌──────────────────────────────────────┐
                 │ Integrate: contract tests must pass  │
                 └──────────────────────────────────────┘
```

*注意：沒有兩個 Agent 擁有同一個檔案，而且在任何一個開工前，合約（contract）就已經定案。如果某個 Agent 需要修改合約，那就是停止條件：要回來找你。*

平行 Agent 的失敗方式很好預測：兩個 Agent 改同一個檔案、各自假設不同版本的共用型別，或是某個 Agent 改了共用介面，悄悄弄壞其他人的部分。檔案所有權分開、合約凍結、每個 Agent 有獨立的工作空間（獨立的 branch 或 git worktree），可以避免大部分這類問題。

平行化也有成本：每多一個 Agent，就多一份要審查的 diff。兩三個規格清楚的 Agent，通常勝過十個規格鬆散的 Agent，因為瓶頸是你的審查時間。

---

## 七、規格的反模式

| 反模式 | 會發生什麼 | 修正方式 |
|---|---|---|
| 一行字 | Agent 每個決策都用猜的 | 用八個段落，就算每段很短也好 |
| 寫成小說 | 3,000 字，關鍵限制藏在第 14 段 | 保持簡短；必須知道的放在「限制」 |
| 寫解法而不是目標 | 「在 auth.py 加一個 Redis INCR」，沒說為什麼 | 寫出目標；Agent 可能知道更好的做法 |
| 用形容詞當標準 | 「穩健、可擴展、乾淨」 | 每一個都改寫成能判定過或不過的檢查 |
| 沒有非目標 | 冒出一堆沒人要求的「貼心」功能 | 列出不在範圍內的事 |
| 沒有停止條件 | Agent 靠擴大範圍繞過阻礙 | 說清楚何時該停下來問 |
| 規格與工作脫節 | 審查者對照的是過時的標準 | 決策改變時就更新規格 |

---

## 八、面試中的規格題

規格撰寫可能以兩種形式出現在面試中：直接考（「寫出你會交給 Agent 去做 X 的任務說明」），或是間接考，看你寫程式前如何釐清問題。兩者考的是同一個能力：**把模糊的需求轉換成決策與檢查項目。**

一個兩種情境都適用的作答架構：

1. **用一句話重述目標與原因**，並和面試官確認。
2. **點出不能用猜的決策**：fail open 或 fail closed、一致性與延遲的取捨、哪些邊界情況重要，逐一提問。
3. **用 Given/When/Then 寫驗收標準**，包含兩三個邊界情況。
4. **設定邊界**：範圍、非目標、限制。
5. **說明你會怎麼驗證結果**，以及什麼情況會讓你叫停 Agent、親自介入。

當候選人沒被提示就主動問 fail open 還是 fail closed、或多個 replica 之間的狀態時，面試官會注意到。這些正是 Agent 自己不會問的問題。

---

## 九、練習題

**Q1.「寫出你會交給 Agent 的指示，為訂單頁面加上 CSV 匯出功能。」**\
使用八個段落。提出需要決定的事：哪些欄位、日期格式與時區、最大列數（串流輸出還是整批載入記憶體）、權限檢查（這位使用者能看這些訂單嗎？）、檔名、非 ASCII 名稱的編碼。為空結果、100,000 列、未授權使用者分別寫驗收標準。加上「需要改 schema 時停下來」的停止條件。

**Q2.「Agent 交出的程式碼通過所有測試，但不是你要的。這是誰的錯？要改什麼？」**\
先別急著歸咎，把規格、實作和測試三者對照。如果規格本身很明確（例如寫了「第 101 個請求回傳 429」），而實作回 200、測試也照 200 寫，那是實作和測試違反了規格，通過的測試只是把錯誤行為寫了進去。這時要把測試改回規格要求，並找出 Agent 為何沒對照規格。如果規格確實允許兩種解讀，問題才在規格：測試編碼的是 Agent 的理解，標準不夠精確，沒能排除那種理解。修正方式是用明確的數值與邊界情況寫標準、在寫程式前先要求計畫與假設，並對照規格審查測試。

**Q3.「規格要寫多詳細？」**\
與猜錯的代價、以及 Agent 無人看管的執行時間成正比。十分鐘、低風險的修改，幾行就夠。要跑好幾個小時、碰到資料或安全性的修改，每個段落都要寫。判斷標準是：一位能幹的新同事能不能不問你任何問題，就照著它做出正確的東西。

**Q4.「你會怎麼讓三個 Agent 做同一個功能而不互相衝突？」**\
先定義共用合約，給每個 Agent 不同的檔案與獨立的工作空間，把修改合約設為停止條件，並以 contract 測試作為整合關卡。也要指出：決定速度的是審查能量，不是 Agent 數量。

**Q5.「規格應該告訴 Agent *怎麼*實作嗎？」**\
通常不用。寫清楚目標與限制，實作方式留白，但要求在計畫中說明做法，讓你能審查。只有當做法本身是真正的限制時才指定，例如必須使用既有的 client，或某個函式庫不能用。

---

## 重點整理

- 有了 Agent，猜錯的代價是 **自主程度 × 模糊程度**。你想要自主，所以要在規格裡消除模糊。
- 規格有八個部分：**目標、上下文、範圍、非目標、限制、驗收標準、驗證方式、停止條件**。其中驗收標準與停止條件最重要。
- 寫出**不會有爭議的標準**：Given/When/Then、真實數值、由你決定的邊界情況。
- 讓規格在循環中運作：**寫程式前先有計畫與問題，完成後附上含證據的標準檢查清單**，並讓規格與決策保持同步。
- 平行使用多個 Agent 時，**先凍結合約，並讓每個 Agent 擁有自己的檔案**。

### 前五篇總結

前五篇反覆出現同一個觀念：**模型負責起草，你負責證據。**

| Part | 能力 | 一句話版本 |
|---|---|---|
| 1 | 理解輸出 | 流暢不等於正確；把宣稱和證據分開 |
| 2 | 檢查品質 | 依影響範圍決定要爬到驗證階梯的哪一階 |
| 3 | 與模型協作 | 你掌握上下文、任務大小與檢查；讓它起草 |
| 4 | 改善結果 | 診斷是哪個輸入出了問題；讓修正持久生效 |
| 5 | 撰寫規格 | 給 Agent 一份它能自我檢查的合約 |

接下來的 [Part 6](/posts/ai-coding-interview-prep-part6-mock-classic-problems-zh/) 到 Part 10 是模擬面試實錄，把這五項能力放進真實的面試題目裡逐分鐘拆解。

---

### 系列導航

**基礎：理解、檢查與引導 AI（Part 1–5）**

- [Part 1：理解 LLM 的輸出](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/)
- [Part 2：檢查輸出品質](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/)
- [Part 3：與 LLM 協作](/posts/ai-coding-interview-prep-part3-working-with-llms-zh/)
- [Part 4：改善輸出結果](/posts/ai-coding-interview-prep-part4-improving-results-zh/)
- **Part 5：為 Agent 撰寫規格**（本篇）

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
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
