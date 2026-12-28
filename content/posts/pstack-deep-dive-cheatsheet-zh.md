---
title: "pstack 深度解析（速查表）：一頁看完該用什麼、花多少、怎麼不裝也能用"
date: 2026-12-28T08:30:00+08:00
draft: false
weight: 23
description: "22 篇 pstack 深度解析的一頁版：依情況選做法的決策表、實際花費、安裝與移除指令、不必安裝就能貼的規則、審查 prompt，以及實測遇到的陷阱。"
categories: ["all", "ai", "tools"]
tags: ["pstack", "Claude Code", "Agent", "Verification", "繁體中文"]
authors: ["yen"]
readTime: "5 min"
series: ["pstack-deep-dive"]
---

> 沒時間看 22 篇，看這一頁就好。\
> 每一條後面都有連結，指向它的證據。\
> 有些數字只來自一次執行，表格裡會註明。\
> 還沒測過的，也會直說。

一句話的結論：**日常工作用一般的 Claude Code；把錢花在 repo 裡會失敗的檢查；重要的改動，另開一個 session 審查。**

---

## 一、我現在該用什麼

| 情況 | 做法 | 參考費用 | 依據 |
|---|---|---|---|
| 小功能、看得到的 bug、一次性工具 | 一般 Claude Code | $0.5～1.0（每題一次） | [第二十篇](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/) |
| 改動碰到現有使用者的資料、錢、權限 | 做完後**另開 session**，貼第三節的審查 prompt | 每次約 $0.8（跑過四次） | [第二十一篇](/posts/pstack-deep-dive-part21-same-code-second-look-zh/) |
| 同上，而且你自己不會仔細看 | `/pstack:interrogate` | 每次約 $2.8（跑過兩次） | [第二十一篇](/posts/pstack-deep-dive-part21-same-code-second-look-zh/) |
| 錯誤偶爾才出現，或看起來像對的 | `/pstack:poteto-mode`，再加重複執行 | 約為一般的 1.5～2 倍（#57 每邊五次，其他各一次） | [第十六](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)、[二十一篇](/posts/pstack-deep-dive-part21-same-code-second-look-zh/) |
| Agent 不會啟動或操作你的 App | `/pstack:create-verification-skill` | $1.8～3.5（兩個專案各一次） | [第十七篇](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/) |
| 同一種錯修了第二次 | `/pstack:correct` | $3.5（只跑過一次） | [第二十二篇](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/) |
| 等 CI、等審查 | `gh pr checks --watch`；需要看衝突和討論時用 `watch-pr` | 等待時不花 token | [第二十二篇](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/) |
| 放著跑一整夜 | **還沒測過**，先不建議 | 未知 | [第十篇](/posts/pstack-deep-dive-part10-overnight-autonomy-zh/)（只讀過原始碼） |

費用是 CLI 回報的 API 等值價格：Claude Code、Opus 5.6、`medium` 預算、小任務。

```
        錯了會自己現形嗎？
          │            │
         會            不會
          │            │
          ▼            ▼
   一般 Claude Code   會影響現有使用者的資料、錢、權限嗎？
                       │                    │
                      不會                  會
                       │                    │
                       ▼                    ▼
                  重複執行或         另開 session 審查＋
                  加上自動檢查        把結果變成會失敗的檢查
```

---

## 二、貼進 CLAUDE.md 的規則

不用安裝任何東西。每一條都對應實驗裡真的出過的問題；整組一起用的效果，我還沒有測過。

```text
- 交付報告要分開列出：實際執行過的、從程式碼推論的。
- 會弄丟資料、花錢或對外發送的推論，不能只寫進報告，要先實測。
- 結果可能受時間或網路影響時，要重複執行，並查出失敗的原因。
  次數用 3 ÷ 在意的失敗率估算（5% 就是 60 次）。
- 新的檢查，要先用修正前的版本證明它會失敗。優先檢查行為，不要只掃描寫法。
- 修 bug 時，讓同樣的錯以後會自動失敗，錯誤訊息要寫出正確做法。
- 改變資料格式時，也要測舊程式讀寫新資料。
- 驗證文件上的指令時，從文件原樣複製出來執行。
```

---

## 三、審查 prompt

在**新的 session** 貼上，換掉角括號：

```text
審查最新的 commit。
需求：<一句話說這個改動要做什麼>
不能壞的事：<這個專案最痛的一兩件，例如現有使用者的資料照常能用>
這個版本準備發布給現有使用者。

弄壞這個改動。每個發現都要附上一次實際執行：會失敗的測試、重現腳本，
或顯示錯誤行為的輸出。沒有執行過的就不要寫。沒有發現也是合格的結果。
只回報問題，不要修改任何檔案。
```

「不能壞的事」不能省略。少了它，兩次審查都重現了弄丟資料，卻還是說可以合併。

---

## 四、安裝、設定、移除

```bash
# 安裝：每個 clone、每個 worktree 都要各跑一次
claude plugin marketplace add cursor/plugins
cd <你的專案>
claude plugin install pstack@cursor-plugins --scope project

# 移除
claude plugin uninstall pstack@cursor-plugins --scope project
rm .claude/rules/pstack-models.md
claude plugin marketplace remove cursor-plugins
```

```text
# 設定（在 Claude Code 裡）：預設會寫到家目錄，影響所有專案，所以要指定位置
/pstack:setup-pstack Budget: medium. Write the rule to this project's
.claude/rules/pstack-models.md instead of the home directory.
```

細節在[第十四篇](/posts/pstack-deep-dive-part14-install-and-first-run-zh/)。

---

## 五、實測遇到的陷阱

| 陷阱 | 怎麼避開 |
|---|---|
| 隊友 clone 後，`plugin list` 顯示已啟用，其實沒裝 | 看 `/pstack:` 選單有沒有出現 |
| Claude Code 上沒有跨廠商的評審 | 別把三位審查者都同意當成獨立證明 |
| 報告寫「已驗證」，但只跑了一次 | 問「跑了幾次、失敗幾次」 |
| 報告寫「沒有實測」，然後照樣交件 | 那一句就是你該去試的地方 |
| `--timeout` 讓網路問題變成空白檔案加上成功的結束碼 | 檢查輸出的內容，不要只看結束碼 |
| `watch-pr` 需要 Bun，文件沒寫 | 先安裝 Bun |
| `watch-pr --status-only` 永遠回傳 0 | 不要拿它當合併的閘門 |
| 掃描原始碼的檢查，換個寫法就能通過 | 多要一個測行為的檢查 |
| 測試只跑 Chromium | 有網頁介面就加上 WebKit |

---

## 六、從哪一篇開始看

- 想知道**值不值得裝**：[第二十篇](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)，再看[第二十一篇](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)的修正。
- 想知道**背後的想法**：[第一篇](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)和[第十一篇](/posts/pstack-deep-dive-part11-feedback-loops-zh/)。
- 想看**最好的一個案例**：[第十九篇](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)，一次弄丟資料和它留下的防護。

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
- [（十五）從零開始：TripSplit](/posts/pstack-deep-dive-part15-from-scratch-tripsplit-zh/)
- [（十六）既有專案的一張 issue：InvestSkill](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)
- [（十七）給既有專案眼睛：agent_auto_system](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/)
- [（十八）測試全綠的 bug](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/)
- [（十九）設定完成之後的日常](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)
- [（二十）結算：什麼時候值得](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)
- [（二十一）重跑一次，兩個結論變了](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- **（速查表）一頁看完（本篇）**
