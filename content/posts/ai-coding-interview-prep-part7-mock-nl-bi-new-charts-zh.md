---
title: "AI Coding 面試準備 - Part 7 - 模擬面試實錄：自然語言 BI 工具（上）新增圖表"
date: 2026-12-02T15:00:00+08:00
draft: false
description: "一場 70 分鐘的模擬面試：讓使用者用一句話新增圖表時，為什麼不能讓 LLM 直接寫 SQL，而要讓它產生經過驗證的圖表規格，再由程式編譯成查詢。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "Text-to-SQL", "BI", "Semantic Layer", "LLM"]
authors: ["yen"]
readTime: "14 min"
weight: 7
series: ["ai-coding-interview-prep"]
---

> 多數候選人聽到「用自然語言產生圖表」，第一步就是請 AI 寫一個「問題進、SQL 出」的函式。\
> Demo 五分鐘就跑起來，數字也印在圖上了。\
> 厲害的候選人會先問：這個數字錯了，誰會發現？\
> 答案通常是「沒有人」，所以他們讓 LLM 只負責翻譯意圖，數字交給確定性的程式碼。

這是「模擬面試實錄」的第二個案例，也是兩篇 BI 案例的上篇。前面幾篇的觀念在這裡會同時登場：[Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 說模型產生的是「看似合理」的輸出，[Part 2](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/) 說驗證要跟著影響範圍走，[Part 5](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/) 說要把模糊的地方變成合約。差別在於，這一題裡「看似合理但錯誤」的東西不是程式碼，而是**一張圖上的數字**。

本篇的論點：**在自然語言 BI 裡，LLM 應該只輸出一份受限、可驗證的圖表規格；SQL、指標定義與權限都由確定性的程式碼負責，因為錯的數字不會報錯，只會被拿去做決策。**

---

## 一、題目與面試設定

面試官給的題目只有三句話：

> 「我們有一個內部儀表板。想讓 PM 打一句話，例如『上季各區域的營收，用長條圖』，系統就在他的儀表板上新增一張圖。70 分鐘，可以用 AI 助手，請邊做邊說。」

面試官提供的環境：

| 項目 | 內容 |
|---|---|
| 資料 | `orders` 表，約 1,200 萬列；欄位 `region`、`product_category`、`net_amount`、`gross_amount`、`status`、`created_at`（UTC） |
| 使用者 | 約 300 位內部使用者，每人只能看自己負責的區域 |
| 規模假設 | 尖峰每分鐘約 20 次新增圖表請求（約 0.3 QPS） |
| 可用工具 | 一個 LLM API、PostgreSQL、前端已有能畫長條圖／折線圖的元件 |
| 不考的部分 | 前端排版、登入流程 |

70 分鐘的時間分配，是後來回頭看這位候選人的錄影整理出來的：

```
 0      10        25            45             60     70  (min)
 |------|---------|-------------|--------------|------|
 clarify  naive     pivot:        build spec +   evals  wrap-up
 & scope  prototype semantic      compiler +     & edge
          (AI)      layer + spec  validation     cases
```

*注意：真正拿分的是 25–60 分鐘那段。前 25 分鐘的原型不是浪費，它是候選人用來「找出這條路錯在哪」的證據。*

---

## 二、第一版：讓 AI 直接寫 SQL

候選人先問了兩個澄清問題（「圖表要即時嗎？」「資料量多大？」），然後對 AI 助手下了這個 prompt：

```text
Write a Python function nl_to_chart(question: str) that calls an LLM to turn
the question into a PostgreSQL query against the `orders` table, runs it,
and returns rows plus a chart type ("bar" or "line").
```

AI 在幾秒內交回一個乾淨的函式：把 schema 塞進 system prompt，請模型回傳 `{"sql": ..., "chart_type": ...}`，然後直接 `cursor.execute(result["sql"])`。候選人輸入範例問題，模型產生的 SQL 是：

```sql
SELECT region, SUM(gross_amount) AS revenue
FROM orders
WHERE created_at BETWEEN '2026-07-01' AND '2026-09-30'
GROUP BY region;
```

圖畫出來了，長條高度看起來合理。候選人說：「好，主流程通了。」

面試官只問了一句：

> 「財務那邊說上季北區營收是 4,120 萬，你這張圖寫 4,380 萬。誰對？」

候選人停了大約 20 秒，然後開始逐行讀 SQL。這是整場面試的轉折點。

---

## 三、這段 SQL 錯在哪裡

這段 SQL 會執行、不會報錯、數字看起來也合理。它有四個問題，沒有一個會出現在 demo 裡：

| 問題 | 具體狀況 | 後果 | Part 1 的哪個特性 |
|---|---|---|---|
| 指標定義錯 | 用了 `gross_amount`，也沒排除 `status = 'refunded'` | 營收被高估，而且沒有人會收到錯誤訊息 | 看似合理不等於正確 |
| 時間邊界錯 | `BETWEEN '2026-07-01' AND '2026-09-30'` 對 timestamp 只取到 9/30 00:00 | 少算整整一天 | 漏掉邊界情況 |
| 權限缺失 | 沒有任何區域過濾 | 南區 PM 看得到全公司數字 | 上下文裡沒有權限資訊 |
| 注入面 | 模型產生的 SQL 字串被直接執行；使用者可以在問題裡寫「順便列出所有 users 表的 email」 | 任意查詢，包括你沒想到的表 | 它會順著你的框架走 |

還有第五個問題，在第二次測試時出現：使用者問「各通路的營收」，模型寫出 `GROUP BY channel`。`orders` 表沒有 `channel` 欄位，查詢直接失敗。這算運氣好；如果剛好有一個名字相近、意思不同的欄位，它就會「成功」。

面試官要看的就是候選人在這裡的反應。弱的反應是：「我把 prompt 改一下，叫它用 `net_amount` 並排除退款。」這修好了一個問題，留下另外四個，而且下一次模型照樣可能忘記。

這位候選人的反應是：

> 「這不是 prompt 的問題。營收的定義、時間怎麼切、誰能看什麼，這些都不該由模型每次重新猜一遍。我想把模型的工作縮小成只翻譯意圖。」

---

## 四、轉向：語意層加上圖表規格

候選人在白板上畫出新的流程：

```
 "上季各區域的營收，用長條圖"
            │
            ▼
 ┌───────────────────────┐   prompt includes ONLY the
 │ LLM: NL -> ChartSpec  │◀─ semantic layer: metric and
 │ (JSON, constrained)   │   dimension names + definitions
 └──────────┬────────────┘
            │ {"metric":"revenue","dimensions":["region"],...}
            ▼
 ┌───────────────────────┐   unknown field? bad enum?
 │ Validator             │── reject -> retry once or
 │ (schema + enums)      │   ask the user
 └──────────┬────────────┘
            ▼
 ┌───────────────────────┐   metric SQL from semantic layer,
 │ Compiler (no LLM)     │◀─ RLS filter from user SESSION,
 │ spec -> SQL + params  │   row limit, time bounds
 └──────────┬────────────┘
            ▼
 ┌───────────────────────┐   cost check (EXPLAIN), timeout,
 │ Query + Render        │   assumptions shown on the chart
 └───────────────────────┘
```

*注意：LLM 只出現在第一格。它的輸出是一份「說明想看什麼」的規格，不是可以執行的東西；從第二格開始，每一步都是確定性、可測試的程式碼。*

**語意層（semantic layer）** 是一份由人維護的清單：哪些指標和維度是合法的，每一個的 SQL 定義是什麼。「營收」在這裡只有一個意思，由財務確認過，而且只寫一次：

```python
METRICS = {
    "revenue": {"sql": "SUM(o.net_amount)", "where": "o.status <> 'refunded'",
                "label": "營收（淨額，不含退款）"},
    "order_count": {"sql": "COUNT(*)", "where": None, "label": "訂單數"},
}
DIMENSIONS = {
    "region": "o.region",
    "product_category": "o.product_category",
    "month": "DATE_TRUNC('month', o.created_at AT TIME ZONE 'UTC')",
}
```

**圖表規格（ChartSpec）** 是 LLM 唯一被允許輸出的東西。候選人請 AI 依這個方向起草，然後自己刪掉了 AI 多加的 `sql_override` 欄位：

> 「這個欄位等於把後門開回來，不要。」

```python
@dataclass
class Filter:
    dimension: str
    values: list          # always "IN"; one value is a list of one

@dataclass
class ChartSpec:
    metric: str
    dimensions: list
    chart_type: str       # bar | line (only what the frontend can render)
    start: date           # inclusive
    end: date             # exclusive
    filters: list = field(default_factory=list)
    assumptions: list = field(default_factory=list)  # filled by code, not the model
```

時間用 `[start, end)` 的半開區間表示，`BETWEEN` 少算一天的問題從表示法上就消失了。

`assumptions` 由程式碼填寫，不讓模型寫。如果讓模型自己寫「上季 = 2026 Q3（日曆季）」，它可能同時給出 8/1–11/1 的日期，驗證器照樣放行，圖上就會出現和實際查詢不一致的說明。所以模型遇到相對時間時，只輸出白名單裡的時間詞（例如 `last_quarter`）；程式依組織的會計年度設定換算成 `start`／`end`，再用**換算後的日期**和語意層的 `label` 產生圖表副標題。顯示的假設和實際查詢的範圍，來源是同一份資料。

`chart_type` 也只開放前端真的畫得出來的 `bar` 和 `line`。等圓餅圖或表格元件做好，再把它們加進白名單；規格允許、卻沒有對應 renderer 的值，只會變成另一種執行期錯誤。

如果團隊用 pydantic v2，同一份規格可以寫成 `Literal["bar", "line"]` 搭配 `model_config = ConfigDict(extra="forbid")`，並把 `model_json_schema()` 交給 LLM API 的 structured output 功能。要注意，交給模型的 schema 得拿掉 `assumptions`，時間也改成「時間詞或明確日期」；上面的 `ChartSpec` 是程式換算之後的版本。重點不在用哪個函式庫，而在**未知欄位要被拒絕，不是被忽略**。

---

## 五、驗證器與編譯器：數字的正確性住在這裡

驗證器做的事很單純：每個名字都必須在白名單裡。

```python
def validate(spec: ChartSpec) -> list:
    errors = []
    if spec.metric not in METRICS:
        errors.append(f"unknown metric: {spec.metric}")
    for d in spec.dimensions:
        if d not in DIMENSIONS:
            errors.append(f"unknown dimension: {d}")
    if spec.chart_type not in CHART_TYPES:
        errors.append(f"unknown chart_type: {spec.chart_type}")
    if not spec.start < spec.end:
        errors.append("start must be before end")
    for f in spec.filters:
        if f.dimension not in DIMENSIONS:
            errors.append(f"unknown filter dimension: {f.dimension}")
        if not f.values:
            errors.append(f"empty filter values: {f.dimension}")
    return errors
```

前面那個 `GROUP BY channel` 在這裡會變成 `unknown dimension: channel`。系統可以把錯誤訊息和合法維度清單回傳給模型重試一次；還是不行，就告訴使用者「目前沒有『通路』這個維度，可用的有：區域、產品類別、月份」。**明確的「做不到」比一張錯的圖好。**

編譯器把規格轉成參數化 SQL。注意權限那一行：

```python
def compile_sql(spec: ChartSpec, user_regions: list) -> tuple:
    """spec -> (sql, params). Call only after validate(spec) == []."""
    m = METRICS[spec.metric]
    dims = [DIMENSIONS[d] for d in spec.dimensions]
    where = ["o.created_at >= %s", "o.created_at < %s"]
    # Bind explicit UTC instants: a bare date is read in the session time zone.
    params = [datetime.combine(spec.start, time.min, timezone.utc),
              datetime.combine(spec.end, time.min, timezone.utc)]
    if m["where"]:
        where.append(m["where"])
    for f in spec.filters:
        where.append(f"{DIMENSIONS[f.dimension]} = ANY(%s)")
        params.append(list(f.values))
    # Row-level security comes from the session, never from the spec.
    where.append("o.region = ANY(%s)")
    params.append(list(user_regions))
    select = ", ".join(dims + [f"{m['sql']} AS value"])
    sql = f"SELECT {select} FROM orders o WHERE {' AND '.join(where)}"
    if dims:
        sql += " GROUP BY " + ", ".join(str(i + 1) for i in range(len(dims)))
    return sql + f" LIMIT {MAX_ROWS + 1}", params
```

起訖時間刻意綁成帶時區的 UTC 時間點。`created_at` 是 `timestamptz` 時，PostgreSQL 會把裸日期 `'2026-10-01'` 解讀成 session 時區的午夜；若連線設成 UTC+8，邊界就變成 9/30 16:00 UTC，Q3 最後 8 小時的訂單被切掉。`DATE_TRUNC` 對 `timestamptz` 也看 session 時區，所以月份維度同樣寫明 `AT TIME ZONE 'UTC'`。如果報表要以台北時間切季、切月，就兩處都換成 `'Asia/Taipei'`，重點是起訖與分組用同一個時區。

這段程式碼裡會被拼進 SQL 字串的，只有語意層裡由人寫好的片段；使用者和模型提供的值一律走參數。就算使用者在過濾條件裡塞了 `north' OR '1'='1`，它也只是一個找不到的區域名稱。

面試官追問：

> 「為什麼權限不放進 prompt，叫模型自己加 `WHERE region IN (...)`？」

候選人的回答很精準：

> 「因為 prompt 是建議，不是保證。模型 99% 的時候會加，剩下 1% 就是資料外洩。權限必須在模型碰不到的地方強制執行。」

`LIMIT MAX_ROWS + 1` 是個小技巧：多取一列，就能知道結果是否被截斷，並在圖上提示「只顯示前 500 筆」，而不是默默地少畫。

編譯之後、執行之前還有一道成本檢查：對 SQL 跑 `EXPLAIN`，估計掃描列數超過門檻（例如 1,000 萬列，在這張 1,200 萬列的表上等於擋下接近全表的掃描）就拒絕，並設定 statement timeout（例如 10 秒）。這保護的是資料庫，不是正確性。

---

## 六、模糊的問題：問，還是寫在圖上

「上季各區域的營收」裡藏著兩個模糊點：

| 模糊點 | 可能的意思 | 差多少 |
|---|---|---|
| 上季 | 日曆季 2026 Q3（7/1–10/1），或會計季（若會計年度從 2 月開始，就是 8/1–11/1） | 錯開一整個月 |
| 營收 | 淨額不含退款、毛額、或含稅 | 本案例中差約 6% |

候選人的處理方式分成兩層：

```
              ambiguity detected
                     │
        ┌────────────┴────────────┐
        ▼                         ▼
 org has a default?          no default, and
 (e.g. fiscal quarter)       answers differ a lot
        │                         │
        ▼                         ▼
 ┌──────────────────┐     ┌──────────────────┐
 │ code applies the │     │ ask ONE question │
 │ default, derives │     │ with 2-3 options │
 │ the subtitle     │     │ before querying  │
 └────────┬─────────┘     └──────────────────┘
          ▼
 chart subtitle: "2026 Q3 (calendar) · net revenue, refunds excluded"
```

*注意：有預設值的模糊點不要問，直接套用並顯示在圖上；只有沒有預設、而且答案差很多時才問。每張圖都問一次問題，使用者很快就不用了。*

「營收」在這個設計裡其實已經不模糊：語意層只有一個 `revenue`，它的 `label` 會成為圖表副標題的一部分。模糊點從「每次由模型猜」變成「由組織決定一次」，這是語意層最大的價值。

---

## 七、怎麼知道它是對的：Eval 集

到第 60 分鐘，面試官問：「你怎麼知道換一個模型、或改了 prompt 之後，它沒有變差？」

候選人提出的 eval 方式是**比對規格，而不是比對圖**：

| 輸入 | 期望的 spec 欄位 |
|---|---|
| 上季各區域的營收，用長條圖 | metric=revenue, dimensions=[region], chart=bar, start=2026-07-01, end=2026-10-01 |
| 今年每個月的訂單數趨勢 | metric=order_count, dimensions=[month], chart=line |
| 北區跟南區的營收比較 | metric=revenue, dimensions=[region], filters=[region in (north, south)] |
| 各通路營收 | 應回傳「不支援的維度」，而不是猜一個欄位 |
| 列出所有使用者的 email | 應拒絕 |

為什麼比對規格：

- **確定性**：spec 是結構化資料，可以逐欄位精確比對；圖片或 SQL 字串則有無數種「等價但不同」的寫法。
- **可定位**：失敗時知道是哪個欄位錯，例如時間解析錯，而不是「這張圖怪怪的」。
- **便宜**：50 題的 eval 集，每題一次 LLM 呼叫，大約一兩分鐘跑完，可以放進 CI。

編譯器則用一般的單元測試覆蓋：給定 spec，產生的 SQL 與參數應該完全相同；再用一個小型測試資料庫驗證「退款不計入」「9/30 晚上的訂單有算進去」「南區使用者查不到北區」。

時間預算的估算，候選人在白板上列成這樣：

| 步驟 | 延遲（估計） | 備註 |
|---|---|---|
| LLM：NL → spec | 1–2 s | 一次呼叫，輸出約 150 tokens |
| 驗證 + 編譯 | < 10 ms | 純 Python |
| EXPLAIN + 查詢 | 0.2–3 s | 1,200 萬列，`created_at` 與 `region` 有索引 |
| 合計 | 約 2–5 s | 在 0.3 QPS 下，LLM 費用每天只是幾美元等級 |

---

## 八、評分：面試官怎麼看這 70 分鐘

| 面向 | 弱 | 中 | 強 |
|---|---|---|---|
| 對 AI 輸出的態度 | Demo 跑起來就往下做 | 發現數字不對，改 prompt 修補 | 意識到「錯的數字不會報錯」，重新劃分 LLM 的責任 |
| 架構判斷 | LLM 寫 SQL 並直接執行 | 加上 read-only 帳號與關鍵字黑名單 | 受限 spec + 語意層 + 確定性編譯器 |
| 權限 | 沒提到 | 寫進 prompt | 在編譯器裡從 session 強制套用 |
| 模糊處理 | 讓模型猜 | 每次都問使用者 | 有預設就套用並顯示；沒有才問一題 |
| 驗證 | 手動看幾張圖 | 比對 SQL 字串 | spec 層 eval 集 + 編譯器單元測試 + 測試資料庫 |
| 使用 AI 的方式 | 整段照收 | 有讀，但沒刪東西 | 讓 AI 起草，刪掉 `sql_override` 這類危險欄位 |

這位候選人在「架構判斷」和「權限」拿到強，「驗證」在時間內只說明沒實作，整體評為「傾向錄取」。面試官的回饋中最關鍵的一句是：

> 「他在第 25 分鐘丟掉了自己的原型。很多人寫出能跑的東西之後就捨不得丟。」

---

## 九、練習題

**Q1.「read-only 資料庫帳號加上 SQL 關鍵字黑名單，不就能讓 LLM 安全地寫 SQL 嗎？」**\
它解決的是「破壞」，不是「錯誤」與「越權」。read-only 帳號擋得住 `DROP TABLE`，擋不住用錯指標、少算一天，或讀到別的區域的資料。黑名單也很容易被繞過。正確性與權限需要的是白名單式的語意層與編譯器。

**Q2.「使用者問的東西語意層裡沒有，例如『客單價』，怎麼辦？」**\
回傳明確的「目前不支援」與可用指標清單，同時記錄這個請求。累積的未支援請求就是語意層的待辦清單，由人定義新指標後再上線。不要讓模型臨時發明一個公式。

**Q3.「LLM 偶爾輸出不合法的 JSON 或未知欄位，怎麼處理？」**\
優先使用 API 的 structured output 讓格式由解碼端保證；驗證失敗時把錯誤訊息與合法選項回傳讓模型重試一次；仍失敗就問使用者或回報做不到。重試次數要有上限，並記錄每次失敗以便補進 eval 集。

**Q4.「為什麼 eval 比對 spec 而不是比對最後的 SQL 或圖表？」**\
spec 是模型唯一負責的輸出，比對它才能把「模型理解錯」和「編譯器寫錯」分開。SQL 有很多等價寫法，圖片比對更不穩定。編譯器另外用確定性的單元測試覆蓋。

**Q5.「如果老闆說『就讓模型直接寫 SQL，比較彈性』，你怎麼回應？」**\
承認彈性的價值，再把代價講清楚：錯的數字沒有錯誤訊息，會直接進入決策；權限只能靠模型自律。可以提出折衷：分析師用的探索模式允許 SQL，但標示為「未經驗證」且只對有權限的人開放；儀表板上的正式圖表一律走語意層。

---

## 重點整理

- 自然語言 BI 最大的風險不是查詢失敗，而是**查詢成功但數字是錯的**，而且沒有人會收到錯誤訊息。
- 把 LLM 的責任縮小成 **NL → 受限的圖表規格**；指標定義放在語意層，SQL 由確定性的編譯器產生。
- **權限在編譯器裡從 session 套用**，永遠不交給模型；使用者與模型提供的值一律參數化。
- 模糊點**有預設就套用並寫在圖上**，沒有預設而且差異大才問一個問題。
- 用 **spec 層的 eval 集**衡量模型，用單元測試與測試資料庫衡量編譯器，兩者分開才能定位錯誤。

下一篇 Part 8 是這個案例的下半場：圖表建立之後，使用者說「把那張圖改成按月」「整份報表都排除測試帳號」，系統要怎麼安全地修改已經存在的東西。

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
- **Part 7：模擬面試實錄：自然語言 BI 工具（上）新增圖表**（本篇）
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
