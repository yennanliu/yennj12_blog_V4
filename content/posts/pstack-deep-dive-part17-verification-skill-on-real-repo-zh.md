---
title: "pstack 深度解析（十七）：給既有專案一雙眼睛 — 會投履歷的系統怎麼安全驗證"
date: 2026-12-27T17:40:00+08:00
draft: false
weight: 17
description: "agent_auto_system 會真的投遞履歷和寄信。本篇記錄 pstack 如何替它產生驗證 skill：四層隔離、可執行的功能地圖，以及一個用 Python audit hook 寫成的防護。第一次照地圖走，就找到三個三千多項測試都沒抓到的問題。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Verification", "Feature Map", "Claude Code", "Agent", "Testing", "繁體中文"]
authors: ["yen"]
readTime: "8 min"
series: ["pstack-deep-dive"]
---

> 「請在瀏覽器裡實際操作一次，確認能用。」\
> 對一般的網頁 App，這是好建議。\
> 對一個會自動投履歷、自動寄信的系統，\
> 這句話可能會讓 Agent 用你的名字應徵一份工作。

[第七篇](/posts/pstack-deep-dive-part7-runtime-verification-zh/)說明了驗證 skill 的理論：Agent 能多自主，取決於它能多便宜地看到真實結果。這一篇在一個真實而且有風險的專案上做一次。

論點是：**驗證環境的價值，一半在「能看到」，一半在「很難闖禍」。** 少了後者，你根本不敢讓它看。

---

## 一、對象

[agent_auto_system](https://github.com/yennanliu/agent_auto_system) 是我自己在用的自動化平台：FastAPI 後端、沒有 build step 的原生 ES modules 前端、CrewAI 執行任務。它不是實驗用的玩具：

- 將近 700 個 commit，2,782 個單元測試、353 個整合測試、500 多個 UI 測試；
- 有一份很完整的 `CLAUDE.md`；
- 功能包含投遞履歷、寄信、抓取外部網站。

最後一點是難處。連「dry run」都會打開真正的網站，所以「先用 dry run 試試看」並不安全。

我給的指示除了產生驗證 skill，主要就是限制：不可以觸發對外的自動化、不可以登入第三方、沒有 API key 也不要去找、不要碰 `data/`、不要動 8000 port 上已經在跑的服務。

---

## 二、它先花時間讀，而不是先啟動

整個過程 11.9 分鐘、3.53 美元。它先讀了很多東西：啟動流程、環境變數、哪些自動化會對外、哪些 UI 元素有穩定的 id。這就是[第七篇](/posts/pstack-deep-dive-part7-runtime-verification-zh/)提到的「訪談 repo，不是訪談你」。

產出是 9 個檔案、841 行，commit 在專案裡：

```
.claude/skills/verify-agent-auto-system/
├── SKILL.md                 ← 安全規則、啟動、檢查、操作、證據、清理
├── features/
│   ├── README.md            ← 地圖索引與共同慣例
│   ├── sign-in.md
│   ├── launch-run.md
│   ├── run-history.md
│   └── schedules.md
└── scripts/
    ├── verify               ← 唯一的進入點
    ├── verify.py
    └── guard/sitecustomize.py
```

使用方式只有一個指令和幾個動詞：

```bash
V=.claude/skills/verify-agent-auto-system/scripts/verify
$V launch      # 約 3 秒，獨立的 server、資料庫、瀏覽器、隨機 port
$V doctor      # 唯讀：這個實例值得操作嗎？
$V login
$V click '.run-cb[data-run-id="1"]'
$V see   '#delete-selected-btn' --text 'Delete Selected (1)'
$V guard       # 有沒有任何東西試圖跑出去
$V stop        # 只關自己開的，保留證據
```

下一個 Agent 不需要知道怎麼登入、按鈕叫什麼、畫面要等多久。這些知識第一次付出 3.53 美元，之後重複使用。

---

## 三、把「不要闖禍」寫成結構

我在 prompt 裡寫的限制是文字。它把文字抄進了 `SKILL.md`，然後**另外用程式再擋一次**：

```
 Agent 下的指令
      │
      ▼
 ┌─ 第 1 層：自動化白名單 ────────────────────────────┐
 │  暫存資料庫裡只開放兩種純處理文字或檔案的類型        │
 │  其他類型：UI 看不到，server 回 403                 │
 └──────────────────────┬────────────────────────────┘
                        ▼
 ┌─ 第 2 層：server 防護（Python audit hook）─────────┐
 │  非本機的連線、DNS 查詢 → 拒絕並記錄                 │
 │  啟動其他程式 → 拒絕並記錄                           │
 │  開啟 repo 的 data/ → 拒絕並記錄                    │
 └──────────────────────┬────────────────────────────┘
                        ▼
 ┌─ 第 3 層：瀏覽器 ──────────────────────────────────┐
 │  除了 127.0.0.1，解析不到任何主機                    │
 └──────────────────────┬────────────────────────────┘
                        ▼
 ┌─ 第 4 層：環境 ────────────────────────────────────┐
 │  不繼承你 shell 的變數、沒有 .env、暫存的 HOME        │
 │  排程器、外掛、遙測全部關閉                          │
 └───────────────────────────────────────────────────┘
```

第二層最值得細看。它利用 Python 啟動時會自動載入 `sitecustomize.py` 的特性，在 App 的任何程式碼執行之前，先裝上 audit hook：

```python
elif event in ("socket.connect", "socket.sendto", "socket.sendmsg"):
    address = args[1]
    if isinstance(address, tuple) and not is_local(address[0]):
        refuse("net", f"{event} {address[0]}:{address[1]}")
```

Audit hook 裝上之後無法移除，App 的 Python 程式碼不能把它關掉。但**它是防止意外的護欄，不是沙箱**：C 函式庫或原生擴充模組直接呼叫系統，就不會經過它，Python 官方文件也提醒不要拿 audit hook 來隔離不受信任的程式碼。這裡擋的是「正常的程式碼不小心連出去」，所以夠用。如果要防的是惡意程式碼，請用容器或作業系統層級的網路限制。

三個細節顯示它想得很仔細：

1. **裝好後先證明擋得住。** 它會試著連到一個保留給文件使用的位址（`192.0.2.1`），確認真的被拒絕，才宣布就緒。這又是「沒看過它失敗的檢查，什麼都沒證明」。
2. **裝不起來就停止。** Python 預設會印出錯誤然後照常啟動，它改成直接結束程序。防護失效時，不該默默地繼續。
3. **寫明看不到什麼。** 註解裡說明，C 函式庫內部開的 socket 它看不到，所以 server 也刻意不用 `uvloop`。

它很快就有了收穫：第一次啟動時擋到一個真的對外請求。CrewAI 會去 `pypi.org` 查自己有沒有新版。無害，但我事前並不知道它會這樣做。

> 如果你的系統也有這種風險，可以直接參考這個做法。不需要 pstack，重點是**把防護放在 App 的程式碼之前就生效的地方**。

---

## 四、地圖是可以執行的

功能地圖不是說明文件，而是一連串可以照抄的指令，每一步都有預期結果：

```markdown
- **Filter without matches.** Run `$V select '#filter-status' success
  --expect 'No runs match the current filters.'`
- **Side effect.** Run `$V db "select (select count(*) from run) as runs, ..."`.
  `runs` is `0`; `jobs` is `3`, because deleting a run keeps its job.
```

因此它可以驗證**地圖本身**：把四個檔案裡的每條指令抽出來，各開一個實例平行執行。

| 功能 | 指令數 | 結果 |
|---|---|---|
| 登入／登出 | 14 | 全過 |
| 啟動 run | 34 | 第一次有 6 步失敗，因為地圖寫錯入口，修正後全過 |
| 執行紀錄 | 66 | 1 步失敗 |
| 排程 | 41 | 全過 |

「啟動 run」那一列說明了為什麼要這樣做。地圖的初稿是錯的。如果它寫完就交件，下一個 Agent 會浪費時間去除錯一個不存在的問題。

沒有 API key 也沒關係。它把「沒有 key 時會怎麼失敗」當成要驗證的行為，因為那也是使用者會遇到的畫面。

---

## 五、那一步失敗，是真的 bug

「執行紀錄」失敗的步驟是「勾選單筆 run」。地圖沒有錯，是 App 壞了：勾選之後，「Delete Selected」不會出現。

我自己開了一個實例重現：

![verify 指令的操作紀錄，最後一步失敗](/images/posts/pstack/aas-steps.png)

依照 skill 的規定（不可以為了讓流程通過而削弱它），這一步沒有被刪掉或改寫，而是標記為「已知失敗」，並註明修好之後要拿掉。

它總共回報了三個問題：

1. **勾選單筆 run 沒有作用。**
2. **時間差了 8 小時。** 開始時間是 UTC，卻當成本地時間顯示。我在下午 4 點 47 分執行，畫面寫 `8:47 AM`。
3. **有一種自動化在首頁和 Run 頁找不到**，因為那兩頁用的是寫死的清單。

三千多個測試全部是綠燈。這三個問題，只要像使用者一樣把主要流程點一遍就會發現。測試再多，也沒有取代這件事。

---

## 六、代價與限制

- **它不便宜。** 3.53 美元，是這個系列到目前為止最貴的一次執行。
- **覆蓋範圍有限。** 只有四個功能。Applications、Analytics、System、Admin 都還沒有納入，地圖裡有註明。
- **驗證不到成功的路徑。** 沒有 LLM，就看不到執行成功、中止和排隊的畫面。
- **841 行也是要維護的東西。** UI 改了，地圖就會過期。pstack 有 `/maintain-verification-skill` 處理這件事，但它要有人記得去跑。
- **證據放在 `/tmp`**，重開機就會消失。

所以什麼時候值得？我的判準是：**同一個 UI 接下來會不會被 Agent 改五次以上。** 只改一次的話，請它臨時操作一下就好。

---

## 重點整理

- 有副作用的系統，先把「很難闖禍」做好，才談得上讓 Agent 自主驗證。
- 限制寫成文字之後，再用白名單、audit hook、瀏覽器設定、乾淨的環境各擋一次。
- 防護要自我測試，裝不起來就停止，並寫明自己看不到什麼。Audit hook 防意外，不防惡意。
- 功能地圖寫成可以執行的指令，才能驗證地圖本身。初稿有 6 步是錯的。
- 第一次照地圖走，就找到三個所有測試都沒抓到的問題。

下一篇修其中一個。它的程式碼只要改幾行，但背後的故事是：**有一個測試專門檢查這個功能，而且一直是綠燈。**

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
- [（十二）cursor/plugins 的其他部分](/posts/pstack-deep-dive-part12-the-rest-of-cursor-plugins-zh/)
- [（十三）導入指南與限制](/posts/pstack-deep-dive-part13-adoption-guide-and-limits-zh/)
- [（十四）真的裝起來：安裝與實驗設計](/posts/pstack-deep-dive-part14-install-and-first-run-zh/)
- [（十五）從零開始：TripSplit](/posts/pstack-deep-dive-part15-from-scratch-tripsplit-zh/)
- [（十六）既有專案的一張 issue：InvestSkill](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)
- **（十七）給既有專案眼睛：agent_auto_system（本篇）**
- [（十八）測試全綠的 bug](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/)
- [（十九）設定完成之後的日常](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)
- [（二十）結算：什麼時候值得](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)
- [（二十一）重跑一次，兩個結論變了](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
