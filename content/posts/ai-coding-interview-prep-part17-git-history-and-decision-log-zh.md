---
title: "AI Coding 面試準備 - Part 17 - Git 紀錄與決策紀錄：讓面試官看見你怎麼用 AI"
date: 2026-12-03T20:00:00+08:00
draft: false
description: "面試官評的不是 AI 會不會寫，而是你怎麼引導、審查、修正它，而 git log 是這件事唯一留下的證據。把 9 個「update code」改寫成看得出決策的 commit、拆開混在一起的修正與重構、讓紅燈測試先於修正留在歷史裡，再加一份記錄 AI 提議與你取捨的決策紀錄。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "Git", "Commit Messages", "TDD", "Decision Log"]
authors: ["yen"]
readTime: "13 min"
weight: 17
series: ["ai-coding-interview-prep"]
---

> 多數候選人把 git 當存檔鍵：`update`、`update code`、`fix bug, refactor`。\
> 面試官打開 log，看到的是什麼時候改了東西，看不到為什麼。\
> 厲害的候選人把 git 當成思考過程的紀錄：一個 commit 一個決定，紅燈測試在修正之前。\
> 面試官不用問，就知道 AI 做了什麼、你判斷了什麼。

[Part 14](/posts/ai-coding-interview-prep-part14-task-runner-retro-what-went-wrong-zh/) 的第七個問題是：task runner 專案的 9 個 commit 訊息裡，最重要的決策（邊的方向反轉）只寫了 `update code, doc`。這一篇談怎麼修，以及為什麼在 AI coding 面試裡這件事比平常更重要。

本篇的論點：**有 AI 之後，程式碼本身不再能證明你的能力，因為 AI 也寫得出來。能證明的是決策：你拒絕了什麼、為什麼換做法、怎麼確認它是對的。git log 和一份短短的決策紀錄，是這些決策唯一留下的證據。**

---

## 一、為什麼面試官要看 git log

在傳統的 coding 面試裡，面試官看著你打字，思考過程是可見的。在 AI coding 面試或帶回家作業裡，很大一部分程式碼是 AI 產生的，面試官看到的最終結果可能和一個「全部交給 AI」的候選人沒有差別。

差別在過程裡：

```
         最終程式碼                        git log
  ┌──────────────────────┐      ┌───────────────────────────────────┐
  │ runner.py  174 行    │      │ test: long chain (5,000) recursion │ ← 你想到了深度問題
  │ app.py      83 行    │      │ runner: iterative instead of DFS   │ ← 你換掉了 AI 的做法
  │ oracles.py  58 行    │      │ test: oracle via graphlib, no      │ ← 你不信任 AI 的測試
  │ ...                  │      │       shared code with runner      │
  └──────────────────────┘      └───────────────────────────────────┘
   兩個候選人可能長得一樣            這裡才看得出差別
```

[Part 11](/posts/ai-coding-interview-prep-part11-project-retro-what-worked-zh/) 的 `llm_bi_tool` 已經示範了其中一半：每個 stage 都有 `test(...)` commit 在 `feat(...)` commit 之前，紅燈先於綠燈。這一篇把它補完整：訊息怎麼寫、commit 怎麼拆、決策怎麼留。

---

## 二、改寫 9 個 commit 訊息

先看 task runner 原本的 log，和改寫成「看得出決策」的版本：

| 原本 | 改寫後 |
|---|---|
| `add doc` | `docs: spec and TDD plan (scope: 1 mode, <10 nodes, no DB/concurrency)` |
| `update code` | `runner: recursive DFS MVP with API and page (5-min walking skeleton)` |
| `add test, readme` | `runner: iterative instead of recursive (5,000-node chain hit recursion limit)` |
| `update code, doc` | `spec: "A": ["B"] means A then B, not A depends on B (misread requirement)` |
| `expand mode, test, code` | `runner: add shortest (BFS) and count (DP over run order) modes` |
| `update` | `test: random graph generator, 12 hand-checked examples, e2e over HTTP` |
| `update qa code, doc` | `e2e: check answers with code that shares nothing with the app` |
| `fix bug, refactor` | （混了五件事，應該拆開，見下一節） |
| `refactor` | `app: immutable TaskGraph snapshot (saves during runs gave wrong answers)` |

格式是 `<區塊>: <做了什麼> (<為什麼>)`。括號裡的「為什麼」是重點：

- `runner: iterative instead of recursive` 只說了做什麼。
- 加上 `(5,000-node chain hit recursion limit)`，面試官就知道你**有一個測試證明了舊做法的問題**。

第四列最值得注意。原本的 `update code, doc` 藏住了整個專案最重要的事件。改寫後的訊息直接承認了錯誤：`misread requirement`。這看起來像是自曝其短，其實相反：**面試官看到你自己標記了錯誤，就不需要花時間去挖。** [Part 12](/posts/ai-coding-interview-prep-part12-project-retro-what-went-wrong-zh/) 說過：一個講得清楚的錯誤，比一個講不清楚的成功更有說服力。

---

## 三、一個 commit 只做一件事：拆開 `cb4d120`

`cb4d120 fix bug, refactor` 動了 14 個檔案（+606/−223），裡面至少有五件獨立的事：

```
 cb4d120  fix bug, refactor   (14 files, +606/−223)
    │
    ├── 修 bug：count 在死路很多的圖上很慢（加上只走得到 end 的剪枝）
    ├── 新功能：PUT /graph 大小上限（413：>1,000 節點或 >10,000 邊）
    ├── 重構：typed response（models.py）
    ├── 測試：oracles.py，和 runner 不共用程式碼的檢查器
    └── 測試：test_directions.py，每個模式從兩個方向測
```

混在一起的問題：

1. **沒辦法單獨 revert。** 如果大小上限出了問題，要退掉它，就會連 count 的修正一起退掉。
2. **沒辦法證明修正有效。** 修 bug 和重構在同一個 diff 裡，看不出是哪一段讓 count 變快。
3. **審查的人讀不完。** 600 行的 diff，面試官不會讀，只會記得「這個人一次改很多」。

拆成這樣：

```text
test: count on a dead-end-heavy graph finishes in <1s (fails: ~Ns)
count: only follow tasks that can reach end (fixes slowdown above)
api: reject graphs over 1,000 tasks or 10,000 edges with 413
api: typed response models (documents /run at /docs)
test: oracles.py checks runner with graphlib + brute force, no shared code
test: every mode from both directions (start->end, end->start)
```

前兩個是一對：**先 commit 一個會失敗的測試，再 commit 修正。** 這是下一節的主題。

（第一行的 `~Ns` 是佔位：commit 訊息裡寫的應該是你實際量到的秒數，不要編。）

---

## 四、紅燈 commit 先於修正

修 bug 時拆成兩個 commit：

```
  commit 1   test: count {"A":["B","C"],"C":["C"]} A→B is 1 (currently false)
             └─ 只動測試。跑完整套件：新測試是紅的

  commit 2   count: only treat cycles between start-reachable and
             end-reaching tasks as infinite (fixes test above)
             └─ 只改實作。跑完整套件：全綠
```

（這個例子改的是合約，所以照舊合約寫的既有測試也要在 commit 1 一起改，commit 2 才能完全不碰 `tests/`。）

這兩個 commit 在 git 歷史裡留下了三個證據：

| 證據 | 怎麼看到 |
|---|---|
| 測試真的測到了 bug | checkout commit 1，測試是紅的 |
| 修正真的修好了它 | checkout commit 2，同一個測試變綠 |
| 修正沒有改測試 | commit 2 的 diff 裡沒有 `tests/` |

第三點最容易被忽略。如果修正和測試在同一個 commit，面試官沒辦法分辨你是「修好了程式」還是「改了測試讓它通過」。AI 很常做後者：測試失敗時，它有時會去改期望值。**把測試和修正分開 commit，就是在證明你沒有讓 AI 這樣做。**

這也是 [Part 10](/posts/ai-coding-interview-prep-part10-mock-agent-unfamiliar-codebase-zh/) 說的「這個測試現在必須是紅的」。差別是：在面試現場你說出來，在 git 裡它被留下來。

### 在面試現場怎麼做

```bash
# 1. 寫測試，確認它是紅的，而且紅的原因對（是斷言失敗，不是 import 失敗）
uv run pytest tests/test_runner.py -k unreachable_cycle   # 1 failed
git add tests/ && git commit -m "test: count ignores cycles that can't reach end (fails)"

# 2. 讓 AI 修，但只准動 runner.py
uv run pytest                                             # 全部通過
git diff --stat HEAD                                      # 確認只有 runner.py
git commit -am "count: ignore cycles off every start→end route"
```

第二步的 `git diff --stat` 是給自己的檢查：AI 有沒有順手改了測試或其他檔案。[Part 16](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/) 的 GROW 階段把這列在 diff 檢查表裡。

---

## 五、決策紀錄：AI 提了什麼、你選了什麼

git log 記的是「改了什麼、為什麼」。但有一類決策不會出現在 git 裡：**AI 提議了、你拒絕了的東西。** 被拒絕的做法沒有 commit，卻往往是最能展示判斷力的部分。

所以加一份 `doc/decision_log.md`，每個決策四行。以下用 task runner 的三個決定示範格式；第 1 條的 AI 提議有 commit 可查（07:13 的 MVP），第 2、3 條寫成「考慮過的做法」，因為 git 裡看不出它們是誰提的：

```markdown
## 1. 遞迴 DFS → 迭代 → Kahn
- AI 提議：遞迴 DFS，三色標記找 cycle（24 行，07:13 的 MVP）
- 問題：Python 預設遞迴上限約 1,000 層；5,000 個節點的長鏈會 RecursionError
- 決定：先改成不遞迴的版本；邊的方向反轉後改用 Kahn，因為
        「A 然後 B」天然就是 indegree 歸零才跑，cycle 偵測也順便完成
- 證據：test_long_chain (n=5000)、與 graphlib 比對的 100 張隨機圖

## 2. count 的剪枝
- 考慮過的做法：列出所有路徑再數（DFS 列舉）
- 問題：死路很多的圖上，大部分分支走到底才發現到不了 end，很慢
- 決定：計數用 DP（每個節點把路徑數傳給後續）；列出路徑時只走
        「走得到 end」的節點，所以每個分支都一定產生一條路徑
- 證據：<死路很多的圖，修正前後的實際秒數>

## 3. 共用 dict → 不可變 snapshot
- 考慮過的做法：加一把 threading.Lock 包住讀和寫
- 拒絕原因：讀多寫少，每個 /run 都要搶鎖是浪費
- 決定：TaskGraph 建立時檢查並複製一次、之後唯讀；存檔 = 建新的 + 一次指派
- 代價：存檔要複製整張圖；仍然是單一 process
- 證據：舊版 900 次請求錯 32～44 次；新版 6 個併發測試 5 輪全過
```

*注意：「AI 提議」那一行要寫真的。分不清是 AI 還是你自己想到的，就寫「考慮過的做法」；不要為了讓故事好聽而編一個 AI 的錯誤。面試官追問細節時，編的故事撐不過第二個問題。*

這份紀錄有三個用途：

1. **面試前**：它就是 [Part 19](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/) 的 STAR 故事的原料。每個決策都已經有 Situation、Action、Result。
2. **面試中**：面試官問「為什麼用 Kahn？」，你不用回想，答案已經整理好了。
3. **帶回家作業**：直接附在 repo 裡。面試官讀完就知道你哪些地方有自己的判斷。

---

## 六、邊做邊講：把決策說出來

在面試現場，git log 和決策紀錄是事後的證據。即時的證據是你說的話。三種最值得說出來的時刻：

| 時刻 | 說法範例 |
|---|---|
| 你換掉 AI 的做法 | 「AI 用遞迴 DFS。我要改成迭代版，因為長鏈會超過 Python 約 1,000 層的遞迴上限。我先加一個 5,000 個節點的測試證明這件事。」 |
| 你抓到 AI 的錯 | 「這裡 AI 把重複的邊算了兩次，`{"A": ["B", "B"]}` 會算出 2 條路徑。我加一個測試，然後讓它用 `dict.fromkeys` 去重。」 |
| 你決定不做某件事 | 「AI 建議順便加平行執行。我先不加，那在 spec 的 Out 裡；如果你想看，我們可以在最後 10 分鐘談設計。」 |

```
   你說的話                   git 裡留下的                 決策紀錄裡的
   ──────────                 ──────────────               ──────────────
   「我要改成迭代，            test: 5,000-node chain       ## 1. 遞迴 → 迭代
    因為遞迴上限……」  ───▶    runner: iterative     ───▶  問題 / 決定 / 證據
                              (recursion limit)
        即時                       可回溯                     可重讀
```

三者講的是同一個決策，只是時間不同。面試官現場聽到、事後在 log 裡看到、在文件裡讀到同一個理由，可信度就建立起來了。

---

## 七、收尾檢查：結束前 2 分鐘

```bash
git status                    # 必須是 clean：沒有未 commit、未追蹤的檔案
git log --oneline | head -15  # 每一行都看得出做了什麼、為什麼
```

task runner 專案在這一步沒過：`test_concurrency.py`、重構文件和 README 的修改，在 08:41 的重構之後才補 commit。如果面試在 08:41 結束，最重要的併發證據不在 repo 裡。

收尾檢查表：

| 項目 | 標準 |
|---|---|
| working tree | `git status` 是 clean |
| commit 訊息 | 沒有 `update`、`fix`、`wip`；每一則都有 `<區塊>: <做了什麼>` |
| 修 bug | 紅燈測試的 commit 在修正之前，修正的 commit 不動測試 |
| commit 大小 | 每一個都能單獨 revert；混了兩件事的就拆開（或至少在訊息裡分開寫） |
| 決策紀錄 | 至少 2～3 條，每條有「AI 提議 / 決定 / 證據」 |
| 錯誤 | 理解錯、走錯路的地方在 log 或紀錄裡**自己標出來** |

*注意：在 60 分鐘的面試裡，不需要每個 commit 都完美。最低標準是：關鍵的 3～5 個決策看得出來，最後 working tree 是乾淨的。*

---

## 重點整理

- 有 AI 之後，**程式碼不再能證明你的能力，決策才能**。git log 和決策紀錄是決策唯一留下的證據。
- commit 訊息用 `<區塊>: <做了什麼> (<為什麼>)`。括號裡的「為什麼」最重要；**理解錯的地方自己標出來**。
- **一個 commit 一件事**。混了修正、功能、重構的 commit 不能單獨 revert，也證明不了修正有效。
- 修 bug **先 commit 紅燈測試，再 commit 修正**，而且修正不動測試。這證明你沒有讓 AI 改期望值來過關。
- 加一份**決策紀錄**，記下 AI 提了什麼、你拒絕了什麼、證據是什麼。被拒絕的做法不會出現在 git 裡，卻最能展示判斷力。
- 結束前 2 分鐘：`git status` 要乾淨，`git log` 每一行都講得出來。

下一篇 Part 18 處理面試的後半段：spec 裡的 roadmap 幾乎就是 system design 追問的題目，四題各兩分鐘怎麼答。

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
- **Part 17：Git 紀錄與決策紀錄：讓面試官看見你怎麼用 AI**（本篇）
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
