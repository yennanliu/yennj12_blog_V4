---
title: "pstack 深度解析（十五）：從零開始 — 寫一個分帳 App，然後和沒裝的版本比"
date: 2026-12-27T17:15:00+08:00
draft: false
weight: 15
description: "用同一句 prompt 請 pstack 和一般 Claude Code 各寫一個旅行分帳 App。pstack 花了三倍的錢，設計和自我檢查更仔細，但十二項隱藏檢查結果完全相同。本篇說明過程，以及為什麼全新的小專案不是它的主場。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Claude Code", "Agent", "TypeScript", "Testing", "Evaluation", "繁體中文"]
authors: ["yen"]
readTime: "8 min"
series: ["pstack-deep-dive"]
---

> 你花三倍的錢，請了一位很嚴謹的工程師。\
> 他先畫設計、再分工、再審查、再驗證。\
> 旁邊那位直接動手，四分鐘交件。\
> 然後你發現，兩個人交的東西一樣好。

這是實作的第一個案例，也是對 pstack 最不利的一個。我把它放在最前面，因為多數人第一次試這類工具，都是叫它「從零寫個小東西」，然後根據結果下結論。**這個測法很可能會讓你得到錯的印象**，不論是哪個方向。

---

## 一、題目

一個旅行分帳的網頁 App。挑它是因為小，但有幾個真正容易錯的地方：

```text
從零做一個旅行分帳的網頁 App，叫 TripSplit。

使用者要能做的事：
- 建立一趟旅行的成員名單
- 記一筆支出：誰付的、多少錢、什麼項目、由哪些人分攤（平分）
- 看每個人目前該收或該付多少
- 看「怎麼結清」：用盡量少的轉帳次數把帳清掉
- 刪掉記錯的支出

限制：
- 金額是新台幣整數。除不盡的時候，不能有錢憑空消失或多出來。
- 沒有後端，資料存在瀏覽器，重新整理後還在。
- 用 TypeScript。`npm run dev` 能打開，`npm test` 能跑測試。
- 介面用繁體中文，手機寬度也能用。

做完後請在真的瀏覽器裡（可以用 Playwright）從頭操作一次，確認能用。（以下略）
```

其中有三個陷阱：100 元三個人分（零頭給誰）、最少轉帳次數（貪婪法不一定最少），以及瀏覽器裡的資料壞掉時怎麼辦。

---

## 二、pstack 怎麼做

它選了 [Feature playbook](/posts/pstack-deep-dive-part3-router-and-playbooks-zh/)，過程可以從 log 還原：

```
 主 Agent                                        Subagent（opus / high）
 ────────                                        ──────────────────────
 重述目標與最小做法
 讀 adapter、playbook、幾條原則
        │
        │  ① 寫完整設計：型別、函式、邊界、
        │     演算法、測試案例、完成條件
        ├───────────────────────────────────────▶ 領域邏輯 + 測試
        │                                         儲存邊界 + 測試
        │                                         UI
        │                                         e2e，兩種寬度截圖
        │                                         ② 看截圖 → 修版面
        │                                         ③ 證明檢查會失敗
        ◀─────────────────────────── 回報 ────────┤
 ④ 自己讀 diff、重跑全部檢查
 ⑤ 另寫一支腳本，用手算的數字核對
 發現 e2e 和 dev server 打架 → 修掉
```

有四個地方值得學，即使你不用 pstack：

**① 先給資料形狀，再叫人寫程式。** 交給 subagent 的說明不是「做一個分帳 App」，而是已經決定好的設計。例如：

> One monotonic nextId; ids are never reused after a deletion.
>
> splitExpense: each participant pays floor(amount/k), and the remainder r is 1 extra dollar each for r consecutive participants starting at index `expense.id % k`. Deterministic, so deleting another expense never changes these shares.

「刪掉別筆支出，不會改變這一筆的分攤」是使用者不會提出、但錯了會很困惑的規則。它在寫任何程式之前就定下來了。

**② 要求看截圖。** 完成條件寫的是「看過兩種寬度的截圖，並修掉看起來不對的地方」，不是「測試通過」。它確實因此修了版面。

**③ 證明檢查會失敗。** Subagent 為版面重疊寫了一項檢查，接著有一步叫 `Prove the overlap check fails on the old layout and passes on the new`。這是[第八篇](/posts/pstack-deep-dive-part8-formal-verification-statechart-zh/)那句話的實踐：沒看過它失敗的檢查，什麼都沒證明。下一篇會看到，我自己就栽在這件事上。

**④⑤ 審查的人自己動手。** 主 Agent 沒有轉述 subagent 的「全部通過」，而是另寫一支腳本，用自己算的數字驗一次。這一步抓到一個真問題：Vite 一個專案只允許一個 dev server，所以開著 `npm run dev` 就跑不了 e2e。

---

## 三、沒裝 pstack 的版本

同一句 prompt，同一個模型。4 分鐘，0.87 美元，一個 commit。

它也處理了三個陷阱：零頭輪流多付、用子集合動態規劃求**真正**最少的轉帳次數（並用窮舉法比對 400 組隨機帳目）、壞掉的資料先備份再從空白開始。它還在驗證時發現並修掉一個 bug：清空旅行後，表單上舊的付款人會套到新成員身上。

![兩個版本輸入相同資料後的畫面](/images/posts/pstack/trip-compare.png)

輸入同樣的資料，兩邊的淨額和轉帳完全一致。老實說，我覺得右邊看起來更完整：它有旅行名稱、支出總額和「開始新的旅行」。pstack 版本沒有清空功能，它自己在報告裡承認這點，還建議下一步先補。

---

## 四、隱藏檢查

看過兩份程式碼之後，我另寫了一支腳本，專挑容易壞的地方，兩邊跑同一份：

| 檢查 | pstack | 沒有 |
|---|---|---|
| 375px 寬沒有橫向捲動 | ✅ | ✅ |
| 兩個分頁各記一筆，兩筆都還在 | ✅ | ✅ |
| 拒絕 `0`、`-5`、`12.5`、`1e3`、`999999999`、`abc`、空白 | ✅ 7/7 | ✅ 7/7 |
| 項目名稱放 HTML，不會被執行 | ✅ | ✅ |
| 連點兩下「新增」只記一筆 | ✅ | ✅ |
| 資料損毀後，原始內容仍保留 | ✅ | ✅ |

**完全平手。** 我原本以為兩個分頁那一項會分出高下，因為 pstack 在設計裡特別提到它，而另一邊的報告沒有提。結果沒有。

再看規模：

| | pstack | 沒有 |
|---|---|---|
| 時間 | 13.0 分 | 4.0 分 |
| 費用 | $2.68 | $0.87 |
| 正式的 TypeScript | 約 820 行 | 約 660 行 |
| 單元測試 | 72 | 15 |
| Commit | 7 | 1 |

README 說 pstack 幫你「寫更少但品質更高的程式碼」。在這一次，它寫得比較多。

---

## 五、那多付的錢買到什麼

結構上的確有差別。pstack 版本用品牌型別區分 `MemberId` 和 `ExpenseId`，把兩者搞混會編譯失敗；用一張表把每種失敗對應到訊息；UI 拆成多個元件，而不是一個 360 行的 `App.tsx`。Commit 也分成七步，設計要求每一步都要通過檢查。

這些是**對未來的投資**，而隱藏檢查只量得到現在。所以準確的說法是：在交件的當下，使用者得不到任何差別。值不值得，取決於這個專案會不會活下去。

```
  價值
   ▲
   │                                      ╱  嚴謹流程
   │                                  ╱
   │                              ╱
   │  ───────────────────────╳──────────────  直接動手
   │                     ╱
   │                 ╱
   │   ← 這個案例在這裡
   └──────────────────────────────────────────▶ 專案的規模、壽命、
      用完就丟       小工具      很多人在改      出錯的代價
```

（示意圖，不是測量結果。）

為什麼全新的小專案差距最小？我的解釋是，pstack 要解決的問題在這裡還不存在：

| pstack 防的事 | 在全新專案 |
|---|---|
| Agent 複製 repo 裡的壞範例 | 沒有舊程式碼 |
| 改 A 弄壞 B | 還沒有 B |
| 不知道怎麼啟動、怎麼操作 | 剛剛才自己寫的 |
| 需求藏在歷史裡 | 需求都在 prompt 裡 |

加上這題的規格寫得很清楚，陷阱幾乎都直接點名了。現在的模型在這種條件下已經很強。

---

## 六、我的建議

- **原型、小工具、要丟掉的東西：不要用。** 直接叫 Agent 寫，把省下來的時間拿去給人試用。
- **確定會長期維護的新專案：可以用，但理由是地基，不是這次的品質。** 更划算的做法是先直接寫出來，確定有人用，再補驗證 skill（第十九篇會示範）。
- **不論用不用，都可以抄這四句話**：先定資料形狀；完成條件包含「看過截圖」；證明新寫的檢查會失敗；審查的人要自己跑一次。

這四句話不需要外掛，貼進 prompt 就行。

---

## 重點整理

- 同一題、同一個模型：pstack 花了約三倍的時間和費用，隱藏檢查平手。
- 過程確實比較嚴謹，也抓到一個 e2e 和 dev server 衝突的真問題。
- 多買到的是型別、模組邊界、測試和分段的 commit，屬於對未來的投資。
- 每個條件只跑一次，不能推論「永遠平手」。
- 用全新小專案來評估這類工作流，會低估它，因為它要防的問題還沒出現。

下一篇換到它的主場：一個已經有規則、有歷史、有使用者的專案。

---

> 本文依據 [`cursor/plugins`](https://github.com/cursor/plugins) commit `3f7f415`（2026-12-24，pstack 0.15.51）整理。專案更新頻繁，細節請以 repo 現況為準。

### 系列導航

- [（一）一個月 3,000 個 PR 背後的信任工程](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)
- [（二）Skill 的解剖學與 context 預算](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)
- [（三）/poteto-mode 路由器與 22 份 playbook](/posts/pstack-deep-dive-part3-router-and-playbooks-zh/)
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
- **（十五）從零開始：TripSplit（本篇）**
- [（十六）既有專案的一張 issue：InvestSkill](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)
- [（十七）給既有專案眼睛：agent_auto_system](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/)
- [（十八）測試全綠的 bug](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/)
- [（十九）設定完成之後的日常](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)
- [（二十）結算：什麼時候值得](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)
- [（二十一）重跑一次，兩個結論變了](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
