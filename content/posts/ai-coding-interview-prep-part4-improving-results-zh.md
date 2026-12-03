---
title: "AI Coding 面試準備 - Part 4 - 改善輸出結果"
date: 2026-12-02T12:00:00+08:00
draft: false
description: "AI 輸出不理想時，先找出是哪個輸入出問題（上下文、規格、任務大小、回饋迴圈或模型本身），再動 prompt，並讓修正長期有效。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "LLM", "Prompt Engineering", "Evals", "Debugging"]
authors: ["yen"]
readTime: "11 min"
weight: 4
series: ["ai-coding-interview-prep"]
---

> 輸出不好時，多數人的反應是改寫 prompt、加一句「請小心一點」，然後再試一次。\
> 有時候會成功，但沒人知道為什麼，於是下週又壞了。\
> 厲害的工程師把爛輸出當成一個失敗的測試：找出是哪個輸入造成的，\
> 只改那一件事、確認結果，然後讓這個修正永久生效。

[Part 3：與 LLM 協作](/posts/ai-coding-interview-prep-part3-working-with-llms-zh/)講的是如何安排工作，讓模型一開始就產出好的結果。這一篇處理接下來的問題：**照做了，輸出還是不夠好，怎麼辦？**

本篇的論點：**大多數「模型不擅長這個」的問題，其實是缺少上下文、規格模糊、任務太大，或缺少檢查。動任何措辭之前，先診斷是哪一個；修正之後，把它放到會長期生效的地方（測試、規則、範例），不用每次重新發現一次。**

---

## 一、為什麼改寫 prompt 是很弱的第一步

改寫 prompt 是在沒有任何「為什麼輸出錯了」的假設下改變輸入。因為生成本身是非確定性的（見 Part 1），改寫後的 prompt 可能純粹靠運氣得到比較好的答案。你把功勞歸給新的措辭、保留下來，結果下週又看到同樣的失敗。

比較好的做法，就是你處理任何 bug 的做法：**先提出原因的假設，只改一件事，再觀察結果。**

---

## 二、診斷：是哪個輸入出了問題？

幾乎每個爛輸出都能追溯到下面五個原因之一。順序就是你該檢查的順序：大致從最常見到最少見，也從修正成本最低到最高。

```mermaid
flowchart TD
    A[輸出不好] --> B{它對你程式碼的<br/>認知是錯的嗎？}
    B -->|是| C[缺少上下文<br/>→ 補檔案、錯誤訊息、版本]
    B -->|否| D{一位稱職的人會不會<br/>把需求讀成兩種意思？}
    D -->|會| E[規格模糊<br/>→ 寫清楚目標、限制、完成條件]
    D -->|不會| F{任務是否超過<br/>一個可審查的 diff？}
    F -->|是| G[任務太大<br/>→ 拆解]
    F -->|否| H{它有實際跑過相關檢查，<br/>並依結果修正嗎？}
    H -->|沒有| I[缺少回饋迴圈<br/>→ 給它測試與工具，<br/>並要求它執行]
    H -->|有| J[模型能力上限<br/>→ 更強的模型、更多推理，<br/>或自己動手]
```

*注意：「模型能力不夠」是最後一個框，不是第一個。它有時確實是正確的診斷，但要先排除比較便宜的原因。*

每個原因的典型樣貌：

| 原因 | 典型症狀 | 快速檢驗 |
|---|---|---|
| 缺少上下文 | 自己發明一個早就存在的 helper；方法名稱錯誤；忽略既有慣例 | 問它「你是參考哪個檔案寫的？」 |
| 規格模糊 | 對*另一個*問題給出合理的解法 | 請它用自己的話重述需求 |
| 任務太大 | 開頭不錯，後面品質下滑；出現佔位符；忘了前面的部分 | 縮小範圍的那一塊能做對嗎？ |
| 缺少回饋迴圈 | 程式碼跑不起來；編譯器就能抓到的錯誤 | 它有執行任何東西嗎？看 transcript |
| 模型能力上限 | 即使是小而清楚、上下文完整且有測試的任務也失敗 | 同一塊換更強的模型或給更多推理試試 |

**範例。** 你請 Agent「幫商品查詢加上快取」，它加了一個行程內（in-process）的 dictionary。但你的服務跑 12 個 replica，每個 replica 各有一份快取，失效（invalidation）在 replica 之間完全不生效。改寫成「加上*好的*快取」並不能穩定解決問題。正確的診斷是**缺少上下文**：模型不知道有多個 replica，也不知道你已經有一組 Redis cluster。補一行就好：「我們有 12 個 replica 在 load balancer 後面；請用 `infra/cache.py` 裡既有的 Redis client，並在商品更新時讓快取失效。」輸出之所以改變，是因為輸入裡終於有了關鍵事實。

---

## 三、依原因對症下藥

### 缺少上下文

- 附上這次變更會碰到的每個型別與函式的**定義**，不只是名稱。
- 附上**一個既有範例**，示範你要的模式（「照 `OrderHandler` 的寫法」）。
- 明確寫出**版本**：「Pydantic v2」、「React 18」、「Python 3.12」。
- 對於比模型知識更新的函式庫，貼上**相關文件段落**，或讓 Agent 去讀文件。只要是新東西，檢索幾乎總是勝過模型的記憶。

### 規格模糊

- 把**完成的定義**寫成可檢查的條件，而不是形容詞：「同一把 API key 每分鐘超過 100 次請求就回 HTTP 429」，而不是「加上合理的限流」。
- 寫出**非目標**：「不要更動公開的回應格式」。
- 請模型在寫程式碼之前**列出它的假設**，然後逐一修正。

Part 5 會把這件事發展成完整的規格格式。

### 任務太大

- 依**層次**拆（schema → repository → service → API → UI），或依**行為**拆（正常路徑 → 驗證 → 錯誤處理 → 邊界情況）。
- 每一塊都有自己的測試、自己的 commit。
- 如果長 session 後段品質下滑，用一份摘要**重開** session（見 Part 3），而不是硬撐下去。

### 缺少回饋迴圈

- 給它確切的**測試、型別檢查與 lint 指令**。
- 修 bug 時要求**先寫一個會失敗的測試**。
- 如果供應商支援，開啟**結構化輸出**（回應必須符合的 JSON schema），讓格式錯誤直接被擋下，而不是事後再想辦法解析。

### 模型能力上限

- 允許**更多推理**：許多現行模型都有 extended thinking 或 reasoning effort 之類的設定，對多步驟邏輯有幫助，代價是延遲與 token。
- 針對這一塊換**更強的模型**試試。
- 或者**這一塊自己寫**，其他的再交給 AI。目標是結果，不是把 AI 用到最多。

---

## 四、穩定有效的技巧

下面這些在大多數任務上都有幫助，因為每一個都是在增加資訊或增加檢查，而不是增加壓力。

**用範例取代描述（few-shot）。** 一兩個真實的輸入→輸出範例，定義格式或風格比一整段描述更精準。範例要有變化：三個長得很像的範例，會讓模型去模仿它們的表面特徵。

**拆解與串接（chaining）。** 把複雜工作拆成前後相接的步驟：*擷取需求 → 設計 → 實作 → 審查*。每一步都比較簡單，而且中間產物可以檢查、可以修正。

**要求結構化輸出。** 只要是要給程式讀的東西，就要求符合 schema 的 JSON，或使用供應商的結構化輸出功能。審查類任務則請它把發現列成清單：檔案、行號、嚴重程度、證據。這種格式比一段散文容易驗證。

**把生成和審查分開。** 讓一個 session 負責寫，另一個全新的 session 對照需求審查 diff。審查者沒看過寫作者的推理過程，比較不會共享同樣的盲點（見 Part 2 驗證階梯第 7 階）。

**給它大聲失敗的出口。** 告訴模型不確定時該怎麼做：「如果需求有歧義，或缺少需要的檔案，就停下來問我，不要用猜的。」沒有這個許可，模型傾向於直接猜。

---

## 五、系統化改善：把 prompt 當程式碼對待

一次性的任務，前面的診斷就夠了。但凡是會重複執行的東西，例如團隊的 Agent 指示、程式碼審查機器人、產品裡的 LLM 功能，就需要跟程式碼一樣的紀律：一組測試集、一次只改一件事，並留下紀錄。

```
 ┌───────────────┐    ┌──────────────────┐    ┌──────────────────┐
 │ Eval set      │───▶│ Baseline run     │───▶│ Score per        │
 │ 30–200 real   │    │ prompt v1,       │    │ criterion        │
 │ tasks incl.   │    │ model pinned     │    │ (pass rate,      │
 │ past failures │    └──────────────────┘    │ format, cost)    │
 └───────┬───────┘                            └────────┬─────────┘
         │                                             │
         │   ┌──────────────────────────────────┐      │
         └──▶│ Change ONE thing → prompt v2     │◀─────┘
             │ Re-run same set, compare scores  │
             └────────────────┬─────────────────┘
                              │ better beyond noise, nothing regressed?
                              ▼
             ┌──────────────────────────────────┐
             │ Ship v2, version it, log why     │
             └──────────────────────────────────┘
```

*注意：eval 資料集裡包含過去的失敗案例。每修掉一個 bug，它就成為一個新案例，同樣的 bug 不會悄悄回來。*

實務規則：

- **一次只改一個變數**：prompt 措辭、範例、模型、temperature 或上下文策略。一次改三個，你完全不知道是哪一個有效。
- **注意雜訊。** 50 個案例時，一個案例就是 2 個百分點。宣稱進步 3 分之前，先重跑幾次或擴大資料集。
- **品質之外，也要追蹤成本與延遲。** 多 2 分但 token 用量翻倍的改動，不一定划算。
- **把 prompt 和使用它的程式碼一起放進 git 版本控制**，這樣行為改變時有 commit 可以指認。

如何建立 eval 資料集與評分器，見 [Part 2：檢查輸出品質](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/)第六節。

---

## 六、讓修正長期有效

只存在你腦中、或只存在某個聊天 session 裡的修正，每週都會被重新發現一次。把它移到下次會自動生效的地方：

| 你發現… | 把修正放在… |
|---|---|
| 模型一直用舊的 API client | 專案指示檔：「請用 `ApiClientV2`；`ApiClient` 已棄用」 |
| 它老是忘記處理空串列 | 一個空輸入就會失敗的測試 |
| 它會用字串拼接 SQL | CI 裡的 lint 規則或安全掃描器 |
| 它不知道你們的部署流程 | 一份短文件，或 Agent 可載入的 skill／指令 |
| 某個 prompt 版本表現比較好 | 版本控制，加上證明它的 eval 案例 |

優先順序是：**自動化檢查勝過書面規則，書面規則勝過靠記憶。** 自動化檢查不管錯誤來自模型還是人，都抓得到。

---

## 七、該換模型、補上下文，還是加檢查？

面試常見的問題是「輸出不夠好，你會改什麼？」好的回答會權衡成本，而不只看品質。以下是示意性的比較（實際價格與效果依供應商與任務而異）：

| 手段 | 典型成本 | 什麼時候是對的選擇 |
|---|---|---|
| 更好的上下文 | 你幾分鐘的時間；多一些輸入 token | 幾乎永遠是第一選擇 |
| 更清楚的規格／更小的任務 | 你幾分鐘的時間 | 輸出解的是別的問題，或大任務時品質下滑 |
| 加上回饋迴圈（測試、型別） | 一次性的建置成本 | 輸出跑不起來，或會造成回歸 |
| 更多推理／thinking 預算 | 每次呼叫延遲更高、輸出 token 更多 | 小而清楚的任務在多步驟邏輯上失敗 |
| 更強的模型 | 每 token 價格常常是好幾倍 | 以上都做了，還是失敗 |
| Fine-tuning | 建置與維護成本高 | 範圍窄、量大、穩定的任務，且 prompt 已到天花板 |

原則是先調整便宜、通用的手段。上下文很差時，再強的模型也還是會依據錯誤的假設寫程式碼。

---

## 八、練習題

**Q1.「Agent 產出的程式碼一直不符合我們的慣例，你會怎麼做？」**\
診斷為缺少上下文。在 prompt 或專案指示檔裡附上範例檔案，並用 linter 或 formatter 強制執行重要的慣例，讓檢查自動進行。單純改寫成「請遵守我們的慣例」並不能穩定解決。

**Q2.「你改了 system prompt，審查機器人看起來變好了。你怎麼知道是真的？」**\
在固定的 eval 資料集上跑兩個版本，鎖定模型版本，比較每個評分項目的分數，確認差距大於每次執行之間的雜訊，也確認沒有任何項目退步。沒做這些，「看起來變好」可能只是取樣運氣。

**Q3.「什麼時候會換成更貴的模型？」**\
排除了上下文、規格、任務大小與回饋迴圈的問題之後，模型在一個小而清楚、有測試的任務上仍然失敗時。也可以考慮只在困難的那一步使用更強的模型，而不是全部都換。

**Q4.「請模型審查自己的程式碼有用嗎？」**\
沒有新資訊的情況下，效果有限，而且研究發現無外部輔助的自我修正可能讓答案變差。有外部回饋（測試失敗、編譯錯誤）時，或在只看得到 diff 與需求的全新 session 中審查時，才會變得有用。

**Q5.「怎麼避免同一個 AI 錯誤一再出現？」**\
把它變成長期有效的檢查：測試、lint 規則、專案指示檔的條目，或 eval 案例。自動化檢查最好，因為人犯同樣的錯時它也抓得到。

---

## 重點整理

- 沒有理論根據的改寫只是在猜，而非確定性會讓猜測看起來像是有效。
- 依序診斷：**缺少上下文 → 規格模糊 → 任務太大 → 缺少回饋迴圈 → 模型能力上限**。
- 穩定有效的技巧都是在增加**資訊或檢查**：範例、拆解、結構化輸出、分開審查、允許它停下來問。
- 凡是會重複執行的東西，都要**把 prompt 當程式碼**：包含過去失敗案例的 eval 資料集、一次只改一件事、用 git 管理版本。
- 讓每個修正**長期有效**：自動化檢查優於書面規則，書面規則優於記憶。

Part 5 會把「更清楚的規格」做到底：如何寫出一份 Agent 能據以工作、也能拿來自我檢查的規格。

---

### 系列導航

**基礎：理解、檢查與引導 AI（Part 1–5）**

- [Part 1：理解 LLM 的輸出](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/)
- [Part 2：檢查輸出品質](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/)
- [Part 3：與 LLM 協作](/posts/ai-coding-interview-prep-part3-working-with-llms-zh/)
- **Part 4：改善輸出結果**（本篇）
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
