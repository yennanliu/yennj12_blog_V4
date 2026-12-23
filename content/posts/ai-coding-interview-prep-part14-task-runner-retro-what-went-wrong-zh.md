---
title: "AI Coding 面試準備 - Part 14 - 專案覆盤：Task Runner（下）：邊的方向反了、範圍從 1 個模式長成 3 個"
date: 2026-12-03T18:00:00+08:00
draft: false
description: "同一個依賴任務執行器的另一面：第 27 分鐘才發現邊的方向理解反了、沒說出口的隱藏語意、MVP 之後範圍從 1 個模式膨脹成 3 個、2,029 個測試講不出來、count 模式過嚴的 cycle 合約、混用的回傳型別，以及看不出決策的 git log。每一項都附面試官的追問與改法。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "AI Agents", "Requirements", "Testing", "Git"]
authors: ["yen"]
readTime: "15 min"
weight: 14
series: ["ai-coding-interview-prep"]
---

> 多數候選人以為 AI coding 面試的風險是 AI 寫錯程式。\
> 這個專案最貴的錯誤，是在寫第一行程式之前就理解反了題目。\
> 多數候選人覺得功能做越多越好，反正 AI 加功能很便宜。\
> 面試官看的不是你做了多少，而是你在時間內決定不做什麼。

[Part 13](/posts/ai-coding-interview-prep-part13-task-runner-retro-what-worked-zh/) 講了 [`task_runner_with_dep`](https://github.com/yennanliu/ai_experiment/tree/main/dev/task_runner_with_dep) 做對的五件事：spec、5 分鐘 MVP、獨立 oracle、有數字的 bug 報告、不可變 snapshot。這一篇是另一面：七個在真實面試裡會扣分的地方。

和 [Part 12](/posts/ai-coding-interview-prep-part12-project-retro-what-went-wrong-zh/) 的大專案不同，這裡沒有 mock 遮住整合問題、也沒有多個 Agent 互相踩到。問題更基本，也更貼近 60 分鐘的面試現場：**語意、時間、說得出來的程度、以及留下的紀錄。**

本篇的論點：**AI 讓「寫」變得幾乎免費，於是面試的分數全落在不能交給 AI 的部分：開頭把題意問清楚、中途決定停下來、結尾每一行都講得出來。這個專案在這三點上各掉了一次分。**

---

## 一、問題 1：邊的方向在第 27 分鐘整個反過來

### 發生了什麼

原始 spec 對資料的定義是：

```text
The graph maps each node to the nodes it depends on:
{"A": ["B", "C"], "B": ["D"], "C": ["D"], "D": []}

Start A → ["D", "B", "C", "A"]      （先跑依賴，最後跑 A）
```

07:35 的 `97a9a72` 把它整個翻過來：

```text
The graph maps each node to the nodes that run after it
("A": ["B"] means A, then B):

Start A → ["A", "B", "C", "D"]      （先跑 A，再跑後面的）
```

同一張圖、同一個起點，兩種讀法的答案剛好相反：

```
     讀法 1：A 依賴 B、C               讀法 2：A 跑完才跑 B、C
     （箭頭 = "需要"）                  （箭頭 = "然後"）

          A                                  A
         ╱ ╲                                ╱ ╲
        B   C      先跑 D                   B   C      先跑 A
         ╲ ╱       最後跑 A                  ╲ ╱       最後跑 D
          D                                  D

     DFS 後序：D, B, C, A              Kahn：A, B, C, D
     「從 A 出發」= 往下找依賴           「從 A 出發」= 往下觸發後續
```

### 代價

這不只是把輸出反轉。`97a9a72` 修改了 9 個檔案（+209/−86）：spec、plan、`runner.py` 從 DFS 改寫成 Kahn、所有測試的期望值、`examples.json`、README、UI 的說明文字。在第 18～27 分鐘寫的測試，幾乎每一個期望值都要重寫。

真實面試裡，這等於浪費了將近 10 分鐘，而且更糟的是給面試官的印象：**你一開始沒聽懂題目，也沒有問。**

### 為什麼 AI 救不了這個

AI 兩種讀法都能寫得很好，它不會主動說「這裡有兩種理解，你要哪一種？」。你給它「A 依賴 B」，它寫 DFS 後序；你給它「A 然後 B」，它寫 Kahn。**語意是你的責任，不是它的。**

**面試官會怎麼追問**：「你為什麼一開始用 DFS，後來換成 Kahn？」

**怎麼講成加分**：「一開始我把邊理解成『依賴』，寫到一半發現需求其實是『觸發後續』。如果重來，我會在寫任何程式之前，拿 `{"A": ["B"]}` 這個最小的例子問：從 A 開始，答案是 `[A, B]` 還是 `[B, A]`？一個例子 10 秒鐘就能確認，省下 10 分鐘。」[Part 15](/posts/ai-coding-interview-prep-part15-clarifying-requirements-zh/) 把這件事整理成一份清單。

---

## 二、問題 2：一個正確但沒說出口的隱藏語意

`examples.json` 的第 7 個範例叫「Start in the middle (X and A do not run)」：

```json
{"X": ["A"], "A": ["B"], "B": ["C", "D"], "C": [], "D": []}
start = "B"  →  ["B", "C", "D"]
```

```
   X ──▶ A ──▶ B ──▶ C
               │
               └──▶ D

   從 B 開始：B 有兩個前置任務 X、A，但從 B 走不到它們。
   程式的行為：忽略 X、A，直接跑 B、C、D。
```

為什麼會這樣？因為 `_order` 只在「從 start 走得到的子圖」裡計算 indegree：

```python
reachable = {start, ...}                 # 從 B 出發走得到的：B, C, D
indegree = dict.fromkeys(reachable, 0)
for node in reachable:                   # 只數子圖裡的邊
    for nxt in self._next(node):
        indegree[nxt] += 1
# A→B 這條邊不在子圖裡，所以 B 的 indegree 是 0，可以直接跑
```

**這個決定本身是對的**：「從 B 開始」通常就是「B 之前的已經做完了，從這裡接著跑」。另一種合理的理解是「B 的前置任務沒跑過，所以不能跑」，回傳錯誤。兩種都說得通。

問題在於它**沒有寫進 docstring，也沒有寫進 spec**。`runner.py` 的 `run` 只寫了「a task runs once every task pointing to it has run」，讀者會以為 X、A 也算。面試官如果自己想到這個情況，你又沒先講，看起來就像你沒想過。

**怎麼講成加分**：主動說：「有一個我刻意做的決定要先講：從中間的節點開始時，我只看從它走得到的子圖，它的前置任務會被當作已完成。如果需求是要拒絕，改成在全圖上算 indegree 就好，大概三行。」**把隱藏語意變成你主動揭露的設計決定。**

---

## 三、問題 3：MVP 之後，範圍從 1 個模式長成 3 個

spec 第一段寫著「Target: working in 30 minutes; iterate later」，範圍是 1 個模式、少於 10 個節點、happy path。**這個目標本身達成了**：第 5 分鐘就有能跑的版本。問題在「iterate later」那一半：MVP 之後的 88 分鐘裡，範圍是這樣長大的：

```
 分鐘   0    10    20    30    40    50    60    70    80    90
        ├─────┼─────┼─────┼─────┼─────┼─────┼─────┼─────┼─────┤
 spec   █
 all    ░░░░░████████████                          ← 原始範圍，到這裡就夠了
 反轉                    ███
 shortest/count                ████
 隨機圖/範例/e2e                     ██████████████
 oracle/上限/typed                                  ██████████
 snapshot/併發                                                ████
                               ▲
                               └─ spec 的 30 分鐘目標
```

每一項單獨看都有道理：shortest 和 count 是有趣的延伸，隨機圖讓測試更強，併發修了一個真的 bug。但加起來，**原本 spec 列為「Out」的併發問題，最後花了第 82～93 分鐘。** 在沒有時限的練習裡這是正常的迭代；放進 60 分鐘的面試，這些時間就是從邊界情況和收尾說明那裡借來的。

### 為什麼這在面試裡扣分

AI 讓加功能的成本降到幾乎是零：「再加一個 count 模式」只要一句 prompt。但面試看的是**排優先順序的能力**。面試官心裡的問題不是「他能做多少」，而是「如果這是一個真的專案，他會不會在 deadline 前把時間花在沒人要的東西上？」

### 改法：把擴充的決定交還給面試官

| 時間 | 該做的事 |
|---|---|
| 0–5 分 | 用例子確認語意（問題 1、2） |
| 5–10 分 | 5 行 spec + 3～5 個關鍵測試案例 |
| 10–25 分 | MVP + 測試全綠，**commit** |
| 25–40 分 | 邊界情況：cycle、自環、未知節點、大圖、遞迴深度 |
| 40 分之後 | **問面試官**：「接下來你想看效能、併發，還是新模式？」 |

最後一列是關鍵。shortest、count、併發都是很好的方向，但**由面試官選**，而不是你自己決定。他選了併發，你就在剩下的時間裡講 snapshot；他選了效能，你就談 5,000 個節點的長鏈。完整的 60 分鐘節奏在 [Part 16](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/)。

---

## 四、問題 4：2,029 個測試，你講得出幾個？

最後的數字：

```
 主程式    ██████                       約 420 行
 測試      ████████████████████████     約 1,668 行（test_runner.py 單檔 647 行、102 個測試函式）
 測試結果  2029 passed（parametrize 展開後）
```

測試是程式碼的 4 倍。這本身不是問題，問題是：**面試官很可能隨手指一個測試問「這個在防什麼？」**。如果它是 AI 產生的，而你答不出來，扣的分比沒寫還多，因為它證明了你提交了自己不理解的東西。

而且數量會稀釋訊號。102 個測試函式裡，真正防住重要風險的大概不到十個，其他是只換資料的重複案例，或已經被隨機 oracle 測試涵蓋的情況。

### 改法：一份「核心測試清單」

在 README 放 5～8 個最關鍵的測試，每個寫一句它防的是什麼：

| 測試 | 防的風險 |
|---|---|
| diamond `A→B,C; B,C→D` | D 被跑兩次（DFS 沒記錄已訪問） |
| 自環 `A→A` | 自環沒被當成 cycle |
| 從中間開始（範例 7） | 隱藏語意被改掉而沒人發現 |
| 5,000 個節點的長鏈 | 遞迴版本 `RecursionError` |
| 與 `graphlib` 隨機比對（100 個 seed） | 演算法在沒想到的形狀上出錯 |
| 存檔與執行同時發生 | 讀到存到一半的圖 |

剩下的用 `pytest.mark.parametrize` 合併，或直接刪掉交給隨機 oracle 測試。**每個留下來的測試都要對應一個你說得出來的風險。** 測試數量不是重點，講得出來才是。

---

## 五、問題 5：count 模式的 cycle 合約太嚴格

### 反例

```json
{"A": ["B", "C"], "C": ["C"]}
count A → B
```

```
   A ──▶ B          A→B 只有一條路：[A, B]
   │                C 有自環，但 C 走不到 B
   └──▶ C ◀─┐
        └───┘

   直覺上的答案：1
   目前回傳：false（因為從 A 走得到一個 cycle）
```

先說清楚：**這符合目前的 spec**。Modes 表寫的是「If a cycle is reachable from start → `false`」，`find_paths` 第一步呼叫 `_order(start)`，照合約回傳 `False`。所以這不是實作 bug，而是**合約本身比需要的嚴格**：那個 cycle 不在任何 A→B 的路徑上，答案明明是有限的。要改的是合約，程式跟著改。

### 先決定數的是什麼

改合約之前，要先回答一個問題：count 數的是**簡單路徑**（不重複經過節點），還是**walk**（可以重複經過）？

| | 簡單路徑 | walk |
|---|---|---|
| `A→B→C`、`B→B`，數 A→C | 1 條：`[A, B, C]` | 無限多：`[A,B,C]`、`[A,B,B,C]`、… |
| 路線上有 cycle 時 | 仍然有限，但不能用 DP，要列舉（最壞指數時間） | 無限多，回傳 `false` 合理 |
| 這個專案現在 | oracle 數的是簡單路徑 | DP 在 DAG 上兩者相同 |

在沒有 cycle 的圖上兩者一樣，所以目前的 DP 和 oracle 對得上。一旦允許 cycle，就要選一種。比較自然的新合約是：**cycle 不在任何路線上 → 用 DP 算出有限的數字；cycle 在路線上 → 回傳 `false`（walk 無限多，簡單路徑也沒辦法有效率地數）**。這又是一個該在開頭問面試官的問題。

### 新合約的條件

cycle 會出現在路線上，若且唯若它落在「從 start 走得到、而且走得到 end」的節點之間。所以要檢查的是這個交集子圖有沒有 cycle：

```
   reachable(start)  ∩  can_reach(end)  =  真正會出現在路徑上的節點
          │                   │
     從 start 正向 BFS      從 end 反向 BFS（不能用拓撲順序，因為可能有 cycle）
                                    │
                              在交集上跑 Kahn
                              有 cycle → false（walk 無限多）
                              沒 cycle → DP 計數
```

一個容易忽略的細節：目前的 `leads_to_end` 是「沿著拓撲順序倒著走」算出來的，前提是圖沒有 cycle。修正時要改成在**反向圖上做 BFS**，否則有 cycle 的圖根本算不出 `leads_to_end`。

### 改法的順序

1. 先 commit 一個會失敗的測試：`assert count_paths({"A": ["B", "C"], "C": ["C"]}, "A", "B") == 1`。既有測試裡有一批（隨機圖、每對節點）是照舊合約斷言「走得到 cycle 就是 `False`」，也要在這個 commit 改成新合約
2. 再 commit 修正，只動實作。
3. 同時更新 `examples.json`、README、spec 的 Modes 表（從「If a cycle is reachable from start」改成「If a cycle lies on a route from start to end」）。

**為什麼這是好的面試討論點**：它考的是你能不能區分「圖有 cycle」和「答案是無限的」，以及「簡單路徑」和「walk」。前者是一個結構性質，後者才是真正要回傳 `false` 的理由。能自己找出這個反例，比寫出正確的 DP 更有分量。

---

## 六、問題 6：混用的回傳型別與繞路的唯讀寫法

### 三種 sentinel 並存

```python
def run(...)           -> list[str] | bool                       # 失敗回 False
def shortest_path(...) -> list[str] | None                       # 失敗回 None
def find_paths(...)    -> tuple[int, list[list[str]]] | bool     # 失敗回 False
```

`app.py` 只好寫成：

```python
order = g.run(req.start)
return RunAllResult(ok=order is not False, order=order or None)
```

`order or None` 能動，但它依賴一個巧合：成功時 `order` 一定非空（至少有 start）。如果有一天成功也可能回傳空 list，這行就會回出 `ok=true`、`order=null` 這種自相矛盾的結果。

**怎麼講**：「spec 要求 API 回傳 `false`，所以我讓函式直接回傳 `False`。如果是我設計，函式內部會丟 `CycleError`，由 `app.py` 統一轉成 API 的 `false` / `null`。這樣三個函式的成功型別都乾淨，`order or None` 這種寫法也可以拿掉。」

### 唯讀的寫法

```python
class TaskGraph:
    __slots__ = ("_edges", "nodes", "edge_count")
    def __init__(self, graph):
        ...
        object.__setattr__(self, "_edges", edges)
        object.__setattr__(self, "nodes", ...)
    def __setattr__(self, name, value):
        raise AttributeError("TaskGraph is read-only; build a new one instead")
```

它能動，但讀的人要想一下才懂為什麼要 `object.__setattr__`。`@dataclass(frozen=True, slots=True)` 表達的是同一件事，而且是讀者一眼就認得的慣用寫法（需要 Python 3.10+）。

這兩點都不是 bug。它們會被問到，是因為面試官想知道：**你看得出 AI 給你的寫法哪裡不夠好嗎？** 能說「這樣能動，但我會改成那樣，原因是……」，就是在展示 review 能力。

---

## 七、問題 7：看不出決策的 git log

這個專案的 9 個 commit 訊息：

```text
add doc
update code
add test, readme
update code, doc
expand mode, test, code
update
update qa code, doc
fix bug, refactor
refactor
```

讀完你知道什麼時候改了東西，但不知道**為什麼**。最需要說明的 `97a9a72`（方向反轉）只寫了 `update code, doc`。`cb4d120` 把修 bug、加大小上限、typed response、新增 `oracles.py` 和 `test_directions.py` 全部混在一起（14 個檔案，+606/−223），沒辦法單獨 revert 其中一件。另外，`test_concurrency.py` 和重構文件在 08:41 的重構之後才補 commit，中間有一段時間 working tree 不乾淨。

AI coding 面試常常會回頭看 git log，因為**它是你思考過程唯一留下的紀錄**。怎麼寫、怎麼拆、怎麼讓紅燈測試先於修正留在歷史裡，在 [Part 17](/posts/ai-coding-interview-prep-part17-git-history-and-decision-log-zh/) 專門談。

---

## 八、改進清單：依順序做

把七個問題整理成可以獨立完成的工作，每一項都夠小，可以開一個 PR：

| 順序 | 項目 | 為什麼排這裡 |
|---|---|---|
| 1 | commit 未提交的檔案，之後一律走分支 + PR | 最便宜，而且讓後面每一步都有乾淨的起點 |
| 2 | count 的 cycle 合約修正：先改 spec，再 commit 失敗的測試，最後修 | 真正的行為問題，也是練「紅燈先於修正」最好的題目 |
| 3 | 寫 `clarifying_questions.md` 與 `decision_log.md` | 直接對應問題 1、2、7 |
| 4 | 把「只算可達子圖的 indegree」寫進 docstring 與 spec | 隱藏語意變成文件化的決定 |
| 5 | 整理測試，README 加核心測試清單 | 對應問題 4 |
| 6 | 統一回傳型別、改用 frozen dataclass | 對應問題 6，純重構，風險低 |
| 7 | `GraphStore` 介面（in-memory 版本） | system design 追問的入口（[Part 18](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)） |
| 8 | 限時重做：60 分鐘、只做 `all` 模式 + API + 測試 | 驗證上面的習慣是不是真的內化了 |

最後一項最重要。照 Part 15～17 的方法再做一次：第 25 分鐘必須有一個全綠的 commit，結束時 working tree 是乾淨的。**能不能在時間內收斂，只有重做一次才知道。**

---

## 重點整理

- 最貴的錯誤發生在**寫第一行程式之前**：邊的方向理解反了，第 27 分鐘才發現。用一個最小的例子 10 秒鐘就能確認。
- **隱藏語意要主動講**：從中間開始時忽略前置任務是對的決定，但沒寫進文件、沒說出口，看起來就像沒想過。
- MVP 在第 5 分鐘就有了；之後 AI 讓加功能幾乎免費，所以**決定不做什麼**才是分數。40 分鐘之後，把擴充方向交給面試官選。
- 測試要**講得出來**，不是越多越好。準備一份 5～8 項的核心測試清單，每項對應一個風險。
- 「圖有 cycle」不等於「答案無限多」。找得出 count 模式的反例、分清簡單路徑和 walk，比寫出 DP 更有分量。
- 看得出 AI 的寫法**哪裡能動但不夠好**（混用 sentinel、繞路的唯讀），本身就是 review 能力的展示。

下一段（Part 15～18）把這兩個專案的教訓整理成方法：開頭 5 分鐘怎麼問、60 分鐘怎麼分配、git 紀錄怎麼留、後半段的 system design 怎麼答。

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
- **Part 14：專案覆盤：Task Runner（下）：邊的方向反了、範圍從 1 個模式長成 3 個**（本篇）

**面試方法（Part 15–18）**

- [Part 15：開頭 5 分鐘：用最小的例子把需求語意問清楚](/posts/ai-coding-interview-prep-part15-clarifying-requirements-zh/)
- [Part 16：60 分鐘操作流程：SCOPE → SLICE → GROW → PROVE](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/)
- [Part 17：Git 紀錄與決策紀錄：讓面試官看見你怎麼用 AI](/posts/ai-coding-interview-prep-part17-git-history-and-decision-log-zh/)
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
