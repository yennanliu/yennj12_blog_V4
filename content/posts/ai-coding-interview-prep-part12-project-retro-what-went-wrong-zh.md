---
title: "AI Coding 面試準備 - Part 12 - 專案覆盤：NL BI 工具（下）：930 多個測試全過，真實呼叫卻全部失敗"
date: 2026-12-03T11:00:00+08:00
draft: false
description: "同一個自然語言 BI 專案的另一面：mock 遮住的 schema 限制、兩個 Agent 重複做 contract、幾分鐘就合併的千行 PR、可能過擬合的 100% eval、過大的範圍與偏離的計畫。每一項都附上面試官會怎麼追問，以及怎麼把弱點講成加分。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "AI Agents", "Testing", "LLM Evaluation", "Code Review"]
authors: ["yen"]
readTime: "15 min"
weight: 12
series: ["ai-coding-interview-prep"]
---

> 多數候選人講作品集，只講做對的部分，被追問到弱點時開始防守。\
> 厲害的候選人主動說出最大的錯誤、它是怎麼被發現的、後來加了什麼防止再犯。\
> 面試官早就看過你的 git 歷史，他想知道的是你看過沒有。\
> 一個講得清楚的錯誤，比一個講不清楚的成功更有說服力。

[Part 11](/posts/ai-coding-interview-prep-part11-project-retro-what-worked-zh/) 覆盤了 [`llm_bi_tool`](https://github.com/yennanliu/ai_experiment/tree/main/dev/llm_bi_tool) 這個專案做對的七件事。這一篇是另一面：六個會被面試官追問的問題。

這些問題不是「Agent 寫錯了」這麼簡單。大部分是**流程上的選擇**：什麼時候接真實依賴、誰負責哪一塊、誰來 review、eval 的分數代表什麼。Agent 讓產量變得很便宜，於是這些選擇的後果被放大了。

本篇的論點：**Agent 讓程式碼變便宜，但沒有讓驗證變便宜。這個專案的六個問題，都是「產出跑在驗證前面」的不同形狀；每一個都可以變成面試裡的加分故事，前提是你先說出來。**

---

## 一、問題 1：930 多個測試全過，真實呼叫卻全部失敗（#58）

這是整個專案最大的教訓。時間線是這樣的：

| 台北時間 | 事件 |
|---|---|
| 17:44 | #54 B7 NL 層：794 個測試通過，PR 描述寫明「golden set 還沒用真的模型跑過，這個 session 沒有 API key」 |
| 18:03 | #56：沒有 API key 時 `POST /api/chat` 回原始 500，而不是 contract 規定的 503 |
| 18:07 | #57 前端 e2e「對真實後端」：19/19 通過，「沒有發現 app bug」 |
| 18:09 | #58：第一次用真的 key 跑，**每一個** `POST /api/chat` 都回 `llm_unavailable` |

API 真正的回應是 400：

```text
Schemas contains too many parameters with union types
(19 parameters with type arrays or anyOf) ... (limit: 16 parameters with unions).
```

為什麼 930 多個測試沒有一個抓到？（#58 修正後報告 938 個，其中包含它新加的兩個測試；#59 再加一個 validator 測試，才變成最後的 939 個。）因為所有測試用的都是 `FakeClient`，**從來沒有把 schema 送到 API**：

```
 what the tests exercised                 what production does

 orchestrator                             orchestrator
     |                                        |
     v                                        v
 FakeClient.create(schema, prompt)        Anthropic SDK -> API
     |  returns a scripted Action             |  validates the SCHEMA first
     |  never looks at the schema             |  19 unions > limit 16 -> 400
     v                                        v
 test passes                              llm_unavailable on every request
```

*注意：#57 的 e2e 標題是「對真實後端」，它的後端確實是真的，但 LLM 仍然是 scripted `FakeClient`。「真實」只到最後一個 mock 為止，而 bug 剛好就在那個 mock 後面。*

修正本身不大（+71/−13）：可選字串用 `""` 表示「未設定」、可選陣列用 `[]`，union 從 19 個降到 9 個，`parse_action` 再把它們轉回 `None`。更重要的是同時加的兩件事：

- `test_schema_stays_under_the_union_limit`：**用 API 的方式**計算 union 數量。這個測試把一條「只有真實 API 知道的規則」搬進了離線測試。
- `llm_client.py` 在 server log 裡記下 `llm_unavailable` 背後的真正原因。修正前，400 被包成 503，原因被吃掉了。

**面試官會怎麼追問**：「你有 930 多個測試，為什麼沒抓到？」

**怎麼講成加分**：「mock 讓我看不到一整類錯誤：外部 API 對請求本身的限制。我後來做了兩件事：把那條限制寫成離線測試，讓 log 保留真正的錯誤原因。如果重來，我會在第一個 NL stage 就用真的 key 打通一個請求，而不是等到最後 20 分鐘。」

---

## 二、問題 2：兩個 Agent 都做了 C0 contract（#36 和 #37）

#36 在 16:42 建立，#37 在 16:45 建立，兩個都叫「C0: API contract v1」：

| | #36（合併） | #37（關閉） |
|---|---|---|
| endpoints | 17 | 16 |
| JSON Schema | 24 | 22 |
| 範例 | 51 | 62 |
| 行數 | +5,930 | +7,085 |
| 結局 | 成為兩條線的地基 | 整個丟掉 |

兩份都是認真的作品：#37 甚至做了 mutation check，還寫了 CHANGELOG。問題不在品質，在於 `plan.md` 把 C0 設計成前後端「共同」負責，**沒有指定唯一負責人**。兩個 Agent 都讀到「C0 是我的前置條件」，於是都去做了。

```
 plan.md:  C0  owner = backend + frontend   <- shared ownership
                    |
        +-----------+-----------+
        v                       v
  backend agent           frontend agent
  "F/B both need C0,      "F0-F7 are stacked on C0,
   I'll build it"          I'll build it"
        |                       |
        v                       v
     #36 merged             #37 closed  (7,085 lines thrown away)
        |
        v
  F0 has to REBASE onto #36  ("Rebased onto main, uses contract v1 from #36")
```

*注意：浪費的不只是 7,085 行。#37 的描述寫明前端 F0–F7 疊在它上面，所以 #37 關掉之後，前端的 PR 要改疊到 #36（F0、F4 的描述都寫著 "Rebased onto main"）。前端第一批 PR 到 17:40 才合併，比後端晚了約 40 分鐘。*

**面試建議**：並行之前，先講清楚每一項工作**只有一個負責人**。「共同負責」在人類團隊裡會變成沒人負責；在 Agent 之間會變成兩個都做。另一個建議更直接：60 分鐘的面試裡，除非題目要求，**不要開多個 Agent**。多開一個 Agent 不會讓你更快，只會讓你更難展示自己的驗證過程。

---

## 三、問題 3：review 幾乎是空的

每個 PR 的 review 都只來自 bot（pr-lens；CodeRabbit 因為 repo 星數門檻沒有執行）。看幾個千行級的後端 PR 從建立到合併的時間：

| PR | 內容 | 行數 | 建立到合併 |
|---|---|---|---|
| #40 B1 | 語意層 loader、join graph | +1,691 | 9 分鐘 |
| #42 B2 | query spec validator | +1,027 | 6 分鐘 |
| #47 B4 | SQL guard、executor、對帳 | +1,005 | 6 分鐘 |
| #53 B6 | 所有非 chat 的 HTTP API | +902 | 6 分鐘 |

六分鐘讀不完一千行，更不用說理解 `sql/guard.py` 為什麼要兩層。這正是 [Part 9](/posts/ai-coding-interview-prep-part9-mock-reviewing-ai-pr-zh/) 評分表裡的紅旗：「整包接受」、「無法解釋自己提交的程式碼」。

公平地說，這個專案有它的補償機制：TDD、覆蓋率門檻（CI 設在 90% 與 95%）、contract 測試。這些讓「沒有人讀過」的程式碼仍然有一定的保障。但測試只能證明它做到了測試寫的事；**測試沒寫的事，只有讀過的人知道。**

**面試建議**：如果拿這個專案當作品集或帶回家作業，請準備好現場解說三個核心檔案：

| 檔案 | 面試官可能問的 | 你要答得出來的 |
|---|---|---|
| `sql/guard.py` | 「為什麼要兩層？一層 sqlglot 不夠嗎？」 | parser 檢查的是你以為的 SQL，authorizer 檢查的是 SQLite 真正要做的事；兩層各自都能擋下全部 14 種禁止語句 |
| `sql/compiler.py` | 「指標的過濾條件為什麼放在 `SUM` 裡面？」 | 放在 `WHERE` 會讓沒有符合條件的分組整列消失，放在聚合內只會讓那一格變 NULL |
| `nl/orchestrator.py` | 「為什麼只修復一次，不修到對為止？」 | 第二次仍錯代表問題不在格式，再呼叫只是燒錢和延遲。要分兩種：spec 驗證第二次仍失敗回 400（使用者換個說法）；模型輸出本身第二次仍無法解析成 Action 則是 `llm_invalid_output`（502）。回 400 讓使用者改說法 |

面試官很可能挑一段，要你現場修改。說不出來的地方，就是會被打穿的地方。

---

## 四、問題 4：golden set 100% 可能是過擬合

[Part 11](/posts/ai-coding-interview-prep-part11-project-retro-what-worked-zh/) 把 #59 的 71% → 100% 當成優點，它確實是。但這個 100% 有兩個面試官一定會追問的地方：

1. **prompt 是用同樣 42 題調出來的**。用考題來準備考試，考滿分不代表學會了。
2. **#59 加了 `also_ok`**：2 題的「標準答案」被放寬，接受另一種解讀。

```
 the 42 golden cases
 +------------------------------------------------------------+
 | used to find failures  ->  used to tune the prompt  ->     |
 | used to report 100%                                        |
 +------------------------------------------------------------+
                         same set, three jobs

 what a held-out set looks like
 +-------------------------------+     +----------------------+
 | tuning set (42)               |     | held-out set (20+)   |
 | find failures, tune prompt    |     | never looked at      |
 | report: "42/42 on tuning set" |     | until the end        |
 +-------------------------------+     | report: "N/20"       |
                                       +----------------------+
```

*注意：保留集（held-out set）的價值在於「你沒看過它」。一旦你為了它改了 prompt，它就變成調整集了，需要再準備一份新的。*

面試官可能直接問：「你是不是把標準往後移了？」好的回答要逐題說明 `also_ok` 為什麼真的同樣正確。以 #59 的兩題為例：

| case | 原本期望 | 模型的答案 | 為什麼同樣正確 |
|---|---|---|---|
| `revenue_east_west`（「East 和 West 的營收，按月，近 3 個月」） | 過濾 East、West 後合成一條線 | 同樣過濾，但每個 region 一條線 | 問句沒說要合計還是分開，兩種畫法都回答了問題，數字也都對 |
| `cohort_revenue`（「依客戶 cohort 月份看營收」） | 依 `cohort_month` 分組，不指定排序 | 同樣分組，加上依 `cohort_month` 遞增排序 | 只多了排序，數字完全相同 |

**面試建議**：能主動說出「100% 只代表在這 42 題上，而且是我拿來調 prompt 的 42 題」，比 100% 這個數字本身更有說服力。

---

## 五、問題 5 和 6：範圍太大、計畫偏離

### 5. MVP 的範圍

這個 MVP 有 append-only 報表版本、diff、restore、undelete、migration、a11y、對話框的焦點鎖定（focus trap）、CSV 匯出。在 2 小時 20 分的專案裡，這展示了 Agent 的產出能力；但放進 60 分鐘的面試裡，這是典型的過度設計：每多一個功能，就多一份要讀、要驗證、要能解釋的程式碼。

| 功能 | 在這個專案 | 在 60 分鐘面試 |
|---|---|---|
| 一個問題 → 一張圖 | 有 | **必做** |
| 驗證器 + guard | 有 | **必做**，這是題目的核心 |
| 修改圖表 | 有 | 時間夠才做 |
| 版本、diff、restore | 有 | 口頭說「上線前要補」 |
| undelete、trash | 有 | 不做 |
| a11y、focus trap | 有 | 不做，口頭帶過 |

**面試建議**：主動說「這些我先不做」，比做很多更加分。面試官評的是判斷，不是功能數。

### 6. 計畫和實際有落差

`plan.md` 寫的整合階段 I1 是：`tests/e2e/` 加上 scripted fake LLM。實際發生的是：#57 前端 e2e（後端真實、LLM 仍是 fake），加上手動用真的模型跑 golden set 和 demo。

偏離計畫本身不是問題，計畫本來就會被現實修正。問題是**偏離沒有被記下來**：`plan.md` 沒有更新，PR 描述也沒有說「I1 原本計畫怎麼做、為什麼改」。

**面試建議**：被問到時，要能說出三件事：原本的計畫是什麼、實際怎麼做、為什麼改。面試官看重的是你知道自己偏離了，而且有理由。

---

## 六、六個問題其實是同一個形狀

把六個問題並排，會發現它們有共同的結構：**產出的速度超過了驗證的速度**。

| 問題 | 產出了什麼 | 缺了哪一種驗證 | 如果提早做，成本是多少 |
|---|---|---|---|
| mock 遮住 schema 限制 | 930 多個離線測試 | 一次真實 API 呼叫 | 一個 API key、一個請求，幾秒鐘 |
| 重複的 contract | 7,085 行 | 開工前確認負責人 | `plan.md` 裡的一個欄位 |
| 空的 review | 約 25 個 PR，其中 9 個在 900 行以上 | 人讀過、能解釋 | 每個 PR 15–30 分鐘 |
| eval 過擬合 | 100% | 一份沒看過的保留集 | 多寫 20 題 |
| 範圍太大 | 版本、diff、a11y… | 「這個需要嗎？」 | 一句話 |
| 計畫偏離 | 不同的整合方式 | 更新文件 | 兩行字 |

```
 cost of a check
     ^
     |                                         x review (per PR)
     |
     |                      x held-out set
     |
     |   x real API call
     |   x owner field
     |   x "do we need it?"
     +-----------------------------------------------------------> 
         cheap                                            expensive
         (seconds)                                        (tens of minutes)

     the most expensive bug (#58) had the cheapest check
```

*注意：最貴的那個 bug，對應的是最便宜的檢查。這是整個覆盤最值得帶走的一點：驗證的成本跟它能防止的損失不成比例，先做最便宜的那些。*

---

## 七、把弱點講成加分：一個範本

面試官問到這些問題時，防守是最差的回答。可以用這個四段結構：

```text
發生了什麼：930 多個離線測試全過，第一次接真的 API 時每個請求都 400。
為什麼沒發現：測試用 FakeClient，從來沒把 schema 送到 API；
              e2e 的後端是真的，但 LLM 仍然是 fake。
我做了什麼：把 API 的 union 限制寫成離線測試；
            讓 log 保留 llm_unavailable 背後的真正原因。
下次怎麼做：第一個碰到外部 API 的 stage，就用真的 key 打通一個請求。
```

| 回答方式 | 面試官聽到的 |
|---|---|
| 「那是 Agent 寫的」 | 你不為交出的程式碼負責 |
| 「測試都有過啊」 | 你不知道測試的邊界在哪裡 |
| 「後來修好了」 | 你修了症狀，但不確定學到什麼 |
| 四段結構 | 你知道錯誤的類別，也知道怎麼讓它不再發生 |

---

## 八、建議補進你自己的工作流程的三條規則

現有的 AI Coding 指南大多沒有涵蓋下面三點，而這個專案剛好提供了真實案例：

**規則 1：多 Agent 並行前，先定 contract、指定唯一負責人。**\
contract 讓並行成為可能（#36），唯一負責人讓並行不會變成重複（#37）。兩者缺一不可。

**規則 2：mock 和真實依賴之間的落差，要盡早用一次煙霧測試（smoke test）量出來。**\
煙霧測試不用涵蓋所有情境，只要一條真的路徑：一個問題、一次真的 API 呼叫、一張圖。它的目的不是證明功能正確，而是證明「mock 沒有騙你」。

**規則 3：eval 要有保留集；放寬標準（`also_ok`）時要逐題寫下理由。**\
調整集用來找問題，保留集用來報分數。兩者混在一起，分數就只是在描述你調過的那些題目。

---

## 九、練習題

**Q1.「你的測試覆蓋率 97%，為什麼還會有整合 bug？」**\
覆蓋率衡量的是「哪些程式碼被執行過」，不是「哪些假設被驗證過」。FakeClient 取代的正是真實的 client：呼叫它的 orchestrator 被完整執行，但真正送出請求的 `AnthropicClient` 一次都沒跑過，所以「API 接不接受這個 schema」這條邊界完全沒被測到。這類外部限制只能靠真實呼叫，或把已知的限制寫成測試。

**Q2.「兩個 Agent 做了同一件事，是 Agent 的問題還是你的問題？」**\
是計畫的問題，也就是我的問題。計畫把 C0 寫成共同負責，兩個 Agent 都合理地認為自己該做。修正方式是每一項工作只有一個負責人，另一方的工作是「簽收」（#52 那 1 行的 PR 就是前端簽收 contract）。

**Q3.「這些 PR 六分鐘就合併，你真的讀過嗎？」**\
誠實回答。如果沒有逐行讀過，就說清楚當時依賴的是什麼（TDD、覆蓋率門檻、contract 測試），以及它們保證不了什麼。然後證明你**現在**讀過：現場解說 guard 為什麼兩層、compiler 的過濾為什麼放在聚合內。

**Q4.「100% 的 golden set，你相信嗎？」**\
相信它在那 42 題上是 100%，不相信它能推廣到沒看過的問題。要回答推廣能力，需要一份沒用來調 prompt 的保留集；`also_ok` 的每一題都要寫下為什麼同樣正確。

**Q5.「如果重做一次，你第一個改的是什麼？」**\
把第一次真實 API 呼叫從最後 20 分鐘移到第一個 NL stage。它是成本最低、能防止最大損失的一個檢查。

---

## 重點整理

- **930 多個測試全過，真實呼叫全失敗**：mock 遮住了外部 API 對請求本身的限制。修正之外，要把那條限制寫成離線測試，並讓 log 保留真正的錯誤原因。
- **「共同負責」在 Agent 之間會變成兩個都做**：#37 的 7,085 行整個丟掉，前端還要 rebase。
- **千行 PR 六分鐘合併**：測試只證明測試寫到的事。作品集要準備好現場解說核心檔案。
- **100% eval 要附上它的分母**：用來調 prompt 的題目不能用來報分數；`also_ok` 要逐題說理由。
- 範圍和計畫偏離都不是錯，**沒說出來才是**。
- 六個問題是同一個形狀：**產出跑在驗證前面**。而最貴的 bug，往往對應最便宜的檢查。

下一篇 Part 13 換一個尺寸接近真實面試的專案再覆盤一次：一個人、一個 AI、93 分鐘的依賴任務執行器。之後 Part 15～18 把兩個專案的經驗整理成面試可以直接照著做的方法。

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
- **Part 12：專案覆盤：NL BI 工具（下）：930 多個測試全過，真實呼叫卻全部失敗**（本篇）
- [Part 13：專案覆盤：Task Runner（上）：93 分鐘、9 個 commit，驗證做對了什麼](/posts/ai-coding-interview-prep-part13-task-runner-retro-what-worked-zh/)
- [Part 14：專案覆盤：Task Runner（下）：邊的方向反了、範圍從 1 個模式長成 3 個](/posts/ai-coding-interview-prep-part14-task-runner-retro-what-went-wrong-zh/)

**面試方法（Part 15–18）**

- [Part 15：開頭 5 分鐘：用最小的例子把需求語意問清楚](/posts/ai-coding-interview-prep-part15-clarifying-requirements-zh/)
- [Part 16：60 分鐘操作流程：SCOPE → SLICE → GROW → PROVE](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/)
- [Part 17：Git 紀錄與決策紀錄：讓面試官看見你怎麼用 AI](/posts/ai-coding-interview-prep-part17-git-history-and-decision-log-zh/)
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
