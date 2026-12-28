---
title: "pstack 深度解析（四）：24 條原則 — 用一個名字指揮 Agent"
date: 2026-12-27T08:04:00+08:00
draft: false
weight: 4
description: "pstack 把工程常識寫成 24 個有名字的規則，每條附觸發條件和可以自我檢查的測試。本篇挑出最值得帶走的十條，附程式碼範例，並說明原則互相衝突時該怎麼選。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Best Practices", "TypeScript", "Agent", "Code Quality", "繁體中文"]
authors: ["yen"]
readTime: "14 min"
series: ["pstack-deep-dive"]
---

> 「不要直接加一個新的 adapter，先看看舊的三個能不能刪，然後再設計。」\
> 這句話要說三十個字，而且下次還要再說一次。\
> 在 pstack 裡，它叫 **subtract before you add**。\
> 規則有了名字，糾正就只需要一個詞。

[上一篇](/posts/pstack-deep-dive-part3-router-and-playbooks-zh/)談流程。流程告訴 Agent 做哪些步驟，但步驟之間充滿判斷：要不要抽象？要不要加檢查？要不要留相容層？這是原則的工作。

論點是：**原則的價值不在內容新穎，而在它有名字、有觸發條件、有測試。** 這 24 條幾乎沒有一條是新發明，但寫成這種形式之後，它們變成了人和 Agent 共用的詞彙。

---

## 一、一條原則長什麼樣子

以 Minimize Reader Load 為例，全文不到兩百字，但有四個固定的部位：

```
 ┌─ 名字 ──────────  Minimize Reader Load
 │                   → 可以在對話裡直接喊
 ├─ 觸發條件 ──────  審查或塑造難以追蹤的程式碼時
 │                   → 寫在 description，Agent 知道何時適用
 ├─ 規則 ──────────  收掉只有一個呼叫者的包裝；縮小可變狀態的範圍
 │                   → 具體動作
 └─ 測試 ──────────  新讀者能在 30 秒內回答「X 從哪來」「誰能改 X」嗎？
                     → 可以自己判定有沒有做到
```

24 個檔案加起來只有 3,325 個英文字，最長的一條 228 字，最短的 54 字。路由器裡只放一行摘要當索引，真的要套用時才讀完整的檔案。

指南裡示範的用法很直接。Agent 說完成了，但只是 build 通過：

```text
apply prove it works. run the real import flow and show me the written records.
```

兩個平行的 Agent 快要寫進同一個 branch：

```text
separate before serializing shared state. give each attempt its own worktree, no locks.
```

這能運作，是因為名字背後有一份 Agent 已經讀過的完整規則。對一個沒讀過的 Agent 喊口號是沒有用的。

作者在[對談中](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=847s)把這件事說得更廣：你能 prompt 出什麼，受限於你能想像什麼，也受限於你掌握的詞彙。說得出 idempotent 的人，一個詞就能要到別人描述三段也要不到的東西。原則庫因此有第二個用途：它也在教人這些詞。

---

## 二、全部 24 條，一張表

| 群組 | 原則 | 一句話 |
|---|---|---|
| 核心 | Laziness Protocol | 能解決問題的最小改動，偏好刪除 |
| | Foundational Thinking | 先把資料形狀定對，再寫邏輯 |
| | Redesign from First Principles | 新需求進來時，當作它從第一天就存在 |
| | Attack the Premise | 兩次修正都失敗，就懷疑它們共同的前提 |
| | Subtract Before You Add | 先移除，再新增 |
| | Minimize Reader Load | 減少層數與隱藏狀態 |
| | Outcome-Oriented Execution | 往目標架構收斂，不留過渡用的相容碼 |
| | Experience First | 使用者體驗優先於實作方便 |
| | Exhaust the Design Space | 沒有先例時，做 2～3 個原型比較 |
| | Build the Lever | 做一個能完成或證明工作的工具 |
| 架構 | Model the Domain | 用結構表達領域，不用散落的 if |
| | Boundary Discipline | 在邊界驗證，內部信任型別 |
| | Type System Discipline | 讓不合法的狀態寫不出來 |
| | Make Operations Idempotent | 跑幾次都收斂到同一個狀態 |
| | Migrate Callers Then Delete Legacy APIs | 遷移和刪除在同一波完成 |
| | Separate Before Serializing Shared State | 先消除共享，再考慮鎖 |
| 驗證 | Prove It Works | 檢查真實的產物，不看替代指標 |
| | Fix Root Causes | 修第一個出錯的地方 |
| | Sequence Work into Verifiable Units | 每一小步都以檢查結尾 |
| | Test Behavior, Not Implementation | 斷言使用者看得到的事 |
| | Explain the Number | 說不出瓶頸的數字不可信 |
| 委派 | Guard the Context Window | 大量資料交給 subagent，主線只留結論 |
| | Never Block on the Human | 可逆的事先做再說 |
| 後設 | Encode Lessons in Structure | 同一句話說第二次，就把它變成程式碼 |

不用背。下面挑幾條最能改變日常決定的展開。

---

## 三、刪除與簡化：對抗 Agent 的天性

模型的天性是增加。你要求一個功能，它給你功能加上抽象層、設定選項、防禦性檢查。核心群組有將近一半的原則在對抗這件事。

**Laziness Protocol** 要求能解決問題的最小改動。**Subtract Before You Add** 要求先移除再建造。兩條的順序關係是：

```
 需求：支援第四種通知管道

 ✗ 直覺做法                          ✓ 先減後加
 ┌─────────────────────┐            ┌─────────────────────┐
 │ EmailAdapter         │            │ (刪) SmsAdapterV1     │ ← 沒人用
 │ SmsAdapterV1 (沒人用) │            │ (刪) 重複的 validator │
 │ SmsAdapterV2         │            ├─────────────────────┤
 │ PushAdapter          │            │ channels: 一張表      │
 │ + WebhookAdapter     │            │  email / sms / push  │
 │ + BaseAdapterFactory │            │  + webhook           │
 └─────────────────────┘            └─────────────────────┘
   概念數 +2                           概念數 −2，再 +1
```

為什麼先減？因為在簡單的基礎上，正確的設計比較容易看出來。先加再清理，清理通常不會發生。

**Redesign from First Principles** 補上另一半：新需求不要用螺絲鎖在旁邊，要問「如果一開始就知道這個需求，會怎麼設計」。看起來和「最小改動」衝突，第六節會談怎麼處理。

---

## 四、結構：讓錯誤寫不出來

### Model the Domain + Type System Discipline

這兩條合起來是最有槓桿的一組。判斷自己有沒有漏掉它的訊號寫得很好：**一個功能又替 if/else 鏈多加了一個分支，或是出現第二個必須和第一個保持同步的布林值。**

```typescript
// ✗ 三個布林值，8 種組合，其中只有 4 種合法
interface Upload {
  isUploading: boolean;
  isDone: boolean;
  hasError: boolean;
  url?: string;
  error?: string;
}

// ✓ 4 種狀態，不合法的組合寫不出來
type Upload =
  | { kind: "idle" }
  | { kind: "uploading"; progress: number }
  | { kind: "done"; url: string }
  | { kind: "failed"; error: string };
```

第一版裡，`isDone: true` 但沒有 `url` 是可以通過編譯的，所以每個使用的地方都要防禦。第二版把這個問題消滅了，連帶刪掉所有的檢查。對 Agent 來說特別重要，因為它可能只打開一個檔案：在第一版，它看不出來哪些組合不該存在；在第二版，編譯器會告訴它。

原則本身附了煞車：不要硬套。形狀清楚、只在局部、不太會長大的程式碼，維持普通寫法就好；沒有減少分支或非法狀態的抽象，不要相信它。

### Boundary Discipline

在系統邊界（CLI 參數、設定檔、外部 API、網路）驗證和解析，進來之後就信任型別，不再重複檢查。

```
  外部世界          邊界                       內部
 ┌─────────┐   ┌────────────────┐   ┌────────────────────────┐
 │ JSON    │   │ parse()         │   │ 純函式                  │
 │ CLI args│──▶│ 失敗就在這裡失敗 │──▶│ 只收已解析的型別         │
 │ DB row  │   │ 輸出領域型別     │   │ 不再 if (!x) return      │
 └─────────┘   └────────────────┘   └────────────────────────┘
```

它給的測試是一個問句：這筆資料**現在**正在跨越邊界嗎？不是的話，**形狀的驗證**（是不是 null、型別對不對）就是多餘的，因為邊界和型別已經保證過了。Agent 寫的程式碼到處是這種檢查，這條可以清掉大部分。

但這不包括商業規則和會變動的狀態。提款金額在邊界是合法的數字，執行時仍然可能超過目前的餘額，這種檢查必須留在內部。

### Separate Before Serializing Shared State

兩個執行者可能寫同一個檔案、branch、key 時，第一個反應通常是加鎖。這條說先問：它們真的需要同一個物件，還是只是各自發布獨立的事實？

預設給每個執行者自己的檔案，**在讀取時才合併**。連「兩個 worker 各寫自己的欄位到同一份 `state.json`」都算共享寫入。

有一句話值得貼在牆上：**指示不是併發控制。** 在 prompt 裡寫「請不要同時修改這個檔案」，不會讓兩個 Agent 不同時修改這個檔案。

---

## 五、驗證：什麼才算證據

### Attack the Premise

兩次以上的修正都過不了同一關時，問題多半不在修正，而在它們共同相信的那件事。

```
 修正 A：加重試        ✗ 還是掉資料
 修正 B：加長 timeout  ✗ 還是掉資料
        │
        ▼  停。寫下兩者共同的前提：
        「資料有送出，只是對方偶爾沒回應」
        │
        ▼  找一個「前提為假時會不一樣」的觀察
        在送出端記錄實際送出的筆數
        │
        ▼
        結果：送出端就少了 → 前提是錯的，問題在上游的批次切割
```

（例子是我編的，步驟來自原則。）Agent 特別需要這條，因為它不會累，可以沿著錯誤的方向試第十五次。

### Prove It Works

檢查真實的東西：跑功能、讀實際的值、看 diff。檔案的修改時間、Agent 的自我報告、快取的輸出、「可以編譯」，都不算。還有一句容易忽略的提醒：**檢查失敗時，先懷疑觀察方法，再懷疑系統。**

### Fix Root Causes

重點在怎麼分辨修正和掩蓋。它的判斷方式是問：觸發症狀的那個狀態，**是合法的嗎？**

- 合法（例如使用者真的可以沒有頭像）：在壞掉的地方處理它，這就是根因修正。
- 不合法（例如訂單不應該沒有客戶）：在壞掉的地方加檢查，是在把 bug 藏起來。要去找誰產生了這個狀態。

舊版的規則是「不要加空值檢查」。新版改成問合法性，因為有時候空值檢查就是正確答案。這是[第二篇](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)提過的「從規則改成推理」的實例。

### Build the Lever

工作只要不瑣碎，就做一個能完成它或證明它的工具：codemod、腳本、產生器、可重跑的檢查。它的驗收標準很硬：**套用這條原則一定會產生一個檔案。diff 裡沒有腳本，就代表你沒套用。**

好處是審查方式變了。審 200 個檔案的手動修改，要讀 200 個檔案；審一個 codemod，讀 40 行再重跑一次。

---

## 六、原則打架的時候

24 條原則不可能永遠一致。幾組常見的張力，以及我從 playbook 整理出的解法：

| 張力 | 怎麼選 |
|---|---|
| 最小改動 vs 從頭重新設計 | 先想整體的重新設計，再**逐步交付**。設計看全局，每個 diff 保持小 |
| 最小改動 vs 做工具 | 比的不是行數，是審查成本。工具要小，明文禁止做成框架 |
| 中間狀態可以壞掉 vs 每一步都要驗證 | 壞掉必須事先宣告範圍，而且正在動的區域仍保留高訊號的檢查 |
| 不要等人 vs 尊重產品決策 | 執行不等人；產品方向來自人。原則寫得很清楚：方向由人決定，執行不應該卡住 |

Foundational Thinking 和 Experience First 的關係，原文講得很漂亮：前者管工作的**順序**，後者管工作的**目標**。很多看似矛盾的建議，其實是在回答不同的問題。

有一條要小心適用範圍：**Migrate Callers Then Delete Legacy APIs**。它要求新 API 上線時，在同一波把所有呼叫者遷移完並刪掉舊的。原則自己列了條件：沒有外部使用者依賴相容性，而且專案能承受協調式的破壞性變更。公開的函式庫、分開部署的微服務、手機 App 的後端，都不符合。

---

## 七、怎麼做出你自己的原則庫

不需要照搬 24 條。比較實際的做法：

1. **回頭看最近 20 個 PR 的審查留言**，找出重複三次以上的意見。
2. **先問能不能寫成 lint。** 可以的話寫 lint，不要寫原則。
3. 不能的，**取一個三到五個字的名字**。好名字是動詞開頭、講得出口的。
4. 寫下觸發條件：「當……時適用」。
5. 寫下一個測試：做完之後，能用是或否回答的問題。
6. 用一個月。沒被叫過名字的就刪掉。

如果你只想先帶走三條，我的選擇是 **Prove It Works**（改變完成的定義）、**Subtract Before You Add**（對抗膨脹）、**Encode Lessons in Structure**（讓前兩條長期有效）。

---

## 重點整理

- 原則 = 名字 + 觸發條件 + 規則 + 測試。少了觸發條件，Agent 不知道何時用；少了測試，它不知道做到了沒。
- 核心群組大多在對抗「模型喜歡增加」；架構群組讓錯誤寫不出來；驗證群組定義什麼是證據。
- 「指示不是併發控制」「diff 裡沒有腳本就代表沒套用」「兩次失敗就攻擊前提」是最容易立刻使用的三句。
- 原則會衝突，解法通常是分清楚它們各自在回答順序、目標，還是交付方式。
- 能寫成 lint 的，不要寫成原則。

下一篇談委派：為什麼 subagent 常常不照規矩做事，以及 pstack 怎麼替每個角色選模型。

---

本站延伸閱讀：[為 Agent 撰寫規格](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/)

> 本文依據 [`cursor/plugins`](https://github.com/cursor/plugins) commit `3f7f415`（2026-12-24，pstack 0.15.51）整理。專案更新頻繁，細節請以 repo 現況為準。

### 系列導航

- [（一）一個月 3,000 個 PR 背後的信任工程](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)
- [（二）Skill 的解剖學與 context 預算](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)
- [（三）/poteto-mode 路由器與 22 份 playbook](/posts/pstack-deep-dive-part3-router-and-playbooks-zh/)
- **（四）24 條原則：用一個名字指揮 Agent（本篇）**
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
