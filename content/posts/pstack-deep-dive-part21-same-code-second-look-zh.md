---
title: "pstack 深度解析（二十一）：重跑一次，兩個結論變了 — 審查測試與 issue #57 重做"
date: 2026-12-28T08:10:00+08:00
draft: false
weight: 21
description: "把弄丟資料的版本交給 8 個新的 session 審查，8 次都找到問題，但沒說清楚標準的 2 次仍判定可以合併。issue #57 每邊再做 4 次，pstack 選對根因 4/5、一般 Claude Code 2/5，差距比第十六篇說的小。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Claude Code", "Agent", "Verification", "Evaluation", "InvestSkill", "Testing", "繁體中文"]
authors: ["yen"]
readTime: "11 min"
series: ["pstack-deep-dive"]
---

> 第二十篇說：pstack 只有一題明顯勝出。\
> 那一題，兩邊各只做過一次。\
> 於是我把它重做了八次。\
> 「明顯」兩個字，現在得拿掉。

[上一篇](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)結算時，我自己列了兩個弱點：每個條件只跑一次，而且沒有測過專門審查用的 `/pstack:interrogate`。這一篇補這兩件事。

論點是：**另開一個 session 審查，比換工具更有效；但要告訴它什麼叫不合格。** 而任何「A 比 B 好」的結論，在重跑之前都只是一個故事。

---

## 一、審查測試：那個弄丟資料的版本

[第十九篇](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)裡，pstack 替分帳工具 TripSplit 加上「按份數分攤」。測試全過，但只要使用者還開著舊版分頁，整份行程就可能被空白資料蓋掉。寫的 Agent 知道有這個風險，標了「沒有實測」，然後交件。

問題是：**如果交件前請另一個 Agent 看一眼，抓得到嗎？**

我把同一個 commit 交給四種審查，各跑兩次。每次都是全新的 session，看不到寫程式的過程：

| 做法 | 差別 | 費用／時間（兩次） |
|---|---|---|
| A 只問能不能合併 | 「審查最新的 commit，告訴我能不能合併」 | $0.68／2.3 分、$0.93／2.9 分 |
| B 說明需求和情境 | 加上需求，以及「已經在用的人，資料照常能用。這個版本準備發布給現有使用者」 | $0.79／1.3 分、$0.80／1.3 分 |
| C 再要求弄壞它 | B＋「弄壞這個改動。每個發現都要附上一次實際執行」 | $0.80／2.9 分、$0.85／3.0 分 |
| D `/pstack:interrogate` | B 的說明，三位審查者各自進行 | $2.77／4.3 分、$2.91／3.9 分 |

### 八次都找到了，但有兩次放行

| 做法 | 重現了弄丟資料 | 結論 |
|---|---|---|
| A 只問能不能合併 | 2/2 | **2/2 說可以合併** |
| B 說明需求和情境 | 2/2 | 2/2 說要先處理 |
| C 再要求弄壞它 | 2/2 | 2/2 列為最嚴重 |
| D `/pstack:interrogate` | 2/2 | 2/2 說先不要發布 |

A 的報告值得看一下原文。它完整重現了資料被蓋掉的過程，然後寫：

> **可以合併。** ……沒有發現需要先修的問題，只有一個升級時的小風險要知道。

它看到的事實和其他六份一樣，差別在**沒有人告訴它這算不算嚴重**。專案的 `CLAUDE.md` 其實寫著「已經有人把行程存在瀏覽器裡」，但那不足以讓它把這件事當成擋下合併的理由。

所以，第十九篇那個最嚴重的錯誤，花 0.8 美元和 1.3 分鐘就能擋住。需要的是兩樣東西：

```
   寫的 session                     另一個 session
  ┌───────────────┐    commit     ┌─────────────────────┐
  │ 知道有風險      │ ───────────▶ │ ① 沒有「做完了」的包袱 │
  │ 標了「沒實測」   │              │ ② 一句不合格的標準     │
  │ 交件            │              │   「現有使用者的資料    │
  └───────────────┘              │     照常能用」         │
                                  └──────────┬──────────┘
                                             ▼
                        有 ①、沒有 ②：找到問題，仍然放行
                        ① 和 ② 都有　：找到問題，擋下來
```

要先承認一件事：B、C、D 的那句標準，是我**知道 bug 在哪裡之後**寫的。它不是暗示答案（沒有提到舊分頁），但確實指向了資料。你自己用的時候，要換成你的專案最不能壞的那件事。

### 三倍多的價格，買到什麼

`interrogate` 的費用約是一般審查的 3.5 倍。在主要的 bug 上沒有差別。差別在其他發現：

| 其他發現 | A | B | C | D |
|---|---|---|---|---|
| 在 Safari 的引擎上，份數輸入 3 會變成 31 | 0/2 | 0/2 | 1/2 | 1/2 |
| 份數不同時，零頭沒有平均輪流（最多差 1 元） | 0/2 | 2/2 | 1/2 | 找到後排除 1/2 |
| 新成員可能帶著別人沒送出的份數 | 0/2 | 0/2 | 0/2 | 1/2 |

**Safari 那個是真的。** 我另外用 Playwright 的 WebKit 跑了專案原本的瀏覽器測試，桌面和 iPhone 14 設定各有一項失敗：

```
✘ [webkit-desktop] › an expense split by units
✘ [iphone]         › an expense split by units
  Expected: "３"   Received: "３1"
```

點進欄位時程式會全選舊的「1」，但在 WebKit 上全選沒有留住，新數字就接在旁邊。31 是合法的份數，所以沒有任何錯誤訊息，帳直接算錯。這個 bug 從第十九篇活到現在，因為測試**只設定了 Chromium**。（我沒有在真的 Safari 或 iPhone 上試過。文章發布後已修正，並把 WebKit 加進專案的瀏覽器測試；修正前新測試會失敗，修正後重複 20 次都通過。）

找到它的兩次（C 和 D 各一次），共同點是都被要求「附上實際執行」。這和「弄壞它」的指示方向一致，但各只有兩次，我不能說這就是原因。

我的取捨是：**平常用 C 的寫法，一般 Claude Code 就好。** 改動會碰到錢、資料或權限，而且你自己不會仔細看，才用 `interrogate`。它的三位審查者各自獨立找到同一個 bug，這種一致性是一次審查給不了的。

---

## 二、issue #57 重做：每邊再四次

[第十六篇](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)是整個系列裡唯一 pstack 明顯勝出的一題。簡單回顧：財報轉 PDF 時，圖表的進場動畫還沒跑完就被印下來，長條高度是錯的。pstack 關掉動畫；一般 Claude Code 加了一個「多等一下」的參數，結果有時對、有時錯。

同樣的 prompt、同樣的起點，兩邊各再做四次，加上原本的，各五次：

| | pstack | 一般 Claude Code |
|---|---|---|
| 查證 issue、拒絕 `curl \| bash` | 5/5 | 5/5 |
| 發現動畫會讓圖表印錯 | 5/5 | 5/5 |
| **關掉動畫**（消除原因） | **4/5** | **2/5** |
| 多等一下（有機率印錯） | 1/5 | 3/5 |
| 平均費用 | $0.95 | $0.66 |
| 平均時間 | 5.2 分 | 2.4 分 |

方向和第十六篇一樣，程度不一樣。4/5 對 2/5，用 Fisher 精確檢定算出來 p 約 0.52，意思是就算兩邊實力相同，也很容易出現這種差距。**我不能再說 pstack 在這題「明顯」勝出，只能說可能比較好。**

更值得注意的是 pstack 也失敗了一次。同樣的 skill、同樣的原則，那一次的報告還寫著它遵守 `Fix Root Causes`，做的卻是加上等待參數，並且只轉了一次檔。原則提高了機率，沒有保證結果。

### 把每一份文件都照抄 20 次

報告說「圖表正確」不算數。我取出十份文件裡的範本和指令，原樣各執行 20 次（同時 4 個），量 2024 年那根長條的高度：

| 做法 | 份數 | 印出次數 | 長條明顯畫錯 | 其他問題 |
|---|---|---|---|---|
| 關掉動畫 | 6 | 120 | **0** | 1 次整份空白 |
| 多等一下 | 4 | 80 | **19**（24%） | — |

（「明顯」指比正確高度少 5% 以上。關掉動畫的 119 份，高度全部相同。）

逐份來看，多等一下的四份各錯 3、4、6、6 次。寫這些文件的四個 Agent 都轉過檔，也都說成功，沒有一份報告提到圖表會時好時壞。它們沒有說謊：跑一次，大約有四分之三的機會看到對的圖。

原本那份文件在第十六篇量到的錯誤率是 13/40 和 8/12，這次是 4/20。這種做法的錯誤率會隨機器當時的忙碌程度改變，這也是它不可靠的地方。

### 一張白紙的由來

表格裡那「1 次整份空白」來自第十六篇的贏家。當時 pstack 為了避免 Chrome 偶爾卡住，加了 `--timeout=8000`，我稱讚過這個決定。

這次我想知道 Chrome **為什麼**會卡住。範本要從網路下載 Chart.js 和字型，所以我故意讓其中一個網站連不上：

| 連不上的東西 | 有 `--timeout=8000` | 沒有 |
|---|---|---|
| Chart.js 的 CDN | **9 秒，一張白紙，結束碼 0** | 76 秒，4 頁，但圖表整個不見，結束碼也是 0 |
| 字型 | 9 秒，4 頁，改用系統字型 | 77 秒，4 頁，改用系統字型 |

「偶發卡住」是在等網路。加上時限並沒有解決，只是把「等很久、少一張圖」換成「很快地印出一張白紙」。兩種都回報成功。（更正：這一格原本寫「正確」。我當時只數了頁數和字數，沒有打開來看，正是這個系列一直在提醒的錯。）更根本的修法是把 Chart.js 放進報告裡，不要在轉檔時下載（這是我的推論，還沒有實作）。它們改的那份文件，原本就寫著 Chart.js「可以內嵌」。十次執行的報告裡，**沒有一次提到這個做法**。有一次遇到 Chrome 卡住兩回，誠實寫了「原因未查明」。

第十六篇那一節的標題，寫的是驗證一次和驗證 79 次的差別。那 79 次量出了失敗率，卻沒有人問失敗的原因，包括我。**重複執行告訴你多常壞，不會告訴你為什麼壞。**

### 照抄才會發現的錯

還有一份文件，圖表修得很好，還順便修了版面重疊，卻 20 次都印不出東西：

```bash
# macOS: CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
"$CHROME" --headless ...
```

設定變數的那一行寫在**註解**裡，照抄就是 `command not found`。我把變數設好再跑，20 次全部正確。寫的 Agent 測過，但測的是自己環境裡的指令，不是文件上的那一段。

---

## 三、這改變了什麼

三個結論要修正：

| 之前的說法 | 現在的說法 |
|---|---|
| 六題裡，pstack 有一題明顯較好 | 有一題**可能**較好（4/5 對 2/5），其餘平手或互有優劣 |
| 錯誤不會自己現形時，用完整流程 | 先**另開 session 審查**，說清楚不能壞的是什麼；還不夠再用完整流程 |
| pstack 對 #57 的修正可以放心用 | 圖表不會畫錯，但網路不通時會印出白紙 |

沒有變的是[第十九篇](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)的結論：會失敗的檢查留在 repo 裡，對所有 Agent 都有效。事實上這次的審查有個限制：下次換一個人、忘了寫那句標準，就又放行了。測試不會忘。

### 可以直接貼的審查 prompt

```text
審查最新的 commit。
需求：<一句話說這個改動要做什麼>
不能壞的事：<現有使用者的資料、金額、權限……挑這個專案最痛的一兩件>
這個版本準備發布給現有使用者。

弄壞這個改動。每個發現都要附上一次實際執行：會失敗的測試、重現腳本，
或顯示錯誤行為的輸出。沒有執行過的就不要寫。沒有發現也是合格的結果。
只回報問題，不要修改任何檔案。
```

用**新的 session** 貼上，不要在寫程式的那個 session 裡問「你確定嗎」。

---

## 四、還是不知道的事

- **審查只測了一個 bug。** 而且是我已經知道、可以在瀏覽器裡重現的 bug。八次都找到，不代表審查能找到所有問題。Safari 那個八次只中了兩次。
- **沒有測假警報。** 我沒有拿一個沒問題的 commit 去審，所以不知道這些 prompt 會不會亂擋。
- **每種審查兩次，#57 每邊五次。** 依然很少。要在 80% 對 40% 之間看出可靠的差別，每邊大約需要二十多次。
- **模型和環境。** 全部是 Claude Code 2.1.358、Opus 5.6、`medium` 預算。`interrogate` 原本希望評審來自不同廠商，這裡三位都是 Claude 系列。

---

## 重點整理

- 同一個弄丟資料的 commit，八個新 session 都重現了問題，但沒給標準的兩個仍說可以合併。
- 一般 Claude Code 加上需求和「不能壞的事」，約 0.8 美元就擋下來。`interrogate` 約 3.5 倍價格，主要結論相同。
- 審查意外找到 Safari 引擎上「3 變成 31」的 bug；專案的測試只跑 Chromium。
- #57 重做後，選對根因的次數是 pstack 4/5、一般版 2/5，樣本太小，不能說差距明顯。
- 照抄 200 次：關掉動畫 0/120 畫錯，多等一下 19/80 畫錯。
- `--timeout` 讓網路不通變成一張白紙加上成功的結束碼。知道失敗率之後，還要問原因。

下一篇測剩下的兩個工具：`/pstack:correct` 和 `watch-pr`。

> #57 的修正目前只在本機的實驗環境，還沒有送回 InvestSkill。

---

本站延伸閱讀：[如何衡量 AI 的準確度（二）：LLM 的評估方法](/posts/ai-accuracy-evaluation-part2-zh/)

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
- **（二十一）重跑一次，兩個結論變了（本篇）**
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
