---
title: "pstack 深度解析（六）：同時問三個模型之後 — arena、swarm 與 interrogate"
date: 2026-12-27T08:06:00+08:00
draft: false
weight: 6
description: "平行跑多個 Agent 很容易，把結果合成一個好答案很難。本篇比較 pstack 的三種平行模式：競爭設計的 arena、分工覆蓋的 swarm、專門破壞的 interrogate，以及各自的聚合規則。"
categories: ["all", "ai", "architecture"]
tags: ["pstack", "Multi-Agent", "Code Review", "System Design", "Evaluation", "Agent", "繁體中文"]
authors: ["yen"]
readTime: "12 min"
series: ["pstack-deep-dive"]
---

> 開三個 Agent 做同一件事，然後挑一個看起來最好的。\
> 這是大多數人的「多 Agent」，也是最浪費的一種。\
> 平行的難處從來不在發出去，在收回來：怎麼比、怎麼合、怎麼知道少了什麼。\
> 沒有事先講好的聚合規則，三份答案只是三倍的閱讀量。

[上一篇](/posts/pstack-deep-dive-part5-subagents-and-model-routing-zh/)談怎麼派一個 subagent。本篇談派一群。

（`interrogate` 的實際效果在[第二十一篇](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)有對照測試。）

論點是：**先決定怎麼收，再決定怎麼發。** pstack 的三個平行 skill，差異幾乎全在聚合方式：arena 挑一個再嫁接，swarm 要求每一塊都有結果，interrogate 只留下能重跑的發現。

---

## 一、先分清楚三種問題

```
 「這件事該怎麼設計？」        「這 40 塊都要做完」        「這個改動哪裡會壞？」
          │                           │                          │
          ▼                           ▼                          ▼
      ┌───────┐                   ┌───────┐                ┌─────────────┐
      │ arena │                   │ swarm │                │ interrogate │
      └───┬───┘                   └───┬───┘                └──────┬──────┘
  同一份任務，                 不同的切片，                 同一個目標，
  不同的模型                   相同的模型                   不同的模型
          │                           │                          │
          ▼                           ▼                          ▼
  挑一個當底，                 每一塊都要回報，              重跑每個發現，
  從輸家嫁接優點               缺的算缺口                    跑不出來的丟掉
```

| | arena | swarm | interrogate |
|---|---|---|---|
| 目的 | 得到一個更好的答案 | 覆蓋一個大範圍 | 找出會失敗的地方 |
| 多樣性來源 | 模型不同 | 切片不同 | 模型不同 |
| 輸出 | 一個成品 | 一張結果表 | 一份已驗證的發現清單 |
| 最怕 | 評審有偏見 | 少了一塊卻沒人發現 | 聽起來有道理但不是真的 |

選錯模式的代價很具體。用 arena 做覆蓋，三個 Agent 會做同樣的三遍；用 swarm 做設計，會得到四十個互不相容的片段。

---

## 二、最便宜的一步：architect

在動用三個模型之前，pstack 先提供一個單人版本。`architect` 的全文只有一段，要求寫程式碼之前：

1. 追過這個改動會碰到的**每一個**系統。
2. 畫出**兩種不同的**形狀（型別、簽名、模組邊界）。
3. 選其中符合三個條件的那個：每份狀態只有一個擁有者、每件事只有一種做法、呼叫者需要知道的最少。

「兩種」是關鍵。只要求一個設計，模型會給你它第一個想到的，然後替它辯護。要求兩個不同的，它才會進入比較的狀態。

三個條件也很實用，因為都可以檢查：

| 條件 | 違反時的樣子 |
|---|---|
| 狀態只有一個擁有者 | 前端 store 和後端快取都存一份「已讀」，再寫程式同步 |
| 一件事只有一種做法 | `sendNow()`、`send({immediate: true})`、`queue.flush()` 都能立即送出 |
| 呼叫者知道最少 | 呼叫前必須先呼叫 `init()`，而且順序不能錯 |

只有大型或有爭議的設計，才升級到 arena。

---

## 三、arena：競爭之後要合成

arena 有六個階段。大多數人自己做「多模型比較」時只做了 B 和 D：

```
 A. Frame        定義成品 + 3～6 條評分標準（標準不告訴參賽者）
      │
      ▼
 B. Fan out      每位參賽者：同一份任務、自己的 worktree、附上取捨說明
      │
      ▼
 C. Cross-judge  一位唯讀評審，不能和主線是同一家廠商
      │
      ▼
 D. Pick base    主線逐條評分，再和評審比對
      │
      ▼
 E. Graft        從每個輸家挑 1～2 個優點，手工融入
      │
      ▼
 F. Verify       像驗證任何成品一樣驗證
```

### A：prompt 就是合約

每位參賽者拿到完全一樣的 prompt，所以它必須自足。更微妙的是評分標準：**參賽者只看得到任務，看不到標準。**

為什麼要藏？如果告訴它們「會依可擴充性評分」，你會收到三份強調自己很可擴充的說明。藏起來，才看得出誰在沒被提醒的情況下就做對了。這和考試不發評分細則是同一個道理。

代價是：如果標準裡有參賽者不可能猜到的硬性需求，那應該寫進任務，而不是藏在標準裡。

### C：評審的迴避制度

規則是評審不能和主線的模型同一家廠商，而且 Fable 算在 Claude 這一家裡。主線也會自己評分，如果評審和主線有同樣的偏好，兩票其實是一票。

這條規則需要環境裡有其他廠商的模型。找不到時，skill 要求跳過評審並明說。在 Claude Code 上，其他廠商的模型會被換成 session 自己的模型，所以得不到真正的跨廠商評審（見第十二篇）。

比對的結果有明確的解讀：

- **一致** → 確認選擇。
- **不一致** → 其中一方有偏見，或標準寫得含糊。兩份說明都讀完再決定。

不一致在這裡被當成**訊號**，而不是要用投票解決的麻煩。

### E：嫁接，不是平均

這是 arena 最有價值的一步。選出底稿之後，再走一次每個輸家，找出值得搬過來的東西，通常一個輸家只有一兩樣，而且要**手工**融入，維持整體是同一個心智模型。

```
 候選 A（底稿） 乾淨的邊界，但沒處理部分失敗
 候選 B         介面混亂，但有一個很好的重試語意   ──┐
 候選 C         過度設計，但錯誤型別分得很清楚     ──┤
                                                   ▼
 成品 = A 的結構 + B 的重試語意 + C 的錯誤分類（重新寫進 A 的風格）
```

直接複製貼上會得到一個有三種口音的設計。

### 發散和收斂都有意義

arena 還規定了兩種極端結果的處理：

| 結果 | 意義 | 動作 |
|---|---|---|
| 三個都長得差不多 | 問題有明顯的解 | 直接採用，不必嫁接 |
| 三個天差地遠 | **題目沒出好** | 回到階段 A 重新定義，不要取平均 |

第二條很反直覺。一般人看到分歧會想折衷，但三個能力都不錯的模型給出完全不同的答案，多半是因為它們在回答不同的問題。折衷出來的東西不會是任何問題的答案。

---

## 四、swarm：沒回報不等於通過

swarm 處理大量相對獨立的工作：審 40 個模組、驗證 12 個 commit、在 5 種設定下跑同一個測試。它有兩種形狀：切片（每人一塊）和競賽（同一份任務跑 N 次）。

切片的重點是每份說明都要能獨立成立，並規定回報只有三種狀態：

- `PASS`：附證據。
- `ISSUES`：列出**所有**能證明的問題，不是只列第一個。
- `BLOCKED`：做不了，說明原因。

然後是聚合規則，三條都是在防同一件事：

```
 12 個 worker 出發
   ├─ 9 個 PASS（有記錄 SHA）        → 計入
   ├─ 1 個 ISSUES                    → 計入
   ├─ 1 個 PASS，但沒寫驗的是哪個 SHA → 丟棄，重派一次
   │      └─ 第二次還是沒寫           → 記為「缺口」
   └─ 1 個沒回來                     → 記為「缺口」

 ✗ 錯誤的總結：「11 個回報，10 個通過」
 ✓ 正確的總結：「9 通過、1 有問題、2 個缺口，因此尚未覆蓋完成」
```

**缺口不算通過。** 這句話看似理所當然，但大型平行工作最常見的錯誤，就是總結時只看有回來的那些。

要求記錄 SHA 也是實務教訓：branch 會移動，worker 驗證的可能是十分鐘前的版本。沒有 SHA 的 PASS，不知道是在說誰通過。

競賽模式則要求**事先**宣告選擇規則：先通過者勝、全部排名、還是取最好的。先看到結果再決定規則，等於是在挑自己喜歡的答案。

---

## 五、interrogate：不能重跑的意見不算數

請 AI 審查程式碼，最大的問題不是漏掉 bug，而是太多聽起來合理的意見：「這裡可能有 race condition」「建議考慮錯誤處理」。每一條都要花人去判斷真假。

interrogate 用一條規則解決：**發現必須附上一次執行。** 給對手的任務說明大意是：

> 弄壞這個改動。每個發現都要用對真實程式碼的執行來證明：會失敗的測試、重現腳本、或顯示錯誤行為的指令輸出。沒有執行過的就不要寫，包括風格、命名、結構，以及要等未來某個改動才會發生的風險。沒有發現也是合格的結果。

主線收到之後，**自己把每個指令重跑一遍**，輸出真的顯示失敗、而且違反了這次改動的意圖，才留下。

```
 對手 1 ─▶ 5 個發現 ─┐
 對手 2 ─▶ 3 個發現 ─┼─▶ 重跑 ─▶ 合併同根因 ─▶ 報告
 對手 3 ─▶ 0 個發現 ─┘     │                    ├─ Intent
                           └─ 跑不出來 ─────────▶ ├─ Findings（指令＋輸出）
                                                └─ Dropped（每位丟了幾個、為什麼）
```

三個細節很有學問：

**「沒有發現也是合格的結果」。** 不寫這句，模型會為了交差而硬湊。

**保留 Dropped 清單。** 讓你看到哪個對手常誤報，也讓「丟掉」這個動作能被稽核。

**不修正。** interrogate 只回報。發現者同時負責修正，會傾向報告自己會修的東西。

它也明確跳過 arena 的評審、選底稿、嫁接三個階段。因為不同對手找到的是不同的失敗，正確的聚合是**聯集**，而不是選出最好的一份。這再次說明聚合方式才是核心。

### 對照組：thermos

同一個 repo 裡還有另一個審查 plugin `thermos`，走的是不同路線：同時派兩個 subagent，一個看 bug 與安全，一個看程式碼品質，再由主線綜合，重疊的發現加權。

| | interrogate | thermos |
|---|---|---|
| 分工方式 | 同任務，不同模型 | 不同視角 |
| 收錄門檻 | 必須能重跑 | 附檔案位置與證據 |
| 能抓到 | 現在就會壞的行為 | 還包括結構、可維護性、檔案膨脹 |
| 抓不到 | 設計上的長期問題 | 需要人判斷真偽的比例較高 |
| 適合 | 合併前的最後一關 | 重構或大改之後的體檢 |

兩者不是替代關係。interrogate 用高門檻換到低噪音，代價是它刻意對「這個檔案太大了」這種真問題保持沉默。

---

## 六、成本與選擇

三個模型的 arena，至少是三份產出，加一位評審，再加主線完整讀過三份。粗略抓是單一 Agent 的四到五倍（我的估算，未實測）。所以多數情況不該用：

```
 有明確慣例可以照抄？       ──▶ 直接做
 一個函式以內？             ──▶ 直接做
 跨函式邊界？               ──▶ architect（一個模型，兩種草圖）
 做錯了很難改（API、schema、
 核心型別），而且沒有先例？ ──▶ arena
 範圍大、可以切開？         ──▶ swarm
 已經做完，風險高？         ──▶ interrogate
```

指南特別提醒的一個坑是：不要對**沒有程式碼的抽象計畫**跑 interrogate。沒有東西可以執行，對手只能發明風險，你會花一整天回應不會發生的問題。如果設計有疑慮，先做原型，再讓它們攻擊原型。

---

## 帶回去用的四條規則

不裝 pstack 也能立即套用：

1. **先寫聚合規則，再發任務。** 寫不出來就先別平行。
2. **評審換一家廠商。** 至少不要用產出者自己的模型。
3. **把「沒回報」列成獨立的一欄。** 總結時一定要有缺口數。
4. **審查意見附上可重跑的指令。** 附不出來的，降級成「參考」，不擋 merge。

---

## 重點整理

- 三種模式的本質差異是聚合：**arena 選一個再嫁接，swarm 要求完整覆蓋，interrogate 取已驗證的聯集。**
- 評分標準對參賽者保密；評審迴避同廠商；分歧是題目沒出好的訊號。
- 缺口不算通過；沒有 SHA 的 PASS 沒有意義。
- 「跑給我看」是過濾 AI 審查噪音最有效的一條規則。
- 多模型很貴，保留給做錯了難以回頭的決定。

下一篇進入 pstack 的核心：怎麼讓 Agent 像使用者一樣操作 App，並留下證據。

---

本站延伸閱讀：[專責化 Agent 協作模式](/posts/specialized-agent-orchestration-patterns-zh/)

> 本文依據 [`cursor/plugins`](https://github.com/cursor/plugins) commit `3f7f415`（2026-12-24，pstack 0.15.51）整理。專案更新頻繁，細節請以 repo 現況為準。

### 系列導航

- [（一）一個月 3,000 個 PR 背後的信任工程](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)
- [（二）Skill 的解剖學與 context 預算](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)
- [（三）/poteto-mode 路由器與 22 份 playbook](/posts/pstack-deep-dive-part3-router-and-playbooks-zh/)
- [（四）24 條原則：用一個名字指揮 Agent](/posts/pstack-deep-dive-part4-principles-as-vocabulary-zh/)
- [（五）Subagent 與模型路由](/posts/pstack-deep-dive-part5-subagents-and-model-routing-zh/)
- **（六）architect、arena、swarm、interrogate（本篇）**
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
