---
title: "pstack 深度解析（十四）：真的裝起來 — 安裝、設定，與一個公平的實驗"
date: 2026-12-27T17:14:00+08:00
draft: false
weight: 14
description: "前十三篇都在讀原始碼，從這篇開始動手。在 Claude Code 裡實際安裝 pstack、把影響限制在單一專案，並設計一個能比較「有」和「沒有」的實驗：同一句 prompt、同一個 commit、事後才跑的隱藏檢查。"
categories: ["all", "ai", "tools"]
tags: ["pstack", "Claude Code", "Agent", "Engineering Practice", "Evaluation", "繁體中文"]
authors: ["yen"]
readTime: "8 min"
series: ["pstack-deep-dive"]
---

> 讀完一套工作流，很容易寫出「它會讓品質變好」。\
> 但那是推論，不是觀察。\
> 要知道它有沒有用，得把它裝起來，叫它做事，\
> 再叫一個沒有它的 Agent 做同一件事。

[前十三篇](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)拆的是設計。接下來七篇是實作：在三個專案上跑 pstack，把過程、畫面、帳單和失敗都記下來。三個專案都是我自己的：TripSplit 是為了實驗新寫的，另外兩個是我平常就在開發的 repo。

| 篇 | 情境 | 專案 |
|---|---|---|
| 14（本篇） | 安裝與實驗設計 | — |
| 15 | 從零開始 | TripSplit，新寫的分帳 App |
| 16 | 既有專案，一張真實 issue | InvestSkill |
| 17～18 | 既有專案，先給 Agent 眼睛，再修 bug | agent_auto_system |
| 19 | 設定完成之後的日常 | TripSplit，續作 |
| 20 | 結算 | 全部 |

先把結論的方向說清楚：**pstack 不是每次都贏。** 有一個案例它多花三倍的錢，結果和沒裝一樣。也有一個案例，沒裝的版本交出了會畫錯財報圖表的修正，而且自己以為驗證過了。這兩種結果都會如實寫出來。

---

## 一、安裝：兩行指令

我用的是 [自己的 fork](https://github.com/yennanliu/plugins/tree/main/pstack)，內容和上游的 commit `3f7f415`（pstack 0.15.51）完全相同。環境是 Claude Code 2.1.358，模型是 Opus 5.6。

```bash
claude plugin marketplace add cursor/plugins        # 上游；要用 fork 就換成 <帳號>/plugins
cd <你的專案>
claude plugin install pstack@cursor-plugins --scope project
```

![安裝 pstack 的終端機畫面](/images/posts/pstack/install.png)

要注意 `--scope project`。預設的 scope 是 `user`，會讓 pstack 出現在你**每一個**專案裡。固定的 context 成本倒不是問題，雖然 `claude plugin details` 會讓你以為是：

```
Component inventory
  Skills (60)   Agents (2)   Hooks (0)   MCP servers (0)

Projected token cost
  Always-on:   ~4,863 tok   added to every session
```

**這個數字高估了很多。** 它是預估值，看來把 60 個 skill 的描述全部算進去。但其中 59 個設了 `disable-model-invocation: true`，不會放進模型看得到的清單（[第二篇](/posts/pstack-deep-dive-part2-skill-anatomy-and-context-budget-zh/)）。我去翻實驗的 session 紀錄，每一次的 skill 清單裡，屬於 pstack 的都只有 `setup-pstack` 一行，298 個字元，大約幾十到一百個 token。工具的預估也是一種聲稱，要看實際送出去的內容才算數。

那為什麼還要限制在專案裡？因為會跟著跑的不只是描述：每個專案的 `/` 選單多出 60 個指令，下一節的模型規則也會影響所有 session。只在用得到它的地方裝，比較好管理。

`--scope project` 會寫一個 `.claude/settings.json`。我原本以為 commit 這個檔案，隊友 clone 下來就能用。**不是這樣。** 我把專案 clone 到另一個資料夾執行，Agent 做完事之後在報告最後補了一句：pstack 沒有安裝，它是直接完成的。

原因是安裝紀錄綁在資料夾的絕對路徑上（`~/.claude/plugins/installed_plugins.json` 的 `projectPath`）。更容易誤會的是，在那個 clone 裡執行 `claude plugin list`，還是會看到 pstack 顯示 `✔ enabled`。所以：

- 每個人、每個 clone、每個 git worktree，都要各跑一次安裝指令，請寫進專案的 README；
- 要確認真的載入，不要看清單，直接看 `/pstack:` 選單有沒有出現。

另外，marketplace 的登記不在專案裡，它寫在使用者層級的設定。

不想用了，要清三個地方：

```bash
claude plugin uninstall pstack@cursor-plugins --scope project   # 在專案資料夾裡執行
rm .claude/rules/pstack-models.md                               # setup 產生的模型規則
claude plugin marketplace remove cursor-plugins                 # 不再需要這個市集時
```

---

## 二、設定：預設會寫到家目錄

第二步是 `/pstack:setup-pstack`，選推理預算並產生每個角色用的模型。

這裡有一個安裝說明裡不顯眼的細節：它預設把規則寫到 `~/.claude/rules/pstack-models.md`，而那個資料夾會載入到**所有** session。我請它改寫到專案裡：

```text
/pstack:setup-pstack Budget: medium (high reasoning). Accept every other default as is.
One change: this machine is shared with other projects, so write the rule to this
project's .claude/rules/pstack-models.md instead of the home directory.
```

![setup-pstack 產生的模型設定](/images/posts/pstack/setup.png)

花了 15 秒、0.24 美元。它照做了，而且主動講了兩件我沒問、但應該知道的事：

1. **沒有獨立的評審。** pstack 的設計要求評審來自另一家廠商（[第五篇](/posts/pstack-deep-dive-part5-subagents-and-model-routing-zh/)），而 Claude Code 只能派 Claude 模型，所以這個角色在這裡找不到合格人選。
2. **下次重跑要再講一次路徑。** 它預設看家目錄，會漏掉專案裡這一份。

第一點是實質的損失。後面的結果都是在「少了跨廠商審查」的條件下得到的，用 Cursor 跑可能不同。

裝好之後，指令都有 `pstack:` 前綴：

![Claude Code 的指令選單列出 pstack 指令](/images/posts/pstack/menu.png)

---

## 三、動手前先想：它會碰到什麼

`poteto-mode` 的自主規則寫得很直接：可以使用任何 MCP 工具，而可以回復的動作和對外動作（團隊聊天、更新 ticket）不必詢問。我在[第十三篇](/posts/pstack-deep-dive-part13-adoption-guide-and-limits-zh/)說過這條界線偏寬。真的要跑時，它就不是抽象的意見了：我的 Claude Code 接著好幾個能對外發送內容的 MCP 工具。

其中一個實驗專案更敏感。`agent_auto_system` 會真的投遞履歷和寄信。所以動手前先把環境收緊：

```
 ┌────────────────────────── 實驗環境 ──────────────────────────┐
 │                                                              │
 │  重新 clone 的 repo ── 移除 git remote ──▶ 推不出去            │
 │                                                              │
 │  claude -p --strict-mcp-config ─────────▶ 不載入 MCP 工具     │
 │            --permission-mode auto ──────▶ 危險指令會被擋下      │
 │            --max-budget-usd N ──────────▶ 花費有上限           │
 │                                                              │
 │  沒有 .env、沒有 API key ────────────────▶ 對外功能跑不起來      │
 └──────────────────────────────────────────────────────────────┘
```

圖裡每一項都是結構，Agent 沒看到或沒照做也一樣有效。我在 prompt 裡也寫了「不要推送」，但那只是文字，不能當成防線。這正好是 pstack 自己的主張：[能用結構，就不用文字](/posts/pstack-deep-dive-part11-feedback-loops-zh/)。**第一次用任何自主性高的工作流，請先拔掉它不需要的線，而不是叮嚀它不要碰。**

---

## 四、怎樣比較才公平

「用了 pstack 之後，它做得很好」不能證明什麼，因為模型本來就可能做得很好。所以大多數任務我都跑兩次：

```
                     同一句 prompt、同一個模型、同一個起始 commit
                                      │
                    ┌─────────────────┴─────────────────┐
                    ▼                                   ▼
          /pstack:poteto-mode + prompt              只有 prompt
          （專案有裝 pstack）                    （專案沒有裝 pstack）
                    │                                   │
                    └─────────────────┬─────────────────┘
                                      ▼
                        我另外寫的檢查，兩邊跑同一份
                        （Agent 事前不知道有這些檢查）
```

重點在最後一格。**不能拿 Agent 自己的報告來評分。** 兩邊都會說「已驗證，全部通過」，這句話沒有鑑別力。檢查必須由外部來做，而且最好在看過結果之後才設計，專挑容易壞的地方。

### 這個實驗不能告訴你什麼

- **第十四到二十篇，每個條件只跑一次。** Agent 每次的表現都不同，跑一次的勝負可能只是運氣。文中只有少數地方有重複測量，會特別標明。
- **預算是 medium。** 預設的 `large` 推理更深、也更貴，我沒有測。
- **執行者有既定立場。** 我已經寫了十三篇介紹它，所以特別留意對它不利的證據。
- **費用是 CLI 回報的 API 等值價格**，不是訂閱帳單。

（issue #57 後來在[第二十一篇](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)重做到每邊五次，差距變小了。）

所以請把這七篇當成**有對照組的案例研究**，而不是 benchmark。

---

## 五、先看帳單

目前為止跑過的幾次：

| 任務 | 條件 | 時間 | 費用 |
|---|---|---|---|
| 設定 pstack | pstack | 0.2 分 | $0.24 |
| 從零寫 TripSplit | pstack | 13.0 分 | $2.68 |
| 從零寫 TripSplit | 沒有 | 4.0 分 | $0.87 |
| InvestSkill issue #57 | pstack | 9.0 分 | $1.08 |
| InvestSkill issue #57 | 沒有 | 1.8 分 | $0.62 |

pstack 大約是 1.7～3.1 倍的費用、3～5 倍的時間。所以真正的問題不是「它好不好」，而是「**多付的部分買到了什麼，什麼時候值得**」。

接下來兩篇剛好是答案的兩端：[第十五篇](/posts/pstack-deep-dive-part15-from-scratch-tripsplit-zh/)幾乎什麼都沒買到，[第十六篇](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)買到了最重要的東西。

---

## 重點整理

- 用 `--scope project` 安裝，並請 `setup-pstack` 把規則寫進專案，否則每個 session 都會受影響。
- 專案層級的安裝綁定資料夾路徑：每個 clone 都要重裝一次，commit 設定檔不夠。
- 固定的 context 成本很小：59 個 skill 不進清單。`plugin details` 顯示的約 4,900 token 是高估的預估值。
- Claude Code 上沒有跨廠商評審，這是和 Cursor 版本的實質差異。
- 執行前先拔掉不需要的 remote、MCP 和憑證。靠結構，不靠叮嚀。
- 要判斷一套工作流有沒有用，需要對照組，以及 Agent 事前不知道的檢查。

---

本站延伸閱讀：[Everything Claude Code 外掛合集（英文）](/posts/everything-claude-code-setup-best-practices/)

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
- **（十四）真的裝起來：安裝與實驗設計（本篇）**
- [（十五）從零開始：TripSplit](/posts/pstack-deep-dive-part15-from-scratch-tripsplit-zh/)
- [（十六）既有專案的一張 issue：InvestSkill](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)
- [（十七）給既有專案眼睛：agent_auto_system](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/)
- [（十八）測試全綠的 bug](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/)
- [（十九）設定完成之後的日常](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)
- [（二十）結算：什麼時候值得](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)
- [（二十一）重跑一次，兩個結論變了](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
