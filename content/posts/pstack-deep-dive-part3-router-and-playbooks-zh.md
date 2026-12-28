---
title: "pstack 深度解析（三）：/poteto-mode 如何把一句話變成一套工程流程"
date: 2026-12-27T08:03:00+08:00
draft: false
weight: 3
description: "一個入口、22 份 playbook。本篇跟著一句「重試後會收到兩次通知」走完整個流程：路由怎麼選、為什麼步驟要逐字抄進 todo、自主權的界線畫在哪，以及好 prompt 只需要的五個成分。"
categories: ["all", "ai", "tools"]
tags: ["pstack", "Agent", "Playbook", "Workflow", "Prompt Engineering", "Debugging", "繁體中文"]
authors: ["yen"]
readTime: "12 min"
series: ["pstack-deep-dive"]
---

> 多數人想讓 Agent 更嚴謹，就把 prompt 愈寫愈長：先做這個，再做那個，記得檢查。\
> 下一次換個任務，又重寫一遍，而且每次漏掉的步驟都不同。\
> pstack 讓你只寫「要什麼」和「怎樣算完成」，流程由 playbook 提供。\
> 你的字數負責意圖，skill 的字數負責紀律。

[上一篇](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)講單一 skill 的結構。本篇看它們怎麼被組織起來。

論點是：**「嚴謹」不是一種態度，是一份依任務類型而不同的步驟清單。** 修 bug 的嚴謹是先重現，重構的嚴謹是先釘住行為，做原型的嚴謹反而是不要在意程式碼品質。用同一段「請仔細」處理三者，等於什麼都沒說。

---

## 一、從一句話到一個流程

假設你輸入：

```text
/poteto-mode users get two notifications after a retry. repro first, then fix and verify.
```

接下來發生的事：

```
 ┌──────────────────────────────────────────────────────────┐
 │ 1. 覆述目標與「能滿足目標的最小改動」，然後直接開始        │
 └────────────────────────┬─────────────────────────────────┘
                          ▼
 ┌──────────────────────────────────────────────────────────┐
 │ 2. 比對任務類型 → 「缺陷」→ playbooks/bug-fix.md            │
 └────────────────────────┬─────────────────────────────────┘
                          ▼
 ┌──────────────────────────────────────────────────────────┐
 │ 3. 把 playbook 的步驟逐字抄進 todo list                    │
 │    □ 在相同的介面上自己重現                                │
 │    □ 二分搜尋原因                                         │
 │    □ 規劃修正（跨函式邊界 → 先 architect）                 │
 │    □ 在同一個介面上驗證                                   │
 │    □ 排 commit：會失敗的重現在前，修正在後                 │
 │    □ 開 PR                                               │
 └────────────────────────┬─────────────────────────────────┘
                          ▼
 ┌──────────────────────────────────────────────────────────┐
 │ 4. 逐步執行，步驟觸發其他 skill（why、tdd、no-comments …）  │
 └────────────────────────┬─────────────────────────────────┘
                          ▼
 ┌──────────────────────────────────────────────────────────┐
 │ 5. 依 playbook 規定的格式回報：                           │
 │    壞了什麼 / 根因 / 修正 / 先失敗後通過的輸出（原文貼上）   │
 └──────────────────────────────────────────────────────────┘
```

第 3 步看起來瑣碎，其實是整個機制的支點。為什麼要**抄進 todo**，而不是「讀過 playbook 再做」？

長任務裡，一開始讀到的指示會被後面大量的程式碼和指令輸出推遠。Todo list 是 Agent 會反覆回頭看的東西，把步驟放進去，等於把流程從「記憶」搬到「狀態」。它也讓跳過步驟這件事變得看得見：一個沒打勾的項目，比一個默默遺忘的指示容易抓。

Feature playbook 更進一步：不適用的項目不准刪，要保留並寫 `n/a: <原因>`。**可以不做，但要說出為什麼不做。**

---

## 二、22 份 playbook，分成六組

| 組別 | Playbook | 這組的「嚴謹」是什麼 |
|---|---|---|
| 唯讀 | Investigation、Runtime forensics、Trace forensics | 只給有出處的診斷，不動程式碼 |
| 改行為 | Bug fix、Feature、Perf issue、Hillclimb | 改動要追溯到執行期的證據 |
| 不改行為 | Refactoring、Visual parity | 先釘住現況，再動結構 |
| 決策 | Prototype、Multi-phase plan、Eval | 產出是決定，不是可上線的程式碼 |
| 交付 | Opening a PR、Babysit、Shipping、Autopilot-full、Autopilot-stack | 判決與 merge 分開 |
| 工作管理 | Autonomous run、Session pickup、Pause safely、Worktree cleanup、Authoring a skill | 狀態能交接 |

（分組是我整理的，repo 裡是平的清單。）

有兩組特別值得比較，因為它們說明了「同一個人、同一套原則，在不同任務下會給出相反的指示」。

### Bug fix：沒有證據的程式碼不准上

Bug fix 開頭有一段話，我認為是整個 repo 裡最值得抄走的：每一行上線的程式碼都要追溯到執行期的證據；「加上去可能有幫助」的東西是一個假設，不是修正，不准上線；證據推翻假設時，把它帶來的改動還原。

這針對的是 Agent 修 bug 最常見的壞習慣：試了 A 沒用，試了 B 也沒用，C 有用，最後 PR 裡同時有 A、B、C。沒人知道 A 和 B 在做什麼，但也沒人敢刪。

另外，它要求 Agent **自己**重現。要請使用者重現，必須先把可以操作的介面都試過，再給出具體的理由。

### Prototype：刻意把標準反過來

Prototype 則明文宣告自己是例外：這是唯一一份把「最小改動」和驗證標準反過來的 playbook。速度優先、不寫測試、不做抽象，而且鼓勵提出使用者沒要求的變體。

它的嚴謹放在別的地方：

- 開頭必須說出這個原型要做的**決定**是什麼。沒有決定要做，就不該做原型。
- 程式碼放在獨立的暫存目錄，不混進正式碼。
- 多個方案放在同一個切換器後面比較。
- 結尾必須明說這是要丟掉的。

如果只有一套「高品質程式碼」的規則，原型會被做得太慢，bug 修正會被做得太隨便。

---

## 三、非協商規則：放在路由器裡的十一條

有些規則不分任務都成立，放在路由器的 Non-negotiables 段落。挑幾條有意思的：

| 觸發條件 | 動作 | 防的是什麼 |
|---|---|---|
| 收到第一則訊息 | 覆述目標與最小改動，然後開始 | 誤解與範圍膨脹 |
| 可以靠執行來回答的岔路 | 做原型，不要問人 | 把人變成瓶頸 |
| 要寫程式碼 | 先說出資料的形狀 | 邏輯先行，結構事後補 |
| commit 之前 | 跑 `/deslop`（在另一個 plugin `cursor-team-kit`，要另外安裝） | 多餘的註解與防禦性程式碼 |
| 量到一個數字 | 跑 benchmark-checklist | 假的加速 |
| 機器人的審查意見 | 逐條判斷是非 | 照單全收 |

它們全部是「情況 → 動作」的格式。沒有一條是「請保持專業」。

還有一條比較特別：回覆中要點名哪一條原則影響了哪個決定，而且**只能引用這個 session 真的讀過的原則檔案**。這是在防止 Agent 為了看起來有照做，而隨口引用原則名稱。引用必須附帶一個被改變的決定，否則就是裝飾。

---

## 四、自主權的界線：看能不能反悔

Agent 該自己決定多少事？pstack 用一條軸線回答：**可逆性**。

```
        可以反悔                               不能反悔
 ◀──────────────────────────────────────────────────────▶
  寫程式碼、開 branch    開 ticket、跑 eval    │ force-push 共用分支
  開 PR、改筆記          在團隊頻道留言        │ 部署、刪資料
                                             │ 傳訊息給客戶
 ────────── 直接做，做完再說 ─────────────────┼── 一定停下來問 ──
```

（邊界依據 SKILL.md 的 Autonomy 段落。）

理由寫在 Never Block on the Human 原則裡：程式碼變更可以還原、可以審查，所以做錯決定的代價通常比停下來等人更低。如果你開了十個 Agent，每個都停下來問「要用 A 還是 B」，你的一天就是在回答選擇題。

有趣的是，pstack 自己在這條線上也沒有完全一致：路由器把「團隊聊天、更新 ticket」列為可以直接做的外部動作，Never Block on the Human 原則卻寫「對外發送訊息」需要確認。合理的解讀是內部頻道可以、客戶不行，但 Agent 不一定會這樣解讀。**搬回自己團隊時，這條線要自己重畫，而且要寫到不需要解讀。**

與此對稱的是另一條規則：「No is an acceptable answer」。被問到要不要做某件事時，Agent 應該給真實的判斷，可以拒絕、可以說這個不值得做。放手讓 Agent 做事，前提是它也會說不。

---

## 五、好 prompt 只要五個成分

有了 playbook，你要寫的東西反而變少。pstack 的指南列出五項，每一項一句話就夠：

| 成分 | 例子 |
|---|---|
| 目標 | CSV 匯出從昨天部署後少了最後一列 |
| 完成檢查（能通過或失敗） | 60k 列的 fixture 要完整匯出 |
| 想看到的證據 | 給我前後的列數 |
| 你已經知道的事 | 失敗的 job id 是 4812 |
| 真正的限制 | 先重現再修 |

組起來就是一則完整的 prompt：

```text
/poteto-mode the csv export drops its last row since yesterday's deploy. failing job
id is 4812. repro first, then fix. done means the 60k-row fixture exports every row.
show me the row counts before and after.
```

還有兩樣**不該放進去**的東西，這是比較反直覺的部分：

- **不要列出要用哪些 skill。** 「先 /architect 再 /arena 再 /interrogate」通常會打亂 playbook 原本排好的順序。
- **一開始不要說你猜的原因。** Agent 會往你指的方向搜尋。先請它用自己的話描述問題，再分享你的猜測。

第二點在人與人之間也成立。你跟同事說「我覺得是快取的問題」，接下來一小時大家都在看快取。

---

## 六、為什麼沒有規劃 skill

很多 Agent 工作流的第一步是「先寫一份詳細計畫」。pstack 刻意沒有規劃 skill。README 的說法是：Cursor 內建的 plan mode 可以搭配使用，但作者個人不相信規劃，最好的規格是程式碼。

但它不是反對思考，而是換了順序：

```
 常見做法    寫計畫 ──▶ 審計畫 ──▶ 實作 ──▶ 發現計畫的假設是錯的
                                             │
                                             └──▶ 重寫計畫

 pstack      原型回答未知 ──▶ 定案設計 ──▶ 需要的話才寫計畫 ──▶ 實作
             （用跑的，不用猜的）            （每個 PR 自帶驗證方式）
```

指南把「精修一份抽象計畫」列為常見的坑：對一份背後沒有程式碼的計畫做對抗式審查，會發明出永遠不會發生的風險。

如果真的需要計畫，Multi-phase plan playbook 要求每個 PR 都有三個驗證格：單元、實機、效能，三格都勾才算驗證完。計畫的價值被重新定義成**可以逐格稽核的檢查表**，而不是文件。

這個立場的適用條件是：改動可以便宜地試。資料庫 schema 的不可逆遷移、跨團隊的介面約定，先寫下來對齊仍然比較划算。

---

## 七、路由器沒接住時怎麼辦

22 份 playbook 不可能涵蓋所有任務。兜底的是 `figure-it-out`：沒有合適的 playbook 時，**先設計一份 playbook，再執行它**。它要求開跑前能說出三件事：可以被證偽的完成定義、量化的範圍、以及嚴謹程度（預設偏高）。

所以路由的完整邏輯是：

```
 任務符合某份 playbook？ ──是──▶ 用它
          │否
          ▼
 大型、跨領域、沒人看著？ ──是──▶ figure-it-out：先設計流程再跑
          │否
          ▼
 改個錯字、問個小問題    ──────▶ 根本不需要 /poteto-mode
```

最後一行是我加的，但 README 的態度一致：在需要嚴謹的時候才用它。

---

## 重點整理

- 嚴謹是**依任務而不同的步驟清單**，不是一種語氣。Bug fix 和 Prototype 的標準甚至是相反的。
- 把步驟逐字抄進 todo，是把流程從記憶搬到狀態；不適用的步驟要留下理由。
- 自主權的界線畫在可逆性上。能反悔的直接做，不能反悔的停下來。
- 使用者提供目標、完成檢查、證據、已知資訊、限制。不要提供流程，也先別提供猜測。
- 用原型取代抽象計畫，前提是試錯便宜。

下一篇看 24 條原則，以及為什麼一個名字可以取代一整段指示。

---

本站延伸閱讀：[Claude Code 開發工作流程完整指南](/posts/claude-code-development-workflow-zh/)

> 本文依據 [`cursor/plugins`](https://github.com/cursor/plugins) commit `3f7f415`（2026-12-24，pstack 0.15.51）整理。專案更新頻繁，細節請以 repo 現況為準。

### 系列導航

- [（一）一個月 3,000 個 PR 背後的信任工程](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)
- [（二）Skill 的解剖學與 context 預算](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)
- **（三）/poteto-mode 路由器與 22 份 playbook（本篇）**
- [（四）24 條原則：用一個名字指揮 Agent](/posts/pstack-deep-dive-part4-principles-as-vocabulary-zh/)
- [（五）Subagent 與模型路由](/posts/pstack-deep-dive-part5-subagents-and-model-routing-zh/)
- [（六）architect、arena、swarm、interrogate](/posts/pstack-deep-dive-part6-arena-swarm-interrogate-zh/)
- [（七）Runtime 驗證與 feature map](/posts/pstack-deep-dive-part7-runtime-verification-zh/)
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
