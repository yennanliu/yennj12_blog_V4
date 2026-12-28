---
title: "pstack 深度解析（八）：形式化驗證走進日常 — TLA+、Lean 與 statechart"
date: 2026-12-27T08:08:00+08:00
draft: false
weight: 8
description: "測試檢查你想到的情況，模型檢查器檢查所有的情況。本篇用一個兩階段提交的 bug 說明 TLA+ 如何在 76 個狀態裡找到五步反例，以及 pstack 怎麼把結果翻譯成任何人都看得懂的狀態圖。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Formal Verification", "TLA+", "Distributed Systems", "Verification", "Testing", "繁體中文"]
authors: ["yen"]
readTime: "13 min"
series: ["pstack-deep-dive"]
---

> 「我跑了一千次都沒問題。」\
> 那個 bug 需要訊息 B 比訊息 A 早到，而且使用者剛好在這中間按了取消。\
> 測試檢查你想得到的順序。模型檢查器檢查**所有**順序。\
> 以前這要請專家。現在 Agent 會寫規格，問題變成：你怎麼相信它寫的？

[上一篇](/posts/pstack-deep-dive-part7-runtime-verification-zh/)讓 Agent 像使用者一樣操作 App。但有一類 bug，操作一萬次也未必碰得到：事件以罕見的順序發生時才會壞的那種。

論點是：**AI 讓形式化驗證的「寫」變便宜，於是真正的難題變成「信」。** pstack 在這塊的設計，幾乎全部圍繞著怎麼讓看不懂 TLA+ 的人，也能正確判斷驗證結果。

作者在演講中也說，這部分她仍在實驗，不是萬靈丹。請用同樣的心態讀這一篇。

---

## 一、先看一個 bug

這個例子來自 `statechart` 測試資料裡的 `TwoPhase`。情境是兩階段提交：一個協調者（Manager）要讓兩個資源（r1、r2）**一起**提交或一起放棄。例如同時扣庫存和扣款。

規則只有一條：**不可以有一個提交、另一個放棄。**

協調者的邏輯，用規格語言 TLA+ 寫是這樣：

```text
TMCommit ==
  /\ tmState = "init"
  /\ tmPrepared # {}          \* 有人準備好了，就提交
  /\ tmState' = "done"
  /\ msgs' = msgs \cup {[type |-> "Commit"]}
  /\ UNCHANGED <<rmState, tmPrepared>>   \* 沒寫就不代表不變
```

`#` 是「不等於」，所以第三行的意思是「準備好的集合不是空的」。看得出問題嗎？正確的條件應該是 `tmPrepared = RM`，也就是**全部**都準備好。

在 code review 裡，`length > 0` 和 `length === total` 的差別很容易滑過去。而且單元測試多半會通過，因為正常流程裡兩個都會準備好。

模型檢查器 TLC 把所有可能的順序都走一遍，總共 76 個狀態、192 個步驟，找到最短的壞路徑：

```
 步驟  發生的事                     Manager   r1          r2
 ────────────────────────────────────────────────────────────
  0    開始                         init      working     working
  1    r2 決定放棄                  init      working     aborted
  2    r1 準備好                    init      prepared    aborted
  3    Manager 收到 r1 的準備通知   init      prepared    aborted
  4    Manager 提交                 done      prepared    aborted
  5    r1 收到提交通知              done      committed   aborted   ✗
```

庫存扣了，錢沒收。修正後的版本 `TwoPhaseFixed` 是 56 個狀態、142 個步驟，所有規則都成立。

（數字取自 repo 內附的測試報告，我沒有自己重跑 TLC。）

---

## 二、測試、模型檢查、證明，差在哪

```
          覆蓋範圍
            ▲
  所有輸入、 │                              ┌──────────────┐
  所有大小   │                              │ 證明 (Lean)   │
            │                              └──────────────┘
  有限範圍內 │           ┌────────────────────┐
  的所有情況 │           │ 模型檢查 (TLA+/TLC) │
            │           └────────────────────┘
  隨機抽樣   │   ┌───────────────┐
            │   │ property-based │
  你想到的   │ ┌─┴──────┐ 測試    │
            │ │單元測試 │─────────┘
            └─┴────────┴──────────────────────────────▶ 成本
```

| 問題長這樣 | 用什麼 |
|---|---|
| 事件會不會以壞的順序發生？ | 模型檢查，TLA+ 是預設 |
| 這段程式碼對每個輸入都正確嗎？ | 直接在程式碼上跑的驗證器；沒有的話，對真實程式碼做隨機輸入測試 |
| 不管規模多大都成立嗎？ | 證明，例如 Lean |

演講給了兩個真實用途：用 TLA+ 驗證跨裝置的通知同步（這台讀過了，那台還要不要跳通知），用 Lean 證明虛擬化清單函式庫的正確性。前者是順序問題，後者是「任何高度、任何捲動位置都要對」的問題。工具跟著問題走，不是反過來。

關鍵是中間那個代價：TLC 檢查的是**模型**，而且是小模型。76 個狀態是兩個資源的情況。它不直接證明你的 TypeScript 是對的。

---

## 三、怎麼選目標

`create-formal-verification-skill` 對目標的定義是：程式碼做出的一個承諾，**打破時會傷害使用者**，而且**測試很難走到會打破它的情況**。並且要選最強的那個，不要選最容易驗證的那個。

最後半句是針對 Agent 說的。沒有這句話，它會驗證一個計數器永遠不會是負數，然後開心地回報「已完成形式化驗證」。

適合的目標通常有這些特徵：

- 兩個以上的執行者會改同一份狀態（多裝置、多分頁、重試、背景工作）
- 有取消、逾時、重連
- 有「剛好一次」「永遠不會同時」「最終一定」這類字眼的承諾
- 曾經有過「無法重現」而關掉的 bug

不適合的：CRUD 表單、單純的資料轉換、邏輯在第三方服務裡的東西。

---

## 四、怎麼相信 Agent 寫的規格

這是真正的難題。Agent 完全可能寫出一個通過檢查、但和程式碼毫無關係的模型。pstack 用幾條標準來防：

### 沒看過它失敗，就什麼都沒證明

這是最重要的一條。每個性質都必須**在一個故意弄壞的版本上失敗過**，例如拿掉一個檢查，或對調兩個步驟。

```
 正確的程式碼 ──▶ 檢查 ──▶ ✓ 通過
                              │  這只代表「檢查說沒問題」
                              ▼
 弄壞的程式碼 ──▶ 檢查 ──▶ ✗ 失敗並給出反例
                              │  這才代表「檢查看得到問題」
                              ▼
 還原 ─────────▶ 檢查 ──▶ ✓ 回到原點 → 可以交付
```

這裡有兩個層次，不要混在一起：

- **弄壞模型**：`TwoPhase` 和 `TwoPhaseFixed` 都是 TLA+ 模型。這一對只證明檢查器分得出好的和壞的模型。
- **弄壞真實程式碼**：pstack 在交付前另外要求，在真實程式碼上做一個會破壞該性質的暫時修改，照著 skill 走一遍，確認抓得到，再還原。這才證明模型和程式碼之間的連結是通的。

只做第一種，模型可能和程式碼毫無關係，而你不會發現。

這條也適用於一般測試，很多從沒失敗過的測試，其實永遠不會失敗。

### 其他幾條

| 標準 | 白話 |
|---|---|
| 忠於程式碼 | 模型的每個部分都指得到真實程式碼；模型視為不可分割的一步，在程式碼裡也必須不可分割 |
| 發現就是發現 | 現有程式碼違反性質時，回報反例，不可以削弱性質或模型直到它通過 |
| 誠實說明範圍 | 驗了什麼、界限在哪、省略了什麼 |
| 不需要懂工具也能讀 | 性質和傷害各用一句白話說明 |
| 重跑很便宜 | 一個指令、固定的工具版本 |
| 跟著程式碼走 | 記錄涵蓋哪些檔案，以及最後一次確認一致的 commit |

「不可分割的一步」是最容易出錯的地方。模型寫「讀取並更新」是一步，程式碼卻是 `await get()` 再 `await set()`，那中間的空隙就是 bug 藏身之處，而模型宣稱它不存在。

最後一條處理過期。程式碼改了、模型沒改，舊的通過結果看起來仍然像一份證明。記下同步的 commit，才知道什麼時候該重新懷疑。

---

## 五、statechart：把結果翻譯成人話

就算檢查正確，一般工程師也讀不了 TLC 的原始輸出。`statechart` 是一個編譯器，把模型的狀態空間變成 Mermaid 圖：

```
 SPEC.tla ──▶ TLC 走遍所有狀態 ──▶ 狀態圖（可能有數百個節點）
                                       │
 view.mjs ─────────────────────────────┤ 你提供的翻譯：
   state(vars)  → 人看得懂的狀態名       │ 「paid」→「已付款」
   step(action) → 人看得懂的動作名       ▼
                              合併、標記 ──▶ chart.mmd + report.md
```

例如把前面的例子簡化後畫出來：

```mermaid
stateDiagram-v2
  direction LR
  state "都在處理中" as W
  state "r1 準備好，r2 放棄" as P
  state "Manager 已決定提交" as D
  state "r1 提交，r2 放棄 ✗" as X
  [*] --> W
  W --> P: r2 放棄，r1 準備好
  P --> D: 只看到一個準備好就提交
  D --> X: r1 收到提交通知
```

（這張是我為了說明手繪的簡化版，不是工具輸出。）

它的設計規則透露出很多實務經驗：

- **標籤用操作者的語言。** 「付款中」而不是 `phase = "paying"`。看圖的人不必知道變數。
- **箭頭控制在 20 個以內。** 超過就先合併行為相同的狀態。圖的用途是讓人看懂，不是完整。
- **狀態預算 500。** 超過就只畫 bug 路徑。
- **紅色和橘色分開。** 圖上一個狀態可能代表很多模型狀態，全部違規標 `breaks`，部分違規標 `mayBreak`。

### 翻譯可以簡化，不可以說謊

這是整個設計最漂亮的地方。既然允許自訂翻譯，Agent 就可能（有意或無意地）把難看的部分藏起來。所以工具對 Lean 的證明強制執行一組規則：

> 視圖永遠不能隱藏目標定理、任何含有 `sorry` 的節點、任何自訂公理，或任何依賴未證明部分的引理。試圖隱藏，程式直接以錯誤碼 2 結束。

`sorry` 是 Lean 裡的「這裡先跳過，之後再證」。Agent 卡住時很喜歡用它，而編譯只會給一個警告。結束碼把狀況變成無法含糊的訊號：

| 結束碼 | 意義 |
|---|---|
| 0 | 證明完整，只用了標準的三條公理 |
| 1 | 稽核有發現：`sorry`、未完成的目標、未受檢查的原生運算、自訂公理 |
| 2 | 輸入無效，或視圖試圖隱藏不該隱藏的東西 |

可以搬走的原則是：**讓產生者自訂呈現方式，但由工具保證壞消息一定看得見。** 同樣的想法適用於任何 AI 產生的摘要、儀表板、測試報告。

---

## 六、從反例回到真實程式碼

模型找到 bug 不是終點。`statechart` 的最後一條指示是：把每條壞路徑**在真實程式碼上重播**，每個動作一步，寫成測試或實機重現。如果重現不了，**先假設是模型錯了**。

```
          反例（5 步）
              │
              ▼
     在真實程式碼重播每一步
        │              │
     會發生          不會發生
        │              │
        ▼              ▼
   真的 bug：       模型不忠實：
   修程式碼，       修模型，
   把重播留成測試   再檢查一次
```

這把形式化驗證放回正確的位置：它是**產生測試案例的機器**，專門產生你想不到的那種。最後留在 codebase 裡、每次 CI 都會跑的，是那個五步的測試。

---

## 七、值不值得

誠實的評估：

**變便宜的部分**：寫 TLA+ 語法、安裝工具、解讀反例。這些以前是主要門檻，現在 Agent 可以做得不錯。

**沒變便宜的部分**：決定要驗什麼性質、判斷模型的抽象是否忠實。這需要懂系統的人看過。

**新的風險**：一個錯誤的模型會給你錯誤的信心，比沒有模型更糟。

如果團隊沒有人碰過，我建議的最小嘗試是：

1. 找一個曾經發生過、和順序有關的 bug。
2. 請 Agent 對**修正前**的程式碼建模，看它能不能找到那個已知的 bug。
3. 找得到，再對修正後的版本跑，看有沒有第二個。
4. 找不到，就停在這裡，先弄清楚模型漏了什麼。

用已知答案的題目開始，你才有辦法評估這個工具在你手上準不準。

如果手上的問題只是「這個函式對奇怪的輸入會不會爆炸」，先用 property-based testing（例如 fast-check、Hypothesis）。成本低一個量級，而且直接測真實的程式碼。

---

## 重點整理

- 順序類的 bug 靠重複執行很難碰到，模型檢查器會走遍小模型的所有順序。
- `# {}`（不是空的）和 `= RM`（全部到齊）的差別，在 76 個狀態中產生一條五步的壞路徑，結果是一邊提交、一邊放棄。
- 沒看過它失敗的檢查，什麼都沒證明。用故意弄壞的版本驗證驗證器。
- 允許簡化呈現，但由工具強制顯示壞消息。
- 反例要在真實程式碼上重播，重播不了就先懷疑模型。
- 「寫」變便宜了，「選對性質」和「確認抽象忠實」還是人的工作。

下一篇回到交付：PR 開出去之後，從 CI、審查留言到 merge，怎麼不讓人一直盯著。

---

本站延伸閱讀：[Multi-Agent 狀態管理與死鎖排除](/posts/fde-interview-guide-part16-multiagent-state-deadlock-zh/)

> 本文依據 [`cursor/plugins`](https://github.com/cursor/plugins) commit `3f7f415`（2026-12-24，pstack 0.15.51）整理。專案更新頻繁，細節請以 repo 現況為準。

### 系列導航

- [（一）一個月 3,000 個 PR 背後的信任工程](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)
- [（二）Skill 的解剖學與 context 預算](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)
- [（三）/poteto-mode 路由器與 22 份 playbook](/posts/pstack-deep-dive-part3-router-and-playbooks-zh/)
- [（四）24 條原則：用一個名字指揮 Agent](/posts/pstack-deep-dive-part4-principles-as-vocabulary-zh/)
- [（五）Subagent 與模型路由](/posts/pstack-deep-dive-part5-subagents-and-model-routing-zh/)
- [（六）architect、arena、swarm、interrogate](/posts/pstack-deep-dive-part6-arena-swarm-interrogate-zh/)
- [（七）Runtime 驗證與 feature map](/posts/pstack-deep-dive-part7-runtime-verification-zh/)
- **（八）形式化驗證與 statechart（本篇）**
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
