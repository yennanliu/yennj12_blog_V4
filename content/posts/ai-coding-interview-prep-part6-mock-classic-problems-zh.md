---
title: "AI Coding 面試準備 - Part 6 - 模擬面試實錄：經典題"
date: 2026-12-02T14:00:00+08:00
draft: false
description: "一場允許使用 AI 的 50 分鐘模擬面試實錄：帶 TTL 的 LRU Cache 與 Rate Limiter，AI 初稿裡藏了哪些 bug、強弱候選人各自怎麼處理，以及面試官的評分筆記。"
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "LRU Cache", "Rate Limiting", "Concurrency", "Testing"]
authors: ["yen"]
readTime: "14 min"
weight: 6
series: ["ai-coding-interview-prep"]
---

> 多數候選人以為允許用 AI，經典題就變簡單了：貼上題目、拿到答案、交卷。\
> 但 LRU Cache 的標準寫法，模型早就背得滾瓜爛熟，面試官不會只考你拿不拿得到它。\
> 真正被考的是那幾行「看起來跟標準寫法一模一樣」卻不一樣的地方。\
> 誰先寫好測試，誰就能在面試官開口前把它們找出來。

前五篇講的是能力本身：[理解輸出](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/)、[檢查品質](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/)、[協作循環](/posts/ai-coding-interview-prep-part3-working-with-llms-zh/)、[改善結果](/posts/ai-coding-interview-prep-part4-improving-results-zh/)、[撰寫規格](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/)。從這篇開始的 Part 6 到 Part 10，是把這些能力放進真實的模擬面試裡，一場一場拆解。

這一場是最常見的形式：**經典題 + 允許使用 AI 助手**。題目是帶 TTL 的 LRU Cache，最後 15 分鐘加考一題 Rate Limiter。

本篇的論點：**經典題允許用 AI 時，考點從「你寫不寫得出來」移到「你能不能證明它和題目要求一致」；最快的證明方式，是在看 AI 程式碼之前先寫好測試。**

---

## 一、題目：面試官怎麼開場

面試官貼上題目，然後說了一句很關鍵的話：

> 「你可以用任何 AI 工具。我比較在意你怎麼確定它是對的。」

```
Implement TTLCache(capacity, ttl_seconds):
  - get(key)        -> value, or None if missing / expired
  - put(key, value) -> insert or update; resets that key's TTL
  - When full, evict the least recently used entry
  - Must be safe to call from multiple threads
```

題目刻意留了幾個模糊處。在這場面試裡，候選人問了哪些、沒問哪些，本身就是評分項目：

| 模糊之處 | 強的候選人問的問題 | 面試官的回答 |
|---|---|---|
| `get` 會不會延長 TTL？ | 「TTL 從最後一次寫入算，還是最後一次讀取？」 | 從最後一次 `put` 算 |
| 過期但還沒清掉的項目佔不佔容量？ | 「滿了的時候，如果有過期的項目，應該先清它嗎？」 | 應該，過期項目不能擠掉還有效的項目 |
| 時間來源 | 「我可以把 clock 注入進來方便測試嗎？」 | 可以 |
| 規模 | 「大概多大？讀寫比？」 | 容量約 10 萬筆，讀寫比約 20:1 |

第二列是整場面試的伏筆。沒問到的候選人，後面幾乎都會漏掉一個 bug。

---

## 二、50 分鐘的時間軸

下面是一位最後拿到「強」評分的候選人實際的時間分配。

```
 min  0     5        12   15          28      33              47   50
      |-----|--------|----|-----------|-------|---------------|----|
      clarify tests   ask  review+fix  concur-  rate limiter   wrap
              first   AI   (5 bugs)    rency    (case 2)        up
                                       talk
```

*注意：前 12 分鐘一行 cache 程式碼都還沒出現。這不是浪費時間：第 15 到 28 分鐘能這麼快找出五個 bug，其中四個靠的就是前面寫好的測試。*

對照一位評分「弱」的候選人：第 1 分鐘就把題目整段貼給 AI，第 3 分鐘拿到程式碼，接下來 20 分鐘都在「讀起來沒問題」和面試官提示的 bug 之間來回修補。

---

## 三、先寫測試：第 5 到 12 分鐘

強的候選人先跟面試官說：「我先把剛剛確認的規則寫成測試，再請 AI 寫實作。」然後寫了這些：

```python
class FakeClock:
    def __init__(self): self.t = 1000.0
    def __call__(self): return self.t

def test_get_refreshes_recency():
    c = TTLCache(2, 60, clock=FakeClock())
    c.put("a", 1); c.put("b", 2)
    c.get("a")                 # a is now most recently used
    c.put("c", 3)              # should evict b, not a
    assert c.get("a") == 1 and c.get("b") is None

def test_update_moves_key_to_end():
    c = TTLCache(2, 60, clock=FakeClock())
    c.put("a", 1); c.put("b", 2); c.put("a", 9); c.put("c", 3)
    assert c.get("a") == 9 and c.get("b") is None

def test_expired_entry_does_not_evict_live_one():
    clk = FakeClock()
    c = TTLCache(2, 60, clock=clk)
    clk.t = 0;  c.put("x", 1)
    clk.t = 50; c.put("y", 2)
    clk.t = 55; c.get("x")     # order is now y, x
    clk.t = 61; c.put("z", 3)  # x has expired; y is still live
    assert c.get("y") == 2 and c.get("z") == 3

def test_expires_exactly_at_ttl():
    clk = FakeClock()
    c = TTLCache(2, 60, clock=clk); c.put("a", 1)
    clk.t += 59.9; assert c.get("a") == 1
    clk.t += 0.1;  assert c.get("a") is None
```

面試官在這裡插話：「為什麼不直接用 `time.sleep` 測過期？」

候選人：「一個 60 秒 TTL 的測試不能真的等 60 秒。注入 clock 讓測試變成確定性的，也能精準測到邊界那一刻。」

第三個測試是重點。它不是憑空想出來的，而是把第一節第二個問題的答案，**翻譯成一個會讓天真實作失敗的具體情境**：讓已過期的 `x` 排在後面、還有效的 `y` 排在前面。

---

## 四、AI 的初稿：第 12 到 15 分鐘

候選人給 AI 的 prompt：

> 「用 Python 實作 `TTLCache(capacity, ttl, clock=time.monotonic)`。規則：get 不延長 TTL；put 會重設 TTL 並視為最近使用；過期項目不能佔容量、不能擠掉有效項目；要 thread-safe。先別寫程式，列出你打算用的資料結構和每個操作的時間複雜度。」

這是 Part 3 講的「先要計畫，再要程式碼」。不過為了看清楚 AI 的預設傾向，我們先看同一題**只貼原始題目**時，AI 給出的初稿（弱的候選人拿到的就是這份）：

```python
import time
from collections import OrderedDict
from threading import Lock

class TTLCache:
    def __init__(self, capacity, ttl):
        self.capacity = capacity
        self.ttl = ttl
        self.data = OrderedDict()
        self.lock = Lock()

    def get(self, key):
        if key not in self.data:
            return None
        value, expires_at = self.data[key]
        if time.time() > expires_at:
            del self.data[key]
            return None
        return value

    def put(self, key, value):
        with self.lock:
            self.data[key] = (value, time.time() + self.ttl)
        if len(self.data) > self.capacity:
            self.data.popitem(last=False)
```

它乾淨、簡短，結構跟教科書一樣：`OrderedDict`、`popitem(last=False)`、一把 lock。這正是 Part 1 說的「看似合理」：形狀完全正確，細節逐一走樣。

---

## 五、逐一抓 bug：第 15 到 28 分鐘

候選人先替初稿補上 `clock` 參數（把 `time.time()` 換成 `self.clock()`，不改任何邏輯），再把測試跑在上面：四個測試掛了三個。下表是這段 review 的完整紀錄，最後一欄是「怎麼抓到的」，這一欄才是面試官在記的東西。

| # | Bug | 後果 | 怎麼抓到的 |
|---|---|---|---|
| 1 | `get` 沒有 `move_to_end` | 實際上是 FIFO，不是 LRU；熱門 key 照樣被淘汰 | `test_get_refreshes_recency` 失敗 |
| 2 | 對已存在的 key `put`，`OrderedDict` 不會改變它的位置 | 剛更新的 key 反而最先被淘汰 | `test_update_moves_key_to_end` 失敗 |
| 3 | 淘汰時只看最舊的位置，不管過期 | 已過期的項目佔著位子，有效項目被擠掉 | 修好 1、2 之後，`test_expired_entry_does_not_evict_live_one` 才失敗 |
| 4 | `get` 完全沒上鎖；`put` 的淘汰在 lock 外面 | check-then-act 競態，資料結構可能不一致 | 讀程式碼，不是靠測試 |
| 5 | `time.time()` 而不是 `time.monotonic()`；`>` 而不是 `>=` | 系統校時（NTP）往回調時，項目會「復活」；邊界多活一刻 | `test_expires_exactly_at_ttl` 失敗 + 讀程式碼 |

第 3 個 bug 值得多說。在這個測試的情境裡（每個 key 只寫入一次），它其實被第 1 個 bug **遮住了**：既然 `get` 不改順序，最舊的位置剛好就是最早寫入、最早過期的項目，看起來沒事。（如果同一個 key 被重複寫入，第 2 個 bug 會讓它留在原位、卻拿到新的過期時間，這個巧合就不成立了。）修好 LRU 順序之後，「最久沒用」和「最早過期」不再是同一個 key，bug 才浮現。只靠讀程式碼的人，很少看得出這一層。

第 4 個 bug，候選人說了一段面試官特別記下來的話：

> 「我用 8 個 thread 各跑 20 萬次 get/put，在一般的 CPython 上一個錯也沒跑出來，因為 GIL 讓單一個 `OrderedDict` 操作剛好是原子的。但這不代表它是安全的：等一下我會改成兩個資料結構，一次更新要動兩個地方，沒有 lock 就一定會不一致。在 free-threaded 的 Python 上，連單一結構都不保證。」

這段話的價值在於**誠實說明測試的極限**。並行 bug 是 Part 2 驗證階梯裡「測試通過不代表正確」的典型例子。

### 修正後的版本

過期處理有個效能陷阱：如果每次滿了就掃一遍找過期項目，10 萬筆容量下每次 `put` 都是 O(n)。候選人注意到一個性質：**所有項目的 TTL 都一樣，而且只有 `put` 會重設**，所以只要時鐘不會倒退，「寫入順序」就等於「過期順序」。預設的 `time.monotonic()` 保證這一點；如果注入的測試時鐘可能倒退，這個假設就破了，得改用依過期時間排序的結構（例如 heap）。多維護一個按寫入順序排列的 `OrderedDict`，過期的項目一定在它的最前面。

```
  _lru     (recency order)      _expiry  (write order == expiry order)
 ┌─────┬─────┬─────┬─────┐     ┌─────┬─────┬─────┬─────┐
 │  y  │  w  │  z  │  x  │     │  x  │  y  │  w  │  z  │
 └──┬──┴─────┴─────┴─────┘     └──┬──┴─────┴─────┴─────┘
    │                             │
    evict here when full          purge from here while expired
    (least recently used)         (O(1) amortized per put)
```

*注意：兩個結構存的是同一組 key、不同的順序。任何刪除都必須同時動兩邊，這就是 lock 不能省的原因。*

```python
class TTLCache:
    def __init__(self, capacity, ttl, clock=time.monotonic):
        if capacity <= 0:
            raise ValueError("capacity must be positive")
        self.capacity, self.ttl, self._clock = capacity, ttl, clock
        self._lru = OrderedDict()     # key -> value, least recently used first
        self._expiry = OrderedDict()  # key -> expires_at, earliest expiry first
        self._lock = Lock()

    def get(self, key, default=None):
        with self._lock:
            if key not in self._lru:
                return default
            if self._clock() >= self._expiry[key]:
                self._delete(key)
                return default
            self._lru.move_to_end(key)
            return self._lru[key]

    def put(self, key, value):
        with self._lock:
            now = self._clock()
            self._lru[key] = value
            self._lru.move_to_end(key)
            self._expiry[key] = now + self.ttl
            self._expiry.move_to_end(key)
            # Uniform TTL: write order == expiry order, so expired keys are at the front.
            while self._expiry and next(iter(self._expiry.values())) <= now:
                self._delete(next(iter(self._expiry)))
            while len(self._lru) > self.capacity:
                self._delete(next(iter(self._lru)))

    def _delete(self, key):
        del self._lru[key]
        del self._expiry[key]
```

四個測試全過，8 thread 的壓力測試結束時 `len(_lru) == len(_expiry)` 且不超過容量。

---

## 六、並行與規模：第 28 到 33 分鐘

面試官接著問：「讀寫比 20:1，一把全域 lock 會不會是瓶頸？」

強的候選人沒有直接說「會，改用 read-write lock」，而是先估算：

- 一般情況下，每次操作在 lock 內只做幾次 dict 操作，粗估 1 µs 以內。例外是過期清理：如果 10 萬筆同時過期，下一次 `put` 會在 lock 內一口氣刪掉 10 萬筆，其他執行緒要等上數十毫秒。攤提成本低，不代表每一次都短；若這種停頓不能接受，就限制每次 `put` 最多清 N 筆，剩下的留給下一次或背景清理。
- 以每次 1 µs 計，一把 lock 的理論上限約是每秒百萬次操作，以單一 process 來說通常夠用。
- 而且 LRU 的 `get` 也會**改變順序**，本質上是寫入，read-write lock 幫不上忙。

真的不夠時，再談 **分片（sharding）**：用 `hash(key) % N` 拆成 N 個獨立的 cache，各自一把 lock。代價是 LRU 變成「每個分片內的 LRU」，全域淘汰順序不再精確。候選人把這個取捨講出來，比直接寫出分片程式碼更有分數。

AI 在這段的角色：候選人請它「列出 `get` 在 LRU 中為什麼不能用 read lock 的原因」，然後自己判斷它說的對不對。**拿 AI 來對照自己的推理，不是拿來代替推理。**

---

## 七、第二題：Rate Limiter（第 33 到 47 分鐘）

> 「每個 API key 在任意 60 秒內最多 100 次請求，超過回傳 429。15 分鐘。」

時間較短，候選人這次直接請 AI 寫初稿，但 prompt 裡先寫好邊界：

> 「寫一個 sliding window log rate limiter：`allow(key) -> bool`，每個 key 在任意 `window` 秒內最多 `limit` 次。clock 可注入。另外寫一個測試：同一瞬間呼叫 10 次、limit 為 3，應該剛好放行 3 次。」

AI 的初稿核心如下：

```python
def allow(self, key):
    now = time.time()
    q = self.hits[key]                    # defaultdict(deque)
    while q and q[0] < now - self.window:
        q.popleft()
    if len(q) <= self.limit:              # off-by-one
        q.append(now)
        return True
    return False
```

prompt 裡要求的那個測試直接抓到 bug：limit 為 3，實際放行了 4 次。`<=` 應該是 `<`。（另一個問題靠讀就看得到：prompt 要求 clock 可注入，初稿卻直接呼叫 `time.time()`。）

```
 window = 60s, limit = 3          t=0   t=0   t=0   t=0
                                   |     |     |     |
 len(q) before append:             0     1     2     3
 buggy  (len(q) <= 3):           allow allow allow ALLOW  <- 4th slips through
 fixed  (len(q) <  3):           allow allow allow deny
```

*注意：off-by-one 是 AI 初稿最常見的 bug 之一，因為 `<` 和 `<=` 在訓練資料裡兩種寫法都很常見，「看起來合理」的程度幾乎一樣。*

修完 off-by-one，強的候選人接著談了四件 AI 初稿沒處理、但面試官想聽的事：

| 問題 | 數字 | 處理方式 |
|---|---|---|
| 單機並行 | 限制 3 次，兩個 thread 同時看到 `len(q) == 2`，都放行，實際變 4 次 | 清理過期、檢查上限、append 三步要在同一把 lock 內完成，就算只有一台機器也一樣 |
| 記憶體 | 10 萬個 key × 每個最多 100 個 timestamp ≈ 1,000 萬個 float，數百 MB | 改用 token bucket，每個 key 只存（token 數、上次時間）兩個值；代價是不再嚴格保證「任意 60 秒最多 100 次」 |
| key 永不刪除 | `defaultdict` 對每個新 key 都建一個 deque，掃描攻擊可以塞爆記憶體 | 定期清掉閒置的 key，或改用有 TTL 的儲存 |
| 多台機器 | 4 台 API server 各自計數，實際上限變成 400 | 計數放到共用儲存（例如 Redis），用原子操作或 Lua script 更新 |

| 演算法 | 精確度 | 每個 key 的記憶體 | 何時選它 |
|---|---|---|---|
| Fixed window | 視窗交界處可能放行 2 倍 | 1 個計數器 | 只求粗略保護、最簡單 |
| Sliding window log | 精確 | O(limit) | limit 小、需要精確 |
| Sliding window counter | 近似（加權前後兩個視窗） | 2 個計數器 | 大多數 API 的折衷 |
| Token bucket | 允許短暫突發 | 2 個值 | 想容許突發流量、記憶體敏感 |

面試官最後問：「你會選哪個？」候選人回答：「題目寫的是『任意 60 秒最多 100 次』，照字面只有 log 版嚴格符合，代價是剛才算的記憶體。如果業務能接受近似，10 萬個 key 的規模我會選 token bucket 或 sliding window counter；但要先講明，容量 100 的 token bucket 在滿桶時，60 秒內最多可能放行接近 200 次。」**有條件的答案，比單一的「最佳解」更像資深工程師。**

---

## 八、面試官的評分筆記

這場面試結束後，面試官的筆記大致長這樣：

| 面向 | 弱 | 中 | 強 |
|---|---|---|---|
| 釐清需求 | 沒問問題就貼給 AI | 問了 TTL 從何時算 | 問到過期項目佔不佔容量、時間來源、規模 |
| 驗證順序 | 先讀 AI 程式碼，「看起來對」就交 | 拿到程式碼後補測試 | 先寫測試（含注入 clock），再請 AI 寫 |
| 抓 bug | 靠面試官提示 | 找到 LRU 順序的 bug | 找到被遮住的過期淘汰 bug，並解釋為何先前看不出來 |
| 並行 | 「有 lock 所以 thread-safe」 | 指出 `get` 沒上鎖 | 說明壓力測試在 GIL 下的極限，不把「沒跑出錯」當證據 |
| 取捨 | 給一個「最好」的答案 | 列出幾種演算法 | 用題目的數字選演算法，並說明什麼條件下會改選 |
| AI 使用 | 整段複製貼上 | 會修 AI 的輸出 | 用 prompt 傳遞邊界與測試，用 AI 對照自己的推理 |

有一點常被誤解：**這場面試的「強」候選人，打字量沒有比較多，用 AI 的次數甚至比較少。** 差別在於每一次使用 AI 之前，他都已經知道要用什麼證據檢查結果。

---

## 九、練習題

**Q1.「AI 給的 LRU Cache 通過了你手動測的三個例子，為什麼你還不放心？」**\
好的回答：手動例子通常只測 happy path。點出 LRU 最常錯的兩個地方（`get` 沒更新順序、更新既有 key 沒移到最後），各寫一個會失敗的測試；再說明有 TTL 時，「最久沒用」和「最早過期」不是同一個 key，要另外測。

**Q2.「為什麼要注入 clock，而不是用 `time.sleep`？」**\
測試會變快、變得確定，而且可以精準測到「剛好等於 TTL」那一刻。也順帶點出正式環境應該用 `time.monotonic()`，不受系統校時影響。

**Q3.「8 個 thread 跑壓力測試沒出錯，所以這段程式碼是 thread-safe 的嗎？」**\
不是。並行 bug 是機率性的，CPython 的 GIL 也可能把問題藏起來。要從程式碼推理：哪些操作是 check-then-act、哪些更新要跨多個結構，這些都必須在同一個 lock 裡完成。

**Q4.「Rate limiter 從單機搬到 4 台機器，會出什麼事？」**\
每台各自計數，實際上限變成 4 倍。要把計數移到共用儲存並用原子操作更新；同時提到共用儲存變成新的延遲來源與故障點，要決定它掛掉時 fail open 還是 fail closed。

**Q5.「面試允許用 AI，你會怎麼分配 45 分鐘？」**\
前 15% 釐清需求、把答案寫成測試；中間請 AI 寫初稿、用測試和閱讀找 bug；最後留時間講規模與取捨。重點是讓 AI 加速「寫」，而不是跳過「證明」。

---

## 重點整理

- 允許用 AI 的經典題，考的是**證明**，不是**寫出來**；模型對標準寫法很熟，錯的是細節。
- **先問清楚模糊處，再把答案寫成測試**。「過期項目佔不佔容量」這種問題，答案直接決定一個 bug 抓不抓得到。
- **注入 clock** 讓時間相關的測試快、確定、能測到邊界。
- 一個 bug 可能**遮住另一個**：修好 LRU 順序後，過期淘汰的 bug 才浮現。每修一次就重跑全部測試。
- 並行正確性要**從程式碼推理**，壓力測試沒跑出錯不是證據。
- 取捨題用**題目給的數字**做選擇，並說出什麼條件下會改變選擇。

下一篇 Part 7 換一種完全不同的題型：不是演算法，而是設計一個讓使用者用自然語言新增圖表的 BI 工具。

---

### 系列導航

**基礎：理解、檢查與引導 AI（Part 1–5）**

- [Part 1：理解 LLM 的輸出](/posts/ai-coding-interview-prep-part1-understanding-llm-output-zh/)
- [Part 2：檢查輸出品質](/posts/ai-coding-interview-prep-part2-checking-output-quality-zh/)
- [Part 3：與 LLM 協作](/posts/ai-coding-interview-prep-part3-working-with-llms-zh/)
- [Part 4：改善輸出結果](/posts/ai-coding-interview-prep-part4-improving-results-zh/)
- [Part 5：為 Agent 撰寫規格](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/)

**模擬面試實錄（Part 6–10）**

- **Part 6：模擬面試實錄：經典題**（本篇）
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
