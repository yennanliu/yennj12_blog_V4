---
title: "AI Coding 面試準備 - Part 9 - 模擬面試實錄：審查 AI 寫的 PR"
date: 2026-12-02T17:00:00+08:00
draft: false
description: "一場 45 分鐘的模擬面試：審查 Agent 寫的金流 webhook 與訂單分頁 PR，依影響範圍排出審查順序，寫出附上失敗測試的審查意見。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "Code Review", "Idempotency", "Webhooks", "Pagination"]
authors: ["yen"]
readTime: "14 min"
weight: 9
series: ["ai-coding-interview-prep"]
---

> 多數候選人審 PR 是從第一行讀到最後一行，邊讀邊挑命名和格式。\
> 厲害的候選人先讀 PR 描述，把它當成一張待驗證的宣稱清單，再先讀測試。\
> 然後依影響範圍排序：錢、身分驗證、資料，最後才是風格。\
> 這一關考的不是你能找到多少問題，而是你先找到哪一個。

這是「模擬面試實錄」的第四場。前幾篇講的是自己帶著 AI 寫程式，這一場反過來：程式碼已經寫好了，作者是一個 coding Agent，你的工作是審查它。[Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/) 把輸出分成「宣稱 / 展示 / 已驗證」三類，[Part 2](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/) 說明依影響範圍決定要爬到驗證階梯的哪一階。這場面試就是把這兩件事在 45 分鐘內實際做一次。

本篇的論點：**審查 AI 寫的 PR，順序比數量重要：先把描述當成宣稱、先讀測試、依影響範圍排序，而每一則阻擋合併的意見都要附上一個在修正前會失敗的測試。**

---

## 一、題目與規則

面試官開場：

> 「這是一個 Agent 開的 PR，它在我們的電商後端加了兩個東西：金流服務商的付款成功 webhook，和『我的訂單』分頁 API。你有 45 分鐘審查它。可以用 AI 助手，可以在本地跑測試。最後請告訴我：能不能合併？如果不能，你會留哪些意見？」

PR 描述是這樣寫的：

```text
feat: payment webhook + paginated order list

- Adds POST /webhooks/payments: verifies HMAC signature, credits the
  user's wallet on payment.succeeded.
- Handles provider retries: duplicate events are detected and ignored.
- Adds GET /orders with page/page_size pagination.
- All tests pass (12 passed). Robust error handling included.
```

讀起來很完整：有簽章驗證、有處理重試、有測試、有錯誤處理。這正是 Part 1 說的「流暢是預設值」。每一條都是宣稱，還沒有一條被證明。

```
 PR description (claims)              Evidence you need
 ┌──────────────────────────────┐     ┌──────────────────────────────────┐
 │ "verifies HMAC signature"    │────▶│ test: bad / missing sig -> 401   │
 │ "handles provider retries"   │────▶│ test: same event x2, concurrent  │
 │ "paginated order list"       │────▶│ test: insert between pages       │
 │ "all tests pass (12)"        │────▶│ which 12? what do they assert?   │
 │ "robust error handling"      │────▶│ test: DB failure -> non-2xx      │
 └──────────────────────────────┘     └──────────────────────────────────┘
```

*注意：右欄是候選人在讀任何一行實作之前，先在筆記上寫下的東西。審查的目標，就是把左欄的每一條移到右欄，或證明它移不過去。*

---

## 二、實際的 diff

為了篇幅，下面只列出關鍵部分。這個專案的 `db.execute` helper 每次呼叫都會自動 commit。

```python
# api/webhooks.py
@router.post("/webhooks/payments")
async def payment_webhook(request: Request):
    body = await request.body()
    sig = request.headers.get("X-Signature", "")
    expected = hmac.new(WEBHOOK_SECRET, body, hashlib.sha256).hexdigest()
    if sig != expected:
        return Response(status_code=401)

    event = json.loads(body)
    try:
        if event["type"] == "payment.succeeded":
            d = event["data"]
            exists = db.fetchone(
                "SELECT 1 FROM payments WHERE event_id = ?", (event["id"],))
            if not exists:
                db.execute(
                    "INSERT INTO payments (event_id, order_id, amount_cents) "
                    "VALUES (?, ?, ?)", (event["id"], d["order_id"], d["amount_cents"]))
                db.execute(
                    "UPDATE wallets SET balance_cents = balance_cents + ? "
                    "WHERE user_id = ?", (d["amount_cents"], d["user_id"]))
    except Exception:
        pass
    return {"ok": True}

# api/orders.py
@router.get("/orders")
def list_orders(user: User = Depends(current_user), page: int = 1, page_size: int = 20):
    offset = (page - 1) * page_size
    return db.fetchall(
        "SELECT * FROM orders WHERE user_id = ? "
        "ORDER BY created_at DESC LIMIT ? OFFSET ?", (user.id, page_size, offset))

# tests/test_webhooks.py
def test_webhook_retry_is_ignored(client, mock_db):
    mock_db.fetchone.return_value = None
    r1 = client.post("/webhooks/payments", **signed(EVENT))
    r2 = client.post("/webhooks/payments", **signed(EVENT))
    assert r1.status_code in (200, 500)
    assert mock_db.execute.called
```

先別往下讀。試著自己找找看，這段 diff 裡有幾個會讓公司賠錢的問題。

---

## 三、時間軸：候選人怎麼用這 45 分鐘

以下是一位表現「強」的候選人的實際節奏。

| 時間 | 在做什麼 | 產出 |
|---|---|---|
| 0–3 分 | 聽題、問兩個問題 | 確認服務商是 at-least-once 投遞、逾時 10 秒會重送 |
| 3–7 分 | 讀 PR 描述 | 五條宣稱，各自對應「需要什麼證據」 |
| 7–14 分 | **先讀測試**，再讀實作 | 發現重試測試證明不了任何事 |
| 14–28 分 | 依影響範圍讀 diff，搭配 AI 做定點提問 | 四個阻擋合併的問題 |
| 28–38 分 | 寫審查意見，附上失敗測試 | 4 則 blocking、2 則 non-blocking |
| 38–45 分 | 跑修正版、回答追問 | 修正版通過新測試 |

開頭的兩個問題很關鍵：

> 候選人：「服務商的投遞保證是什麼？逾時多久會重送？」\
> 面試官：「at-least-once，10 秒沒收到 2xx 就重送，最多重試 3 天。」

這個答案直接決定了審查的重心：**同一個事件一定會被送來不只一次，而且可能同時送來。** 處理重試不再是加分項，而是正確性的一部分。

---

## 四、先讀測試：12 個通過的測試證明了什麼

候選人在讀 `webhooks.py` 之前，先打開了 `test_webhooks.py`。

> 候選人：「描述說處理了重試。對應的測試是 `test_webhook_retry_is_ignored`，我想先看它到底斷言了什麼。」

逐行讀下去：

- `mock_db.fetchone.return_value = None`：資料庫被 mock 掉了，而且**永遠**回傳「沒有這筆」。第二次投遞也看不到第一次寫入的資料，所以這個測試根本沒有測到「重複事件被忽略」。
- `assert r1.status_code in (200, 500)`：一個接受 500 的斷言，等於沒有斷言。這是 Part 1 說的「對測試動手腳」：測試被放寬到怎樣都會過。
- `assert mock_db.execute.called`：只證明有寫入，沒證明只寫了一次。如果去數呼叫次數，答案會是 4 次：兩次投遞各一次 INSERT、一次 UPDATE。

> 面試官：「所以這個測試是錯的？」\
> 候選人：「它不是錯，是空的。它在任何實作下都會通過，包括完全沒有去重的實作。我會把這個測試當作不存在，所以『處理了重試』這條宣稱目前沒有證據。」

這一步花了 7 分鐘，但它決定了接下來的閱讀重點：**有測試覆蓋的地方可以讀快一點，沒有真正覆蓋的地方要讀兩遍。**

---

## 五、依影響範圍排序，搭配 AI 定點提問

候選人把 diff 的每一塊依影響範圍排序（見 Part 2 第三節）：

```
 Blast radius (review in this order)

 ┌───────────────────────┐  wrong = money lost or duplicated,
 │ 1. MONEY   wallet +=  │  silent, hard to claw back
 ├───────────────────────┤
 │ 2. AUTH    signature  │  wrong = anyone can mint money
 ├───────────────────────┤
 │ 3. DATA    pagination │  wrong = users see dupes / miss orders
 ├───────────────────────┤
 │ 4. STYLE   names, SQL │  wrong = harder to read
 │            SELECT *   │
 └───────────────────────┘
```

*注意：風格放在最後不是因為不重要，而是因為 45 分鐘只夠看完前三層。弱的候選人通常把大部分時間花在第四層。*

### 怎麼用 AI 幫忙審查

候選人沒有把整個 diff 丟給 AI 說「幫我 review」。那樣會得到一份平均分配注意力的清單，而且容易被那段很有自信的 PR 描述帶著走。候選人問的是有明確答案的定點問題，而且開了一個**沒有 PR 描述**的新 session：

> 候選人的 prompt：「下面是一個 webhook handler，服務商是 at-least-once 投遞，同一事件可能並行送達兩次。列出每一個重送可能讓錢被加兩次、或一次都沒加到的執行路徑。每一條都給出兩個請求的交錯順序。」

AI 回答了兩條路徑，候選人逐一確認：

1. **check-then-insert 競態**：兩個請求都先執行 `SELECT`、都看到「不存在」，然後都 INSERT、都加錢。AI 給的交錯順序是對的。
2. **寫入一半失敗**：INSERT 已經自動 commit，UPDATE 失敗，例外被 `except Exception: pass` 吞掉，回傳 200。服務商不會重送，而且就算重送，`SELECT` 也會看到事件已存在而直接跳過。**這筆錢永遠不會進帳。**

AI 也列了第三條：「`json.loads` 失敗會回傳 500」。候選人看了一下，指出 `json.loads` 在 `try` 外面，所以確實會 500，而 500 會讓服務商重送，這反而是對的行為。這條被駁回。

> 面試官：「你怎麼知道 AI 說的競態是真的，而不是它猜的？」\
> 候選人：「我不知道，所以要寫一個測試讓兩個請求在 SELECT 之後停住，再一起往下走。如果餘額變成兩倍，就是真的。」

候選人在本地用 sqlite 和兩個 thread 跑了這個重現，一筆 5,000 分的付款，餘額變成 10,000。依序送兩次則是正確的 5,000，這也解釋了為什麼一般的手動測試看不出來。

### 簽章與分頁

第二層和第三層，候選人自己讀就夠了：

- **簽章比對用 `!=`**：一般字串比較遇到第一個不同的字元就回傳，比較時間會洩漏「前面猜對了幾個字元」。應該改用 `hmac.compare_digest`。另外沒有檢查時間戳，舊的合法請求可以被重放。
- **`ORDER BY created_at` 不唯一**：批次匯入的訂單常常在同一秒建立。排序有平手時，資料庫沒有義務每次回傳相同的順序，所以 `OFFSET` 分頁可能在不同頁重複顯示或漏掉同一筆。
- **使用者翻頁時有新訂單進來**：所有資料往後推一格，第 2 頁的第一筆就是第 1 頁的最後一筆。

候選人在本地用 6 筆訂單重現了最後一點：讀完第 1 頁 `[6, 3]` 之後插入一筆新訂單，第 2 頁回傳 `[3, 4]`，訂單 3 出現了兩次。

---

## 六、寫出來的審查意見

在面試裡，審查意見的品質和找到 bug 一樣重要。每一則 blocking 意見都包含三件事：**問題、會造成什麼後果、一個修正前會失敗的測試。**

**🔴 Blocking 1：重送會重複入帳（`webhooks.py` 的 SELECT → INSERT）**

> check-then-insert 在並行投遞下有競態：兩個請求都看到事件不存在，都會加錢。服務商是 at-least-once、10 秒沒收到 2xx 就重送，所以只要 handler 在高峰時偶爾超過 10 秒，重送就會和還沒做完的第一次並行。假設每天 2 萬筆付款、0.5% 遇到並行重送、平均 1,500 元，就是每天約 15 萬元的重複入帳。\
> 修正：`payments.event_id` 加 UNIQUE constraint，用 `INSERT ... ON CONFLICT DO NOTHING`，依 rowcount 判斷是否為重複事件。\
> 測試：兩個 thread 送同一個事件、在 SELECT 後同步，斷言餘額只增加一次。目前的程式碼會失敗。

**🔴 Blocking 2：寫入一半失敗會吞掉例外，錢永遠不會進帳**

> INSERT 和 UPDATE 不在同一個 transaction，而 `except Exception: pass` 讓任何錯誤都回傳 200。UPDATE 失敗時，事件被記錄為已處理、錢沒加、服務商也不會重送。\
> 修正：兩個寫入放在同一個 transaction；資料庫錯誤讓它往外丟，回傳 5xx 讓服務商重送；格式錯誤的事件回傳 400。\
> 測試：讓 `wallets` 的 UPDATE 失敗，斷言回應不是 2xx 且 `payments` 沒有新資料列。

**🔴 Blocking 3：重試測試在任何實作下都會通過**

> `test_webhook_retry_is_ignored` mock 掉了資料庫且永遠回傳 None，斷言又接受 500。請改用真的測試資料庫，並把 Blocking 1、2 的測試加進來。描述中的「all tests pass」目前不能當作重試處理正確的證據。

**🔴 Blocking 4：簽章比對不是常數時間，也沒有防重放**

> 改用 `hmac.compare_digest`。時間戳的容許範圍要配合服務商的重試策略：如果每次重送都用新的時間戳重新簽章，就可以拒絕超過 5 分鐘的事件；如果重送沿用原本的時間戳，5 分鐘的窗口會把三天內的重試全部擋掉，故障恢復後錢永遠進不來。這時防重放改靠 `event_id` 去重，時間戳只用來拒絕超過重試期限（3 天）的事件。請先查服務商文件確認是哪一種。\
> 測試：錯誤簽章、缺少簽章、超過容許範圍的時間戳都回傳 401。

**🟡 Non-blocking 5：分頁改用 keyset**

> `ORDER BY created_at` 不唯一，加上翻頁時有新訂單，會重複或漏掉資料。建議改成 `ORDER BY created_at DESC, id DESC`，用 `(created_at, id)` 當 cursor。如果這個 API 已經有外部使用者，可以先加 `id` 當排序的第二個鍵，讓同一時間戳的順序固定下來；但這只解決排序不確定，翻頁期間有新訂單時 OFFSET 仍然會位移、照樣重複。真正的修正是 cursor，可以另開一個 PR。

**🟡 Non-blocking 6：`SELECT *` 與入帳金額的來源**

> `SELECT *` 會把之後新增的內部欄位也回傳出去，建議明列欄位。另外入帳金額直接取自 webhook payload，建議和訂單金額比對，不一致就告警。這可以另開 issue。

> 面試官：「分頁的問題會讓使用者看到重複的訂單，為什麼不是 blocking？」\
> 候選人：「它錯了會讓畫面很怪，但不會讓錢錯，也能在下一個版本修好，不留後遺症。前四個合併之後錯的是帳，要人工對帳才救得回來。如果團隊的標準是『已知 bug 不合併』，我也可以把它改成 blocking，但我會先講清楚這個判斷。」

---

## 七、修正版，以及它怎麼被驗證

候選人在最後 7 分鐘寫出修正版的 handler，抽成一個不依賴框架的函式，方便直接測試：

```python
def handle_payment_event(conn, body: bytes, signature: str) -> int:
    expected = hmac.new(WEBHOOK_SECRET, body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(signature.encode(), expected.encode()):
        return 401
    try:
        event = json.loads(body)
        event_id, kind = event["id"], event["type"]
        if kind != "payment.succeeded":
            return 200                      # not ours: ack so it stops retrying
        d = event["data"]
        order_id, user_id, amount = d["order_id"], d["user_id"], d["amount_cents"]
    except (ValueError, KeyError, TypeError):
        return 400                          # malformed: say so, do not swallow
    if type(amount) is not int or not 0 < amount <= MAX_PAYMENT_CENTS:
        return 400                          # no negatives, no 12.9 silently -> 12
    with conn:                              # one transaction: both writes or neither
        cur = conn.execute(
            "INSERT INTO payments (event_id, order_id, amount_cents) VALUES (?, ?, ?) "
            "ON CONFLICT (event_id) DO NOTHING",
            (event_id, order_id, amount))
        if cur.rowcount == 0:
            return 200                      # duplicate delivery: already applied
        cur = conn.execute(
            "UPDATE wallets SET balance_cents = balance_cents + ? WHERE user_id = ?",
            (amount, user_id))
        if cur.rowcount != 1:               # no wallet: roll back, let it retry
            raise LookupError(f"no wallet for user {user_id}")
    return 200                              # DB errors propagate -> 5xx -> provider retries
```

（時間戳驗證依服務商的簽章格式而定，這裡省略。）

分頁改成 keyset：

```python
def list_orders(conn, user_id, cursor=None, limit=20):
    if cursor is None:
        rows = conn.execute(
            "SELECT id, created_at, total_cents FROM orders WHERE user_id = ? "
            "ORDER BY created_at DESC, id DESC LIMIT ?", (user_id, limit)).fetchall()
    else:
        last_created_at, last_id = cursor
        rows = conn.execute(
            "SELECT id, created_at, total_cents FROM orders WHERE user_id = ? "
            "AND (created_at, id) < (?, ?) "
            "ORDER BY created_at DESC, id DESC LIMIT ?",
            (user_id, last_created_at, last_id, limit)).fetchall()
    next_cursor = (rows[-1][1], rows[-1][0]) if rows else None
    return rows, next_cursor
```

驗證結果。前幾列是先在原本的程式碼上重現 bug，再在修正版上通過；簽章那一列原本就回傳 401，是防止之後退化的回歸測試：

| 測試 | 原本的程式碼 | 修正版 |
|---|---|---|
| 同一事件並行送達（原本：2 次，在 SELECT 後同步；修正版：10 次） | 餘額 10,000（重複入帳） | 全部回傳 200，餘額 5,000 |
| UPDATE 失敗 | 回傳 200，`payments` 多 1 筆，重送後餘額仍是 0 | 拋出例外（→ 5xx），`payments` 0 筆 |
| 錯誤簽章 / 非 ASCII 簽章 | 401 / 401 | 401 / 401 |
| 格式錯誤的事件 | 例外被吞掉，回傳 200 | 400 |
| 金額為 -500 或 12.9 | 錢包被扣 500／入帳 12.9 分 | 400，`payments` 0 筆 |
| 使用者沒有錢包 | 回傳 200，事件被記錄，錢消失 | 拋出例外（→ 5xx），`payments` 0 筆 |
| 讀完第 1 頁後插入新訂單 | 第 2 頁重複出現第 1 頁的訂單 | 6 筆全部出現一次，無重複 |

兩點補充：

- **為什麼用 `rowcount` 而不是先 SELECT？** 去重的判斷必須和寫入是同一個原子操作。UNIQUE constraint 讓資料庫保證「只有一個 INSERT 會成功」，應用程式只要讀結果。
- **為什麼 `compare_digest` 前要 `.encode()`？** 它比較 `str` 時只接受 ASCII，攻擊者送一個非 ASCII 的簽章就會拋出 `TypeError`。比較 bytes 就沒有這個問題。這是候選人跑測試時才發現的，AI 的第一版沒有處理。

---

## 八、評分標準

| 面向 | 弱 | 中 | 強 |
|---|---|---|---|
| 讀 PR 描述 | 當成事實接受 | 心裡打折扣 | 列成宣稱清單，每條對應需要的證據 |
| 讀測試 | 看到「12 passed」就跳過 | 讀了但沒發現測試是空的 | 先讀測試，指出 mock 和放寬的斷言讓它永遠會過 |
| 排序 | 從第一行讀到最後一行，花 15 分鐘在命名 | 找到競態，但最後才講 | 先講錢和簽章，風格放最後或略過 |
| 使用 AI | 「幫我 review 這個 PR」，照抄結果 | 定點提問，但沒驗證回答 | 定點提問、用新 session、逐條確認並駁回錯的那條 |
| 審查意見 | 「這裡好像有 race condition」 | 指出問題與修法 | 問題 + 後果（附數字假設）+ 一個修正前會失敗的測試 |
| 判斷 | 全部 blocking 或全部放行 | 有分級但說不出理由 | 用「出錯後能不能復原」區分 blocking，並說明可以調整 |

面試官事後的筆記裡，最有份量的一句是：「候選人在讀實作之前就知道哪條宣稱沒有證據。」

---

## 九、練習題

**Q1.「PR 描述寫『all tests pass』，你會怎麼處理這句話？」**\
當成宣稱，不當成證據。先看是哪些測試、斷言了什麼、有沒有 mock 掉要測的東西、斷言是否放寬到怎樣都會過。最快的檢查是把實作改壞，看測試會不會變紅。

**Q2.「為什麼 check-then-insert 在單元測試裡看不出問題？」**\
依序送兩次時，第二次的 SELECT 看得到第一次的 INSERT，所以結果正確。問題只在並行時出現：兩個請求都在對方 INSERT 之前做完 SELECT。要重現就得控制交錯順序，例如用 barrier 讓兩個 thread 在 SELECT 之後同步。正解是讓資料庫用 UNIQUE constraint 保證唯一。

**Q3.「`except Exception: pass` 在 webhook 裡為什麼特別危險？」**\
回傳 2xx 對服務商的意思是「我處理好了，不用再送」。吞掉例外並回傳 200，等於把一個可以自動重試的暫時性錯誤，變成永久的資料遺失。webhook 應該在格式錯誤時回 400、暫時性錯誤回 5xx，讓重試機制發揮作用。

**Q4.「你會怎麼用 AI 幫你審查這個 PR？」**\
開一個看不到 PR 描述的新 session，問有明確答案的定點問題，例如「列出每一條重送會讓錢加兩次的路徑，並給出交錯順序」。把回答當成待驗證的假設，逐條用測試確認，錯的就駁回。不要用它來核准 PR。

**Q5.「OFFSET 分頁什麼時候是可以接受的？」**\
資料量小、資料很少變動、排序鍵唯一，而且使用者需要跳到任意頁碼，例如後台管理表格。只要排序鍵可能平手、或使用者翻頁時資料會新增刪除，就應該至少加上唯一的第二排序鍵，資料量大時改用 keyset。

---

## 重點整理

- **PR 描述是宣稱清單**，不是摘要。每一條都要對應一個證據，找不到證據的就是審查重點。
- **先讀測試再讀實作。** mock 掉被測對象、放寬斷言的測試，在任何實作下都會通過，必須當作不存在。
- **依影響範圍排序**：錢 > 身分驗證 > 資料 > 風格。45 分鐘不夠看完全部，順序決定你找到的是哪些問題。
- **用 AI 做定點提問**，開新 session、問有明確答案的問題，再用測試逐條確認。
- **每一則 blocking 意見都附上修正前會失敗的測試**，並用「出錯後能不能復原」決定是不是 blocking。

下一篇 Part 10 是最後一場模擬面試：帶著 Agent 進入一個陌生的 codebase 除錯。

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
- **Part 9：模擬面試實錄：審查 AI 寫的 PR**（本篇）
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
