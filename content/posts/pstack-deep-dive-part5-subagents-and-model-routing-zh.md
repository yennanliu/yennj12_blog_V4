---
title: "pstack 深度解析（五）：Subagent 為什麼不照規矩來 — 派工合約與模型路由"
date: 2026-12-27T08:05:00+08:00
draft: false
weight: 5
description: "Subagent 是一個沒看過你對話的新人。本篇拆解 pstack 的派工合約 worker.md、為什麼 playbook 不能交給 nested agent 跑、何時該開新 agent 而不是續用舊的，以及怎麼依角色選模型與推理等級。"
categories: ["all", "ai", "tools"]
tags: ["pstack", "Multi-Agent", "Model Routing", "Context Engineering", "Cost Optimization", "繁體中文"]
authors: ["yen"]
readTime: "12 min"
series: ["pstack-deep-dive"]
---

> 多數人派 subagent 的方式：一句「幫我查一下這個」，然後等結果。\
> 回來的東西格式不對、範圍跑掉，還自作主張多改了三個檔案。\
> 問題不是模型笨，是它從頭到尾沒看過你們談好的規矩。\
> 派工是寫合約，不是傳話。

[前一篇](/posts/pstack-deep-dive-part4-principles-as-vocabulary-zh/)的原則在主對話裡運作得很好，直到你開始派 subagent。Subagent 從空白的 context 開始，沒有你的規則、沒有前面的討論、不知道你的標準。

論點是：**多 Agent 系統的品質，取決於交接的那段文字，而不是 Agent 的數量。** pstack 在這件事上改過好幾次，修改紀錄本身就是很好的教材。

---

## 一、規則傳不過去，所以要有一份合約

第二篇談過，pstack 把 59 個 skill 藏起來，不讓模型自動看到。副作用是 subagent 也看不到，而且規則只在使用者輸入斜線指令時載入。結果是主線很守規矩，一派工出去就回到模型的預設行為。

解法是一個 257 字的檔案 [`worker.md`](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/worker.md)，加上一條沒有例外的規定：**任何 Agent 的派工訊息，第一行都必須是「先讀這個檔案」。**

```
 主對話（讀過 poteto-mode）
   │  kickoff:
   │    Read /abs/path/worker.md before anything else.   ← 永遠第一行
   │    目標：…   任務：…   完成條件：…
   ▼
 Worker（空白 context）
   │  讀 worker.md → 取得操作者的規矩
   │  如果它也要派工 → 它的 kickoff 第一行也是同一句
   ▼
 Sub-worker（空白 context）
      讀 worker.md → 同一套規矩
```

這是一個會自己傳下去的合約：檔案裡的第一條規則，就是要求它再往下傳。絕對路徑也是刻意的，因為 worker 的工作目錄可能是另一個 worktree。

### 合約裡寫了什麼

`worker.md` 的每一條都對應一種 Agent 常見的失控方式：

| 規則 | 防的是什麼 |
|---|---|
| Kickoff 寫的標準就是全部的標準，不要再往上加檢查或審查 | Agent 互相加碼，一個小改動要過五關 |
| 沒寫標準時：不比 base 差，而且通過自己的測試 | 標準真空時各自解讀 |
| 只因為「這個 head 上執行失敗」或「使用者會碰到的 bug」才能擋下來 | 用風格意見卡住進度 |
| base 本來就有的問題，用一行回報就好 | 順手修別人的東西，diff 爆炸 |
| 不准呼叫會跳出問題給人看的工具 | 半夜停在一個選擇題 |
| 能反悔的就自己選，再說明選了什麼、為什麼 | 同上 |
| 只在四種情況停下來：部署、刪除資料、force-push 共用分支、傳訊息給這次執行以外的人 | 把「自己決定」誤用到不能反悔的事 |
| PR 直接開成 ready，不開 draft | PR 沒人看 |
| PR 內文最多 40 行，標題順序固定 | 每個 PR 長得不一樣，審查者每次重新適應 |

第一條最值得注意。直覺上，多加檢查是好事。但在多層委派的系統裡，每一層都「保險起見」多加一道，結果是成本以層數相乘，而且沒有人記得是誰要求的。**標準要由一個地方決定，其他人執行。**

---

## 二、誰跑 playbook？一個架構修正

早期的設計很自然：`/poteto-mode` 可以把整個任務交給一個 `poteto-agent`，讓它在背景跑完。10 月 11 日的 [#575](https://github.com/cursor/plugins/pull/575) 把這條路關掉了，改成「主對話是執行者，poteto-agent 只是被委派的人」。

原因是兩個很具體的限制：

```
 ✗ 改之前                              ✓ 改之後
 ┌──────────┐                         ┌──────────────────────┐
 │ 主對話    │                         │ 主對話                │
 └────┬─────┘                         │  playbook + todo list │ ← 你看得到
      ▼                               └──┬────────┬────────┬─┘
 ┌──────────────────┐                    ▼        ▼        ▼
 │ poteto-agent      │                 調查     寫程式    驗證
 │  playbook + todo  │ ← 你看不到        （poteto-agent，各做一件事）
 │  想派工 → 沒有     │
 │  Task 工具 → 卡住  │
 └──────────────────┘
```

1. 巢狀的 agent 可能沒有派工工具，playbook 裡「委派給 subagent」的步驟就執行不了。
2. 它的 todo list 只存在自己的 context 裡，使用者看不到進度。

一般化的教訓是：**協調者應該待在權限最完整、最看得見的那一層。** 把協調工作往下推，會同時失去工具和可觀測性。

---

## 三、派工的預設值

`poteto-mode` 規定每次派工都有同一組預設：

| 預設 | 理由 |
|---|---|
| 在背景執行 | 主線不必空等 |
| 用一般 agent 模式，不用唯讀模式 | 在 Cursor 裡唯讀模式會拿掉 MCP 工具 |
| 給檔案路徑，不貼內容 | 主線的 context 不用付兩次錢 |
| 每個角色明確指定模型 | 不靠預設值，成本可預期 |
| 主線讀 diff，自己寫總結 | 不轉貼 subagent 的自我評價 |

最後一條的原文是「You own every subagent's work」。Subagent 說「完成，全部測試通過」是一份聲稱，不是證據。主線要自己看 diff，再用自己的話總結。

### 新開還是續用？

這是一個常見的效率誘惑：上一個 agent 已經讀過整個模組，下一件事也交給它不是比較省嗎？pstack 的預設是**開新的**：

```
 後續工作需要「只存在於舊 agent 裡、而且搬不動」的東西嗎？
   │
   ├─ 是 → 續用     例：它的 checkout、還沒 commit 的修改、正在跑的程序
   │
   └─ 否 → 開新的   給它：原始任務說明
                          ＋ 之後的每一條指示
                          ＋ 前一個 agent 的報告與 branch
```

理由可以從兩個方向理解（以下是我的解讀）。第一，舊 context 裡塞滿了上一輪的嘗試，包含已經被否定的方向，模型會受它影響。第二，如果一份任務沒辦法用文字交接，代表關鍵資訊只活在某個 agent 的 context 裡，那個 agent 一死，工作就沒了。

**強迫交接，等於強迫把狀態寫下來。** 這在[第十篇](/posts/pstack-deep-dive-part10-overnight-autonomy-zh/)談整夜執行時會變成生死問題。

---

## 四、模型路由：依角色，不依任務難度

pstack 把工作分成幾種角色，每種角色有固定的模型：

```
 角色                          預設模型                        頻率
 ───────────────────────────────────────────────────────────────
 寫程式 / 文字 / 判斷          claude-opus-5-5-xhigh-fast      低，但關鍵
 機械性修改 / 大量平行 / 驗證  claude-opus-5-5-high-fast       高
 多元意見的評審團（三席）      claude-fable-5-2-high           稀少，成本最高
                              claude-opus-5-5-high-fast
                              gemini-4-neon-xhigh
```

有三個設計值得拆開看。

**驗證用低一級的推理。** 驗證工作是「執行這個指令，判斷結果是否符合條件」，判斷空間小，次數卻很多。把最貴的推理留給需要做決定的地方。

**評審團一定跨廠商。** 同一家的模型受過相似的訓練，容易在同一個地方犯錯、也容易一起漏掉。所以第二意見的定義是「同一份 prompt，換一家廠商的模型」。用同一個模型問兩次，得到的多半是同一個意見的兩種措辭。

**升級有條件。** Fable 5.2 在評審團之外不能隨意使用，只有兩種情況例外：使用者為這次任務點名，或同一份任務說明用 Opus 5.5 xhigh 跑了兩次都沒通過檢查。規則還特別補一句：光是「很難」不構成理由。

第三點是很好的成本控制模式。Agent 永遠可以說服自己這個任務特別難，所以升級條件必須是**外部可觀察的事實**（失敗兩次），而不是自我評估。

### 用預算調整整體等級

`/setup-pstack` 會問你要 `large`、`medium` 還是 `small`，然後把所有角色沿著同一條階梯往下移：

| 預算 | 移動 | 寫程式的角色 | 平行 worker |
|---|---|---|---|
| large | 不動 | xhigh | high |
| medium | 降一級 | high | medium |
| small | 降兩級 | medium | low |

好處是角色之間的**相對關係**不變：便宜的方案不會把驗證調得比寫程式還貴。結果寫成一個規則檔，一行一個角色，刪掉某行就回到預設：

```text
# defaults: 3
# budget: large (xhigh)
bug-fix: claude-opus-5-5-xhigh-fast
swarm workers: claude-opus-5-5-high-fast
arena runners: claude-fable-5-2-high, claude-opus-5-5-high-fast, gemini-4-neon-xhigh
```

---

## 五、設定檔也需要版本遷移

`# defaults: 3` 這一行看起來像註解，其實是個版本號，解決的是一個很多工具都踩過的問題。

早期的 setup 會把**所有**角色都寫進檔案，包括使用者根本沒改的。等到 pstack 的預設模型升級時，檔案裡的舊值看起來就像使用者的選擇，於是使用者被永遠釘在舊模型上。

```
 檔案寫著 bug-fix: grok-…
      │
      ├─ 使用者刻意選的？  → 應該保留
      └─ 舊版預設值？      → 應該升級
      
 沒有版本標記 → 無法區分 → 只能猜
```

現在的做法是：看到沒有 `# defaults: 3` 的檔案，就用一組明確的規則辨認「看起來像舊預設」的值並替換，其他全部當成使用者的選擇保留，最後**告訴使用者換了哪些**。

任何會寫設定檔的工具都可以直接借用這個教訓：

1. 只寫使用者明確改過的值，或者
2. 寫入時附上預設值的版本，
3. 升級時報告改了什麼，不要默默改。

---

## 六、為 Agent 保護 context

有一條原則叫 Guard the Context Window，全文只有 69 個字，但它是整個委派設計的動機。主對話的 context 是整個系統裡最貴、最不可替代的資源：它握有目標、決策歷史、使用者的偏好。

所以分工的標準不是「哪些事可以平行」，而是「哪些事會製造大量讀完就丟的內容」：

| 適合派出去 | 適合留在主線 |
|---|---|
| 讀 40 個檔案找出一個函式的呼叫者 | 決定要不要改這個函式的簽名 |
| 跑完整測試並整理失敗原因 | 判斷哪個失敗是既有的 |
| 翻三個月的 commit 找 regression | 採用哪一種修法 |
| 讀一萬行 log | 根因是否成立 |

一個實用的檢驗：subagent 花了 50,000 個 token，回報只有 300 字，而且主線不需要再讀原始資料，這次委派就是划算的。如果主線拿到回報後又把同樣的檔案讀一遍，那就是付了兩次錢。

關於 Claude Code 上的 token 控制，可以參考之前寫的[多 Agent token 最佳化](/posts/multi-agent-token-optimization-claude-code-zh/)。

---

## 七、什麼時候不要派工

委派有固定成本：寫說明、等待、審查、處理誤解。Feature playbook 的檢查點直接包含這個問題：如果單一 worker 最合適，說出原因。

不該派工的情況：

- **高度耦合的改動。** 一個功能交給一個擁有者。拆成三份再合併，合併的成本會超過寫的成本。
- **幾次工具呼叫就能完成的事。** 說明還沒寫完，事情就做完了。
- **你還說不清楚要什麼。** 說不清楚的任務，派出去只會得到幾種不同的誤解。

第三點其實是個警訊。如果寫不出完成條件，下一步應該是做原型，不是派工。

---

## 帶回去用的派工範本

```text
Read /abs/path/to/worker.md before anything else.

Goal: users stop receiving duplicate notifications after a retry.
Task: find where the second send is triggered. Do not change code.
Start from: services/notify/dispatch.ts, services/queue/retry.ts
Known: job id 4812 reproduces it.
Done when: you can name the line that sends twice, with a log or test
  output that shows it firing twice.
Report: root cause in one sentence, file:line, the output, and what you
  ruled out.
```

六個欄位：目標、任務（含禁止事項）、起點、已知、完成條件、回報格式。少了任何一個，subagent 就會自己補上，而你要到最後才會發現它補了什麼。

---

## 重點整理

- Subagent 沒看過你的規矩。用一個短檔案當合約，並讓合約自己往下傳。
- Kickoff 的標準就是全部的標準。每一層都加碼，成本會相乘。
- 協調者待在最看得見、工具最完整的那一層。
- 預設開新的 agent，強迫把狀態寫成可以交接的文字。
- 依角色選模型；升級條件用外部事實（失敗兩次），不用自我感覺；評審團跨廠商。
- 會寫設定檔的工具，要能分辨「使用者的選擇」和「過期的預設值」。

下一篇看當一個意見不夠時怎麼辦：arena、swarm、interrogate 三種平行模式。

---

> 本文依據 [`cursor/plugins`](https://github.com/cursor/plugins) commit `3f7f415`（2026-12-24，pstack 0.15.51）整理。專案更新頻繁，細節請以 repo 現況為準。

### 系列導航

- [（一）一個月 3,000 個 PR 背後的信任工程](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)
- [（二）Skill 的解剖學與 context 預算](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)
- [（三）/poteto-mode 路由器與 22 份 playbook](/posts/pstack-deep-dive-part3-router-and-playbooks-zh/)
- [（四）24 條原則：用一個名字指揮 Agent](/posts/pstack-deep-dive-part4-principles-as-vocabulary-zh/)
- **（五）Subagent 與模型路由（本篇）**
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
