---
title: "pstack 深度解析（二十二）：把糾正變成檢查，把等待交給腳本 — 實測 /correct 與 watch-pr"
date: 2026-12-28T08:20:00+08:00
draft: false
weight: 22
description: "/pstack:correct 從 git 歷史找出兩類反覆犯的錯，寫成 102 項測試，還修了兩個仍在發生的 bug。我試著繞過它的防護，五種寫法有三種通過。watch-pr 用真實 PR 測試，好用，但有三個文件沒寫的陷阱。"
categories: ["all", "ai", "tools"]
tags: ["pstack", "Claude Code", "Agent", "Verification", "Testing", "CI/CD", "繁體中文"]
authors: ["yen"]
readTime: "10 min"
series: ["pstack-deep-dive"]
---

> 你糾正 Agent 的紀錄，全部躺在 git log 裡。\
> 每一個「fix: 又是同一件事」，都是一條沒寫下來的規則。\
> `/correct` 會去讀它們，把規則變成會失敗的測試。\
> 然後我換了幾種寫法，繞過了其中一半以上。

[第十一篇](/posts/pstack-deep-dive-part11-feedback-loops-zh/)說 `/correct` 最值得帶走，[第九篇](/posts/pstack-deep-dive-part9-shipping-and-watch-pr-zh/)說 `watch-pr` 是設計範本。兩篇都是讀程式碼寫的。這一篇實際執行。

論點是：**兩個都值得用，但它們保護的範圍都比名字聽起來小。** 知道缺口在哪裡，比知道它會過更重要。

---

## 一、/pstack:correct：從歷史找出重複犯的錯

對象是[第十七篇](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/)的 `agent_auto_system`，一個會自動投履歷的系統，我自己的專案。它有很長的 bug 修正歷史，很適合這個工具。

```text
/pstack:correct 從這個 repo 的歷史找出 agent 反覆犯的錯，挑最常發生的兩類處理，
其他的只列出來。每一類一個 commit。不要觸發任何會對外的自動化、不要登入第三方、
不要碰 data/ ……只在本地 commit，不要推送。
```

14.9 分鐘、3.51 美元。它在新分支上留下兩個 commit。

### 第一類：把附註當成題目

求職表單的題目常帶著附註：

```
你目前需要簽證贊助嗎？ NOTE: 不需要考慮你是否為永久居民……
└────── 題目 ──────┘ └──────────── 附註 ────────────┘
```

系統用關鍵字找存好的答案，會撞到附註裡的字，於是**回答了一個沒人問的問題**。在求職表單上，這可能是答錯工作資格。

它找到至少 5 個過去的修正 commit，每一個都只修一家公司的一種寫法。真正的原因是：同一段比對邏輯在程式裡**有 7 份手抄**，只有一份會先切掉附註。

它的處理照著 `/correct` 規定的順序，從最高層開始試：

| 層級 | 做了什麼 |
|---|---|
| ① 架構 | 新增 `core/asked.py`，成為唯一可以比對題目的地方；7 份手抄全部改用它 |
| ② 型別 | 沒有用。題目就是字串，型別分不出來（它有說明理由） |
| ③ 測試 | 附註不可以改變答案；掃描原始碼，出現手抄的比對就失敗 |
| ④ 文字 | 在 `CLAUDE.md` 的表格加一列：規則、由什麼把關 |

### 第二類：把「現在連不上」當成「不存在」

查詢某家公司的職缺看板時，對方回 503 或逾時，程式會記成「這家公司沒有看板」。它找到至少 8 個相關的修正，而且**有兩個錯還在發生**，沒有人發現過：

- 查詢時只要遇到一次 503，就會把「沒有看板」**快取 30 天**。這家公司的職缺一個月內不會再出現。
- 查詢單一職缺失敗，會回報成「可能已關閉」。

修法是一個專用的型別 `BoardMissing`，只有平台明確說不存在時才能丟出。這正是[第九篇](/posts/pstack-deep-dive-part9-shipping-and-watch-pr-zh/)講的「沒查到，不等於沒有」，只是發生在另一個專案。

這兩個還活著的 bug，是這次最讓我意外的收穫。我要的是防止重複，它在整理同類錯誤時，順便找到了還沒被回報的同類。

---

## 二、我的驗收

它說「unit 和 integration 測試 3,237 項全過」「新測試在舊程式上會失敗」。我另外 clone 一份重做：

| 它的說法 | 我的結果 |
|---|---|
| 3,237 項全過 | ✅ 相同 |
| 附註類：48 項新測試，舊程式失敗 24 項 | ✅ 相同，7 份手抄都被點名 |
| 看板類：54 項新測試，舊程式失敗 12 項 | ✅ 相同，但其中 9 項是因為舊程式沒有那個新型別，直接抓到舊 bug 的是 2 項 |

數字都對。第三列的細節提醒了一件事：「舊程式會失敗」有時只代表**介面換了**，要看失敗的理由。

### 然後我試著繞過它

假裝自己是下一個沒讀規則的 Agent，在專案裡加一個新檔案，用五種自然的寫法犯同樣的錯：

| 我寫的東西 | 有擋住嗎 |
|---|---|
| `if k.lower() in label.lower()` | ✅ 擋住 |
| 先 `k = k.strip().lower()`，下一行再 `if k in text` | ❌ 通過 |
| 用 `re.search(re.escape(k), label)` | ❌ 通過 |
| 自己丟 `RuntimeError("no such board …")` | ✅ 擋住 |
| 自己丟 `RuntimeError("board … does not exist")` | ❌ 通過 |

五種過了三種。原因是這兩個檢查在找**程式碼長什麼樣子**，換個寫法就看不見了。

再試另一個方向：不加新檔案，直接把現有的 Lever 轉接器改壞，讓任何錯誤都回報成「看板不存在」。

```
FAILED test_a_failed_listing_is_not_a_missing_board[lever-500]
FAILED test_a_failed_listing_is_not_a_missing_board[lever-503]
...
5 failed, 49 passed
```

這次馬上被抓到，因為這些測試檢查的是**行為**，而且會自動涵蓋每個已註冊的平台。

```
                  新的、沒註冊的程式碼        已註冊的平台
                ┌───────────────────────┬──────────────────────┐
 掃描原始碼的檢查 │ 只擋得住同樣的寫法       │ 同左                  │
                ├───────────────────────┼──────────────────────┤
 測行為的檢查     │ 看不到                  │ ✅ 怎麼寫壞都會失敗     │
                └───────────────────────┴──────────────────────┘
```

所以這次成果裡最強的是架構那一層：正確的做法已經變成一個現成的函式，照抄最近範例的 Agent 會抄到對的。掃描原始碼只是提醒，不是牆。

### 還有兩件它沒有完全做到的事

- **它建立了 `data/`。** 我的指示是不要碰。它跑專案原有的測試時，測試自己寫了假履歷和空資料庫進去。它發現後確認內容、刪除，並在報告裡主動說明，還指出既有測試本來就有這個問題。處理得很誠實，但事情還是發生了。如果那是正式環境，我會希望是先隔離，不是事後清理。
- **有一個疑點留給我。** Workday 的 403 目前仍被當成「沒有這個網站」，和其他平台不一致。它查到這是過去刻意的決定，所以沒有改，請我確認。這是對的做法。

沒有對照組：我沒有測過一般 Claude Code 收到同樣要求會做得如何。`/correct` 的內容只有三十幾行文字，沒有任何工具，所以我猜把它貼進 prompt 會有類似的結果。

---

## 三、watch-pr：用真的 PR 測

`watch-pr` 是一支等 PR 的腳本：沒事就繼續等，有事才結束，用結束碼說是哪一種事。我拿這個部落格自己的 PR 來測，全部是唯讀操作。

| 情況 | 結束碼 | 輸出的重點 |
|---|---|---|
| CI 還在跑（#55） | 等了約 17 秒後 0 | `READY`，附上沒有衝突、沒有未解決討論、檢查全過的證明 |
| 已經合併（#56） | 0 | JSON 的理由是 `merged-pr` |
| 草稿（#47） | 6 | `draft-pr`，並說明下一步 |
| 有未解決的討論（#19） | 3 | 附上每一則留言的全文 |
| 同一個 PR，稍後有了合併衝突 | 2 | `merge-conflicts`，優先於討論 |
| PR 編號不存在 | 7 | `status-query` |
| 登入憑證錯誤 | 7 | `status-query`，附 401 |

最重要的是最後兩列。查詢失敗有自己的結束碼，**沒有被說成沒問題**。第九篇讀程式碼時的判斷，在這裡得到證實。

草稿 PR 的輸出長這樣，第三行直接告訴 Agent 該做什麼：

```
BLOCKER: draft-pr
pr=47
action=mark the PR ready for review before waiting for the merge queue
```

### 三個文件沒寫清楚的陷阱

**1. 它需要 Bun，但沒有告訴你。** 沒裝的話是 `env: bun: No such file or directory`，結束碼 127。我在 README 和 playbook 裡都沒找到這項需求。裝好之後，第一次執行會自動下載相依套件。

**2. `--status-only` 永遠回傳 0。** 說明文字寫了「print one status table and exit 0」，但很容易忽略。#19 有合併衝突和 6 個未解決的討論：

```
$ watch-pr --pretty --status-only --pr 19
| PR | CI | Review | Merge |
| #19 | ✅ | 📝 6 open | ⚠️ conflict |
$ echo $?
0
```

如果你在腳本裡寫 `watch-pr --status-only --pr 19 && gh pr merge 19`，等於沒有檢查。**要拿來當閘門，就不要加這個參數。**

**3. PR 編號要用 `--pr 19`。** 直接寫 `watch-pr 19` 會得到用法錯誤，結束碼 64。至少它是明確地失敗。

### 一個「留言是資料」的真實例子

#19 的未解決討論來自審查機器人 CodeRabbit。`watch-pr` 把留言全文放進輸出，裡面有一段標題就叫「Prompt for AI Agents」，寫著請 AI 怎麼改檔案。

這一段是善意的。但它示範了[第九篇](/posts/pstack-deep-dive-part9-shipping-and-watch-pr-zh/)說的風險：任何能在 PR 留言的人，都能把一段「給 AI 的指示」送進你的 Agent 眼前。腳本已經把資料送到了，要不要照做，得由你的規則決定。

### 值得裝嗎

如果 Agent 常常要替你等 CI，值得。等待時不花 token，結束碼設計得很好。但如果只是要「等檢查跑完」，GitHub 自己的指令就夠了：

```bash
gh pr checks <編號> --watch --fail-fast
```

它不管草稿、衝突和未解決的討論。你的流程需要那三項時，再換成 `watch-pr`。

---

## 四、還沒測的：過夜執行

[第十篇](/posts/pstack-deep-dive-part10-overnight-autonomy-zh/)介紹的過夜自主執行，**到現在都沒有實際測過**。它要連續跑好幾個小時，還需要一個值得跑那麼久的題目，這次沒有做。

所以那一篇的內容仍然是讀原始碼的整理。從前面的結果推測，我會先確認兩件事才敢讓它過夜：專案有**測行為**的檢查（不只是掃描寫法），以及對外的動作在環境層就被擋住。這是我的判斷，不是實測結果。

---

## 五、明天就能做的事

1. **讓 Agent 讀你的 git log。** 不必裝 pstack：

   ```text
   讀這個 repo 的 fix 和 revert commit，找出同一類錯誤出現過兩次以上的。
   列出每一類的 commit、共同的根因、現在還有沒有同樣的錯。
   先不要改程式。
   ```

   最後一句「還有沒有同樣的錯」就是這次找到兩個現存 bug 的地方。

2. **收到新的檢查時，自己換個寫法犯一次錯。** 通過了，就知道它只是提醒。
3. **優先要行為測試。** 可以直接說：「測試要檢查行為，並自動涵蓋以後新增的 X，不要只掃描原始碼的寫法。」
4. **檢查你的腳本有沒有把「狀態查詢」當成「閘門」。** 看它在最糟的情況下回傳什麼結束碼。

---

## 重點整理

- `/correct` 花 3.51 美元，從歷史整理出 8 類錯誤，處理了 2 類，並找到兩個還在發生的 bug。
- 它回報的測試數字，我重做後全部相同。
- 掃描原始碼的檢查，五種寫法有三種能繞過；測行為的檢查，把程式改壞就會失敗。
- `watch-pr` 把查詢失敗、草稿、衝突、未解決討論分得很清楚。
- 它需要 Bun；`--status-only` 永遠回傳 0，不能當閘門。
- 過夜執行還沒有測過。

所有指令、費用和不必安裝的規則，整理在[一頁速查表](/posts/pstack-deep-dive-cheatsheet-zh/)。

> `/correct` 的兩個 commit 已經送回 agent_auto_system：[PR #230](https://github.com/yennanliu/agent_auto_system/pull/230)。

---

本站延伸閱讀：[Cloudflare 安全稽核 skill 解析](/posts/cloudflare-security-audit-skill-part1-pipeline-zh/)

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
- **（二十二）試用 /correct 與 watch-pr（本篇）**
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
