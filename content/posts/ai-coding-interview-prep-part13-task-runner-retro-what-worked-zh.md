---
title: "AI Coding 面試準備 - Part 13 - 專案覆盤：Task Runner（上）：93 分鐘、9 個 commit，驗證做對了什麼"
date: 2026-12-03T17:00:00+08:00
draft: false
description: "覆盤一個用 AI 做的依賴任務執行器（9 個 commit、到第 93 分鐘的重構為止）：5 分鐘做出 MVP、和程式碼不共用一行的 oracle、用 900 次請求證明 race condition 存在，再用不可變 snapshot 取代加鎖。每一項都附 commit 與數字。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "AI Agents", "Testing", "Concurrency", "Topological Sort"]
authors: ["yen"]
readTime: "14 min"
weight: 13
series: ["ai-coding-interview-prep"]
---

> 多數候選人說自己「有寫測試」，被問到測試怎麼證明 AI 寫的演算法是對的，就答不上來。\
> 厲害的候選人準備一個和實作不共用任何程式碼的檢查器，讓兩邊互相對答案。\
> 多數候選人說「我修好了一個 race condition」。\
> 厲害的候選人說「舊版 900 次請求錯 32～44 次，新版 5 輪全過，舊 commit 隨時可以重現」。

[Part 11](/posts/ai-coding-interview-prep-part11-project-retro-what-worked-zh/) 和 [Part 12](/posts/ai-coding-interview-prep-part12-project-retro-what-went-wrong-zh/) 覆盤的是一個 2 小時 20 分、25 個 PR、多個 Agent 平行開發的大專案。這兩篇換一個尺寸接近真實面試的題目：**一個人、一個 AI、一個目錄，從空白做到可用。**

專案是 [`ai_experiment/dev/task_runner_with_dep`](https://github.com/yennanliu/ai_experiment/tree/main/dev/task_runner_with_dep)：給一張任務依賴圖和一個起點，依正確順序「執行」所有後續任務，遇到 cycle 回傳 `false`。這是很常見的面試題，表面上是拓撲排序，真正考的是你怎麼定義語意、怎麼證明 AI 寫的版本是對的。

本篇的論點：**這個專案最值錢的不是功能，而是驗證：一個獨立的 oracle、一份用數字寫成的 bug 報告、一個能說出代價的設計。功能 AI 幾分鐘就寫得出來，這三樣它不會主動給你。**

下一篇（Part 14）講它的另一面：邊的方向在第 27 分鐘整個反過來、MVP 之後範圍從 1 個模式長成 3 個、還有 2,029 個測試講不出來。

---

## 一、專案與時間軸

完整的 git 歷史只有 10 個 commit，全部直接進 `main`，沒有 PR。標題的「93 分鐘、9 個 commit」算到 08:41 的重構為止；第 10 個 commit（第 106 分鐘）只補上之前沒 commit 的併發測試與文件，沒有改程式：

| 時間 | Commit | 內容 | 累計 |
|---|---|---|---|
| 07:08 | `7b64014` add doc | `spec.md`（49 行）與 `plan.md`（41 行），目標「30 分鐘內可用」 | 0 分 |
| 07:13 | `da31158` update code | 遞迴 DFS + API + 單頁 UI，**第一個可用版本** | 5 分 |
| 07:26 | `6650ac9` add test, readme | 改成不用遞迴的版本、加輸入驗證，測試 +290 行 | 18 分 |
| 07:35 | `97a9a72` update code, doc | **邊的方向反轉**，DFS 改寫成 Kahn（見 Part 14） | 27 分 |
| 07:44 | `9cd140e` expand mode | 新增 `shortest` 與 `count` 兩種模式 | 36 分 |
| 07:54 | `ed18307` update | 隨機圖產生器、12 個手算範例、e2e 腳本 | 46 分 |
| 08:12 | `46d2ef6` update qa code, doc | e2e 改成和 app 不共用檢查邏輯 | 64 分 |
| 08:30 | `cb4d120` fix bug, refactor | 修 `count` 很慢的問題、大小上限、typed response、`oracles.py` | 82 分 |
| 08:41 | `a1d992a` refactor | 不可變的 `TaskGraph` snapshot，解決存檔與執行的 race | 93 分 |
| 08:54 | `416096a` update doc | 補上併發測試與重構文件（之前沒 commit） | 106 分 |

最後的狀態：主程式約 420 行（`runner.py` 174、`app.py` 83、`graphgen.py` 62、`oracles.py` 58、`models.py` 43），測試約 1,668 行，`2029 passed`，跑一次約 10 秒。

程式碼的成長可以畫成這樣：

```
 07:08  spec + plan             │ 目標：1 個模式、<10 個節點、happy path
 07:13  MVP ████                │ 遞迴 DFS、API、UI
 07:26      ████████            │ 不遞迴、驗證輸入
 07:35      ████████            │ 邊反轉 → Kahn（重寫，不是成長）
 07:44      ████████████        │ + shortest、count
 07:54      ████████████████    │ + 隨機圖、範例、e2e
 08:30      ██████████████████  │ + oracle、上限、typed response
 08:41      ██████████████████  │ + TaskGraph snapshot（重構）
            └─ 功能在 46 分鐘內長完，之後 47 分鐘都在驗證和重構
```

*注意最後一行：功能在第 46 分鐘就長完了。後半段幾乎都在做「證明它是對的」，這正是這個專案值得拿出來講的地方。*

---

## 二、做對的事 1：先寫 spec，而且寫清楚什麼不做

第一個 commit 沒有任何程式碼，只有兩份文件。`spec.md` 的 Scope 一節是這樣寫的：

```text
- In:  in-memory graph, a small API, one web page.
- Out: database, auth, deployment, parallelism, scaling,
       race conditions, retries.
- Graphs have fewer than 10 nodes. Assume valid input (happy path).
```

`plan.md` 則把工作切成三個階段，每個階段都先列測試：

```text
Phase 1: Core runner — tests first:
- chain A→B→C → [...]
- diamond A→B,C; B,C→D → each node once
- self-loop A→A → False
- 2-node cycle A→B→A → False
- cycle below start A→B→C→B → False
- a next node missing from the graph counts as a leaf
```

**為什麼這在面試裡值錢**：「Out」那一行告訴面試官兩件事。第一，你知道這題可以無限延伸（DB、auth、平行執行、併發），而你選擇先不做。第二，當面試官後半段問「如果要支援多人同時編輯呢？」，你可以指著那一行說「我一開始就把它列為範圍外，現在可以談怎麼加」，而不是被問得措手不及。

這和 [Part 5](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/) 的論點一樣：給 AI 一份它能自我檢查的合約。那 6 個 Phase 1 測試案例，就是 AI 寫完 `runner.py` 之後要通過的驗收條件。

**但要能說出代價**：「30 分鐘內可用」的目標在第 5 分鐘就達成了，但 spec 列為「Out」的 race condition，最後還是在第 82～93 分鐘專門處理。範圍寫得很好，MVP 之後沒有守住。這是 Part 14 的主題。

---

## 三、做對的事 2：5 分鐘做出能跑的版本

07:13 的 commit 只有 231 行，但從 API 到 UI 整條路都通了。核心是一個 24 行的遞迴 DFS：

```python
def visit(node: str) -> bool:
    if state.get(node) == DONE:
        return True
    if state.get(node) == VISITING:
        return False          # back edge: cycle
    state[node] = VISITING
    for dep in graph.get(node, []):
        if not visit(dep):
            return False
    state[node] = DONE
    order.append(node)        # "run" the task
    return True
```

這不是最終版本，它有兩個問題，13 分鐘後就被換掉了：

1. **遞迴深度**：Python 預設的遞迴上限約 1,000 層，一條 1,000 個節點的長鏈就會 `RecursionError`。spec 寫的是「少於 10 個節點」，所以 MVP 沒問題；但面試官一定會問「如果是 10 萬個節點呢？」
2. **語意**：它是「先跑依賴、再跑自己」。這個方向後來被反過來了（Part 14）。

**為什麼這在面試裡值錢**：先有一條從輸入到輸出都通的路，後面每一步都是「在能跑的版本上改」，而不是「希望最後能拼起來」。如果面試在第 20 分鐘被打斷，你手上至少有一個能 demo 的東西。

[Part 16](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/) 的 60 分鐘流程要求「第 30 分鐘前打通最薄的路徑」。這個專案在第 5 分鐘就做到了，問題出在之後。

**面試時怎麼講替換**：「AI 第一版用遞迴 DFS。我把它換成不用遞迴的版本，因為長鏈會超過 Python 約 1,000 層的遞迴上限。我加了一個 5,000 個節點的長鏈測試，確認它不會爆。」一句話裡有 AI 做了什麼、你判斷了什麼、你怎麼證明。

---

## 四、做對的事 3：一個和實作不共用任何程式碼的 oracle

這是整個專案最強的訊號。

**問題是什麼**：AI 寫了 `runner.py`，也寫了測試。如果測試裡的期望值是 AI 自己算的，或者測試呼叫了 `runner.py` 裡的 helper 來產生期望值，那麼實作錯了，測試很可能跟著錯，然後兩邊一起綠燈。這是 [Part 2](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/) 說的「審查 AI 自己寫的測試」。

**做法**：`oracles.py`（58 行）用完全不同的方法回答同樣的問題，而且開頭就寫明了原則：

```python
"""Independent checkers ("oracles") used by the unit tests and scripts/e2e.py.

They share no code with runner.py: cycles come from the stdlib's graphlib,
routes from brute-force listing. Slow, but obviously correct on small graphs.
"""
```

兩邊各自怎麼算：

```
            ┌────────────────────────────┐
  graph ───▶│ runner.py（被測試的）        │──▶ order / path / count
  start     │ Kahn、BFS、DP 計數          │
  end       │ 快，但邏輯不顯而易見          │
            └────────────────────────────┘
                                                  比對
            ┌────────────────────────────┐          │
  graph ───▶│ oracles.py（獨立檢查器）      │──▶ 是否有 cycle、所有簡單路徑
  start     │ stdlib graphlib、暴力列舉    │
  end       │ 慢，但一眼看得出是對的         │
            └────────────────────────────┘
                 不 import runner.py 的任何東西
```

| 問題 | `runner.py` 的做法 | `oracles.py` 的做法 |
|---|---|---|
| 有沒有 cycle？ | Kahn 跑完還有節點沒排到 | `graphlib.TopologicalSorter` 丟不丟 `CycleError` |
| 執行順序對嗎？ | 產生一個順序 | 不產生順序，只檢查：每個可達節點恰好一次、起點第一、每條邊前後正確 |
| 有幾條路徑？ | 依拓撲順序做 DP 累加 | 暴力列出所有不重複節點的路徑，數一數 |

注意第二列：oracle 不去產生「標準答案」，而是**檢查性質**。拓撲排序常常有多個合法答案，如果 oracle 寫死一個順序，換一種合法的 tie-breaking 就會誤判。`assert_valid_order` 只問三件事：每個任務跑一次、起點最先、每條邊 `A→B` 都是 A 在 B 前面。

然後把它和隨機圖產生器（`graphgen.py`）接起來，在數百張隨機圖上比對兩邊的答案。暴力列舉在大圖上會爆炸，所以 oracle 只用在小圖上，這也寫在 docstring 裡。

**為什麼這在面試裡值錢**：面試官評的不是 AI 會不會寫拓撲排序（它一定會），而是**你怎麼知道它寫對了**。能說出「我用 stdlib 的 `graphlib` 和暴力列舉做了一個獨立檢查器，在隨機圖上比對，兩邊不共用程式碼，所以不會一起錯」，比任何數量的手寫測試都更有說服力。

**一個要主動講的限制**：oracle 和實作如果對**題意**的理解一樣錯，比對還是會通過。兩邊都是你（和 AI）寫的，都依照同一份 spec。所以 oracle 抓得到實作錯誤，抓不到需求理解錯誤。後者只能在開頭 5 分鐘和面試官確認（[Part 15](/posts/ai-coding-interview-prep-part15-clarifying-requirements-zh/)）。

---

## 五、做對的事 4：用數據證明 bug 存在，再證明它修好了

### 問題

08:30 的版本把圖放在一個全域 dict 裡。存檔的程式碼是這樣：

```python
graph.clear()        # 正在執行的請求現在看到一張空圖……
graph.update(new)    # ……接著看到新圖，可能做到一半
```

FastAPI 把非 `async` 的 route 放進 thread pool 執行，所以在負載下，一個 `/run` 請求可能在舊圖上開始、在新圖上結束。

### 怎麼證明它真的存在

這類 bug 最難的地方是：它很少發生、和時間有關、而且**不會報錯**，只是答案錯了。說「理論上有 race condition」在面試裡沒有分量，數字才有。

`test_concurrency.py` 的設計很巧妙。它準備兩張大圖：

```python
# Two big graphs (at the 1,000-node limit, ~9,000 edges) with the same task names
# but every edge pointing the other way. Runs on them take milliseconds, so a save
# often lands mid-run, and an answer that mixes the two matches neither.
N, K = 1000, 9
FORWARD  = {f"n{i}": [f"n{j}" for j in range(i + 1, min(i + K + 1, N))] for i in range(N)}
BACKWARD = {f"n{i}": [f"n{j}" for j in range(i - 1, max(i - K - 1, -1), -1)] for i in range(N)}
```

```
  FORWARD:   n0 → n1 → n2 → … → n999     （每個節點連到後面 9 個）
  BACKWARD:  n0 ← n1 ← n2 ← … ← n999     （同樣的名字，每條邊反向）

  16 個 thread 混著送 300 次存檔（在兩張圖之間切換）和 900 次 /run。
  正確答案只有兩種：完全等於 FORWARD 的答案，或完全等於 BACKWARD 的答案。
  兩邊都不符合的答案 → 一定是讀到了寫到一半的圖。
```

這個設計解決了 race 測試最常見的問題：**怎麼判斷一個答案是錯的？** 兩張圖的節點名字一樣、邊完全相反，所以混合的結果幾乎都和兩邊不符。（例外是剛好讀到被清空的圖：從 `n0` 出發只會得到 `[n0]`，正好等於 BACKWARD 的答案。所以這個測試可能少算，但不會誤報。）圖設到 1,000 個節點的上限，是為了讓每次執行花幾毫秒，增加存檔落在執行中間的機率。

### 結果

`taskgraph_refactor.md` 記下了舊版的實際表現：

```
 舊版（共用 dict，就地 clear + update）
   thread 測試：  KeyError 崩潰         ███████████████       80 次（回 HTTP 500）
                  回報不存在的 cycle    ███████████████████████ 123 次
   真實 HTTP：    900 次執行中答錯                            32～44 次（約 4%）
   對舊 commit cb4d120 跑 runs-during-saves 測試：             3 輪失敗 3 輪

 新版（不可變 TaskGraph snapshot）
   6 個併發測試：                                             5 輪全過
```

而且測試可以指向任何正在跑的 server（環境變數 `TASK_RUNNER_URL`），所以**舊版的 bug 隨時可以重現**。要注意做法：`test_concurrency.py` 是後來才加的，而且會 import 新版的 `TaskGraph` 來算期望值，所以不能直接 checkout `cb4d120` 跑。測試要留在新版的 checkout 裡，另開一個目錄（例如 `git worktree add ../old cb4d120`）啟動舊版 server，再把 `TASK_RUNNER_URL` 指向它。

**為什麼這在面試裡值錢**：「我怎麼證明這是 bug、怎麼證明修好了」是資深工程師和初級工程師最大的差別之一。這份紀錄同時回答了三個追問：怎麼重現（指定 commit + 環境變數）、多常發生（900 次中 32～44 次）、修好的證據（5/5）。

---

## 六、做對的事 5：用不可變 snapshot 取代加鎖，並寫出代價

### 改法

```python
_current = TaskGraph(DEFAULT_GRAPH)       # 建立時檢查一次，之後唯讀

def current_graph() -> TaskGraph:
    return _current

@app.put("/graph")
def put_graph(new: Graph) -> Graph:
    global _current
    g = TaskGraph(new)                    # 先建好新的
    ...
    _current = g                          # 一次指派，換上去

@app.post("/run")
def run_task(req, g: TaskGraph = Depends(current_graph)):
    order = g.run(req.start)              # 這個請求從頭到尾拿著同一個 g
```

```
  時間 ──────────────────────────────────────────────────────▶

  /run #1   拿到 g_old ──────── 執行中（一直是 g_old）────── 回應
  /run #2                     拿到 g_old ─────────── 回應
  PUT /graph          建 g_new ── _current = g_new（一次指派）
  /run #3                                    拿到 g_new ── 回應

  每個請求看到的要嘛是完整的舊圖，要嘛是完整的新圖，不會混在一起。
  g_old 在 #1、#2 結束後沒人引用，被 GC 回收。
```

### 為什麼不加鎖

加一把 `threading.Lock` 也能解決，但每個 `/run` 都要搶鎖，讀多寫少的情況下是浪費。snapshot 的想法是：**讀取的人不需要協調，因為他們拿到的東西不會變。** 寫入的人只負責建一個新的、換上去。在 CPython 裡，對一個模組層級變數做單一指派是原子的，所以換的那一刻不需要鎖。

順帶的好處寫在重構文件的對照表裡：

| | 之前 | 之後 |
|---|---|---|
| 檢查整張圖 | 每個請求一次 | 存檔時一次 |
| 存檔時有請求在跑 | 可能看到存到一半的圖 | 拿著自己的 snapshot |
| 修改圖 | 任何拿到 dict 的人都能改 | 沒有公開的修改方式，要改就建新的（`_edges` 內部仍是 dict，所以這個保證建立在「不碰私有屬性」的慣例上） |
| 換資料來源 | 改 route | 覆寫 `current_graph`（測試已經這樣做） |

### 代價（文件裡就寫了）

- **存檔要複製整張圖**：每次存檔一次性成本，受大小上限保護（1,000 個節點、10,000 條邊）。
- **舊 snapshot 會短暫留在記憶體**：直到用它的最後一個請求結束。
- **仍然是單一 process**：圖在一個 server process 的記憶體裡，重啟就消失，多個 process 之間不共享。

**為什麼這在面試裡值錢**：最後一條代價直接接到 system design 的追問：「那要怎麼水平擴展？」你已經知道答案的方向：狀態要搬出 process（[Part 18](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)）。能自己先講出設計的邊界，面試官就不需要花時間逼你承認。

---

## 七、把五件事變成面試裡的句子

| 做對的事 | 面試裡的一句話 | 面試官可能的追問 |
|---|---|---|
| spec 的 In/Out | 「我一開始就把 DB、併發、平行執行列為範圍外。」 | 「如果現在要加併發呢？」→ 第六節 |
| 5 分鐘 MVP | 「先讓整條路通，再換掉遞迴，因為長鏈會超過約 1,000 層的上限。」 | 「怎麼證明換了之後沒有變慢或變錯？」 |
| 獨立 oracle | 「用 `graphlib` 和暴力列舉做檢查器，和實作不共用程式碼，在隨機圖上比對。」 | 「oracle 有什麼抓不到的？」→ 需求理解錯誤 |
| 有數字的 bug 報告 | 「舊版 900 次請求錯 32～44 次，新版 5 輪全過，舊 commit 隨時能重現。」 | 「你怎麼判斷一個答案是錯的？」→ 正反兩張圖 |
| snapshot 取代鎖 | 「讀的人拿不會變的 snapshot，寫的人建新的再換上去，所以不用鎖。」 | 「代價是什麼？怎麼擴展到多台？」 |

*注意：每一句都有一個「AI 做了什麼」和「你判斷了什麼」。面試官真正想聽的是後半句。*

---

## 重點整理

- 尺寸接近面試的專案最適合當素材：**一個人、一個 AI、93 分鐘**，每個 commit 都講得出來。
- 先寫 spec，**明確寫出不做什麼**。它讓你在後半段被追問時有地方可以指。
- **5 分鐘打通整條路**，再在能跑的版本上替換；講替換時說出原因和證據。
- 最強的訊號是**獨立 oracle**：用不同的方法、不共用程式碼、檢查性質而不是寫死答案。也要說出它抓不到需求理解錯誤。
- race condition **用數字證明**：正反兩張圖讓錯誤答案一眼可辨，舊 commit 隨時能重現，修好的證據也是數字。
- 不可變 snapshot 讓讀取不需要鎖；**代價寫進文件**，最後一條代價就是 system design 追問的入口。

下一篇 Part 14 是同一個專案的另一面：邊的方向在第 27 分鐘整個反過來，MVP 之後範圍從 1 個模式長成 3 個，還有看不出決策的 git log。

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
- **Part 13：專案覆盤：Task Runner（上）：93 分鐘、9 個 commit，驗證做對了什麼**（本篇）
- [Part 14：專案覆盤：Task Runner（下）：邊的方向反了、範圍從 1 個模式長成 3 個](/posts/ai-coding-interview-prep-part14-task-runner-retro-what-went-wrong-zh/)

**面試方法（Part 15–18）**

- [Part 15：開頭 5 分鐘：用最小的例子把需求語意問清楚](/posts/ai-coding-interview-prep-part15-clarifying-requirements-zh/)
- [Part 16：60 分鐘操作流程：SCOPE → SLICE → GROW → PROVE](/posts/ai-coding-interview-prep-part16-60-minute-workflow-zh/)
- [Part 17：Git 紀錄與決策紀錄：讓面試官看見你怎麼用 AI](/posts/ai-coding-interview-prep-part17-git-history-and-decision-log-zh/)
- [Part 18：System Design 追問：把單機 Task Runner 講到多人、持久化與平行執行](/posts/ai-coding-interview-prep-part18-system-design-follow-ups-zh/)

**收尾（Part 19）**

- [Part 19：把專案變成面試素材：STAR 故事、自我解釋檢查與出題](/posts/ai-coding-interview-prep-part19-turning-projects-into-interview-stories-zh/)
