---
title: "pstack 深度解析（二）：Skill 的解剖學 — 60 個 skill 如何幾乎不佔 context"
date: 2026-12-27T08:02:00+08:00
draft: false
weight: 2
description: "pstack 有 60 個 skill、三萬多字，但一次修 bug 只需要讀其中約 12%。本篇拆解 SKILL.md 的結構、description 為什麼要寫觸發條件、disable-model-invocation 的取捨，以及怎麼寫出 Agent 真的會照做的句子。"
categories: ["all", "ai", "tools"]
tags: ["pstack", "Agent Skills", "Context Engineering", "Prompt Engineering", "Cursor", "Claude Code", "繁體中文"]
authors: ["yen"]
readTime: "12 min"
series: ["pstack-deep-dive"]
---

> 多數人把所有規則塞進一個 `AGENTS.md`，然後納悶為什麼 Agent 開始忽略它。\
> 規則不是愈多愈安全。每一條都在跟你的任務搶注意力。\
> pstack 有三萬多字的指示，但修一個 bug 時只載入其中一小部分。\
> 關鍵不是寫得少，是讓每段文字只在需要它的那一刻出現。

[上一篇](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)說 pstack 由 60 個 skill 組成。本篇回答一個很實際的問題：這麼多東西，為什麼不會把 context 塞爆？

論點是：**skill 的本質是「延遲載入的指示」，所以設計 skill 的重點不是內容，而是載入條件。**

---

## 一、一個 skill 就是一個資料夾

最小的 skill 只需要一個檔案。pstack 裡最短的指令型 skill 之一，`in-your-own-words`，全文如下：

```markdown
---
name: in-your-own-words
description: "Restate in your own words what you think the user's goals are
  and what problem they're trying to solve. Use for /in-your-own-words."
disable-model-invocation: true
---

Restate in your own words what you think the user's goals are and what
problem they're trying to solve.
```

就這樣，一句話。它的用途是在動手前逼 Agent 覆述一次你的目標：誤會如果出現在覆述裡，只花一則訊息就能更正；出現在程式碼裡，就要花一個 PR。

最大的 `statechart` 則是一整個編譯器專案：2,189 字的 SKILL.md，加上約 8,700 行 TypeScript（不含測試）。兩者的外殼完全一樣：

```
 skills/<name>/
 ├── SKILL.md            ← 必要。frontmatter + 主要指示
 ├── references/*.md     ← 選用。用到才讀的細節、範例、範本
 ├── scripts/*           ← 選用。Agent 直接執行，不必讀進 context
 └── playbooks/*.md      ← poteto-mode 自己的約定，路由目標
```

這個結構讓同一個 skill 裡的東西有四種成本：

| 內容 | 什麼時候進 context | 成本 |
|---|---|---|
| frontmatter 的 `description` | 沒關閉自動觸發的話，每個 session 都在 | 固定支出 |
| SKILL.md 本文 | skill 被叫用時 | 用到才付 |
| `references/` | 本文指示去讀時 | 更晚才付 |
| `scripts/` | 執行時只有輸出進 context | 幾乎不付 |

社群通常把這叫做 progressive disclosure（漸進式揭露）。白話講就是：先看目錄，再翻到那一章，最後才查附錄。

---

## 二、算一次實際的帳

以修一個 bug 為例，把可能讀到的檔案加起來（英文字數，用 `wc -w` 計算）：

```
 poteto-mode/SKILL.md            1,719  ██████████████████
 tdd                               489  █████
 unslop                            394  ████
 playbooks/bug-fix                 367  ████
 principle-fix-root-causes         188  ██
 principle-sequence-...-units      147  █▌
 playbooks/opening-a-pr            135  █▌
 principle-prove-it-works          119  █
 why                                89  █
 ─────────────────────────────────────
 合計                            3,647

 全部 60 個 SKILL.md             30,220（還不含 22 份 playbook 的 8,142）
```

3,647 除以 30,220 大約是 12%。這是我依 playbook 內容推估的典型路徑。後來實作篇跑了兩次 bug fix，我從執行紀錄核對主 Agent 真正打開的 pstack 檔案：

| 執行 | 讀到的 pstack 指示 | 占全部 SKILL.md |
|---|---|---|
| [第十六篇](/posts/pstack-deep-dive-part16-existing-repo-one-issue-zh/)的 issue | 約 3,750 字 | 約 12% |
| [第十八篇](/posts/pstack-deep-dive-part18-green-tests-broken-feature-zh/)的勾選框 | 約 2,700 字 | 約 9% |

推估的量級是對的，但實際讀的檔案不同：兩次都多讀了幾條原則，也都沒有讀 `tdd` 和 `why` 的全文。在 Claude Code 上還要另外加約 970 字的工具對照表。

這也說明了為什麼路由器的長度最重要。它是每次都要付的錢。pstack 在 2026 年 11 月的一次大改（[#1249](https://github.com/cursor/plugins/pull/1249)）把 `poteto-mode/SKILL.md` 從約 3,488 字砍到 1,717 字，正好砍在最值得砍的地方。

---

## 三、`disable-model-invocation`：把方向盤留給人

一般 skill 的運作方式是：所有 skill 的 `description` 都放進系統提示，模型自己判斷要不要用。這有兩個問題：60 段描述加起來有 1,909 個英文字，每個 session 都要付；而且模型可能在你不想要的時候觸發。

pstack 的選擇很極端：60 個 skill 有 59 個設了 `disable-model-invocation: true`。唯一的例外是 `setup-pstack`。

```
 一般做法                              pstack
 ┌──────────────────────┐             ┌──────────────────────┐
 │ system prompt         │             │ system prompt         │
 │  desc × 60            │             │  desc × 1             │
 └──────────┬───────────┘             └──────────────────────┘
            │ 模型自己猜                          ▲
            ▼                                     │ 完全不知道其他 59 個
 ┌──────────────────────┐             ┌──────────┴───────────┐
 │ 可能觸發對的 / 錯的    │             │ 人輸入 /poteto-mode    │
 │ / 完全沒觸發          │             │  → 路由器用路徑指名    │
 └──────────────────────┘             │    ../<name>/SKILL.md  │
                                      └──────────────────────┘
```

代價也很明確。模型的 skill 目錄看不到它們，連 subagent 都看不到。所以 `poteto-agent` 的定義檔裡有一段很特別的話，大意是：你的 skill 目錄把這個 skill 藏起來了，目錄裡沒有不代表 pstack 不存在，請到 plugin 目錄裡找檔案路徑；如果找到多份，選版本號最高的那份。

這是真實踩過的坑。10 月 12 日有一個修正的標題就叫「tell agents where bundled leaf skills live」，13 日的另一個是「let poteto-agent find poteto-mode」。**把東西藏起來省 context，就得另外付出「怎麼找到它」的成本。**

什麼時候該用哪一種？

| 情境 | 建議 |
|---|---|
| 觸發條件清楚、誤觸發無害（查文件、格式轉換） | 讓模型自動觸發 |
| 有副作用、花費高、會改變整個工作方式 | 關掉自動觸發 |
| 你有很多彼此相關的 skill | 只露出一個路由器，其他關掉 |
| 只有一兩個 skill | 不需要路由器，直接自動觸發 |

---

## 四、description 是觸發條件，不是簡介

這是最常寫錯的地方。比較兩種寫法：

```
 ✗ 簡介型    「一個幫助你進行架構設計的強大工具」
 ✓ 觸發型    「Use for /architect, 'architect this', 'design this', or
              non-trivial work where jumping to code would lock in the
              wrong shape.」
```

第一種告訴讀者這個 skill 很好，第二種告訴 Agent **什麼情況下**要用它。pstack 的 description 幾乎都有三個成分：做什麼、使用者可能怎麼說、以及和鄰居的界線。

第三個成分最常被忽略。看 `how` 和 `why` 怎麼互相劃界：

- `how`：「… Use why for motivation.」
- `why`：「… Use how for runtime behavior.」

兩個 skill 很容易混淆，所以各自在描述裡指向對方。24 條原則也一樣，每一條的 description 都以「Apply when …」開頭，例如「Apply when two or more fixes that share one premise have failed the same gate」。這已經接近一個 `if` 條件，Agent 可以判斷自己是不是在這個狀態。

---

## 五、本文怎麼寫：每一句都要能改變一個決定

pstack 有一份 [Authoring a skill](https://github.com/cursor/plugins/blob/main/pstack/skills/poteto-mode/playbooks/authoring-a-skill.md) playbook，幾乎就是一份極短的 skill 寫作指南。它的標準可以整理成五條：

1. **不確定就刪。** 只留會改變決定的文字。
2. **直接說要做什麼，省略理由。** 除非規則不附理由會讓人困惑。
3. **指向結構化的來源**（型別、README、設定檔），不要重抄一份。
4. **用路徑委派給其他 skill**，不要重述它們的內容。
5. **語氣配合範圍。** 小規則不要寫得像憲法。

拿真實的句子對照：

| 無效的寫法 | pstack 的寫法 | 差在哪 |
|---|---|---|
| 請仔細驗證你的工作 | Verify on the same surface. The original repro now passes. "Inconclusive" or wrong-surface is not a pass. | 給出通過的定義，也堵住三種偷懶 |
| 避免過度設計 | Can a new reader answer "where does X come from?" in under 30 seconds? If not, cut layers. | 變成可以回答是或否的測試 |
| 請保持簡潔 | PR body: 40 lines at most, with these `##` headings in this order | 數得出來 |
| 平行化工作 | If a worker drops out, proceed with N-1 and note it. | 規定了失敗路徑 |

共通點是：**把形容詞換成可以判定的條件。** 「仔細」無法檢查，「原本的重現步驟現在會通過」可以。

### 一個取捨：規則太具體也會出錯

往具體走不是沒有上限。10 月 14 日的 [#633](https://github.com/cursor/plugins/pull/633) 標題是「restate four overspecified principles as reasoning, not rules」。以測試原則為例：

```
 改之前  列出禁用的斷言：toBeDefined、toBeTruthy、toHaveBeenCalled …
         → Agent 遇到清單外的爛斷言，認為沒問題
         → Agent 遇到清單內但合理的用法，反而改掉

 改之後  想像兩種修改：
         (a) 把行為弄壞：測試還是過？那它什麼都沒證明
         (b) 只改內部實作：測試卻失敗？那它綁死在實作上
         留下能抓到 (a)、又能撐過 (b) 的測試
```

commit 說明寫的是：把每一條改寫成 Agent 能自行推導的想法，好處理文字沒有提到的案例。

所以判斷方式是：**事情本身是機械的，就寫死規則（最好寫成腳本）；事情需要判斷，就給一個能套用到新情況的測試。** 介於中間的長清單通常兩邊都不討好。

---

## 六、能用腳本就不要用文字

`show-me-your-work` 要求把每個決策寫進一個 TSV 檔。它可以用文字規定「請用 tab 分隔、不要換行、時間用 ISO8601」，但它附了 42 行的 `log.sh`：

```bash
clean() {
	local v
	v=$(printf '%s' "$1" | tr '\t\n\r' '   ')
	case "$v" in
		=*|+*|-*|@*) printf "'%s" "$v" ;;   # 避免試算表把它當公式執行
		*) printf '%s' "$v" ;;
	esac
}
```

除了格式，它還處理了一個文字規則很難保證的事：如果紀錄裡有一格是 `=HYPERLINK(...)`，審查者用試算表打開時就會變成可執行的公式。PR 標題和檔名都可能由外人控制，所以這是真的攻擊面。

放進腳本之後，Agent 不用記得、不用理解，也不會忘。這條原則在 pstack 裡叫 **Encode Lessons in Structure**，[第四篇](/posts/pstack-deep-dive-part4-principles-as-vocabulary-zh/)會再談。

---

### 作者怎麼決定要寫哪個 skill

pstack 不是先設計好再寫出來的。[作者的說法](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=859s)是從來沒有打算做一個 plugin，只是一個一個加：

- 第一個是操作 App 的 skill。剛加入團隊時要查效能問題，Agent 看不到畫面，只能靠人貼截圖和 trace。
- 接著是 `how`。Agent 很有自信地說「一定是這個原因」，但去看工具呼叫，它根本沒讀過相關的程式碼。

兩次的起點都是**打開 Agent 的工具呼叫，看它實際做了什麼**，找到失敗模式，再寫 skill 去修。從網路上收集 skill 剛好相反：你得到的是別人的失敗模式。

---

## 七、動手寫你的第一個 skill

以「在這個 repo 新增 API endpoint」為例，照上面的標準寫：

```markdown
---
name: add-endpoint
description: "Add or change an HTTP endpoint in services/api. Use when a task
  adds a route, changes a request/response shape, or mentions 'new endpoint'.
  Not for background jobs (see add-job)."
---

# Add an endpoint

1. Copy the shape of `routes/orders.ts`. It is the reference route.
2. Define the request and response types in `schemas/` first. The handler
   takes the parsed type, never the raw body.
3. Run `make api-check`. It fails if the route is missing from the OpenAPI file.
4. Start the server and call the route once with valid input and once with
   invalid input. Paste both responses in the reply.
```

檢查清單：

- [ ] description 有觸發情境，也有「不適用」的界線。
- [ ] 指向一個真實的範例檔案，而不是描述理想的樣子。
- [ ] 至少一個步驟是可以失敗的指令。
- [ ] 規定了回報時要附的證據。
- [ ] 刪掉任何一句之後，Agent 的行為會不同。不會的話就刪。

---

## 重點整理

- Skill 是**延遲載入的指示**。description、本文、references、scripts 是四種不同的 context 成本。
- 路由器每次都要付錢，所以最該精簡；葉節點用到才付，可以寫得完整。
- pstack 關掉 59 個 skill 的自動觸發，換到乾淨的 context，也付出「subagent 找不到檔案」的代價，得用明確路徑補回來。
- description 寫觸發條件與鄰居界線，不寫簡介。
- 形容詞換成可判定的條件；機械的事寫成腳本；需要判斷的事給測試，不給長清單。

下一篇看路由器本身：你輸入一句話之後，`/poteto-mode` 怎麼決定要走哪一條路。

---

本站延伸閱讀：[深入理解 Claude Code Context Window](/posts/claude-code-context-window-deep-dive-zh/)

> 本文依據 [`cursor/plugins`](https://github.com/cursor/plugins) commit `3f7f415`（2026-12-24，pstack 0.15.51）整理。專案更新頻繁，細節請以 repo 現況為準。

### 系列導航

- [（一）一個月 3,000 個 PR 背後的信任工程](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)
- **（二）Skill 的解剖學與 context 預算（本篇）**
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
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
