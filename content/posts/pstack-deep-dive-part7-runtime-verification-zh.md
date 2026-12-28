---
title: "pstack 深度解析（七）：讓 Agent 自己操作 App — 驗證 skill 與 feature map"
date: 2026-12-27T08:07:00+08:00
draft: false
weight: 7
description: "測試全綠，按鈕按下去卻沒反應。本篇拆解 pstack 如何替每個專案生成驗證 skill：五個訪談問題、六個必要章節、從使用者視角寫的 feature map，以及判斷證據夠不夠的五級階梯。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Verification", "Testing", "Feature Map", "Agent", "繁體中文"]
authors: ["yen"]
readTime: "14 min"
series: ["pstack-deep-dive"]
---

> Agent 說：「已完成，所有測試通過。」\
> 你打開 App，按下那個按鈕，什麼都沒發生。\
> 它沒有說謊。測試真的通過了，只是沒有任何測試去按那個按鈕。\
> 要 Agent 對結果負責，得先給它眼睛和手。

[第一篇](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)的信任金字塔裡，驗證在第三層。作者在演講中引用了同行的分配比例：每天的 token 有 70% 用在驗證，20～30% 用在產出程式碼。pstack 指南也把「還不信任迴圈就開始跑迴圈」列為常見的坑，建議先讓驗證 skill 能用。

論點是：**Agent 能多自主，取決於它能多便宜地看到真實結果。** 其他所有技巧都建立在這之上。

---

## 一、為什麼測試不夠

測試回答「程式碼符合作者的預期嗎」。當測試和程式碼由同一個 Agent 在同一個 context 裡寫，兩者會共享同一個誤解：

```
                    ┌──────────────────┐
   誤解的需求 ─────▶ │ Agent             │
                    └───┬──────────┬───┘
                        ▼          ▼
                    程式碼 ◀──✓──▶ 測試       ← 互相一致，一起錯
                        │
                        ▼
                    真實的 App  ✗              ← 只有這裡看得出來
```

跳出這個循環的方法，是從使用者看得到的那一面檢查。但 Agent 預設做不到：它不知道怎麼啟動你的 App、怎麼登入、按鈕叫什麼名字、畫面要等多久。每次都從頭摸索，會花掉大量 token，而且多半半途放棄，然後回報「已透過單元測試驗證」。

pstack 的答案是把這些知識寫成一個**專案內的 skill**，讓下一個 Agent 不必重新摸索。

---

## 二、create-verification-skill：訪談 repo，不是訪談你

這個 skill 會產生另一個 skill（`.cursor/skills/verify-<app>/`）。第一步是從 codebase 找出五個問題的答案，找不到的才問人：

| 問題 | 要找到什麼 |
|---|---|
| **Surface** 使用者碰的是什麼？ | Web、CLI、桌面、API、函式庫，選主要的那個 |
| **Run** 怎麼在本機啟動？ | 既有的 dev 指令、port、環境變數、種子資料、認證 |
| **Drive** Agent 怎麼操作？ | 先用既有的 Playwright、expect、curl，再考慮新工具 |
| **Observe** 可以擷取什麼證據？ | 截圖、終端機紀錄、回應內容、log、資料庫狀態 |
| **Isolate** 能同時跑兩個實例嗎？ | port、資料目錄、profile；不能的話要明說 |

如果現在的 checkout 根本啟動不了，要先修好。原文的理由是：在壞掉的基礎上寫出來的 skill，會教下一個 Agent 錯的步驟。

生成的 SKILL.md 有六個必要章節：

```
 ┌─ Launch ───── 啟動指令 + 怎樣算「可以用了」
 ├─ Doctor ───── 唯讀健康檢查：這個實例值得操作嗎？
 ├─ Drive ────── 真實的選擇器與指令（不是範例）
 ├─ Evidence ─── 擷取什麼、存到哪
 ├─ Cleanup ──── 只關掉自己啟動的，證據必須留下
 └─ Helpers ──── 附帶腳本，要可執行，要寫明用法
```

每一章都有一個「差點就對了」的陷阱，這些是整份文件最值錢的部分：

**Launch：就緒的意思是可以用，不是程序有回應。** 資料庫的健康檢查可能已經通過，初始化腳本卻還在跑。這時 Agent 開始操作，會得到隨機的失敗，然後去修一個不存在的 bug。

**Doctor：獨立的唯讀檢查。** 操作失敗時，第一個問題是「App 壞了，還是我的環境壞了」。一個指令就能分辨：程序在嗎、版本對嗎、port 是我們的嗎、登入還有效嗎。

**Cleanup：不可以用程序名稱來殺。** `pkill node` 會殺掉使用者正在用的東西。另外，清理不能把證據一起刪掉，聽起來很蠢，但把截圖放在暫存目錄裡、再清掉暫存目錄，是非常自然的錯誤。

---

## 三、什麼才算證據

Evidence 章節規定了四條證明標準，我認為任何團隊的驗證規範都該有：

1. **走真實的使用者路徑。** 不可以用內部 setter 或測試專用端點跳過去。
2. **擷取動作和結果。** 只有最後畫面，看不出是不是這次操作造成的。
3. **連副作用一起驗。** 檔案有寫、資料有進、訊息有送。
4. **對 dry-run 保持懷疑。** 要觀察它實際跳過了什麼，不要相信它的名字。有些 dry-run 照樣會連網路。

```
 使用者按「儲存」
     │
     ├─ 弱證據：畫面出現「已儲存」            ← 只證明訊息會出現
     │
     └─ 強證據：回到清單 → 重新打開 → 內容還在   ← 證明資料真的存了
```

這個例子直接來自 repo 附的範例檔，它在 Gotchas 裡寫：只有儲存狀態不構成足夠的證明，要從清單重新打開筆記。

---

## 四、Feature map：從使用者角度寫的地圖

有了操作能力，還要知道**該操作什麼**。演講把 feature map 比喻成網站的 sitemap：每個功能一個檔案，從使用者的角度描述，並附上怎麼用工具走到那裡。

每個檔案固定四個 H2，以範例的「建立筆記」為例（節錄並翻譯）：

```markdown
# Create a note

## Sub-features
- `create-save`   儲存標題與內文
- `create-cancel` 放棄未完成的草稿
- `create-cli`    從終端機建立同樣的筆記

## How to get to it (user POV)
- 工具列的 `New note` 按鈕
- 焦點不在輸入框時按 `n`
- 執行 `notes create --title … --body …`

## Driving it with control-notes
- **Save note.** 執行
  `control-notes browser click --role button --name "Save note"`
  → 出現名為 `Note saved` 的狀態
- **Confirm persistence.** 回到清單，重新打開
  → 編輯器顯示兩個已儲存的值

## Gotchas
- 焦點在輸入框時按 `n`，會打出字元而不是開新筆記
- 標題儲存時會去掉前後空白，要比對顯示的標題
```

為什麼分成這四段？

- **Sub-features 有短 ID**，證據可以標註「這張截圖證明的是 `create-save`」。
- **所有入口都要列出來。** 只驗最方便的那個入口，在地圖列了其他入口時就算不完整。滑鼠能用、快捷鍵壞掉，是很常見的漏網之魚。
- **操作步驟是字面指令。** 每個動作都配一個可以觀察的結果。
- **Gotchas 記錄踩過的坑**，讓同一個坑只付一次學費。

另外有一條禁令：實作細節不可以進地圖。地圖寫的是「按下 Save 之後筆記還在」，不是「呼叫 `NoteStore.persist()`」。這樣重構時地圖不用改，而且重構弄壞東西時，地圖抓得到。

選擇器優先用 ARIA role 和可存取名稱，不用 CSS 或座標。有個附帶的好處：Agent 找不到的按鈕，螢幕閱讀器通常也找不到。

### 模糊的回報也能用

Feature map 還有一個用途是翻譯使用者的回報。作者[描述過](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=736s)內部頻道常見的回報：一張截圖，配上三個問號。沒有地圖時，Agent 不知道那是哪個畫面、怎麼走到那裡，只能亂點；有了地圖，它可以把「左邊那條很卡」對應到具體的功能和入口。

這也是作者加入團隊後最早寫的 skill 演變來的。最初的版本能啟動 App、能抓 trace，卻[幾乎沒有用](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=615s)，因為 Agent 不認得這個 App。**會操作和認得路是兩件事，要分開教。**

### 它也會改變產品本身

演講中提到，如果 App 難以操作，就去改 App：替按鈕補上名稱、替狀態加上可觀察的屬性、替複雜操作包一個 CLI。包成 CLI 有兩個好處：省 token（一行指令取代一串截圖和點擊），而且 CLI 自己可以被測試。

---

## 五、沒執行過的驗證 skill 只是草稿

交付之前有一個硬性要求：**照著生成的說明從頭跑一次。** 啟動、健康檢查、操作一個功能、擷取證據、清理，最後確認證據還在。原文說，從來沒執行過的 skill 是草稿，不是成品。

這條可以推廣到所有寫給 Agent 的文件。README 裡的安裝步驟壞了，人會自己想辦法；skill 裡的步驟壞了，Agent 會照著錯，或者繞路繞出更奇怪的東西。

### 地圖會腐爛

App 一改，地圖就開始過期。`maintain-verification-skill` 是維護迴圈：

```
 ① 檢查索引有沒有漏
        │
        ▼
 ② 讀原始碼（每個功能一個唯讀 subagent，平行）
        │   「這個功能從程式碼看起來怎麼運作？地圖哪裡可能過期？」
        ▼
 ③ 合併，找出最近新增但地圖沒有的功能
        │
        ▼
 ④ 實機走一遍（由協調者單獨操作，每個功能至少一次）
        │
        ▼
 ⑤ 分類 ──┬─ 地圖寫錯      → 修地圖
          ├─ 工具操作不了  → 修工具
          └─ App 真的壞了  → 回報，不在這個 PR 修
```

步驟②平行、步驟④不平行，正好對應上一篇的原則：讀取可以分開，操作同一個實例不行。

最重要的是⑤。地圖說「按 `n` 會開新筆記」，而 App 不會了，這是文件過期還是 regression？skill 明令維護時**不可以改產品程式碼**，也不可以把產品的 regression 默默寫成新的正確行為。否則這個維護迴圈會變成自動替 bug 背書的機器。

結果只有三種：`clean`（全部走過，沒事，不開 PR）、`changed`（一個 PR）、`blocked`（說清楚卡在哪）。

---

## 六、blast-radius：你有多確定？

驗證功能會動，只是一半。另一半是：會不會弄壞別的地方？`blast-radius` 的開場白很直接：列出呼叫者不是重點，Agent 一秒就能 grep 出來；重點是 grep 看不到的破壞。

它的核心是一座五級的證據階梯：

```
 5 ┃ 在執行中的 App 裡重現了
 4 ┃ 你執行了：腳本呼叫真實程式碼，錯了會大聲失敗
 3 ┃ 你證明了壞的情況到不了：一步一步走過失敗路徑
 2 ┃ 你指出了那一行：真實的 file:line 或函式庫原始碼
 1 ┃ 你這樣說。單獨來看一文不值
```

操作方法是找出**讓這個改動安全的那一個事實**。大多數看起來危險的改動，其實是因為一件事才安全，例如「這個呼叫只會丟掉已經失效的快取項目」。找到它，盡量往階梯上爬，爬到便宜的極限為止，然後**明說停在第幾級**。

比起列出二十條「可能有風險」，這種做法給審查者的資訊多得多：他只需要判斷一件事，而且知道這件事被證明到什麼程度。證明不了就寫 unproven。

這也很適合搬進人類的 PR 範本：

```markdown
## Blast Radius
安全的理由：`evict()` 只移除 refCount 為 0 的項目。
證據等級：4，`scripts/check-evict.ts` 對真實的 LRU 跑過 10k 次隨機操作。
未驗證：跨視窗共享快取的情況。
```

---

## 七、數字也要被驗證

「快了 30%」是最容易出錯的一種證據。`benchmark-checklist` 用七個問題審問任何效能數字：

| # | 問題 | 抓到的典型錯誤 |
|---|---|---|
| 1 | 為什麼不是兩倍？ | 說不出瓶頸，代表不知道自己量了什麼 |
| 2 | 兩邊都調校過嗎？ | 一邊 release、一邊 debug build |
| 3 | 有沒有超過物理極限？ | 移除占 10% 的部分，卻宣稱快了 40% |
| 4 | 有沒有錯誤？ | 變快是因為請求被拒絕了 |
| 5 | 可以重現嗎？ | 只跑一次，差距小於雜訊 |
| 6 | 重要嗎？ | 占 1% 的函式快了十倍 |
| 7 | 真的有發生嗎？ | generator 沒人迭代，什麼都沒執行 |

第 3 題可以現場算。一段占總時間 10% 的工作，就算完全移除，最多也只能快約 11%（1 ÷ 0.9）。看到更大的數字，就是量到別的東西了。

第 5 題規定每邊至少跑 5 次，而且要**交錯**（A、B、A、B…），讓暖機和機器狀態的漂移平均影響兩邊。回報中位數和範圍，差距小於範圍就寫「沒有可量測的差異」。

第 7 題是 AI 生成的 benchmark 特別容易犯的：計時區間裡的東西被 JIT 消掉、promise 沒有 await，然後得到一個漂亮的 0.02 ms。

---

## 八、從哪裡開始

1. 挑**一個** App、**一個**主要介面。
2. 寫出 Launch 和 Doctor，確認 Agent 能連續三次成功啟動。先在本機做，這樣你[看得到它怎麼操作](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=1440s)，穩定之後再搬到雲端。這一步通常最花時間，而且會暴露出你的開發環境有多少只存在於某人腦中的步驟。
3. 選 3～5 個最重要的功能寫 feature map。範本建議的起始量就是這樣，不要一次寫 50 個。
4. 找一個最近的 bug，把修正還原，看看驗證流程抓不抓得到。抓不到的話，證據標準就太弱。
5. 之後每次有 bug 漏過去，就在對應的 Gotchas 加一行。

如果你的專案是函式庫而不是 App，「使用者」就是 import 它的人，介面就是公開 API。同樣的六個章節都適用，只是 Launch 變成建置，Drive 變成一支真的去呼叫它的小程式。

什麼時候不值得？一次性的腳本、沒有使用者介面而且已有完整整合測試的服務。後者已經有等價的東西了。

---

## 重點整理

- 同一個 Agent 寫的測試和程式碼會一起錯，所以需要**從使用者那一面**來的證據。
- 驗證 skill 的六章：Launch、Doctor、Drive、Evidence、Cleanup、Helpers。就緒是指可以用，清理不能刪證據。
- Feature map 用使用者的語言寫，列出所有入口，不寫實作細節。
- 維護地圖時不改產品程式碼，過期和 regression 要分開處理。
- 說清楚證據到第幾級，比列出一堆可能的風險有用。
- 每個效能數字先問：為什麼不是兩倍？真的有發生嗎？

下一篇再往上一層：有些 bug 操作一萬次也碰不到，要用形式化驗證才找得出來。

---

本站延伸閱讀：[Harness 引擎：多模型容錯、自我修正與 LLM 評審](/posts/auto-agent-system-part2-harness-engine-zh/)

> 本文依據 [`cursor/plugins`](https://github.com/cursor/plugins) commit `3f7f415`（2026-12-24，pstack 0.15.51）整理。專案更新頻繁，細節請以 repo 現況為準。

### 系列導航

- [（一）一個月 3,000 個 PR 背後的信任工程](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)
- [（二）Skill 的解剖學與 context 預算](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)
- [（三）/poteto-mode 路由器與 22 份 playbook](/posts/pstack-deep-dive-part3-router-and-playbooks-zh/)
- [（四）24 條原則：用一個名字指揮 Agent](/posts/pstack-deep-dive-part4-principles-as-vocabulary-zh/)
- [（五）Subagent 與模型路由](/posts/pstack-deep-dive-part5-subagents-and-model-routing-zh/)
- [（六）architect、arena、swarm、interrogate](/posts/pstack-deep-dive-part6-arena-swarm-interrogate-zh/)
- **（七）Runtime 驗證與 feature map（本篇）**
- [（八）形式化驗證與 statechart](/posts/pstack-deep-dive-part8-formal-verification-statechart-zh/)
- [（九）從 PR 到 merge：watch-pr 與 Shipping](/posts/pstack-deep-dive-part9-shipping-and-watch-pr-zh/)
- [（十）讓 Agent 跑一整夜](/posts/pstack-deep-dive-part10-overnight-autonomy-zh/)
- [（十一）回饋迴圈：把糾正變成 lint](/posts/pstack-deep-dive-part11-feedback-loops-zh/)
- [（十二）cursor/plugins 的其他部分](/posts/pstack-deep-dive-part12-the-rest-of-cursor-plugins-zh/)
- [（十三）導入指南與限制](/posts/pstack-deep-dive-part13-adoption-guide-and-limits-zh/)
- [（十四）真的裝起來：安裝與實驗設計](/posts/pstack-deep-dive-part14-install-and-first-run-zh/)
- [（十五）從零開始：TripSplit](/posts/pstack-deep-dive-part15-from-scratch-tripsplit-zh/)
- [（十六）既有專案的一張 issue：InvestSkill](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)
- [（十七）給既有專案眼睛：agent_auto_system](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/)
- [（十八）測試全綠的 bug](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/)
- [（十九）設定完成之後的日常](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)
- [（二十）結算：什麼時候值得](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)
- [（二十一）重跑一次，兩個結論變了](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
