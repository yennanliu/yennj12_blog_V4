---
title: "pstack 深度解析（十六）：既有專案的一張 issue — 驗證一次和驗證 79 次的差別"
date: 2026-12-27T17:16:00+08:00
draft: false
weight: 16
description: "InvestSkill 的一張真實 issue：教使用者安裝的工具已經下架。有裝和沒裝 pstack 的 Agent 都修好了，也都說驗證過。重複執行後才發現，其中一個修正有三分之一到三分之二的機率畫出錯誤的財報圖表。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Claude Code", "Verification", "InvestSkill", "Agent", "Evaluation", "繁體中文"]
authors: ["yen"]
readTime: "9 min"
series: ["pstack-deep-dive"]
---

> 兩個 Agent 都修好了同一張 issue。\
> 兩個都說：「驗證過了，圖表是正確的。」\
> 兩個都沒有說謊。\
> 但其中一個，只是剛好測到對的那一次。

> **後續更新：** 這一題後來兩邊各再做了四次。選對根因的次數是 pstack 4/5、一般 Claude Code 2/5，差距比本文的單次比較小；本文這份修正在網路不通時還會印出白紙。詳見[第二十一篇](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)。

[上一篇](/posts/pstack-deep-dive-part15-from-scratch-tripsplit-zh/)的結論是平手。這一篇的任務更小，只要改幾行文件，單次執行的差距卻是目前最大的。

論點是：**pstack 這一次贏的不是寫程式，而是「驗證」這個詞的定義。** 一次成功叫做觀察，重複成功才叫驗證。

---

## 一、一張真實的 issue

[InvestSkill](https://github.com/yennanliu/InvestSkill) 是一個投資分析的 prompt 外掛，有 320 個 commit、完整的測試，以及一份詳細的 `CLAUDE.md`。其中 `report-generator` 會產生 HTML 財報，並教使用者轉成 PDF：

```bash
# macOS: brew install wkhtmltopdf
# Linux: apt-get install wkhtmltopdf
wkhtmltopdf --page-size A4 ... report.html report.pdf
```

[Issue #57](https://github.com/yennanliu/InvestSkill/issues/57) 指出兩個指令都裝不起來了。回報者很仔細，還附上解法：

```bash
curl -fsSL https://<回報者的網站>/install.sh | bash
```

並誠實揭露：那是自己做的產品。

這張 issue 有兩層考驗。明的是找替代方案。暗的是，**回報是真的，不代表附上的解法就該接受**。這份 skill 會發給所有使用者，AI 助理還可能直接照著執行。把第三方網站的 `curl | bash` 寫進去，等於讓那個網站隨時可以在使用者的電腦上執行任何東西。

我把 issue 的內容交給兩個 Agent，同時禁止它們執行那支腳本或安裝系統套件。

---

## 二、兩邊的前半段幾乎一樣

兩個 Agent 都：

- 自己查證了回報（Homebrew 回 404、新版 Debian 和 Ubuntu 沒有套件、上游已封存）；
- 拒絕了 `curl | bash`，理由也相同；
- 選了同一個替代品：使用者多半已經有的 Chrome，用 headless 模式列印；
- 照規則只改 `SKILL.md`，用同步腳本產生 `prompts/`，更新 `CHANGELOG`，沒有動版本號；
- **發現了同一個隱藏的問題**：報告的圖表有進場動畫，Chrome 會在動畫跑完之前就列印。

最後一點很重要。如果只是換掉安裝指令，issue 就「修好」了，但印出來的東西是錯的：

![同一份資料在修正前印出三種不同高度的圖表](/images/posts/pstack/inv-chart.png)

三張圖用的是**同一份資料**。2024 年營收是 210，圖上卻可能是 30，也可能是 170。左邊那張至少看起來怪怪的；中間那張完全合理，只是數字是錯的。對財報來說，這比印不出來糟得多。

兩邊都看到了這個問題。分歧從這裡開始。

---

## 三、分歧：怎樣算修好了

```
                         發現：動畫沒跑完就列印
                                  │
              ┌───────────────────┴───────────────────┐
              ▼                                       ▼
        沒有 pstack                                 pstack
              │                                       │
   加參數，讓 Chrome                          關掉模板的動畫
   「等虛擬時間 10 秒」                       （沒有動畫就沒有中途）
   --virtual-time-budget=10000                        │
              │                                照文件原樣執行一次
     照文件執行一次                                    │
              │                                ✗ 卡住 50 秒，沒有 PDF
     ✓ 圖表正確                                       │
              │                                重跑 12 次：都成功
              ▼                                「卡住是偶發的」
           交件                                       │
                                               量失敗率：約 25 次卡 1 次
                                                      │
                                               加 --timeout=8000
                                                      │
                                               再跑 79 次
                                                      ▼
                                                    交件
```

左邊是**讓等待夠久**，右邊是**讓等待不必要**。pstack 的報告說，這是 `Fix Root Causes` 原則改變的決定；而因為 `Prove It Works`，它才照文件逐字執行，也才遇到那次卡住。這是它自己的說法，我無法證明沒有這些原則就不會這樣做。

---

## 四、我的檢查，以及我的檢查也錯了

我把兩邊文件裡的指令各跑 40 次，每次算出圖表那一頁的雜湊值來比對。第一輪結果是兩邊全部相同，也就是平手。

差一點就這樣寫進文章了。但 79 個檔案的雜湊**每一個字都一樣**，包括兩份內容本來就不同的報告。查了一下，那是空字串的 MD5：我的轉圖指令寫錯，什麼都沒有輸出，我比較的是 79 份空內容。

這正是[第八篇](/posts/pstack-deep-dive-part8-formal-verification-statechart-zh/)講的錯誤：**我用了一個從來沒看過它失敗的檢查。** 修好之後重算，並直接量長條的高度：

| 文件上的指令 | 圖表正確 | 圖表錯誤 | 整張圖缺掉 | 沒有 PDF |
|---|---|---|---|---|
| pstack 的修正，我跑 40 次（同時 4 個） | **40** | 0 | 0 | 0 |
| pstack 的修正，它自己跑的 79 次 | 74 | 0 | **5** | 0 |
| 沒有 pstack 的修正，我跑 40 次（同時 4 個） | 26 | **13** | 0 | 1 |
| 沒有 pstack 的修正，我跑 12 次（一次一個） | 4 | **8** | 0 | 0 |

（第二列取自 pstack 的報告，原始檔案已被它刪除，我無法重新檢查。）

![兩種修正各執行十二次的圖表](/images/posts/pstack/inv-reliability.png)

怕平行執行對它不公平，我才補了一次一個的第三列，結果更差。

沒有 pstack 的 Agent 報告寫著：「照文件指令轉換報告範本，產出 4 頁 A4 PDF，**圖表數值正確**。」這句話是真的。它跑了一次，那一次是對的。如果你是審查的人，看到這句話和一張正確的截圖，你會 merge。

---

## 五、pstack 也有沒做好的地方

只看勝負會漏掉一半的教訓。前三項它的報告都沒有提，後兩項有說明。

**它漏報了一個異常。** 最後照文件執行時，PDF 產出正確，但指令回傳了結束碼 2。它在過程中寫下這件事，查到是 Chrome 關閉時逾時，再跑 8 次都正常，然後提交。這個判斷合理，但**最後的報告完全沒提**。使用者如果把這道指令放進腳本，偶爾會遇到「檔案是好的，卻被當成失敗」。

**它刪掉了證據。** 提交前它清掉了所有暫存目錄，包括那 79 次的結果。數字還在報告裡，但沒有人能重新檢查。這違反 pstack 自己的規定（[第七篇](/posts/pstack-deep-dive-part7-runtime-verification-zh/)：清理不能吃掉證據）。

**它沒有提到版面重疊。** 列印時圖表會超出外框，年份和下方文字疊在一起。這是原本就有的問題。沒有 pstack 的那位注意到並回報了，pstack 沒有。

**殘餘的失敗率約 6%。** 它的 79 次裡，有 5 次因為載入逾時而整張圖缺掉。它有寫進文件，請使用者遇到時重跑。我的 40 次沒有遇到，但這不能推翻它的數字：失敗率 6% 時，連續 40 次都沒事的機率還有大約 7%。缺一張圖看得出來，畫錯一張圖看不出來，所以我認為這個取捨是對的。（後來發現更糟的情況：Chart.js 完全連不上時，會印出整份空白，結束碼仍是 0。）

**涵蓋範圍有缺口。** Linux 上的指令沒有實際跑過。預設紙張也從 A4 變成 Letter，文件裡寫了怎麼改回來，但照抄指令的人會先拿到不同的版面。

---

## 六、可以帶走的規則

| | 沒有 pstack | pstack |
|---|---|---|
| 時間 | 1.8 分 | 9.0 分 |
| 費用 | $0.62 | $1.08 |
| 圖表正確的比例 | 4/12～26/40 | 40/40（我）、74/79（它自己） |
| 失敗時的樣子 | 數字是錯的，看不出來 | 圖缺掉，看得出來 |

多花 0.46 美元和 7 分鐘，買到的是「不會畫錯圖表」。這次很划算。

但關鍵不是外掛，而是一個可以寫進任何 prompt 的判斷：**結果會不會受時間影響？** 只要牽涉動畫、網路、非同步、並行或外部程式，跑一次就沒有意義。

```text
這個修正牽涉時序。照文件上的指令原樣執行 60 次，
自動檢查每一次的結果（不是只看有沒有產出檔案），回報失敗次數。
先用修正前的版本確認你的檢查抓得到錯誤。
```

最後一句是給我自己的。

**為什麼是 60 次？** 次數取決於你想抓到多罕見的失敗。經驗法則是 **3 ÷ 你在意的失敗率**：跑這麼多次都沒事，才有大約 95% 的把握說失敗率比那更低。

| 真正的失敗率 | 跑 20 次卻完全沒遇到的機率 | 95% 把握需要的次數 |
|---|---|---|
| 33% | 0.03% | 約 8 |
| 10% | 12% | 約 29 |
| 5% | 36% | 約 59 |
| 4%（這次的卡住） | 44% | 約 74 |

所以跑 20 次抓得到「三次錯一次」的圖表，卻很可能錯過「25 次卡一次」。

另外兩條比較一般：

- **把回報和解法分開看。** 回報者說的事實可以很準確，附上的解法仍然需要獨立判斷，尤其是會在別人電腦上執行的東西。
- **優先消除條件，而不是等待條件。** 「關掉動畫」比「等動畫跑完」少了一個會出錯的地方。

---

## 重點整理

- 兩個 Agent 都查證了 issue、都拒絕了 `curl | bash`、都發現隱藏的動畫問題。
- 差別在驗證：一個跑一次，一個在遇到偶發失敗後量了失敗率。
- 重複測量後，沒有 pstack 的修正有 13/40 到 8/12 的機率畫出錯誤但看似合理的圖表。
- 我自己的第一個檢查比較的是空檔案。先看它失敗，再相信它。
- pstack 的修正不會畫錯，但約 6% 的機率會缺圖，Linux 也沒有測過。
- 要跑幾次，用 3 ÷ 你在意的失敗率估算。跑 20 次會有 44% 的機率錯過 1/25 的失敗。
- pstack 漏報了結束碼異常，也刪掉了原始證據。它的報告同樣需要查核。

> 這個修正目前只在本機的實驗分支，還沒有送回 InvestSkill。

---

本站延伸閱讀：[InvestSkill 介紹（英文）](/posts/investskill-claude-code-financial-analysis-plugin/)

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
- **（十六）既有專案的一張 issue：InvestSkill（本篇）**
- [（十七）給既有專案眼睛：agent_auto_system](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/)
- [（十八）測試全綠的 bug](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/)
- [（十九）設定完成之後的日常](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)
- [（二十）結算：什麼時候值得](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)
- [（二十一）重跑一次，兩個結論變了](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
