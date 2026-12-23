---
title: "AI Coding 面試準備 - Part 2 - 檢查輸出品質"
date: 2026-12-02T10:00:00+08:00
draft: false
description: "AI 產生程式碼的驗證階梯：該跑哪些檢查、依風險要做到多深，以及如何審查 AI 自己寫的測試。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "LLM", "Code Review", "Testing", "Evals"]
authors: ["yen"]
readTime: "11 min"
weight: 2
series: ["ai-coding-interview-prep"]
---

> 多數人檢查 AI 程式碼的方式，是讀一遍、跑一次 happy path。\
> 這能抓到錯字，抓不到 LLM 真正會寫出的 bug。\
> 強的工程師會挑模型「寫不出來」的證據：型別、實際執行、自己設計的測試，\
> 而且錯誤的代價越高，就在這份清單上爬得越高。

[Part 1：理解 LLM 的輸出](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 說明了為什麼流暢的輸出完全不代表正確。這篇回答面試官一定會追問的下一題：**「那你怎麼知道它是對的？」**

本篇的論點：**依影響範圍（blast radius）決定驗證深度，並優先採用模型無法靠寫出有說服力的文字來偽造的證據：編譯器、型別檢查、你自己設計並實際執行的測試，以及獨立的審查。** 讀程式碼是必要的，但它是最弱的檢查，因為這份程式碼本來就是被最佳化成「看起來對」。

---

## 一、為什麼光讀不夠

Code review 是為人寫的程式碼設計的。人寫的 bug 通常長得像 bug：一段很亂的區塊、一個奇怪的命名、一行寫著「hack」的註解。你會學到在程式碼看起來粗糙的地方放慢速度。

LLM 的程式碼打破了這個習慣。它一律整齊，所以有 bug 的那一行看起來和周圍正確的程式碼一模一樣。LLM 最容易出錯的地方（邊界情況、對你系統的錯誤假設、幻覺出來的 API），正好是讀者會略過的地方，因為那裡的程式碼**看起來**很平常。

所以工作從「讀到有東西看起來不對為止」，變成「**蒐集證據，直到足夠多的部分被證明是對的**」。

---

## 二、驗證階梯

每一階都能抓到下面幾階漏掉的一類 bug，成本也一階比一階高。不是每個改動都要爬完全部，第三節會告訴你該停在哪裡。

```
  cost ▲
       │  ┌────────────────────────────────────────────────────────┐
   8   │  │ Production signals: canary, metrics, alerts, rollback  │ real traffic
       │  ├────────────────────────────────────────────────────────┤
   7   │  │ Independent review: a human, or a fresh model session  │ wrong intent
       │  ├────────────────────────────────────────────────────────┤
   6   │  │ Property / fuzz tests: random inputs, invariants hold  │ edge cases
       │  ├────────────────────────────────────────────────────────┤
   5   │  │ New tests YOU specified: cases chosen before the code  │ logic bugs
       │  ├────────────────────────────────────────────────────────┤
   4   │  │ Existing test suite: full run, not a subset            │ regressions
       │  ├────────────────────────────────────────────────────────┤
   3   │  │ Run it: execute the real path once, look at output     │ crashes, fake APIs
       │  ├────────────────────────────────────────────────────────┤
   2   │  │ Static checks: compile, type check, lint, sec scanner  │ fake APIs, typos
       │  ├────────────────────────────────────────────────────────┤
   1   │  │ Read the diff: scope, deletions, changed tests, deps   │ scope creep
       │  └────────────────────────────────────────────────────────┘
       └──────────────────────────────────────────────────────────▶ confidence
```

*注意：第 2 到 6 階產生的是機器給出的證據，第 1 和第 7 階是人的判斷。兩種都需要：測試證明程式碼做到測試所說的事，審查則確認測試說的是對的事。*

幾個重點：

- **第 2 階很便宜，而且對付幻覺 API 非常有效。** `mypy`、`tsc` 或編譯器幾秒內就會拒絕不存在的方法，前提是那段程式碼真的有被檢查，而且相依套件有可用的型別資訊。沒有型別標註的函式（`mypy` 預設略過其內容），或型別是 `Any` 的物件，對任何方法呼叫都會放行。如果專案沒有型別檢查，或檢查碰不到那段程式碼，模型捏造的方法會一路活到執行期。
- **第 4 階指的是完整的測試套件。**「我跑了這個模組的測試」正是其他模組的 regression 溜過去的方式。
- **第 5 階是價值最高的一階。** 在讀實作**之前**就設計好的測試，測的是你的意圖；模型和程式碼一起寫的測試，往往只是在測它自己的假設。第五節會細談。
- **第 7 階用全新的上下文效果最好。** 第二個模型 session 只看 diff 和需求、看不到第一個 session 的推理，就不會被那套推理牽著走。

---

## 三、要爬多高：依影響範圍決定

**影響範圍**（blast radius）指的是一個 bug 會造成多大的傷害、有多難復原。用它來決定在哪一階停下。

| 改動 | 影響範圍 | 停在第幾階 | 原因 |
|---|---|---|---|
| 一次性的資料探索腳本 | 極小：結果你當下就看得到 | 3 | 錯誤結果馬上可見 |
| 內部工具，容易重新部署 | 小 | 4 | 主要風險是 regression |
| 面向客戶的功能 | 中 | 5–6 | 邊界情況會打到真實使用者 |
| 身分驗證與授權、金流、資料刪除、migration | 大，可能無法復原 | 7–8 | 一個 bug 就可能是資料外洩或資料遺失 |
| 會動到正式環境的 infra / IaC | 大 | 7–8，外加 dry run（`plan`） | 先跑 plan 並讀完，再 apply |

這張表有兩個調整條件：

- **當模型在它不擅長的領域工作時，爬高一點**：新版本的函式庫、冷門框架、並行、時區，或它從沒看過的專案程式碼。
- **當你看不懂程式碼時，爬高一點。** 一行你解釋不了的程式碼，你就沒辦法審查它。請它給更簡單的寫法，或把它當成未經測試。

---

## 四、審查 diff（第 1 階）：針對 AI 的檢查清單

一般的 code review 原則照樣適用。以下項目專門針對 Part 1 提到的失敗模式。

**範圍**
- [ ] 每個被改到的檔案都是你預期的。說不出理由的修改，要嘛 revert，要嘛要求解釋。
- [ ] 沒有無關的「順手整理」：重新命名、重新排版、調整 import 順序，都會把真正的改動埋起來。
- [ ] 被刪掉的程式碼是本來就該刪的。在 diff 裡找被移除的 `if` 判斷和錯誤處理。

**相依套件與 API**
- [ ] 每個新套件都真的存在、是你要的那一個、而且有人維護（去套件庫查，不要聽模型說）。
- [ ] 每個不熟悉的方法或參數，都在**你這個版本**的文件裡確認過。

**完整性**
- [ ] 搜尋 `TODO`、`FIXME`、`...`、`pass`、`NotImplemented`、「rest unchanged」。
- [ ] 錯誤路徑有做有意義的事。小心 `except Exception: pass` 和空的 `catch`。

**測試**
- [ ] 被修改或刪除的斷言（assertion）都有說明。斷言變寬鬆是警訊。
- [ ] 沒有無故新增的 `skip`、`xfail`、`@Ignore` 或 `.only`。

**高風險熱點**
- [ ] 依輸入的去處分別檢查：SQL 用參數化查詢；shell 指令用參數陣列，不拼字串；樣板交給會自動跳脫的引擎。
- [ ] 檔案路徑要用白名單，或先把路徑解析成絕對路徑，再確認它仍在允許的目錄內。光靠跳脫擋不住 `../` 這種路徑穿越。
- [ ] 程式碼、測試、fixture 裡沒有密鑰、token 或真實客戶資料。
- [ ] 跑在使用者可控資料上的迴圈有上限；查詢有 limit。

---

## 五、審查 AI 寫的測試

當模型同時寫程式碼和測試時，兩者來自同一份對問題的理解。如果這份理解是錯的，測試會把同樣的錯誤寫進去，然後通過。以下是要找的模式。

**同義反覆的測試（tautological test）**：預期值的算法和程式碼本身一模一樣。

```python
# Bad: copies the function's formula, so a wrong formula passes too
def test_apply_discount():
    price, rate = 100, 0.15
    assert apply_discount(price, rate) == price * (1 - rate)

# Good: expected values written down by a human, including the awkward cases
@pytest.mark.parametrize("price, rate, expected", [
    (100, 0.15, 85.00),
    (19.99, 0.10, 17.99),   # rounding: 17.991 → 17.99, decided by the business
    (100, 0, 100.00),
    (100, 1, 0.00),
])
def test_apply_discount(price, rate, expected):
    assert apply_discount(price, rate) == expected

def test_rejects_rate_above_one():
    with pytest.raises(ValueError):
        apply_discount(100, 1.5)
```

**把 bug 藏起來的 mock**：受測程式碼呼叫一個相依元件，而測試把那個元件 mock 成剛好回傳程式碼預期的值。結果測試檢查的是 mock，不是程式碼。在真正重要的邊界上，優先用行為接近真實的 fake（記憶體內資料庫、本機 HTTP stub）。

**沒有斷言的測試**：測試呼叫了函式，卻什麼都沒斷言，或只斷言 `result is not None`。只要程式不崩潰就會通過。

**被弱化的測試**：既有的斷言在「修好」bug 的同一個改動裡被放寬了（`==` 變成 `in`、精確的數量變成 `> 0`）。

有一個技巧能抓到後三種：**確認測試會失敗。** 故意把程式碼弄壞，例如刪掉修正、反轉一個條件，確認測試變紅。同義反覆的測試要另外處理：程式碼被弄壞時它照樣會變紅，因為測試裡還留著一份原本的公式；它漏掉的是「公式本身就錯」，只能靠人獨立寫下期望值。變異測試（mutation testing）工具會自動做這件事（Python 有 `mutmut`，JavaScript 等語言有 Stryker）。當寫測試變得很便宜，「確認測試會失敗」才是讓測試保持誠實的那一步。

---

## 六、檢查 LLM 功能，而不只是 LLM 寫的程式碼

有時候要檢查的不是 AI 寫的程式碼，而是一個**呼叫** LLM 的功能：摘要器、分類器、客服機器人。單元測試在這裡不太管用，因為輸出是開放式的，而且每次跑都不同。這時的工具是 **eval（評測）**：一組固定的輸入，依照標準打分數。

```
 ┌──────────────┐   inputs    ┌──────────────┐  outputs  ┌──────────────────┐
 │ Golden set   │────────────▶│ Prompt +     │──────────▶│ Graders          │
 │ 50–500 real  │             │ model        │           │ • exact / regex  │
 │ cases + what │             │ (version     │           │ • code checks    │
 │ good means   │             │  pinned)     │           │ • LLM-as-judge   │
 └──────────────┘             └──────────────┘           │ • human sample   │
        ▲                                                └────────┬─────────┘
        │  add every production failure                           │ score per
        │  as a new case                                          ▼ criterion
 ┌──────┴───────────────────────────────────────────────────────────────────┐
 │ Compare to last run → ship only if no criterion regresses beyond noise   │
 └──────────────────────────────────────────────────────────────────────────┘
```

*注意：這個迴圈是封閉的。每個在正式環境發現的 bug 都會變成新案例，所以黃金資料集會逐漸往真正會讓功能出錯的輸入靠攏。*

面試官期待你知道的 eval 重點：

- **能用確定性的評分器就用。** 如果輸出是 JSON，就用程式驗證 schema；如果必須引用來源，就檢查引用是否存在。模型評分器留給程式檢查不了的品質。
- **LLM-as-judge 本身也需要檢查。** 在信任模型評分器之前，先拿一批樣本（例如 50–100 個案例）比對它和人工標註的分數，量測兩者一致的比例。已知的偏誤包括偏好較長的答案、偏好兩個選項中先出現的那個，所以要隨機化順序，並依照評分準則（rubric）打分，而不是問「哪個比較好」。
- **把雜訊算進去。** 100 個案例時，從 82% 進步到 85% 只是三個案例，可能只是雜訊。在宣稱有改進之前，多跑幾次或擴大資料集。
- **在 eval 設定中固定模型版本**，否則供應商那邊的更新會在你什麼都沒改的情況下改變你的 baseline。

想深入了解，可以看 [AI 準確度評估系列](/posts/ai-accuracy-evaluation-part1-zh/) 和 [Agent 評估](/posts/fde-interview-guide-part12-agent-evaluation-zh/)。

---

## 七、在面試中即時驗證

在允許使用 AI 的 coding 面試裡，你大概只有 45 分鐘，不可能爬完整個階梯，但可以證明你知道它存在。一個好用的模式：

1. **產生任何東西之前，先講出測試案例**，口頭說或寫成註解：一般情況、空輸入、邊界值、一個不合法的輸入。這等於先做了第 5 階，只花兩分鐘。
2. **產生之後讀 diff**，指出任何你會質疑的地方（第 1 階）。
3. **用你的案例實際執行**（第 3 和第 5 階）。如果有案例失敗，把診斷過程講出來，而不是盲目重新下 prompt。
4. **說出你沒檢查到的部分**：「時間更多的話，我會針對 X 加 property test，並檢查並行呼叫時的行為。」主動點出剩下的風險，是加分的。

面試官評分的是你對證據的判斷，而不是 AI 有沒有一次就寫對。

---

## 八、練習題

**Q1.「AI 寫了函式也寫了測試，全部測試都通過。這樣算完成了嗎？」**\
沒有。共同的假設意味著共同的盲點。確認每個測試都會失敗（把程式碼弄壞，看它變紅），加上你獨立挑選的案例，並找出同義反覆和大量 mock 的測試。然後依這個改動的影響範圍，決定要在階梯上爬多高。

**Q2.「你會怎麼審查一個 2,000 行、由 AI 產生的 PR？」**\
先對大小提出異議：要求拆成可以審查的小塊。如果真的拆不了，就分層審查：範圍（檔案清單）、相依套件、被改動的測試，然後是高風險熱點。廣度交給機器檢查（型別、完整測試套件、安全掃描），人的注意力花在風險最高的那 10%。

**Q3.「團隊想讓 LLM 自動核准 PR，你怎麼看？」**\
LLM 審查者作為額外的一階是有用的，尤其是用全新的上下文，但它有同樣的「看起來合理」偏誤，也可能被一段很有自信的 PR 描述說服。用它來標記問題，而不是用來核准。超過一定影響範圍的改動，保留人工核准，並且在依賴它之前，先用已知有 bug 的 PR 量測它的抓錯率。

**Q4.「你怎麼知道一個 LLM-as-judge 好不好用？」**\
人工標註一批樣本，量測它和評審的一致率，然後檢視不一致的案例。控制長度和位置偏誤。改了評審的 prompt 或模型之後，要重新檢查。

**Q5.「對 AI 寫的程式碼來說，哪一項檢查每分鐘的價值最高？」**\
一個合理的答案：型別檢查加上跑完整的既有測試套件，因為兩者合起來幾乎零成本就能抓到幻覺 API 和 regression。接著再主張下一步是你自己設計的測試。

---

## 重點整理

- 對 AI 程式碼來說，「讀」是最弱的檢查，因為這份程式碼本來就是被產生成**看起來**對。
- 爬上**驗證階梯**（diff、靜態檢查、執行、完整測試套件、自己的測試、property test、獨立審查、正式環境訊號），並**停在影響範圍要求的那一階**。
- **用審查程式碼的標準審查 AI 寫的測試**。確認每個測試都會失敗，並留意同義反覆、藏住 bug 的 mock 和被弱化的斷言。
- 對 LLM **功能**，用 **eval**：一個從真實失敗中不斷長大的黃金資料集，先用確定性評分器，LLM 評審要先和人工標註比對過才採用。
- 在面試中，產生任何東西之前先講出測試案例，並說出你沒時間做的檢查。

Part 3 會從「檢查輸出」轉向「一開始就產生更好的輸出」：和 AI 協作的工作循環。

---

### 系列導航

**基礎：理解、檢查與引導 AI（Part 1–5）**

- [Part 1：理解 LLM 的輸出](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/)
- **Part 2：檢查輸出品質**（本篇）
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
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
