---
title: "AI Coding 面試準備 - Part 15 - 開頭 5 分鐘：用最小的例子把需求語意問清楚"
date: 2026-12-03T19:00:00+08:00
draft: false
description: "AI 兩種理解都寫得出來，所以題意只能由你確認。一份開頭 5 分鐘的問題清單：方向、失敗時回傳什麼、不可達與部分可達、輸出格式與順序、規模，每題附一個 10 秒鐘能確認的小例子，以及怎麼把答案變成 spec 與第一個測試。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "Requirements", "Clarifying Questions", "Spec Writing", "Testing"]
authors: ["yen"]
readTime: "13 min"
weight: 15
series: ["ai-coding-interview-prep"]
---

> 多數候選人聽完題目就開始寫，或者問一些抽象的問題：「所以是拓撲排序對吧？」\
> 厲害的候選人拿一個三個節點的例子問：「從 A 開始，答案是 `[A, B]` 還是 `[B, A]`？」\
> 抽象的問題得到抽象的回答，雙方都以為彼此懂了。\
> 一個具體的例子只有一個答案，誤會在 10 秒鐘內就會浮出來。

[Part 14](/posts/ai-coding-interview-prep-part14-task-runner-retro-what-went-wrong-zh/) 的 task runner 專案在第 27 分鐘才發現邊的方向理解反了，修改了 9 個檔案。這不是演算法能力的問題，而是開頭少問了一個問題。

這一篇把那個教訓整理成方法。

本篇的論點：**在 AI coding 面試裡，開頭 5 分鐘是 AI 最幫不上忙的時間：它可以幫你找出歧義，但沒辦法替你確認面試官要的是哪一種。AI 不管你怎麼理解題目都寫得出程式，所以題意錯了它不會提醒你。用最小的具體例子確認語意，是整場面試投資報酬率最高的 5 分鐘。**

---

## 一、為什麼開頭 5 分鐘最貴

錯誤的理解越晚發現，代價越高：

```
 發現時間      要重做的東西                                    約略代價
 ───────────────────────────────────────────────────────────────────────
 第 2 分鐘     一句話                                          10 秒
 第 10 分鐘    spec + 3 個測試的期望值                          2 分鐘
 第 27 分鐘    spec、plan、演算法、所有測試、範例、README、UI    ~10 分鐘
              （task runner 的 97a9a72：9 個檔案、+209/−86）
 面試結束後    面試官的評語：「沒有先確認需求」                  整場
```

在沒有 AI 的面試裡，寫程式本身很慢，寫的過程中你會一直和題目對話，誤會比較容易在中途浮現。**有 AI 之後，程式在 5 分鐘內就長出來了，而且看起來完全合理。** 誤會被包在一堆能跑的程式碼和全綠的測試裡，要等到某個例子的輸出「怪怪的」才會發現。

[Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 說過：流暢不等於正確。這裡要再加一句：**正確不等於符合題意。** AI 寫的拓撲排序可以完全正確，同時解的是另一道題。

---

## 二、為什麼要用例子問，不要用定義問

先看錯的問法：

```text
你：      所以這是一個拓撲排序的題目，對吧？
面試官：  對。
你：      有 cycle 的話就回傳 false？
面試官：  對。
```

兩個問題都得到「對」，但什麼都沒確認。「拓撲排序」對兩種邊的方向都成立；「有 cycle」沒說是全圖有 cycle，還是從起點走得到的部分有 cycle。

再看對的問法：

```text
你：      我寫一個最小的例子：{"A": ["B"]}，從 A 開始。
          答案是 [A, B] 還是 [B, A]？
面試官：  [A, B]。A 跑完才跑 B。
你：      好，所以 "A": ["B"] 的意思是「A 然後 B」，不是「A 依賴 B」。
          那 {"A": ["B"], "C": ["C"]}，從 A 開始呢？C 有自環但走不到。
面試官：  嗯……走不到的不用管，回傳 [A, B]。
```

第二段對話只多花了 30 秒，但確認了兩件事，而且第二個問題讓面試官**當場想了一下**。這代表你問到了題目沒寫清楚的地方，這本身就是加分。

| | 用定義問 | 用例子問 |
|---|---|---|
| 問法 | 「是拓撲排序嗎？」 | 「`{"A": ["B"]}` 從 A 開始，答案是什麼？」 |
| 能確認什麼 | 題目的類別 | 一個具體輸入的具體輸出 |
| 誤會能不能藏住 | 能，雙方用同一個詞指不同的東西 | 不能，答案只有一個 |
| 之後能怎麼用 | 不能 | 直接變成第一個測試案例 |

最後一列很重要：**每一個用例子確認的問題，都已經是一個測試案例了。**

---

## 三、問題清單：五類問題，每題一個例子

以 task runner 為例。每一類先問最小的例子，面試官的回答直接寫進 spec。

### 1. 方向與意義

| 問題 | 確認用的例子 | 這個專案的答案 |
|---|---|---|
| 邊是什麼意思？ | `{"A": ["B"]}` 從 A → `[A, B]` 還是 `[B, A]`？ | `[A, B]`（A 然後 B） |
| 起點自己算不算？ | `{"A": []}` 從 A → `[A]` 還是 `[]`？ | `[A]` |
| 只出現在別人清單裡的節點呢？ | `{"A": ["B"]}` 從 B 開始可以嗎？ | 可以，B 沒有後續，回傳 `[B]` |

### 2. 失敗時回傳什麼

| 問題 | 確認用的例子 | 這個專案的答案 |
|---|---|---|
| cycle 怎麼辦？ | `{"A": ["B"], "B": ["A"]}` → `false`、丟例外、還是部分結果？ | `false` |
| 自環算不算 cycle？ | `{"A": ["A"]}` | 算 |
| 起點不存在？ | 從 `Z` 開始 | API 回 `404` |
| 輸入格式錯？ | `{"A": "B"}`（不是 list） | API 回 `422` |

### 3. 不可達與部分可達（最容易被忽略）

| 問題 | 確認用的例子 | 這個專案的答案 |
|---|---|---|
| 走不到的節點要不要跑？ | `{"A": ["B"], "C": []}` 從 A | 不跑，`[A, B]` |
| 走不到的 cycle 算不算？ | `{"A": ["B"], "C": ["C"]}` 從 A | 不算，`[A, B]` |
| 起點有走不到的前置任務？ | `{"X": ["A"], "A": ["B"]}` 從 A | 忽略 X，`[A, B]` |

第三列就是 Part 14 說的隱藏語意。它在這個專案裡是對的，但**沒有被問過，也沒有被說出來**。

```
   X ──▶ A ──▶ B

   從 A 開始，X 沒跑過。兩種合理的答案：

   (a) [A, B]       「從 A 開始」= A 之前的都完成了，接著跑
   (b) 錯誤          A 的前置任務 X 沒完成，不能跑

   這個問題沒有標準答案。它只有面試官心裡的答案。
```

### 4. 輸出格式與順序

| 問題 | 確認用的例子 | 這個專案的答案 |
|---|---|---|
| 同時可以跑的任務，誰先？ | `{"A": ["B", "C"]}` → `[A, B, C]` 還是 `[A, C, B]`？ | 照清單順序，`[A, B, C]` |
| 重複的邊呢？ | `{"A": ["B", "B"]}` | B 只跑一次；計數時算一條 |
| 回傳格式？ | `{"ok": true, "order": [...]}`？ | 是 |

tie-breaking 那一題經常被跳過，結果就是測試寫死了一種順序，換一種合法的實作就失敗。如果面試官說「哪個都可以」，那測試就要像 [Part 13](/posts/ai-coding-interview-prep-part13-task-runner-retro-what-worked-zh/) 的 oracle 一樣，**檢查性質而不是比對字串**。

### 5. 規模與限制

| 問題 | 為什麼要問 | 答案會改變什麼 |
|---|---|---|
| 最多幾個節點？ | 10 個和 10 萬個是不同的題目 | 10 萬 → 不能用遞迴（Python 預設約 1,000 層） |
| 會不會同時有很多請求？ | 決定要不要處理併發 | 有 → 要談共享狀態（Part 13 的 snapshot） |
| 圖會不會在執行中被修改？ | 同上 | 會 → 執行要拿一份不會變的 snapshot |

規模問題的答案通常是「先不用管」。那也很好：**把它寫進 spec 的 Out**，面試官後半段追問時你就有地方可以指。

---

## 四、5 分鐘的節奏

不是每一題都要問完。五類問題按重要性排序，時間不夠就從後面砍：

```
 分鐘 0 ─────── 1 ─────── 2 ─────── 3 ─────── 4 ─────── 5
      │ 複述題目  │ 方向      │ 失敗      │ 不可達    │ 寫下 spec │
      │ 一句話    │ 1 個例子  │ 1～2 例子  │ 1 個例子  │ + Out    │
      │          │ （必問）  │ （必問）  │ （該問）  │          │
      └──────────┴──────────┴──────────┴──────────┴──────────┘
                    輸出順序、規模：有時間就問，沒時間就寫成「假設」
```

最後一分鐘把答案寫成 5 行 spec，唸給面試官聽：

```text
Goal:   給 start，回傳 start 和所有後續任務的執行順序。
Edges:  "A": ["B"] = A 然後 B。同時可跑的照清單順序。
Fail:   從 start 走得到 cycle（含自環）→ false。走不到的 cycle 不算。
Scope:  只跑 start 走得到的節點；start 的前置任務視為已完成。
Out:    DB、併發、平行執行。圖 < 1,000 個節點（假設）。
```

唸出來的那一刻是最後一次低成本修正的機會。面試官如果在任何一行皺眉，現在改只要 10 秒。

---

## 五、把答案變成第一批測試

前面每一個用例子確認的問題，直接寫成測試。這一步可以交給 AI，因為**期望值已經是面試官確認過的**，不是 AI 自己猜的：

```python
# 每一個都是開頭 5 分鐘和面試官確認過的例子
def test_edge_means_then():          assert run({"A": ["B"]}, "A") == ["A", "B"]
def test_cycle_returns_false():      assert run({"A": ["B"], "B": ["A"]}, "A") is False
def test_self_loop_is_a_cycle():     assert run({"A": ["A"]}, "A") is False
def test_unreachable_cycle_ignored(): assert run({"A": ["B"], "C": ["C"]}, "A") == ["A", "B"]
def test_start_in_middle():          assert run({"X": ["A"], "A": ["B"]}, "A") == ["A", "B"]
```

```
  面試官確認的例子 ──▶ spec 的一行 ──▶ 一個測試 ──▶ 交給 AI 實作
         │                                          │
         └───────────── 期望值來自人，不是 AI ─────────┘
                        所以 AI 寫錯時，測試會是紅的
```

這和 Part 13 的 oracle 是同一個原則：**驗證的來源要和被驗證的東西分開。** oracle 是用不同的演算法分開；這裡是用不同的人（面試官）分開。而且這是 oracle 唯一抓不到的那一類錯誤：題意理解錯。

---

## 六、AI 在這 5 分鐘能幫什麼

AI 不能替你確認題意，但可以幫你**找出哪裡有歧義**。一個實用的 prompt：

```text
這是面試題目：<題目原文>
不要寫程式。列出這個題目裡有歧義、可能有兩種以上合理理解的地方。
每一點給一個最小的輸入例子，和兩種理解各自的輸出。
```

對 task runner 這個題目，AI 通常會列出邊的方向、cycle 的處理、不可達節點，大部分清單裡的問題都會出現。但要注意兩件事：

1. **它列出的是候選問題，不是答案。** 答案還是要問面試官。AI 不知道面試官心裡想的是哪一種。
2. **不要把整份清單丟給面試官。** 挑 3～4 個最影響實作的問，其他寫成假設。問 15 個問題會讓人覺得你在拖時間。

如果面試規則允許，可以直接說出來：「我先請 AI 幫我列出題目裡的歧義，再挑幾個跟你確認。」這同時展示了你會用 AI，也知道 AI 的邊界在哪裡。

---

## 七、其他題型的「第一個例子」

同樣的方法適用於這個系列的其他題目。每種題型都有一個最該先問的問題：

| 題型 | 最該先問的例子 | 為什麼 |
|---|---|---|
| LRU Cache 加 TTL（[Part 6](/posts/ai-coding-interview-prep-part6-mock-classic-problems-zh/)） | `get` 一個剛過期的 key，算不算一次「使用」？ | 決定過期檢查和 LRU 順序誰先 |
| Rate limiter | 第 59.9 秒和第 60.1 秒各 100 個請求，限制每分鐘 100 個，要擋嗎？ | 固定視窗和滑動視窗的答案不同 |
| 自然語言 BI 新增圖表（[Part 7](/posts/ai-coding-interview-prep-part7-mock-nl-bi-new-charts-zh/)） | 「上個月營收」，上個月是日曆月還是過去 30 天？ | 模型會自己選一個，而且不會告訴你 |
| 修改既有報表（[Part 8](/posts/ai-coding-interview-prep-part8-mock-nl-bi-editing-reports-zh/)） | 「把它改成長條圖」，「它」是哪一張？ | 指代不明時要問使用者，還是猜？ |
| 陌生 codebase 除錯（[Part 10](/posts/ai-coding-interview-prep-part10-mock-agent-unfamiliar-codebase-zh/)） | 「偶爾算錯」，給我一筆算錯的資料和正確答案 | 沒有可重現的例子，就沒有「修好了」的定義 |

共同點：**每個問題都是一個具體輸入，加上「你期望看到什麼」。** 不是「怎麼處理過期」，而是「這一筆，答案是什麼」。

---

## 重點整理

- 開頭 5 分鐘，**AI 能幫你找歧義，但不能替你確認題意**：它兩種理解都寫得出來，題意錯了也不會提醒你。
- **用例子問，不要用定義問。** 「是拓撲排序嗎？」能藏住誤會；「`{"A": ["B"]}` 從 A 開始答案是什麼？」藏不住。
- 五類問題依序問：**方向、失敗、不可達、輸出順序、規模**。前兩類必問，最後兩類沒時間就寫成假設。
- 第 5 分鐘把答案寫成 **5 行 spec 唸出來**，這是最後一次低成本修正的機會。
- 確認過的例子**直接變成第一批測試**。期望值來自面試官，所以 AI 寫錯時測試會是紅的。
- AI 可以幫你**找出歧義**，但答案只能問人；挑 3～4 個最影響實作的問。

下一篇 Part 16 接著談問完之後的 55 分鐘：SCOPE → SLICE → GROW → PROVE 的完整時間分配。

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

- **Part 15：開頭 5 分鐘：用最小的例子把需求語意問清楚**（本篇）
- [Part 16：60 分鐘操作流程：SCOPE → SLICE → GROW → PROVE](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/)
- [Part 17：Git 紀錄與決策紀錄：讓面試官看見你怎麼用 AI](/posts/ai-coding-interview-prep-part17-git-history-and-decision-log-zh/)
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
