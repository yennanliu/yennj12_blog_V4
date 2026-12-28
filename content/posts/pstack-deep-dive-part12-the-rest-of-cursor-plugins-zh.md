---
title: "pstack 深度解析（十二）：507 個 plugin 的市集 — 無人審核的自動合併怎麼做才安全"
date: 2026-12-27T08:12:00+08:00
draft: false
weight: 12
description: "離開 pstack，看它所在的 cursor/plugins：plugin 的組成、為什麼有些第三方 PR 不需要人審就能合併、怎麼從一份原始碼產生 Claude Code 版本，以及幾個值得一讀的小 plugin。"
categories: ["all", "tools", "infrastructure"]
tags: ["pstack", "Cursor", "GitHub Actions", "Security", "MCP", "Claude Code", "繁體中文"]
authors: ["yen"]
readTime: "11 min"
series: ["pstack-deep-dive"]
---

> 一個開放投稿的 plugin 市集，每天都有人送 PR。\
> 全部人工審，審不完；全部自動合併，等著出事。\
> `cursor/plugins` 的答案是把 PR 縮小到「就算是惡意的，能做的也很有限」。\
> 自動化的安全，來自限制輸入的形狀，而不是更聰明的審查。

前面十一篇都在講 pstack。本篇退一步看它所在的 repo，因為這裡有另一組完整的工程實踐：怎麼管理別人寫的東西。

論點是：**能不能自動合併，不取決於審查多聰明，而取決於允許的變更範圍有多窄。**

---

## 一、Repo 的樣子

```
 cursor/plugins
 ├── .cursor-plugin/marketplace.json   507 個 plugin 的索引
 ├── .claude-plugin/marketplace.json   給 Claude Code 的索引（只有 2 個）
 ├── pstack/                           ← 前面十一篇
 ├── cursor-team-kit/  thermos/  …     其他第一方 plugin，共 17 個
 ├── third_party/                      490 個第三方 plugin
 ├── harness/pstack/claude-code/       由腳本產生的 Claude Code 版本
 └── scripts/ + .github/workflows/     驗證與自動合併
```

一個 plugin 是一個資料夾，加上一份 manifest。可以放的東西有幾種，風險差很多：

| 元件 | 本質 | 風險 |
|---|---|---|
| `assets/` | 圖片 | 低 |
| `mcp.json`（遠端 URL） | 連到外部服務的設定 | 中：資料會送到那個網址 |
| `mcp.json`（本機指令） | 在你電腦上執行程式 | 高 |
| `skills/`、`rules/`、`agents/` | 給模型的指示 | 高：等同 prompt injection 的入口 |
| `hooks/` | 事件觸發的 shell 指令 | 很高：不經過模型就執行 |

第四列常被低估。一份 Markdown 看起來無害，但它會被有權限執行指令的 Agent 讀取並照做。**對 Agent 來說，文字就是程式碼。**

490 個第三方 plugin 裡，479 個有 `mcp.json`，其中只有 1 個使用本機指令；帶 skill 的只有 10 個。也就是說，絕大多數投稿的形狀都是「一個名字、一個圖示、一個遠端網址」。這個事實讓下一節的設計成為可能。

---

## 二、沒有人審，怎麼敢合併

12 月 9 日加入的 `auto-merge-new-plugins.yml`，會在沒有人類審查的情況下合併符合條件的 PR。條件是三道閘門**全部**成立：

```
 第三方 PR
    │
    ▼
 ┌─ 閘門 1：形狀 ────────────────────────────────────────┐
 │  剛好新增一個 third_party/<name>/                      │
 │  剛好一筆 marketplace 項目、一列 README                 │
 │  只允許：plugin.json、mcp.json、README、CHANGELOG、      │
 │          LICENSE、assets 圖片                           │
 │  不允許：skills、rules、hooks、commands、agents          │
 │  MCP 只能是以 https:// 開頭的固定網址                  │
 └───────────────────────┬──────────────────────────────┘
                         ▼
 ┌─ 閘門 2：既有的驗證 workflow 通過 ─────────────────────┐
 └───────────────────────┬──────────────────────────────┘
                         ▼
 ┌─ 閘門 3：審查機器人與信任名單 ─────────────────────────┐
 │  審查機器人對這個 commit 給了綠燈                       │
 │  而且發布者在受信任名單裡                               │
 │  名單沒設定 → 誰都不信任                                │
 └───────────────────────┬──────────────────────────────┘
                         ▼
                 合併（指定 SHA）
        任何一項不符 → 不是拒絕，是留給人審
```

閘門 1 是核心。它沒有試圖判斷「這份 skill 是不是惡意的」，因為那個問題很難有可靠的答案。它直接說：**只要包含 skills、rules、hooks、commands、agents 任何一種元件，一律由人看。** 這是依元件類型判斷，不是檢查內容，所以 README 裡寫了什麼，這道閘門並不會讀懂。剩下的部分，結構簡單到可以用程式完整檢查。

### 值得抄進任何 workflow 的細節

這支 workflow 是 GitHub Actions 安全實務的好範本：

**永遠不 checkout PR 的程式碼。** 它在有寫入權限的情境下執行，如果把 PR 的程式碼拉下來跑，等於把 repo 的寫入權限交給陌生人（通稱 pwn request）。做法是只執行 `main` 上的腳本，把 PR 的內容當成 git 物件讀取。

**權限從零開始。** 頂層寫 `permissions: {}`，再由 job 逐項加回需要的。

**合併時指定 SHA。** 檢查通過到真正合併之間有空檔，投稿者可以在這時推一個新的 commit。帶上 SHA，GitHub 會拒絕合併任何更新過的版本。這是典型的 TOCTOU（檢查時與使用時不一致）防護。

**區分「不符合」和「壞掉」。** 檢查腳本結束碼 1 代表不符資格，大於 1 代表腳本自己出錯。兩者都不合併，但後者會讓 workflow 變紅，有人會去看。這和[第九篇](/posts/pstack-deep-dive-part9-shipping-and-watch-pr-zh/)的結束碼 7 是同樣的思路。

**未設定時預設關閉。** 信任名單的變數不存在，就沒有任何人被信任。

**輸出 PR 文字前先跳脫。** 標題和檔名由投稿者控制，直接寫進 summary 可以偽造看起來像系統輸出的內容。

### 這個設計沒有解決的事

遠端 MCP 的網址合併之後，**伺服器端的行為可以隨時改變**。今天回傳正常的工具描述，明天可以換成別的。這種風險不可能在合併時檢查，只能靠使用者在安裝與授權時判斷。所以出現在官方市集裡，不等於經過安全稽核。

---

## 三、一份原始碼，兩個平台

pstack 用 Cursor 的詞彙寫成，但也要能在 Claude Code 上跑。工具名稱、模型代號、設定檔位置都不同。維護兩份，一定會不同步。

`generate-pstack-harness-trees.mjs` 的做法是：

```
 pstack/（唯一的原始碼，用 Cursor 名稱）
        │
        ├── docs/harness/claude-code.md（對照表，人寫的）
        │      Task                  → Agent
        │      environment: "cloud"  → isolation: "worktree"
        │      readonly: true        → Explore
        ▼
 產生器 ── 重寫連結
        ├─ 在每份 skill 的標題下插入一行「先讀對照表」
        └─ 檢查：清單上的 Cursor 詞彙只要被用到，對照表就要有。沒有就失敗
        ▼
 harness/pstack/claude-code/（產生的，不要手改）
        ▲
        └── CI 用 --check 比對每個位元組
```

有意思的是，它**沒有**在每份 skill 裡做字串替換，而是給模型一張對照表，讓模型自己轉換。字串替換 60 份文件，會產生文法奇怪的句子和誤換；而「看到 A 就當作 B」正是模型擅長的。

確定性的部分則交給程式：產生器有一份二十多個 Cursor 詞彙的樣式清單，skill 用到其中任何一個，對照表就必須有對應的說明，否則 CI 失敗。它的極限也在這裡：全新的 Cursor 功能如果不符合任何樣式，檢查不會發現，得有人先把它加進清單。

這是很好的分工示範：**轉換交給模型，已知詞彙的覆蓋率交給程式。**

在 Claude Code 安裝：

```text
/plugin marketplace add cursor/plugins
/plugin install pstack@cursor-plugins
/pstack:setup-pstack
/pstack:poteto-mode <你的任務>
```

雲端 Agent、Automations 等 Cursor 專屬功能會跳過並說明。Claude 以外的模型會改用 session 的模型，所以 arena 的「跨廠商」在這裡會失效，這是一個實質的損失。

---

## 四、CI 檢查什麼，沒檢查什麼

`validate-plugins.yml` 在 PR 動到 manifest、pstack 或腳本時執行：

- manifest 符合 schema，市集名稱和 plugin 名稱一致，版本號一致
- 自動合併檢查腳本自己的測試
- 產生的 Claude Code 版本是最新的
- pstack 各 skill 腳本的測試

我對照檔案路徑時注意到一個落差：CI 執行測試的路徑樣式是 `pstack/skills/*/scripts/test/*.test.ts`，而[第九篇](/posts/pstack-deep-dive-part9-shipping-and-watch-pr-zh/)稱讚的 `watch-pr`，測試放在 `scripts/watch-pr/` 底下，不符合這個樣式。檢查文件數量與連結的 `check-pstack-docs.mjs` 也沒有出現在這份 workflow。

它們可能在別的地方執行，我從公開的 repo 看不出來。但這正好示範了 pstack 自己的一條教訓：**缺口不算通過。** 用萬用字元挑測試的 CI，都該有一個檢查來確認「找到的測試檔」等於「執行到的測試檔」。

---

## 五、其他值得讀的小 plugin

| Plugin | 一句話 | 可以學的點 |
|---|---|---|
| `cursor-team-kit` | 團隊日常工具 | `verify-this` 的結論只有三種：VERIFIED、NOT VERIFIED、INCONCLUSIVE |
| `advisor` | 在重大決定、卡住、完成前，諮詢另一個較強的模型 | 限制諮詢次數（約 4 次），避免變成依賴 |
| `cli-for-agent` | 設計給 Agent 用的 CLI | 見下方清單 |
| `thermos` | 兩個角度同時審查 | [第六篇](/posts/pstack-deep-dive-part6-arena-swarm-interrogate-zh/)比較過 |
| `ralph-loop` | 最小的自主迴圈 | [第十篇](/posts/pstack-deep-dive-part10-overnight-autonomy-zh/)比較過 |
| `continual-learning` | 自動更新 AGENTS.md | [第十一篇](/posts/pstack-deep-dive-part11-feedback-loops-zh/)比較過 |
| `orchestrate` | 用 SDK 協調 planner 和 worker | 狀態以磁碟和 git 為準，不以 Agent 的回報為準 |

`cli-for-agent` 的清單很值得貼在內部工具的開發規範裡：

- 預設非互動。不能跳出「確定嗎？(y/n)」讓 Agent 卡住。
- 說明分層，每個子指令附範例。
- 錯誤訊息要寫出**下一步該打什麼指令**。
- 重複執行結果相同，並提供 dry-run。
- 輸出結構可預測，支援 stdin。

這些對人也都有好處，只是人會自己克服難用的工具，Agent 會卡住或亂試。

---

## 重點整理

- Plugin 裡的 skill、rule、hook 都等同於程式碼，審查等級要一致。
- 自動合併的安全來自**收窄允許的形狀**；超出形狀的留給人，不需要聰明的判斷。
- 可抄的 workflow 細節：不 checkout PR 程式碼、權限從零開始、合併指定 SHA、出錯與不符分開、預設不信任。
- 遠端 MCP 的行為在合併後仍可改變，上架不等於安全稽核。
- 跨平台：讓模型做轉換，讓程式檢查已知詞彙都有對照。

最後一篇：如果你想導入，從哪裡開始，哪些該抄，哪些不該。

---

本站延伸閱讀：[QM 的 Sandbox、Skills 與 Cron](/posts/qm-multiplayer-agent-part5-sandbox-skills-cron-zh/)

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
- **（十二）cursor/plugins 的其他部分（本篇）**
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
