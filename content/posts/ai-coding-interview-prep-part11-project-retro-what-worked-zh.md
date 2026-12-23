---
title: "AI Coding 面試準備 - Part 11 - 專案覆盤：NL BI 工具（上）：2 小時 20 分、25 個 PR 做對了什麼"
date: 2026-12-03T09:00:00+08:00
draft: false
description: "覆盤一個用 coding Agent 在 2 小時 20 分內做完的自然語言 BI 工具：先寫規格、先定 contract、LLM 只選選單不寫 SQL、test commit 先於 feat commit、用 eval 量化 prompt 改進。每一項都附上 PR 編號與數字。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "AI Agents", "TDD", "Text-to-SQL", "LLM Evaluation"]
authors: ["yen"]
readTime: "15 min"
weight: 11
series: ["ai-coding-interview-prep"]
---

> 多數候選人講 AI Coding 的作品，講的是產量：幾個 PR、幾千行、幾個小時。\
> 厲害的候選人講的是判斷：哪裡先定義了「對」、哪裡不讓模型碰、哪裡用數字證明。\
> 產量是 Agent 的功勞，判斷才是你的。\
> 面試官問「這個專案你做了什麼」，真正想聽的是後者。

[Part 7](/posts/ai-coding-interview-prep-part7-mock-nl-bi-new-charts-zh/) 和 [Part 8](/posts/ai-coding-interview-prep-part8-mock-nl-bi-editing-reports-zh/) 是模擬面試：在 70 分鐘內設計一個自然語言 BI 工具。這兩篇（Part 11、Part 12）換一個角度：同一個題目，**真的用 coding Agent 從零做完一次**，然後把 git 歷史攤開來覆盤。

專案是 [`ai_experiment/dev/llm_bi_tool`](https://github.com/yennanliu/ai_experiment/tree/main/dev/llm_bi_tool)，PR #36 到 #60。這篇講它做對的七件事，下一篇講它踩過的六個坑。兩篇的用途一樣：**把一個真實專案變成面試時講得出細節、經得起追問的素材。**

本篇的論點：**這個專案快，不是因為 Agent 寫得快，而是因為每一段都先定義了「對」：規格、contract、測試、eval。Agent 負責產量；人負責把「對」寫在 Agent 之前。**

---

## 一、專案時間軸：2 小時 20 分發生了什麼

以下時間都是 2026-12-02 台北時間，取自 commit 與 PR 的建立、合併時間：

| 時間 | 事件 | PR |
|---|---|---|
| 16:11 | 第一個 commit：`spec.md`（789 行） | 無 |
| 16:34 | 拆成 spec / prd / tech_design / plan / plan_backend / plan_frontend | 無 |
| 16:42 | C0：API contract | #36（合併）、#37（關閉） |
| 16:45–17:55 | 前後端兩個 Agent 並行：後端 B0–B8、前端 F0–F7，約 20 個 stacked PR | #38–#55 |
| 18:03–18:22 | 第一次實際啟動 app、接上真的模型，修三個問題 | #56、#58、#59 |
| 18:29 | demo script：10 份報表、21 張圖全部成功 | #60 |

合計約 25 個 PR、約 5,800 行程式碼、7,200 行測試，最後一次的完整測試是 939 個。

```
 16:11      16:42                                   17:55 18:03        18:22 18:31
   |          |                                       |     |            |     |
   [ spec ]---[C0]--+-- backend  B0 ... B8 ----------+     |            |     |
   docs x6         |                                  +--->[ real model ]-----[demo]
                   +-- frontend F0 ... F7 -----------+     #56 #58 #59        #60
   |<- 31 min ->|   |<----------- 73 min ------------->|   |<- 19 min ->|
     UNDERSTAND      BUILD (offline, fake LLM)               INTEGRATE
     & PLAN
```

*注意：最後 19 分鐘才第一次碰到真的模型。這個安排是下一篇的主角。這一篇先看前面 104 分鐘做對了什麼。*

---

## 二、做對的事 1：先寫規格，再寫程式

第一個 commit 不是程式碼，是一份 789 行的 `spec.md`。23 分鐘後它被拆成六份文件：

```
 spec.md (789 lines)
     |
     +--> prd.md            what users need, what is out of scope
     +--> tech_design.md    semantic layer, query spec, guard, API
     +--> plan.md           stages C0 / B0-B8 / F0-F7 / I1, owners, order
            +--> plan_backend.md   per-stage tests + acceptance
            +--> plan_frontend.md  per-stage tests + acceptance
```

這對應到 [Part 5](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/) 的論點：給 Agent 一份它能自我檢查的合約。每一個 stage 在 `plan_backend.md` 裡都有「要寫哪些測試、驗收標準是什麼」，所以後面 20 個 PR 的描述幾乎長得一樣：做了什麼、先失敗幾個測試、後來通過幾個。

**為什麼這在面試裡值錢**：面試官最常看到的失敗模式，是拿到題目就叫 AI 開寫。能指著 git 歷史說「前 31 分鐘我沒寫任何程式碼」，是很有力的證據，證明你理解問題先於解決問題。

**但要能說出代價**：789 行規格在 60 分鐘面試裡不可能寫完。[Part 16](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/) 會把它壓成 5 行。

---

## 三、做對的事 2：先定 contract，前後端才能並行

C0 是整個專案的地基。#36 的內容：

| 項目 | 數量 |
|---|---|
| endpoints（`endpoints.json`，另生成 `endpoints.md`） | 17 個，含 request / response schema 與可能的錯誤碼 |
| JSON Schema（draft 2020-12，以 `$id` 互相引用） | 24 份 |
| 範例交換（`contract/examples/`） | 51 個，每個 endpoint 至少一個成功例，會失敗的再加錯誤例 |
| contract 測試 | 先寫 21 個失敗測試，完成後 97 個通過 |

範例涵蓋的不只是 happy path：空結果、有警告、被截斷、報表中某一張圖失敗、版本衝突、模型改變、需要追問（clarify）、不支援的要求、刪除前確認。

有了這份 contract，兩個 Agent 可以各自往前跑：

```
                    +-------------------------------+
                    |  contract/  (C0, #36)         |
                    |  17 endpoints, 24 schemas,    |
                    |  51 examples, error_codes     |
                    +---------------+---------------+
                                    |
               +--------------------+--------------------+
               |                                         |
               v                                         v
 +----------------------------+          +----------------------------+
 | backend agent  B0 - B8     |          | frontend agent  F0 - F7    |
 | test: response validates   |          | test: mock server replays  |
 |       against schema       |          |       contract examples    |
 +----------------------------+          +----------------------------+
               |                                         |
               +-------------> same examples <-----------+
```

*注意：前端的 mock server 播放的就是 `contract/examples/` 裡的範例，後端的 API 測試則驗證回應符合同一份 schema。兩邊都測同一個東西，所以合在一起時不用重新對齊。#52 那個只有 1 行的 PR「frontend accepts v1」，就是前端正式簽收 contract。*

**為什麼這在面試裡值錢**：這是 Staff 等級的協作設計。面試官問「你怎麼讓兩個人（或兩個 Agent）並行而不互相踩到」，答案不是「分好資料夾」，而是「先把介面寫成可執行的測試」。

---

## 四、做對的事 3：LLM 只選選單，不寫 SQL

這是整個架構最重要的決定，也是 [Part 7](/posts/ai-coding-interview-prep-part7-mock-nl-bi-new-charts-zh/) 在模擬面試裡推導出來的結論。真實專案把它做成了這樣：

```
 user text
    |
    v
 +----------------------+   output schema enumerates ONLY the metric and
 | LLM  (nl/, #54)      |   dimension names that exist; no data rows sent
 | -> Action JSON       |
 +----------+-----------+
            | query spec (structure, not SQL)
            v
 +----------------------+   invalid? -> ONE repair call with the errors
 | validator  (B2, #42) |   still invalid? -> 400, no third call
 +----------+-----------+
            v
 +----------------------+   sqlglot expression builder, no string SQL;
 | compiler   (B3, #46) |   metric filters go INSIDE the aggregate
 +----------+-----------+
            v
 +----------------------+   layer 1: sqlglot parse (one SELECT, LIMIT,
 | guard      (B4, #47) |            model tables, allow-listed functions)
 |                      |   layer 2: SQLite authorizer (read model tables only)
 +----------+-----------+
            v
 +----------------------+   read-only DB, EXPLAIN first, timeout, row cap
 | executor + checks    |   reconcile(): grouped totals == ungrouped total
 |                      |   (additive metrics, grouped, no limit, not truncated)
 +----------------------+
```

每一層都有一個具體、可以被測試的責任：

| 層 | 防的是什麼 | 怎麼證明它有效 |
|---|---|---|
| 輸出 schema 列舉名稱 | 模型發明不存在的指標 | `test_prompt.py` 檢查 schema 是 strict 且列舉的 |
| 不送查詢結果的資料列 | 查詢結果流進 prompt | 測試檢查實際送出的 prompt 裡沒有 fixture 的資料列。注意範圍：prompt 仍會帶語意層目錄、**抽樣的維度值**、目前的報表與圖表 spec，以及最近 8 輪對話；這個測試只證明「查詢結果不會被送出」，不證明「敏感資料不可能進 prompt」 |
| 驗證器 + 一次修復 | 結構錯誤的 spec | orchestrator 測試涵蓋修復迴圈與「第二次仍錯就停」 |
| 編譯器 | 指標過濾條件把分組整個吃掉 | `SUM(CASE WHEN … THEN … END)`，過濾放在聚合內 |
| 兩層 guard | 寫入、跨表、危險函式 | 14 種被禁止的語句，**每一層單獨都能擋下全部**；在可寫的 DB 副本上測，檔案 bytes 不變 |
| `reconcile()` | 錯的 join 造成重複計算 | 故意寫一個錯的多對一 join，確認它被抓到。只在「加總型指標、有分組、沒有明確 limit、沒被截斷」時執行，所以 top-N 查詢不受這層保護 |

**為什麼這在面試裡值錢**：「你怎麼讓 AI 系統的數字可信？」是 AI 產品面試最常見的追問之一。這張表就是答案：模型只做它擅長的（理解意圖、選擇），所有「數字必須正確」的部分交給確定性、可測試的程式碼。

---

## 五、做對的事 4：TDD 有證據，不是口號

很多人說自己用 TDD，但拿不出證據。這個專案的證據在 git 歷史和 PR 描述裡：

```
 git log --oneline (one stage, e.g. B3 #46)

   <sha 2>  feat(b3): SQL compiler            <- 507 passing
   <sha 1>  test(b3): failing compiler tests  <- collection failed: llm_bi.sql missing
```

每個 stage 都是 `test:` commit 在 `feat:` 之前，PR 描述寫明「先失敗幾個、後來通過幾個」。要分清楚兩種紅燈：「斷言失敗」證明測試真的在檢查行為；「collection 失敗」（模組還不存在）只證明順序是測試先行，還沒證明任何斷言抓得到錯：

| PR | 失敗測試先行 | 完成後 |
|---|---|---|
| #36 C0 contract | 21 個失敗 | 97 個通過 |
| #46 B3 compiler | collection 失敗（模組不存在） | 507 個通過 |
| #47 B4 guard / executor | 先提交失敗測試 | 561 個通過，`sql/` 覆蓋率 99% |
| #54 B7 NL layer | 先提交失敗測試 | 794 個通過 + 97 個 contract 測試 |

TDD 在這裡還抓到一個非 AI 的 bug：#46 在手算期望數字時發現，`price_band` 的 `CASE … ELSE 'large'` 會把金額為 NULL 的訂單歸到 `large`。如果是先寫實作再補測試，測試的期望值很可能就是照著錯的實作抄的。

**為什麼這在面試裡值錢**：面試官會看你的 git 歷史。紅燈 commit 在綠燈 commit 之前，是「測試先於實作」最便宜的證明；如果紅燈是斷言失敗而不只是 import 失敗，它同時證明了「這個測試真的測到東西」，也是 [Part 10](/posts/ai-coding-interview-prep-part10-mock-agent-unfamiliar-codebase-zh/) 說的「這個測試現在必須是紅的」。

---

## 六、做對的事 5：用 eval 量化 prompt 的改進

#54 寫完 NL 層時，golden set 有 42 題，但只在離線的假模型上跑過，PR 描述老實寫著：「≥90% 的目標尚未驗證」。#59 第一次用真的模型（`claude-sonnet-5-5`）跑，結果是 **30/42（71%）**。

接下來的做法是整個專案最值得在面試裡講的一段：**不是去改 prompt 直到分數變高，而是先把 12 個失敗分類。**

| 根因 | 題數 | 修正 | 修正的是哪一層 |
|---|---|---|---|
| 把「依維度拆分」答成 `ask_metric`（單一數字） | 5 | prompt：`ask_metric` 只用於**一個**數字；有維度或時間的一律是 `create_chart` | prompt |
| 沒有時間欄位的表收到 `range: "all_time"` 被拒絕 | 4 | validator：沒有 grain 的 all time 視同沒有時間條件 | **程式碼（真的 bug）** |
| 模型反問「大額訂單」是什麼意思 | 1 | `price_band` 的描述寫出金額區間 | 語意層描述 |
| 另一種同樣合理的解讀 | 2 | golden case 允許列出 `also_ok` 的替代答案 | eval 本身 |

```
 30/42 (71%)
     |
     v  classify the 12 failures, do not touch the prompt yet
 +---------------+----------------+---------------+------------------+
 | intent rule   | validator bug  | missing desc  | equally valid    |
 | 5 cases       | 4 cases        | 1 case        | 2 cases          |
 +-------+-------+-------+--------+-------+-------+--------+---------+
         v               v                v                v
      prompt          code fix       semantic layer    also_ok
         |               |                |                |
         +---------------+----------------+----------------+
                                 |
                                 v
                    42/42 (100%) in two real-model runs
```

*注意：四類根因修在四個不同的地方。其中第二類根本不是 prompt 的問題，而是 validator 的 bug：「依類別看銷售量」在 app 裡真的會失敗。如果只是一直改 prompt，這個 bug 會被掩蓋，而不是被修好。*

**為什麼這在面試裡值錢**：「你怎麼知道 prompt 改版之後變好了？」的標準答案是 eval；更好的答案是「我先分類失敗，每一類修在它真正的根因上」。這和 [Part 4](/posts/ai-coding-interview-prep-part4-improving-results-zh/) 的「先診斷是哪個輸入出問題」是同一件事。

但 100% 這個數字本身有問題，下一篇會回來談。

---

## 七、做對的事 6 和 7：抓到 AI 的錯誤假設，以及系統會說「不」

### 6. 抓到 AI 對 API 的錯誤假設（#54）

tech design 預設可以對 `claude-sonnet-5-5` 使用強制 `tool_choice` 和自訂 `temperature`。這是很「合理」的假設：很多模型和舊版 API 都支援，但這個模型對兩者都回 400。#54 改成用 structured outputs（`output_config.format`）約束輸出，並在 PR 描述裡明寫「這是相對 tech design §2 的變更」。

這是 [Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 說的典型失敗模式：AI 依「這類 API 通常怎麼用」補上沒驗證過的細節。能講出「設計文件是 AI 寫的，裡面有一個 API 假設是錯的，我在哪個 PR、用什麼證據發現」，是面試裡非常強的正面訊號。

### 7. 系統會說「不」（#60）

demo script 第一次跑時，有一題是「依產品類別看前 5 名營收」，系統拒絕了。原因是營收記在**訂單**層級，拆到產品（一張訂單有多個產品）會把同一筆訂單的金額算好幾次。

```
 order #1001   amount = 300          naive join to products
 +-- item A (category: shoes)        shoes       300
 +-- item B (category: bags)         bags        300
                                     ----------------
                                     total       600   <- 2x the real revenue
```

*注意：拆開後兩列加起來是 600，但這張訂單的實際營收是 300。數字看起來完全合理，只是錯了。系統選擇報錯，demo 改問「銷售量」。*

**為什麼這在面試裡值錢**：「寧可報錯，也不給看似合理的錯誤數字」是 AI 資料產品的核心原則。一個會說「不」的系統，比一個什麼都答得出來的系統更值得信任。這個例子也是很好的面試陷阱題，[Part 19](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/) 會談怎麼用它出題。

---

## 八、七件事對應到面試官的評分表

把七件事放回 AI Coding 面試的評分面向，會發現它們幾乎都落在權重最高的「技術判斷」：

| 做對的事 | 證據（PR） | 對應面試追問 | 評分面向 |
|---|---|---|---|
| 先寫規格再寫程式 | 第一個 commit、六份文件 | 「你拿到題目第一件事做什麼？」 | 問題理解 |
| 先定 contract | #36、#52 | 「怎麼讓兩條線並行？」 | 技術判斷 |
| LLM 只選選單 | #42、#46、#47、#54 | 「AI 系統的數字怎麼可信？」 | 技術判斷 |
| TDD 有證據 | 每個 stage 的 commit 順序 | 「你怎麼知道測試有測到東西？」 | 驗證 |
| eval 分類失敗 | #59 | 「prompt 改版怎麼知道變好？」 | 驗證、技術判斷 |
| 抓到 API 錯誤假設 | #54 | 「你怎麼發現 AI 錯了？」 | AI 協作 |
| 系統會說「不」 | #60 | 「錯的數字怎麼防？」 | 技術判斷 |

---

## 九、練習題

**Q1.「這個專案 2 小時就做完，你的貢獻是什麼？程式碼都是 Agent 寫的。」**\
好的回答不迴避「程式碼是 Agent 寫的」，而是指出判斷在哪裡：規格和驗收條件、contract 的設計、「LLM 不寫 SQL」這個架構決定、eval 失敗的分類，以及發現 tech design 的 API 假設錯誤。每一項都附 PR 編號。

**Q2.「為什麼不讓 LLM 直接產生 SQL？它明明會寫。」**\
因為錯的 SQL 不會報錯，只會給出看似合理的錯誤數字（例如 fan-out 重複計算）。讓 LLM 只產生受 schema 約束的 query spec，SQL 由編譯器產生、由兩層 guard 檢查、由 `reconcile()` 對帳（只涵蓋加總型、有分組、沒有 limit 也沒被截斷的查詢），每一層都可以被測試。代價是表達能力受限於語意層，所以需要「不支援」和「追問」兩種回應。

**Q3.「contract 為什麼要附 51 個範例，schema 不夠嗎？」**\
schema 只說明形狀，範例說明行為：空結果長什麼樣、版本衝突回什麼、部分失敗怎麼表示。前端的 mock server 直接播放這些範例，後端的測試驗證同一份 schema，兩邊才能在不溝通的情況下並行。

**Q4.「golden set 71% 時你會怎麼做？」**\
先不碰 prompt，把失敗分類。看每一類的根因在哪一層：prompt 規則、程式碼 bug、語意層描述，還是 eval 本身太嚴。修在根因上，再重跑兩次確認不是運氣。

**Q5.「設計文件說可以用 `tool_choice`，結果 API 回 400，你從這件事學到什麼？」**\
設計文件如果是 AI 協助寫的，裡面對外部 API 的描述都是「宣稱」，不是事實。越早用真的 API 打一次越好。這正好引出下一篇：這個專案最大的教訓就是真實整合太晚。

---

## 重點整理

- 專案快的原因不是 Agent 寫得快，而是**每一段都先定義了「對」**：規格、contract、測試、eval。
- **先定 contract 再並行**：17 個 endpoint、24 份 schema、51 個範例，前後端測的是同一份東西。
- **LLM 只選選單，不寫 SQL**：驗證、編譯、兩層 guard、對帳，每一層都可以被單獨測試。
- **TDD 要有證據**：`test:` commit 在 `feat:` 之前，PR 描述寫出紅轉綠的數字。
- **eval 先分類再修**：71% → 100% 的 12 個失敗修在四個不同的地方，其中一類是真的程式 bug。
- 能講出**抓到 AI 錯誤假設**（#54）和**系統拒絕錯的問題**（#60），比講產量更有說服力。

下一篇 Part 12 是同一個專案的另一面：930 多個測試全過，第一次接上真的模型時，每一個請求都失敗了。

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

- **Part 11：專案覆盤：NL BI 工具（上）：2 小時 20 分、25 個 PR 做對了什麼**（本篇）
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
