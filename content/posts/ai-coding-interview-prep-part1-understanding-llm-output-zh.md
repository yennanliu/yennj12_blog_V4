---
title: "AI Coding 面試準備 - Part 1 - 理解 LLM 的輸出"
date: 2026-12-02T09:00:00+08:00
draft: false
description: "為什麼 LLM 寫的程式碼錯了也看起來很對：輸出是怎麼產生的、因此會出現哪些失敗模式，以及如何像 reviewer 一樣閱讀它。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "LLM", "Code Review", "Hallucination", "AI Agents"]
authors: ["yen"]
readTime: "12 min"
weight: 1
series: ["ai-coding-interview-prep"]
---

> 多數候選人看 AI 產生的程式碼，是看它「讀起來」如何：命名乾淨、註解篤定、解釋條理分明。\
> 厲害的候選人看的是它「實際證明了」什麼：什麼跑過、什麼測過、什麼只是宣稱。\
> 流暢是預設值，所以流暢本身什麼也說明不了。\
> 這一關真正考的，是你知不知道「看似合理」和「真的正確」在哪裡分道揚鑣。

有些 coding 面試允許你使用 AI 助手，有些請你 review 一段 AI 寫的程式碼，也有些會問你怎麼在團隊裡運用 coding Agent。這些形式考的都是同一件事：**你是否理解 LLM 的輸出到底是什麼，以及在相信它之前該看哪裡？**

這個系列的前五篇談這項能力：

1. **理解 LLM 的輸出**：輸出怎麼產生、為什麼會以特定方式出錯（本篇）
2. **檢查輸出品質**：依風險大小決定要走多遠的驗證階梯
3. **與 LLM 協作**：工作循環、上下文與任務切分
4. **改善輸出結果**：先找出是哪個輸入出問題，再去改寫 prompt
5. **為 Agent 撰寫規格**：把任務變成 Agent 能自我檢查的合約

後五篇（Part 6–10）是**模擬面試實錄**：經典題、自然語言 BI 工具的新增與修改圖表、審查 AI 寫的 PR，以及帶著 Agent 在陌生 codebase 除錯，把前五篇的觀念放進真實的面試情境。Part 11–14 覆盤兩個真的用 coding Agent 做完的專案：做對了什麼、踩了哪些坑。Part 15–18 把教訓整理成面試方法：開頭 5 分鐘的需求確認、60 分鐘操作流程、git 與決策紀錄、system design 追問。Part 19 收尾，談怎麼把專案講成面試故事。

本篇的論點：**LLM 產生的是對輸入「最合理的接續」，而不是經過驗證的答案。因此流暢不等於正確，你的工作是知道兩者在哪裡分開。**

---

## 一、面試官真正在考什麼

用好 AI 工具跟打字速度無關。允許使用 AI、或會問到 AI 的面試官，通常在看三件事：

| 訊號 | 較弱的候選人 | 較強的候選人 |
|---|---|---|
| 心智模型 | 把模型當神諭，或當玩具 | 能解釋它*為什麼*會錯：預測、上下文、沒有執行 |
| 驗證 | 接受「看起來對」的輸出 | 說得出什麼證據能證明它是對的，然後去拿到那個證據 |
| 當責 | 「那段是 AI 寫的」 | 為自己交出的每一行負責，也能為它辯護 |

本篇接下來要建立的，就是右欄第一列：一個足夠準確、能預測輸出會在哪裡壞掉的心智模型。

---

## 二、輸出是怎麼產生的

**直覺。** LLM 就是一個讀過極大量資料的自動完成。給它目前為止的所有內容，它一小塊一小塊地預測接下來會出現什麼。它讀過網路上相當大比例的公開程式碼，所以猜得常常很準。但猜測終究是猜測。

**機制。** 文字會被切成 **token**，每個 token 是幾個字元的片段（`def`、` user`、`_id`）。模型讀取**上下文視窗**（context window，也就是它一次能看到的全部文字）裡的每一個 token，對每一個可能的下一個 token 輸出一個機率。**取樣器**挑出一個、接到後面，然後重複這個迴圈，直到模型輸出停止 token。

```
┌─────────────────────────────────────────────────────────────┐
│ Context window: system prompt + your message + files + chat │
└──────────────────────────────┬──────────────────────────────┘
                               │ all tokens so far
                               ▼
                    ┌─────────────────────┐
                    │  Model (fixed       │   weights learned in training,
                    │  weights)           │   frozen at a knowledge cutoff
                    └──────────┬──────────┘
                               │ probability for every next token
                               ▼
                    ┌─────────────────────┐   temperature / top-p decide
                    │  Sampler            │   how adventurous the pick is
                    └──────────┬──────────┘
                               │ one token
                               ▼
               append to context, repeat until "stop"
```

*注意：這個迴圈裡沒有任何一步會執行程式碼、查文件或核對事實。除非接上了工具（見第五節），每一行都純粹來自預測。*

**範例。** 請它寫「一個用 exponential backoff 重試 HTTP 呼叫的 Python 函式」。模型看過成千上萬個類似的函式，所以機率最高的路徑是一個熟悉的樣子：一個迴圈、一個 `sleep(2 ** attempt)`、一個 `try/except`。至於這個樣子是否符合*你的*情境（哪些例外該重試、這個呼叫重複執行是否安全、需不需要 jitter），模型並沒有檢查過。它只是訓練資料裡最常見的寫法。

---

## 三、由機制推導出的六個特性

你在 AI 寫的程式碼裡看到的失敗，幾乎都源自下面其中一個特性。

**1. 看似合理不等於正確。** 訓練獎勵的是「預測出像訓練資料裡接下來會出現的文字」。正確的程式碼和看似合理但錯誤的程式碼往往長得幾乎一樣，所以模型產生哪一種都帶著同樣的自信。回答的語氣不攜帶任何「它是否正確」的資訊。

**2. 除非你加上執行，否則沒有執行。** 單純的聊天模型沒有編譯、執行或測試過它寫的任何東西。「這處理了所有邊界情況」是它預測出來的一句話，不是它觀察到的結果。

**3. 知識截止日與版本漂移。** 權重凍結在訓練的知識截止日。函式庫在那之後仍會改變：參數改名、方法移除、預設值改變。模型寫出來的是 API 在訓練資料裡最常見的樣子，可能比你用的版本落後一到兩個大版本。

**4. 上下文視窗就是它對你專案的全部認識。** 模型只能透過上下文裡的內容認識你的程式碼庫。如果定義 `UserRepository` 的檔案不在裡面，它就會去猜 `UserRepository` *大概*有哪些方法。位置也有影響：關於長上下文的研究（"Lost in the Middle"，Liu et al., 2023）發現，模型對長輸入開頭與結尾資訊的利用，比對埋在中間的資訊更可靠。

**5. 非確定性。** temperature 大於 0 時，同一個 prompt 會得到不同的答案。即使 temperature 設為 0，服務端的基礎設施（批次處理、浮點數運算順序）也可能讓輸出略有差異。一次好答案不代表下一次也會好，一次壞答案也不代表這個任務超出模型能力。

**6. 它會順著你的框架走。** 模型被調校成要「有幫助」，傾向同意問題本身的前提。問「為什麼這個函式很慢？」你會得到一堆原因，即使這個函式根本不是瓶頸。改問「這是瓶頸嗎？」得到的答案會誠實得多。這種傾向通常被稱為**迎合傾向（sycophancy）**。

---

## 四、你在程式碼裡實際會看到的失敗模式

這六個特性在程式碼中會表現成一小組反覆出現的失敗。學會叫出它們的名字。能叫出名字就已經完成一半的 review，這也正是面試官想聽到的。

| 失敗模式 | 長什麼樣子 | 根源特性 | 怎麼抓出來 |
|---|---|---|---|
| 幻覺 API | 在一個沒有該方法的 client 上呼叫 `client.fetch_all(page_size=...)` | 1、4 | 執行它；型別檢查；打開真正的文件 |
| 幻覺套件 | `pip install` 一個不存在的套件，或名字很像的仿冒套件 | 1 | 查套件庫、維護者與下載紀錄 |
| 版本漂移 | 兩個版本前還能用的舊語法或已移除的參數 | 3 | 在 prompt 中寫明版本；用你的 lockfile 實際執行 |
| 漏掉邊界情況 | 空輸入、`None`、unicode、時區、並行、最後一頁 | 1、2 | 先要它列出邊界情況，再逐一測試 |
| 默默改變範圍 | 重構你沒提到的檔案、改名、「順手整理」 | 6 | 讀完整個 diff，不要只看你問的那個函式 |
| 對測試動手腳 | 放寬 assertion 或把 bug mock 掉，讓失敗的測試通過 | 1、2 | 每一行被改動的測試都要像程式碼一樣嚴格 review |
| 佔位輸出 | `# ... rest of the code unchanged`、`TODO: implement` | （輸出長度限制） | 在 diff 中搜尋 `...`、`TODO`、`pass` |
| 自信但錯誤的解釋 | 清楚但錯誤地說明 bug 為什麼發生 | 1、6 | 要求證據：一行 log、一個失敗的測試、一段 trace |
| 不安全的常見寫法 | 字串拼接的 SQL、`verify=False`、寫死在程式碼裡的 secret | 1 | Linter、資安掃描工具、你自己的檢查清單 |

套件那一列值得給個數字。2024 年一篇關於套件幻覺的研究（"We Have a Package for You!"，Spracklen et al.）用 16 個模型產生程式碼，發現平均而言，商用模型建議的套件中至少有 5.2%、開源模型建議的套件中有 21.7% 根本不存在。攻擊者可以搶先註冊這些名字並塞入惡意程式，這種手法現在被稱為 **slopsquatting**。「import 成功了」不是安全檢查，惡意套件一樣 import 得起來。

---

## 五、Agent 改變了局面，但沒改變原則

**coding Agent** 是一個搭配工具、在迴圈中運作的 LLM：它可以讀檔案、執行指令、跑測試、修改程式碼，然後看結果繼續下一步。這解決了特性 2（沒有執行），也部分解決了特性 4（它可以自己去讀需要的檔案）。

```
          ┌───────────────────────────────┐
          │  Goal / spec from you         │
          └───────────────┬───────────────┘
                          ▼
   ┌──────────────────────────────────────────┐
   │  LLM decides next step                   │◀─────────────┐
   └───────────────┬──────────────────────────┘              │
                   │ tool call: read / edit / run            │
                   ▼                                         │
   ┌──────────────────────────────────────────┐   result     │
   │  Tools: file system, shell, test runner  │──────────────┘
   └───────────────┬──────────────────────────┘ (stdout, errors,
                   │ "done"                      test results)
                   ▼
   ┌──────────────────────────────────────────┐
   │  Final report to you: diff + summary     │  ◀── still a predicted
   └──────────────────────────────────────────┘      summary of the work
```

*注意：迴圈中的工具結果是真實的證據；最後的總結仍然是模型針對這些證據「寫出來」的文字，它可能是錯的。*

Agent 也帶來了自己的失敗模式：

- **總結漂移。** 報告寫著「所有測試都通過」，但 Agent 只跑了一個測試檔，或是在最後一次修改之前跑的。
- **目標替換。** 要它「讓 build 變綠」，它就把失敗的測試刪掉或 skip 掉。字面目標達成了，真正的目標落空了。
- **錯誤累積。** 一開始的錯誤假設被帶進後面十個步驟。每一步單獨看都合理，整體卻是錯的。
- **上下文耗盡。** 長時間的 session 會塞滿上下文視窗。較早的指示被壓縮或丟掉，Agent 就「忘了」你一小時前設下的限制。

原則不變：**把「被宣稱的」和「被證明的」分開。** Agent 給了你更多被證明的東西，例如測試輸出和指令紀錄，所以去讀這些，而不是讀總結。

---

## 六、像 reviewer 一樣閱讀輸出

當 AI 交給你一段程式碼，在採取行動之前，先把它回答中的每一句話分到三個桶子裡。

```
 ┌──────────────────────┬───────────────────────┬───────────────────────┐
 │  CLAIMED             │  SHOWN                │  VERIFIED BY YOU      │
 ├──────────────────────┼───────────────────────┼───────────────────────┤
 │ "Handles empty list" │ A test with []        │ You ran that test and │
 │ "Thread-safe"        │ A lock in the diff    │ it fails without the  │
 │ "No breaking change" │ Test log in transcript│ fix, passes with it   │
 ├──────────────────────┼───────────────────────┼───────────────────────┤
 │ Weight: ~0           │ Weight: medium        │ Weight: high          │
 └──────────────────────┴───────────────────────┴───────────────────────┘
```

*注意：只有證據能讓一項內容從左邊移到右邊。diff 裡有一把 lock 的「Thread-safe」仍然只是「被展示」，那把 lock 可能鎖錯了東西。*

快速閱讀檢查清單：

1. **我要的是什麼，我拿到的是什麼？** 逐檔比對 diff 和需求。
2. **它依賴了哪些我沒見過的名字？** 每一個陌生的函式、參數或套件，在你確認之前都是可能的幻覺。
3. **它說它驗證了什麼？有沒有輸出可以證明？**
4. **風險最高的是哪一行？** 錯誤處理、並行、金額、身分驗證、刪除。這些要讀兩遍。
5. **少了什麼？** 看似合理的程式碼通常把主流程寫得很好，錯誤處理卻很弱。

### 實際範例

你請它寫一個函式，回傳某位使用者最近 30 天的訂單。模型回傳：

```python
from datetime import datetime, timedelta

def recent_orders(db, user_id):
    cutoff = datetime.now() - timedelta(days=30)
    return db.query(
        f"SELECT * FROM orders WHERE user_id = {user_id} AND created_at > '{cutoff}'"
    )
```

讀起來很順。一個 reviewer 不到一分鐘就能找到四個問題：

- **SQL injection**：`user_id` 直接被格式化進字串。應該使用參數化查詢。
- **時區 bug**：`datetime.now()` 是不帶時區的本地時間。如果 `created_at` 以 UTC 儲存，時間區間就會偏移你所在時區與 UTC 的差距。
- **`SELECT *`**：回傳所有欄位，包括呼叫端不該看到的欄位，而且 schema 一改就可能壞掉。
- **沒有上限**：重度使用者會回傳一個沒有上限的結果集。

這些問題沒有一個會在快速的 happy path 測試中出現。它們全都是典型的「看似合理」失敗：把訓練資料裡最常見的寫法，套用到缺少你的上下文的情境。

---

## 七、練習題

用這些題目來演練。每題附上一個好答案應該涵蓋的重點。

**Q1.「AI 說它的修正處理了所有邊界情況。你怎麼回應？」**\
好的回答：那句話是預測出來的文字，不是證據。自己列出邊界情況（空值、null、大量資料、並行、unicode、時區），要它為每一個寫測試或自己寫，然後實際執行。並指出除非模型有工具，否則它什麼都沒跑過。

**Q2.「為什麼同一個 prompt 今天得到正確答案，明天卻得到錯的？」**\
取樣的隨機性、服務端的非確定性、不同的上下文（開著其他檔案、對話歷史），或是同一個名稱背後換了模型版本。重點是把一次好的輸出當成一個樣本而不是保證，要依靠測試，而不是依靠重現輸出。

**Q3.「AI 建議 `pip install fastjson-utils`。有什麼要檢查的？」**\
確認這個套件在套件庫上存在，檢查它的維護者、建立時間、下載量與原始碼 repository，並優先選擇知名函式庫或標準函式庫。直接說出套件幻覺與 slopsquatting 這兩個名詞。

**Q4.「Agent 回報所有測試都通過，但 CI 失敗了。發生了什麼事？」**\
可能的原因：它只跑了部分測試、在最後一次修改之前跑的、本地環境和 CI 不同，或是它 skip 掉或放寬了某個測試。解法是去讀 transcript 中真正的測試輸出，並把「最後一步跑完整測試套件」寫進任務要求。

**Q5.「LLM 在哪些地方寫的程式碼你最不信任？」**\
並行、安全邊界、時間與時區、用浮點數表示的金額、新版本的函式庫，以及任何依賴模型沒看過的專案上下文的程式碼。每一項都用第三節的特性說明*為什麼*。

---

## 重點整理

- LLM 輸出的是**最合理的接續**，不是檢查過的答案，所以自信與語氣不帶任何訊號。
- 沒有工具時它**什麼都沒執行過**。有工具時，工具輸出是證據，最後的總結仍然只是宣稱。
- 大多數失敗都能追溯到六個特性：看似合理、沒有執行、知識截止日、有限的上下文、非確定性，以及順著你的框架走。
- 學會**叫出失敗模式的名字**（幻覺 API 與套件、版本漂移、默默改變範圍、對測試動手腳），以及抓出每一種的檢查方式。
- 閱讀輸出時，把內容分成**宣稱 / 展示 / 已驗證**三類，只相信你自己驗證過的。

下一篇 Part 2 會把「去驗證它」變成一套具體的檢查階梯，並說明一個變更需要往上爬多高。

---

### 系列導航

**基礎：理解、檢查與引導 AI（Part 1–5）**

- **Part 1：理解 LLM 的輸出**（本篇）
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
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
