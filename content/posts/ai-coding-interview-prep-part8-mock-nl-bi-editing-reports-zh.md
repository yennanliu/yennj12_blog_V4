---
title: "AI Coding 面試準備 - Part 8 - 模擬面試實錄：自然語言 BI 工具（下）修改圖表與報表"
date: 2026-12-02T16:00:00+08:00
draft: false
description: "自然語言 BI 工具的第二輪模擬面試：讓使用者用一句話修改既有圖表與整份報表，為什麼要讓 LLM 輸出小的 patch 而不是整份重新生成，以及指代解析、批次預覽、版本衝突與評估怎麼設計。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "Text-to-SQL", "BI", "JSON Patch", "LLM Evals"]
authors: ["yen"]
readTime: "14 min"
weight: 8
series: ["ai-coding-interview-prep"]
---

> 多數候選人做「修改圖表」時，把舊的 spec 和新的指令一起丟給模型，請它吐出一份新的 spec。\
> 示範時看起來完全正確，因為示範用的圖表沒有篩選條件、沒有自訂顏色、沒有排序。\
> 厲害的候選人知道：使用者說「改成按月」，代表其他東西**全部不准動**。\
> 所以模型只該輸出「改了什麼」，而「沒改什麼」由程式碼保證。

這是同一場 BI 工具模擬面試的第二輪。[Part 7](/posts/ai-coding-interview-prep-part7-mock-nl-bi-new-charts-zh/) 的第一輪已經做出「新增圖表」：LLM 根據語意層（semantic layer，事先核准的指標與維度）輸出一份經過驗證的 JSON 圖表 spec，再由確定性的編譯器把 spec 轉成參數化 SQL，row-level security 也在編譯器裡處理。模型從頭到尾不寫 SQL。

第二輪的題目是「修改」。這一輪考的正是前面幾篇的能力：[Part 2](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/) 的驗證階梯、[Part 4](/posts/ai-coding-interview-prep-part4-improving-results-zh/) 的「先診斷再改 prompt」，以及 [Part 5](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/) 把模糊變成停止條件的做法。

本篇的論點：**修改功能的正確性有兩半：改到該改的，以及沒動到不該動的。讓 LLM 輸出小的 patch，由程式碼套用、驗證並顯示 diff：patch 沒提到的欄位由程式碼保證不變，多提到的由範圍檢查與預覽攔下。**

---

## 一、題目：讓使用者用一句話改圖

面試官把第一輪的程式碼留在畫面上，開始第二題：

> 面試官：「使用者現在有一份 12 張圖的週報。他們想說『把這張改成按月』『只看北區』『加一條去年同期的線』，或是『把整份週報的營收都換成淨營收』。45 分鐘，你可以用 AI 助手。先做單張圖的修改，有時間再做整份報表。」

候選人先花三分鐘問問題，而不是直接開始寫：

> 候選人：「修改是直接生效，還是使用者確認後才生效？多人會同時編輯同一份報表嗎？需要 undo 嗎？」\
> 面試官：「你決定，但要說明理由。會有多人同時編輯，一份報表大約 3 到 5 位編輯者。」

這三個問題各自對應到後面的一個設計：預覽、版本衝突、版本歷史。先問清楚，後面 30 分鐘就不會寫錯方向。

候選人沿用第一輪的 `ChartSpec`，但為了這一輪的需求擴充了三處，並先跟面試官說明：

- `metric` 變成 `metrics` 陣列，因為「加一條去年同期的線」需要同一張圖畫兩個序列。每個指標仍然只寫名字，聚合方式由語意層決定。
- 時間軸從 `dimensions` 裡的 `month` 拉出來，變成 `x.grain`（`week` 或 `month`），因為「改成按月」是最常見的修改，獨立成一個欄位比較好改、也比較好驗證。
- 篩選條件沿用第一輪的 `{dimension, values}`；另外加上 `id`、`version`、`title`、`sort`、`style` 這些報表層級的欄位。

一張圖大約長這樣（時間範圍等欄位省略）：

```json
{
  "id": "c_102", "version": 7, "title": "各區營收",
  "type": "line",
  "metrics": [{"name": "revenue"}],
  "x": {"grain": "week"},
  "filters": [{"dimension": "region", "values": ["north"]}],
  "sort": {"by": "x", "dir": "asc"},
  "style": {"color": "#0B6BFF"}
}
```

---

## 二、AI 的第一版：整份重新生成

候選人給 AI 助手的第一個 prompt：

> 「寫一個 `edit_chart(spec, instruction)`：把目前的 spec 和使用者指令傳給 LLM，請它回傳修改後的完整 spec，然後用第一輪的 `validate()` 檢查。」

AI 很快寫好了，結構乾淨，prompt 也寫得很有條理：「以下是目前的圖表設定……請根據使用者指令回傳更新後的 JSON」。候選人用「把這張改成按月」手動試了一次，圖表正確變成按月。

這時候大部分人會往下一個功能走。這位候選人沒有：

> 候選人：「看起來對，但我還沒證明『其他東西沒變』。我先寫一個測試：除了 `/x/grain`，其他欄位都必須一模一樣。」

他請 AI 寫一個比較兩份 spec、列出所有差異路徑的輔助函式 `changed_paths()`，然後用上面那張有篩選條件的圖跑了 10 次。其中有一次，模型回傳的 spec 是這樣：

```json
{
  "id": "c_102", "version": 7, "title": "各區營收",
  "type": "line",
  "metrics": [{"name": "revenue"}],
  "x": {"grain": "month"},
  "filters": [],
  "sort": {"by": "x", "dir": "asc"},
  "style": {"color": "#0B6BFF"}
}
```

`changed_paths()` 回傳 `{"/x/grain", "/filters"}`。「北區」的篩選條件不見了。

這個 bug 很危險，因為它**通過驗證**：空的 `filters` 是合法的 spec，編譯器會產生一段完全合法的 SQL，圖表也會正常畫出來，只是數字變成全國的營收。使用者看到的是一張「按月的營收圖」，沒有任何錯誤訊息。

```
 instruction: "change to monthly"
          │
          ▼
 ┌────────────────────┐      ┌──────────────────────────────┐
 │ LLM regenerates    │─────▶│ new spec (full, ~400 tokens) │
 │ the whole spec     │      │  grain: week -> month   OK   │
 └────────────────────┘      │  filters: [north] -> []  !!  │
                             │  color / sort: kept (lucky)  │
                             └──────────────┬───────────────┘
                                            ▼
                             ┌──────────────────────────────┐
                             │ validate(): PASS             │
                             │ compile + render: PASS       │
                             │ numbers: WRONG, silently     │
                             └──────────────────────────────┘
```

*注意：每一道檢查都通過了，因為每一道檢查都只問「這份 spec 合不合法」，沒有人問「這份 spec 有沒有多改」。*

> 面試官：「為什麼模型會丟掉篩選條件？」\
> 候選人：「重新生成時，模型要把 400 個 token 全部『重新預測』一次，每一個欄位都有機會被改掉。它沒有被要求保留，只是通常會保留。」

候選人接著補了一個估算：10 次裡錯 1 次，不足以斷定錯誤率就是 10%，但足以證明它不是零。如果假設每張圖獨立、各有 10% 的機率出錯，一次改完 12 張圖的週報，至少一張出錯的機率是 1 − 0.9¹² ≈ 72%。

這正是 [Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 的特性 1 與特性 5：看似合理不等於正確，而且每次的結果都不同。修 prompt（「請務必保留所有其他欄位」）能降低機率，但不能讓機率變成零。

---

## 三、改成輸出 patch：模型只說「改了什麼」

候選人的修正是改變**輸出的形狀**，而不是改 prompt。模型不再回傳完整 spec，只回傳一串操作，格式類似 JSON Patch：

```json
[{"op": "set", "path": "/x/grain", "value": "month"}]
```

只有三種操作：`set`（改既有欄位）、`add`（新增欄位或在陣列中插入）、`remove`（刪除）。套用 patch 的是一段確定性的程式碼，所以 patch 沒提到的欄位**在結構上不可能被改到**。

| 項目 | 整份重新生成 | 輸出 patch |
|---|---|---|
| 輸出 token（單張圖） | 約 400 | 約 20–60 |
| 生成延遲（以每秒約 60 個輸出 token 估算） | 約 6–7 秒 | 約 1 秒 |
| 沒提到的欄位 | 「通常」會保留 | patch 沒提到的保證保留；多提到的靠預覽與範圍檢查攔下 |
| 能不能顯示「改了什麼」 | 要另外做 diff | patch 本身就是 diff |
| undo | 存整份舊 spec | 存整份舊 spec（同樣） |

候選人請 AI 寫 `apply_patch()`，並在 prompt 裡寫明了三個要求：「不可修改傳入的 spec；`set` 一個不存在的 key 要報錯；陣列索引超出範圍要報錯。」這三條都是他預期模型會寫錯、而且寫錯時會默默通過的地方。檢查過、補上測試後的版本：

```python
import copy

class PatchError(ValueError):
    pass

def _index(container, key, *, for_add=False):
    if isinstance(container, dict):
        if key not in container and not for_add:
            raise PatchError(f"missing key: {key}")
        return key
    if not isinstance(container, list):
        raise PatchError(f"cannot index into a scalar: {key}")
    if key == "-" and for_add:              # "/metrics/-" 代表 append
        return len(container)
    if not key.isdigit():
        raise PatchError(f"bad list index: {key}")
    i = int(key)
    if i >= len(container) + (1 if for_add else 0):
        raise PatchError(f"index out of range: {key}")
    return i

def apply_patch(spec, ops):
    doc = copy.deepcopy(spec)               # 原本的 spec 永遠不被修改
    for op in ops:
        kind = op.get("op")
        if kind not in {"set", "add", "remove"}:
            raise PatchError(f"unknown op: {kind}")
        if not op["path"].startswith("/"):
            raise PatchError(f"bad path: {op['path']}")
        *parents, last = op["path"].split("/")[1:]
        node = doc
        for key in parents:
            node = node[_index(node, key)]
        if kind == "remove":
            del node[_index(node, last)]
        elif kind == "add" and isinstance(node, list):
            node.insert(_index(node, last, for_add=True), op["value"])
        else:
            node[_index(node, last, for_add=kind == "add")] = op["value"]
    return doc
```

`set` 不存在的 key 要報錯，是為了抓模型拼錯欄位名稱：`/x/granularity` 如果被默默新增成一個新欄位，編譯器會忽略它，使用者的圖表就「沒有變，也沒有錯誤」。

不過 patch 只保證「沒提到的欄位不變」，不保證模型只提到該提的欄位：它仍然可能在 `set /x/grain` 旁邊多送一個 `remove /filters/0`，而 `apply_patch()` 和 `validate()` 都會照單全收。所以候選人再加了兩道防線。一是範圍檢查：用 `changed_paths()` 算出這次改動的路徑，如果動到篩選條件，但使用者的指令完全沒提到篩選，就不直接套用，而是在預覽中標紅、要求使用者另外確認。二是預覽本身：每一個 op 都會被翻成人話，多出來的「移除篩選：北區」會直接出現在使用者眼前。後面 eval 的第二個指標，量的就是這兩道防線之前模型多改的比例。

套用完的 spec 仍然要跑第一輪的 `validate()`，因為 patch 也可能把指標改成語意層裡不存在的名字。整條流程變成：

```
 instruction + selected chart
          │
          ▼
 ┌─────────────────┐  ops   ┌─────────────────┐  new spec  ┌──────────────┐
 │ LLM: emit patch │──────▶ │ apply_patch()   │──────────▶ │ validate()   │
 │ (~40 tokens)    │        │ deterministic   │            │ semantic     │
 └─────────────────┘        └─────────────────┘            │ layer check  │
                                                           └──────┬───────┘
                                                                  ▼
 ┌─────────────────┐  user  ┌─────────────────┐  preview   ┌──────────────┐
 │ commit new      │◀───────│ show diff:      │◀───────────│ render both  │
 │ version (v+1)   │ clicks │ "week -> month" │            │ old and new  │
 └─────────────────┘ Apply  └─────────────────┘            └──────────────┘
```

*注意：LLM 只出現在第一格。後面每一步都是確定性的程式碼，所以每一步都可以用一般的單元測試證明。*

預覽畫面直接把 patch 翻成人話：「X 軸粒度：週 → 月」。使用者確認的是「改了什麼」，而不是要他自己比對兩張圖。

> 面試官：「使用者說『加一條去年同期的線』，patch 長什麼樣？」\
> 候選人：「`{"op": "add", "path": "/metrics/-", "value": {"name": "revenue", "offset": "-1y"}}`。`offset` 要在語意層裡有定義，編譯器才知道怎麼產生同期比較的 SQL；模型不能自己發明時間位移的寫法。」

---

## 四、「這張」是哪張：指代解析

「把這張改成按月」裡的「這張」，模型自己無從得知。候選人的做法是把指代解析的輸入縮到最小：

- **使用者目前選取的圖表 id**（前端知道，不用模型猜）。
- **報表中所有圖表的精簡清單**：每張只有 id、標題、類型、指標，一張約 15 個 token。
- **目標那一張圖的完整 spec**，在解析出目標之後才取。如果使用者選取的是 c_102，嘴上說的卻是「營收那張」c_105，就分兩步：先用精簡清單解析出 c_105，再把 c_105 的完整 spec 交給模型產生 patch。只拿到摘要的模型，不知道那張圖有哪些篩選與設定要保留，也寫不出正確的路徑。

| 傳給模型的內容 | 12 張圖的報表大約多少 token | 問題 |
|---|---|---|
| 整份報表的完整 spec | 約 5,000 | 慢、貴，模型可能改到別張圖 |
| 精簡清單 + 目標那張的完整 spec | 約 180 + 400 | 足夠解析「上面那張」「營收那張」 |

> 面試官：「如果使用者沒有選取任何圖表，只說『把營收那張改成按月』，可是有三張圖都有營收？」\
> 候選人：「那就不要猜。模型的輸出格式除了 patch，還允許另一種：`{"clarify": "你指的是哪一張？", "options": ["c_102", "c_105", "c_110"]}`。前端把它顯示成三個按鈕。」

這是 [Part 5](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/) 停止條件的產品版：**模糊的時候，正確的輸出是一個問題，而不是一個猜測。**候選人也把其他會觸發提問的情況寫進 system prompt：指令提到語意層沒有的指標（「毛利率」）、篩選值不存在（「只看東南區」），以及一句話裡同時改了超過一張圖卻沒說清楚範圍。

---

## 五、整份報表一起改：計畫、批次預覽、整批套用

最後 14 分鐘，面試官加上第二個情境：「把整份週報的營收都換成淨營收」。

候選人沒有讓模型一次輸出 12 張圖的 patch，而是拆成兩步：

```
 "replace revenue with net revenue in the whole report"
          │
          ▼
 ┌────────────────────────────┐   compact list only (~180 tokens)
 │ Step 1: plan               │   -> ["c_102", "c_105", "c_110"]
 │ which charts are affected? │      (9 charts do not use revenue)
 └─────────────┬──────────────┘
               ▼
 ┌────────────────────────────┐   one call per chart, in parallel
 │ Step 2: per-chart patch    │   -> 3 patches, each validated
 └─────────────┬──────────────┘
               ▼
 ┌────────────────────────────┐
 │ Batch preview: 3 diffs     │   user can untick any chart
 └─────────────┬──────────────┘
               ▼
 ┌────────────────────────────┐
 │ Atomic apply: all or none  │   one transaction, one report version
 └────────────────────────────┘
```

*注意：第一步的計畫其實可以不用 LLM。「哪些圖用到 `revenue`」是一個確定性的搜尋，比模型更快也不會漏。候選人在面試中主動指出這點，是一個加分訊號。*

這個設計有三個理由：

1. **每張圖的 patch 可以各自驗證。** 12 張一起輸出時，一張失敗就很難判斷要重試哪一部分。
2. **批次預覽讓使用者能排除例外。** 「營收對比圖」可能本來就要同時顯示營收與淨營收，使用者應該能把它取消勾選。
3. **整批套用要具備原子性。** 套用到一半失敗，報表會變成一半營收、一半淨營收，這比完全沒改更糟。

延遲估算：計畫步驟用確定性搜尋（< 10 ms），三張圖的 patch 平行生成約 1–2 秒。如果改成 12 張圖依序重新生成整份 spec，大約要 12 × 6 秒 ≈ 72 秒。

---

## 六、版本、衝突與 undo

一份報表有 3 到 5 位編輯者。A 打開預覽、還沒按下套用，B 已經把同一張圖的篩選改成「南區」。A 的 patch 是根據舊版本產生的。

候選人的做法是樂觀鎖（optimistic locking）：每份 spec 帶一個 `version`，patch 記住它根據的版本（`base_version`），提交時版本不一致就拒絕：

```python
class Conflict(Exception):
    pass

def commit_edit(store, chart_id, base_version, ops):
    current = store.latest(chart_id)
    if current["version"] != base_version:
        raise Conflict(f"{chart_id}: base v{base_version}, now v{current['version']}")
    new = apply_patch(current, ops)
    errors = validate(new)
    if errors:
        raise ValueError(errors)
    new["version"] = base_version + 1
    # The check above is only a fast path; this append is the real guard.
    if not store.append_if_latest(chart_id, base_version, new):
        raise Conflict(f"{chart_id}: lost the race at v{base_version}")
    return new                    # 歷史只增不改；undo = 再新增一個內容等於上一版的版本
```

開頭那次版本比對只是快速失敗。A 和 B 可能同時讀到 v7、同時通過檢查，所以真正的保護在 `append_if_latest()`：它必須是一個原子的「比對並附加」。放在資料庫裡，就是 `(chart_id, version)` 的 unique constraint：兩個人同時寫入 v8，只有一個 INSERT 成功，另一個拿到 `Conflict`。

> 面試官：「衝突時，為什麼不直接把 A 的 patch 套用到最新版本上？patch 不是只改一個欄位嗎？」\
> 候選人：「有時候可以，但 patch 的*意義*可能依賴舊狀態。A 說『只看北區』時看到的是沒有篩選的圖，所以他的 patch 是 `add /filters/-`；B 已經加了『南區』，直接套用就會得到同時要求南區和北區的兩個條件，圖上一筆資料都沒有，而且一樣能通過驗證。安全的做法是拒絕，然後用最新版本重新產生預覽讓 A 確認。重新生成只要 1 秒，成本很低。」

版本歷史也讓 undo 變得很簡單：每個版本都是一份完整 spec，undo 就是再新增一個內容等於上一版的新版本。不要用「反向 patch」實作 undo；歷史只增不改，稽核時才查得到誰在什麼時候改了什麼。以一張圖 400 個 token、約 1.5 KB 計算，就算每張圖改 1,000 次也只有 1.5 MB，不需要為了省空間存 diff。

---

## 七、怎麼評估：兩個核心指標，缺一不可

最後 4 分鐘，面試官問：「上線前你怎麼知道它夠好？」

候選人的 eval set 每一筆都是 `(目前的 spec, 指令) → 預期的 patch 或 clarify`，大約 150 筆，涵蓋：

- 單一欄位修改（粒度、圖表類型、排序）
- 新增或移除篩選、新增比較線
- 需要指代解析的指令（「上面那張」「營收那張」）
- 應該觸發 clarify 的模糊指令，約佔 20%
- 有大量無關設定的圖表（多個篩選、自訂顏色、註解），專門用來測「有沒有多改」

核心指標是前兩個，而且要分開看；第三個另外量「該不該問」：

| 指標 | 怎麼算 | 抓的是什麼 |
|---|---|---|
| 修改正確率 | 套用後，指令要求的欄位是否等於預期值 | 改錯、沒改到 |
| 無關欄位保留率 | `changed_paths()` 是否是預期路徑的子集 | 多改、默默刪掉設定 |
| clarify 準確率 | 該問的有問、不該問的沒問 | 亂猜，或什麼都問 |

> 候選人：「只看第一個指標，整份重新生成的版本分數會很好看，因為『按月』確實改成按月了。第二個指標才會抓到消失的篩選條件。改用 patch 之後，第二個指標在結構上應該接近 100%；如果不是，代表模型輸出了多餘的操作，這也是要修的 bug。」

這是 [Part 2](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/) 的觀念在產品層級的應用：**你選的指標決定了你看得到哪一種錯。**

---

## 八、評分表：面試官怎麼看這一輪

| 面向 | 弱 | 中 | 強 |
|---|---|---|---|
| 輸出設計 | 整份重新生成，手動試一次就過 | 重新生成，但 prompt 寫「請保留其他欄位」 | 改成輸出 patch，讓「沒提到的不會變」成為結構上的保證，再用範圍檢查攔下多餘的操作 |
| 驗證 | 看圖表畫出來就算數 | 有測試，但只測修改正確 | 寫出 `changed_paths()`，測「沒動到不該動的」 |
| 審查 AI 的程式碼 | 照單全收 `apply_patch()` | 讀過，沒有補測試 | 事先指出不可修改輸入、拼錯 key、索引越界三個陷阱並測試 |
| 模糊處理 | 讓模型猜「這張」是哪張 | 傳整份報表讓模型自己找 | 傳選取 id + 精簡清單，模糊時輸出 clarify |
| 報表層級修改 | 一次讓模型改 12 張 | 逐張修改，沒有預覽 | 計畫 → 逐張 patch → 批次預覽 → 原子套用 |
| 多人編輯 | 沒想到 | 「最後寫入者勝出」 | `base_version` 樂觀鎖，衝突時重新預覽 |

時間分配上，這位候選人大約是：釐清需求 3 分鐘、第一版與找出 bug 10 分鐘、patch 與驗證 12 分鐘、指代與 clarify 6 分鐘、報表層級與版本 10 分鐘、評估 4 分鐘。最關鍵的是第 13 分鐘那個「看起來對，但我還沒證明其他東西沒變」。

---

## 九、練習題

**Q1.「為什麼不在 prompt 裡寫『請保留所有其他欄位』就好？」**\
好的回答：那只會降低機率，不會讓機率變成零。模型每次重新生成都要重新預測所有 token，任何一個欄位都可能被改到，而且改錯的結果往往仍然合法、能通過驗證。用 patch 讓「沒提到的欄位不變」由程式碼保證，多出來的操作再由範圍檢查與預覽攔下，兩者都能用測試證明。

**Q2.「模型輸出的 patch 改到了使用者沒提到的欄位，怎麼辦？」**\
在預覽畫面顯示所有被改到的欄位，讓使用者看得到；在 eval 中把它算進「無關欄位保留率」的失敗。也可以加一層檢查：如果 patch 改到指令沒有提到的區塊（例如指令只講時間，patch 卻改了 `style`），就要求重新生成或改成 clarify。

**Q3.「使用者說『改回來』，你怎麼處理？」**\
這不是 LLM 的工作。「改回來」指的是上一個版本，版本歷史裡就有，直接用 undo 新增一個內容等於上一版的新版本。只有在「改回來」有歧義時，例如上一步一次改了三件事、使用者只想改回其中一件，才需要模型或 clarify。

**Q4.「整份報表一起改時，其中一張的 patch 驗證失敗，要怎麼辦？」**\
不要套用部分結果。把失敗的那張在批次預覽中標示出來，並附上原因（例如「這張圖的資料集沒有淨營收」），讓使用者決定要排除它，還是整批取消。確認後的套用仍然要在同一個交易內完成。

**Q5.「為什麼衝突時不自動 rebase patch？」**\
patch 的語意可能依賴使用者當時看到的狀態。自動套用到新版本上可能蓋掉別人的修改，或產生使用者從沒看過的結果。重新產生預覽只要約 1 秒，讓使用者確認的成本遠低於一張默默算錯的報表。

---

## 重點整理

- 修改功能的正確性有兩半：**改到該改的，以及沒動到不該動的**。整份重新生成只保證得了前一半。
- 讓 LLM **輸出 patch**，由確定性程式碼套用、驗證、顯示 diff。輸出 token 從約 400 降到約 40，延遲從數秒降到約 1 秒。
- 指代解析只傳**選取的 id 與精簡清單**；模糊時，正確的輸出是 **clarify**，不是猜測。
- 報表層級修改：**計畫 → 逐張 patch → 批次預覽 → 原子套用**。能用確定性搜尋就不要用模型。
- 多人編輯用 **`base_version` 樂觀鎖**，歷史只增不改，undo 就是再新增一個內容等於上一版的版本。
- 評估要同時看**修改正確率**與**無關欄位保留率**；只看第一個，最危險的 bug 永遠不會出現在分數上。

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
- **Part 8：模擬面試實錄：自然語言 BI 工具（下）修改圖表與報表**（本篇）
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
