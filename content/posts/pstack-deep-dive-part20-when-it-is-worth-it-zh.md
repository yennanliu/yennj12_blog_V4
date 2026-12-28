---
title: "pstack 深度解析（二十）：結算 — 十七次執行之後，什麼時候值得"
date: 2026-12-27T17:43:00+08:00
draft: false
weight: 20
description: "把七篇實作的所有執行放在一起：六組同題比較中，pstack 花了約 2.1 倍的時間和費用，只有一組的結果明顯較好。本篇說明那一組有什麼不同、錢真正該花在哪裡，以及一套不必安裝就能用的做法。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Claude Code", "Agent", "Evaluation", "Verification", "Productivity", "繁體中文"]
authors: ["yen"]
readTime: "8 min"
series: ["pstack-deep-dive"]
---

> 寫了十三篇介紹一套工作流，又花了七篇實際使用它。\
> 如果結論是「大家都該裝」，你應該懷疑我。\
> 結論是：大部分的日常工作，不用裝。\
> 但它教的那件事，你應該明天就開始做。

這一篇沒有新的實驗，只把[第十四篇](/posts/pstack-deep-dive-part14-install-and-first-run-zh/)以來的結果加總，然後說明我會怎麼用。

> **後續更新：** 發布後我補了兩項實驗。issue #57 兩邊各再做四次，差距變小（選對根因 4/5 對 2/5）；另開 session 審查，約 0.8 美元就能擋下第十九篇的錯誤。下面受影響的段落已經改過，完整過程在[第二十一篇](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)。

---

## 一、全部的帳

### 同一題，兩邊都做

| 任務 | pstack | 一般 Claude Code | 誰的結果比較好 |
|---|---|---|---|
| [從零寫 TripSplit](/posts/pstack-deep-dive-part15-from-scratch-tripsplit-zh/) | $2.68／13.0 分 | $0.87／4.0 分 | 平手 |
| [InvestSkill 的 issue #57](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/) | $1.08／9.0 分 | $0.62／1.8 分 | 這一次 **pstack** 明顯較好；重做後差距變小 |
| [勾選框 bug](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/) | $1.08／2.4 分 | $1.00／5.0 分 | 修正等效；一般版多一個好的防護 |
| 份數分攤，都沒有設定 | $1.99／6.0 分 | $0.87／2.8 分 | 平手 |
| 備註，專案沒有防護 | $1.24／1.8 分 | $0.53／0.9 分 | 平手，都會弄丟備註 |
| 備註，專案有防護 | $3.31／7.7 分 | $1.49／4.7 分 | 平手，都正確 |
| **合計** | **$11.38／39.9 分** | **$5.38／19.2 分** | |

約 2.1 倍的費用，2.1 倍的時間。六題裡，一題較好，而且重做後不再那麼明顯。

另外，份數分攤還有一次「pstack＋設定」（$2.70／8.0 分），[第一次交出的版本會弄丟支出](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)，是所有執行裡最嚴重的錯誤。

### 只做一次的投資

| 投資 | 費用 | 買到什麼 |
|---|---|---|
| `setup-pstack` | $0.24 | 每個角色用哪個模型 |
| [`agent_auto_system` 驗證 skill](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/) | $3.53 | 安全的操作環境，找到三個問題 |
| TripSplit 驗證 skill | $1.75 | 五份功能地圖 |
| 修正舊分頁問題，加上防護 | $2.95 | 之後的功能不再弄丟資料 |

上面兩張表加上那次例外，總共 17 次執行，約 28 美元。這是 CLI 回報的 API 等值價格。

---

## 二、為什麼只有一題勝出

Issue #57 和其他五題的差別，不在大小，也不在難度。它的錯誤**有時候才出現**，而且**看起來是對的**：財報圖表的長條高度畫錯，但版面完整。

| 任務 | 錯誤會不會自己現形 |
|---|---|
| 從零寫 App | 會，操作一次就看到 |
| 勾選框 | 會，已經有人描述症狀 |
| 份數、備註的基本功能 | 會，測試和截圖都看得到 |
| 圖表列印 | **不會**，要重複很多次並量測 |

一般版 Agent 的能力已經足以處理「看得到的錯誤」。流程的額外成本，只有在錯誤不會自己現形時才有回報。

但是，舊分頁弄丟資料也屬於「不會自己現形」，pstack 卻沒有抓到。它知道有風險，寫進報告，然後交件。所以流程只是提高機率，不是保證。#57 重做的四次裡，它也有一次選了會畫錯的做法。

---

## 三、錢真正該花在哪裡

[上一篇](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)的四格表，是整個系列裡我最希望你帶走的結果（每格一次執行）：

```
                     專案沒有防護          專案有防護
                  ┌──────────────────┬──────────────────┐
  一般 Claude Code │ ❌ 弄丟資料 $0.53 │ ✅ 正確   $1.49  │
                  ├──────────────────┼──────────────────┤
  pstack          │ ❌ 弄丟資料 $1.24 │ ✅ 正確   $3.31  │
                  └──────────────────┴──────────────────┘
                     換工具：結果不變（上下比較）
                     換專案：結果改變（左右比較）
```

也就是說，錢有兩種花法：

- **花在每次執行的流程上**：更多角色、更多審查。用完就沒了，下次要再付。
- **花在專案裡**：驗證腳本、會失敗的檢查、一段說明原因的文字。付一次，之後每個 Agent 都受益，包括便宜的那些。

這不是在反對 pstack。這正是它的作者在演講和對談裡一直強調的事：真正的工作是把環境改造成 Agent 不容易犯錯的樣子，skill 只是最外層。只看外掛清單，很容易把順序看反。

pstack 在這裡的角色，比較像**產生這些資產的工具**。驗證 skill、功能地圖、凍結舊版的測試，都是用它做出來的。一般 Claude Code 能不能做出同樣品質的資產，我沒有測。[第十八篇](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/)裡它自己加了一個更好的靜態檢查，所以我猜可以。

---

## 四、我會怎麼用

```
 這個程式會活超過一個月嗎？
   │
   ├─ 不會 ─────────────▶ 直接叫 Agent 寫
   │
   └─ 會
       │
       ▼
   Agent 有辦法自己啟動並操作它嗎？
       │
       ├─ 沒有 ──────────▶ 先投資：/create-verification-skill
       │                   或自己寫啟動腳本＋3 份功能地圖
       └─ 有
           │
           ▼
       這次的錯誤會自己現形嗎？
           │
           ├─ 會 ────────▶ 一般 Claude Code，請它照地圖驗證
           │
           └─ 不會 ──────▶ 做完後另開 session 審查，
              時序、並行、資料格式、      寫明「不能壞的事」；
              金額、權限、對外動作        還不夠再用 /poteto-mode
```

具體到這三個專案：

- **TripSplit**：驗證 skill 和防護留著，日常功能用一般 Claude Code。
- **InvestSkill**：prompt 為主、輸出會影響投資判斷。會影響數字或圖表的改動用 `/poteto-mode`，文字修改不用。
- **agent_auto_system**：驗證 skill 最值得，因為它會對外投履歷和寄信。那道擋住對外連線的防護，比任何 prompt 都重要。

### 不安裝也能用的版本

整套實作裡，真正改變結果的句子只有幾句。貼進 `CLAUDE.md` 或 prompt 就行：

```text
- 交付報告要分開列出：實際執行過的、從程式碼推論的。
- 會弄丟資料、花錢或對外發送的推論，不能只寫進報告，要先實測。
- 結果可能受時間影響時，要重複執行。次數用 3 ÷ 在意的失敗率估算（5% 就是 60 次），回報失敗次數。
- 新的檢查，要先用修正前的版本證明它會失敗。
- 修 bug 時，讓同樣的錯以後會自動失敗，錯誤訊息要寫出正確做法。
- 改變資料格式時，也要測舊程式讀寫新資料。
```

第二句是我從這次的失敗補上的。我還沒有測過整組規則的效果，請把它當成起點。

---

## 五、這些結論的弱點

- **每個條件只跑一次。** 六題有五題看不出明顯差別，不代表真的一樣好，可能只是我的檢查量不出差別。只有 issue #57 後來重做到每邊五次，結果差距縮小了，其他五題也可能會變。
- **檢查是我寫的，題目是我挑的。** 備註那一題是知道坑在哪裡之後才選的。它能證明防護擋得住**這一種**錯，不能證明一般的品質提升。
- **預算是 medium，而且在 Claude Code 上。** 少了 pstack 設計中最重要的一環：另一家廠商的評審。用 Cursor 加上預設預算，結果可能更好，也應該會更貴。
- **都是小任務。** 沒有測到大型重構、[過夜執行](/posts/pstack-deep-dive-part10-overnight-autonomy-zh/)或好幾個人同時改。那些才是作者主要的使用情境，這裡的倍數不能直接套用。
- **沒有計算人的時間。** 如果 pstack 讓你少看一次 diff，2 美元微不足道。但這個系列裡，我好幾次發現報告漏掉或沒有確認的事，所以我不敢少看。

最後一點也許最重要。pstack 的承諾是讓你可以放心不看。在這些任務上，**我還沒有到那個程度**。

---

## 六、回到第一篇的問題

[第一篇](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)問：有人一個月 merge 3,000 個 PR，憑什麼敢？理論部分的答案是證據、獨立性，和會失敗的檢查。

實際做過之後，我會補一句：**信任不是裝來的，是一個一個 bug 換來的。**

`TripSplit` 現在有一個角落我真的敢不看：存檔格式。因為那裡壞過一次，留下了會失敗的檢查，我也親手攻擊過它。其他地方還沒有。3,000 個 PR 的背後，大概就是幾百個這樣的角落。

所以下次 Agent 交出有問題的東西，先不要急著換工具或改 prompt。問一句：**這個錯，怎樣才會自動失敗？** 然後把答案 commit 進去。

---

## 重點整理

- 六組同題比較，pstack 約 2.1 倍的費用和時間，一組較好，其餘平手或互有優劣。
- 它勝出的那一題，錯誤偶爾才出現，而且看起來是對的。重做之後是 4/5 對 2/5，樣本太小，不能說明顯。
- 專案有沒有防護會改變結果；用哪個工具，在那個案例裡不會。
- 優先把錢花在 repo 裡的資產：能操作 App 的腳本、會失敗的檢查。
- 日常用一般 Agent，錯誤不會自己現形的工作，先另開 session 審查，不夠再用完整流程。
- 每個條件一次、小任務、medium 預算。請用你自己的專案重做一次，[第十四篇](/posts/pstack-deep-dive-part14-install-and-first-run-zh/)有做法。

---

本站延伸閱讀：[多 Agent token 最佳化](/posts/multi-agent-token-optimization-claude-code-zh/)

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
- [（十五）從零開始：TripSplit](/posts/pstack-deep-dive-part15-from-scratch-tripsplit-zh/)
- [（十六）既有專案的一張 issue：InvestSkill](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)
- [（十七）給既有專案眼睛：agent_auto_system](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/)
- [（十八）測試全綠的 bug](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/)
- [（十九）設定完成之後的日常](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)
- **（二十）結算：什麼時候值得（本篇）**
- [（二十一）重跑一次，兩個結論變了](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
