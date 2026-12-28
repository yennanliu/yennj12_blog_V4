---
title: "pstack 深度解析（十一）：不要第三次糾正同一個錯誤 — 從 prompt 到 lint 的回饋迴圈"
date: 2026-12-27T08:11:00+08:00
draft: false
weight: 11
description: "在 AGENTS.md 加一條規則很容易，讓它有效很難。本篇拆解 pstack 的 /correct、/no-comments、/no-prose、/reflect 與盲測 eval，並用它自己七個月的 git 歷史，看一套 prompt 如何長胖又減重。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Evaluation", "Code Quality", "Prompt Engineering", "Agent", "繁體中文"]
authors: ["yen"]
readTime: "13 min"
series: ["pstack-deep-dive"]
---

> 第一次糾正 Agent，你改了程式碼。\
> 第二次糾正同樣的事，你在 `AGENTS.md` 加了一行。\
> 第三次，那一行就在那裡，它還是犯了。\
> 規則寫下來不等於規則存在。沒有東西會失敗的規則，只是一個願望。

這是我認為整個 pstack 裡**最值得帶走**的一篇，而且不需要用 Cursor，也不需要裝任何 plugin。

（這一篇是讀原始碼的整理，`/correct` 的實際執行在[第二十二篇](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)。）

論點是：**糾正 Agent 的正確產出是一個會失敗的檢查，不是一段更長的 prompt。** 文字是最後手段，而且文字也該證明自己有用。

---

## 一、為什麼 AGENTS.md 會失效

三個機制疊在一起：

1. **它每個 session 都佔 context**，愈長，每一條分到的注意力愈少。
2. **不遵守時，沒有任何事發生。** 沒有紅字，沒有失敗，下一個 Agent 會把違規的程式碼當成範例。
3. **沒人敢刪。** 加一條的成本是十秒，刪一條要證明它沒用。

作者團隊的實際做法是往另一個方向走。演講提到，他們的自訂 lint 規則從 7 月的 7 條增加到 11 月的 167 條，同時程式碼註解從 65,824 則降到 1,227 則。**執行得到的東西增加，執行不到的東西減少。**

---

## 二、/correct：四個層級，由上往下試

`/correct` 的開場有一段設定，我覺得是在 AI 時代設計 codebase 最好的一句前提：

> 假設每個貢獻者都是一個 Agent，它只看得到自己打開過的檔案，會複製最近的範例，並且走能通過編譯的最短路徑。設計 repo，讓一個從單一檔案看來正確的改動，對整個 repo 也正確。

然後是流程。先從 commit、revert、審查留言、解釋 workaround 的註解裡找出錯誤的**類別**，出現過兩次才算數。每一類都從最高層開始嘗試：

```
 ① 架構消滅它    ──▶ 錯的寫法不存在了
        │ 做不到
        ▼
 ② 型別 / lint / CI 擋下它 ──▶ 寫得出來，但過不了
        │ 做不到
        ▼
 ③ 測試抓到它    ──▶ 行為壞了會知道
        │ 做不到
        ▼
 ④ 寫文件或規則  ──▶ 只給需要判斷的事。跳過了也不會失敗
```

以「Agent 一直直接用 `fetch`，繞過我們有重試和認證的 client」為例：

| 層級 | 做法 | 效果 |
|---|---|---|
| ④ 規則 | 「請使用 `apiClient`，不要用 `fetch`」 | 有時候有效 |
| ③ 測試 | 測試每個請求都帶認證 header | 只涵蓋有寫測試的 |
| ② lint | 禁用 `fetch`，錯誤訊息指向 `apiClient` | 每次都有效，而且教會它怎麼改 |
| ① 架構 | 網路存取只能從一個套件匯出，其他地方沒有權限 | 不需要規則 |

```javascript
// eslint.config.mjs
import tseslint from "typescript-eslint";

const message = "Use apiClient from '@/lib/api-client'. It adds auth and retries.";

export default [
  {
    files: ["src/**/*.{js,jsx,ts,tsx}"],
    ignores: ["src/lib/api-client.*"], // client 自己需要用 fetch
    languageOptions: { parser: tseslint.parser },
    rules: {
      "no-restricted-globals": ["error", { name: "fetch", message }],
      "no-restricted-properties": ["error",
        { object: "window", property: "fetch", message },
        { object: "globalThis", property: "fetch", message },
      ],
    },
  },
];
```

兩條規則缺一不可。只寫 `no-restricted-globals` 的話，`window.fetch()` 會直接通過，而「走最短路徑」的 Agent 看到 `fetch` 被擋，下一個嘗試往往就是它。`files` 也要包含 `.ts`，否則 TypeScript 檔案根本沒被檢查。我用 `fetch`、`window.fetch`、`globalThis.fetch` 和解構賦值四種寫法試過，都會被擋下。

**錯誤訊息要寫出替代方案**，這點很關鍵。對 Agent 來說，lint 的錯誤訊息就是最有效的 prompt：時機完全正確、只在需要時出現、而且不處理就過不了。

### 硬性與軟性

作者在[另一場分享](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=2675s)把同樣的概念分成兩類：

| 類型 | 例子 | 違反時 |
|---|---|---|
| 硬性 | 目錄結構與相依限制、lint、編譯器 | CI 變紅，無法合併 |
| 軟性 | rules、skills、審查機器人 | 可能忘記，也可能不一致 |

兩種都用，但不能只靠軟性的那種。更值得記住的是對人工審查的看法：**每次你在 PR 留言說「不要這樣寫」，都該把它當成一個 [code smell](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=2790s)**，問自己怎麼把這句話變成 CI 失敗，或讓問題不可能發生。

架構層還有一個設計目標：[讓最短的路徑就是最好的路徑](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=2610s)。Agent 一定會抄捷徑，與其禁止，不如把正確做法做成捷徑。例如一個功能的所有程式碼放在同一個目錄，Agent 不必到處搜尋，也比較不會改錯地方。

### 三個讓它真的能落地的細節

**舊的違規很多時，只擋新增的。** 現有 300 處違規，不可能一次修完。先記下現有的違規當作基準，只有新增的才失敗，先止血，再慢慢清。最簡單的做法是比總數，但它有漏洞：同一個 PR 修掉一處舊的、又新增一處，總數不變就會通過。要真的擋住每一個新違規，基準要能辨認**每一筆**違規，例如記下檔案、規則和那行程式碼的內容。只記每個檔案的數量，同一個檔案內一進一出還是抓不到；只記行號，上方多加一行就會全部誤報。演講給的順序也是一樣：先用 lint 擋新的，再清理舊的複製品。

**證明檢查會失敗。** 每個新檢查都要拿一個**過去真實發生的錯誤**來試。這和[第八篇](/posts/pstack-deep-dive-part8-formal-verification-statechart-zh/)「沒看過它失敗，就什麼都沒證明」是同一件事。

**例外要有到期日。** 例外寫在那一行上，附原因、到期日、一個人的核准。沒有到期日的例外會成為新的慣例。

最後，在 Agent 指示檔維護一張規則表，每條規則對應執行它的東西：

| 規則 | 由誰執行 |
|---|---|
| 不直接使用 `fetch` | ESLint `no-restricted-globals`＋`no-restricted-properties` |
| renderer 不可 import main | 相依圖檢查，CI |
| 新的設定項要有使用者情境 | **（無，靠判斷）** |

右欄空白的，就是你的風險清單。如果有人又犯了一條空白的規則，這次就要把它往上提升一級。

---

## 三、/no-comments：註解是壞程式碼的辯護律師

這是 pstack 最有爭議的立場。`/no-comments` 派出一個叫 Comment Sicko 的 subagent，它只能動註解、不能改程式碼，而且預設刪掉所有註解。

理由回到[第一篇](/posts/pstack-deep-dive-part1-trust-and-the-big-picture-zh/)的 timer 案例。當時每個 timer 旁邊都有一段註解，說明為什麼這裡這樣寫是合理的。下一個 Agent 讀到的不只是程式碼，還有一份說服力十足的理由。

另一個理由更日常。作者[舉例](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=2322s)：在某個 PR 說了一句「這裡不要這樣做」，Agent 就把它寫成註解，變成「Lauren 說永遠不可以這樣做」。一次性的意見，被固定成看起來永久的規則。

更有用的是它把註解當成**線索**：一段解釋 workaround 的註解，代表底下的程式碼有問題。所以它不只是刪註解，還會把底下的程式碼標為 `MUST KILL`，交給主線處理。

```typescript
// ✗ 註解在替問題辯護
// We need setTimeout(0) here because the parent hasn't
// finished rendering yet and the ref would be null.
setTimeout(() => ref.current?.focus(), 0);

// ✓ 處理原因，註解自然消失
<Input autoFocus />
```

什麼可以留？主要是**關於我們改變不了的東西**：第三方函式庫的 bug、平台或協定的怪癖。授權標頭、公開 API 的文件註解、解釋限制的 issue 或 RFC 連結也在例外清單裡。如果註解寫著「不要移除」，就要問能不能換成型別、測試或 lint。

我的看法是，這個預設值對**由 Agent 大量改寫的 codebase** 合理，因為註解和程式碼脫節的速度快很多，而且 git 歷史和 `why` 這類工具可以回答「為什麼」。對人類為主、改動少的 codebase，我不會照搬。比較溫和的版本是：看到解釋 workaround 的註解，就開一張 ticket 處理那段程式碼。

---

## 四、/no-prose：讓文字證明自己有用

`/correct` 處理新的錯誤，`/no-prose` 則回頭清理**已經存在**的 AGENTS.md、rules 和 skills。它把每一句話（不是每個檔案）分成三類：

```
 AGENTS.md 的每一句
      │
      ├─ 重述程式碼或設定     「我們用 pnpm」（package.json 就寫了）→ 刪
      ├─ 可以機械執行         「檔名用 kebab-case」→ 寫成檢查，再刪
      └─ 真的需要判斷         「使用者看得到的錯誤要說下一步」→ 進入盲測
```

最後一類還要通過消融實驗（ablation，拿掉它看結果有沒有變差）：

| 組別 | 內容 |
|---|---|
| A | 目前完整的指示 |
| B | 只有領域知識 |
| C | 只有最小的根指示 |

每組跑 3 次，用真實任務，而且**先寫好刪除規則再開始**，例如「多出來的文字，中位數沒有贏 2 分以上就刪」。事先承諾很重要，看過結果再決定標準，永遠找得到理由留下自己寫的東西。

它也有明確的煞車：營運、執行期、安全方面的規則，在真正的執行程式碼存在並驗證之前，不可以刪。

---

## 五、怎麼對 prompt 做實驗

`Eval` playbook 處理一個常被低估的問題：Agent **知道自己在被測試時，行為會不同**。所以它要求：

- 受測者看得到的任何檔名、目錄、prompt，都不可以出現 `eval`、`test`、`judge`、`benchmark`、`candidate` 等字眼。
- 任務要像真實使用者會打的字。
- 不要問它「你用了哪些 skill」，去看 transcript 裡它**實際打開了什麼**。
- 先用確定性的檢查評分，主觀的部分才交給另一家廠商的評審，而且評審看不到模型名稱。
- 兩兩比較時交換 A/B 順序再做一次，結果翻轉就算平手。也要檢查贏的是不是只是比較長。
- 每格至少跑 2 次，差距小於雜訊就是沒有結論。

作者也會用迴圈[反覆改進 skill](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=1285s)，直到 eval 拿到滿分。這和「事先寫好規則」之間有張力：對著同一組題目一直改，很容易只學會那組題目。如果要這樣做，留幾題從頭到尾不拿來調整，最後才用。（這是我的補充。）

eval 還有一個常被忽略的成本：[換模型就該重跑](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=2670s)。每一條留下來的規則，都附帶了未來每次換模型時重新驗證的帳單。這是把規則往 lint 推的另一個理由。

小團隊不需要全部做到。最小可行的版本是：

1. 挑 3 個過去真實、而且**會碰到這條規則**的任務，把 repo 回到當時的 commit。
2. 有這條規則、沒有這條規則，各跑 3 次。
3. 用一個寫好的腳本判斷違規與否。
4. 沒有這條規則時明明有機會違規，卻也沒有違規，才考慮刪掉。
5. 如果任務根本沒碰到這條規則，或差距小於雜訊，結果就是**沒有結論**。換任務或多跑幾次，不要當成「沒用」的證據。

光是這樣，就比絕大多數「我覺得加了之後好像有比較好」可靠。

---

## 六、/reflect：什麼值得記住

`/reflect` 在工作結束後回顧對話，找出可以改善 skill 的地方。重點在它的**過濾條件**，三項都要成立：

1. 六個月後還成立嗎？
2. 會改變未來 Agent 的行為嗎？
3. 能歸到這次用到的某個 skill 嗎？

可以用檢查執行的，放進 backlog 去做檢查，不寫進文字。而且全部要**等人核准**才能修改。

對照組是同 repo 的 `continual-learning` plugin：用 stop hook 在累積足夠的對話後，自動更新 `AGENTS.md`，每節最多 12 條。

| | continual-learning | reflect |
|---|---|---|
| 觸發 | 自動（至少 10 輪、120 分鐘） | 手動 |
| 寫到哪 | AGENTS.md，永遠載入 | 對應的 skill，用到才載入 |
| 把關 | 條數上限 | 三個條件 + 人工核准 |
| 風險 | 單次事件變成永久規則 | 忘了執行 |

自動記憶的優點是不會忘，適合記錄事實，例如測試指令。改變行為的規則，我傾向用有人把關的那種。指南有一句話很準：一次奇怪的 session 是軼事，不是規則。

---

## 七、pstack 自己的體重紀錄

這套方法有沒有用在自己身上？我從 git 歷史在幾個時間點計算了英文字數：

| 日期（2026） | poteto-mode | 所有 SKILL.md | playbooks | skill 數 |
|---|---|---|---|---|
| 5/26 | 1,973 | 18,662 | 4,177 | 32 |
| 7/31 | 2,338 | 26,019 | 5,827 | 41 |
| 8/31 | 2,698 | 29,623 | 14,857 | 45 |
| 10/31 | 3,397 | 36,085 | 12,459 | 58 |
| 11/15 | 3,488 | 34,967 | 12,452 | 58 |
| **11/17** | **1,717** | **28,660** | **7,926** | 58 |
| 12/25 | 1,719 | 30,220 | 8,142 | 60 |

```
 poteto-mode/SKILL.md 字數（每格約 100 字）
 5/26  ████████████████████                1,973
 6/30  █████████████████████               2,121
 7/31  ███████████████████████             2,338
 8/31  ███████████████████████████         2,698
 10/31 ██████████████████████████████████  3,397
 11/15 ███████████████████████████████████ 3,488
 11/17 █████████████████                   1,717  ← #1249
 12/25 █████████████████                   1,719
```

幾個觀察：

**它也會長胖。** 每次加規則都有好理由，五個月後路由器變成原來的 1.8 倍。專家並不免疫。

**減重是刻意的，而且是大塊的。** 11 月 16 日的 [#1249](https://github.com/cursor/plugins/pull/1249) 把路由器砍了約 51%，skill 數量沒變。更早還有一個 PR 刪掉整組協調腳本，超過 6,300 行。

**模型進步是刪除的理由。** 有一個 commit 標題是「cut 19 more instructions Opus 5.5 does not need」。為舊模型寫的補丁，在新模型上只是雜訊。

**刪除也會出錯。** 一次精簡刪掉了另一個檔案正在引用的規則，由自動審查抓到斷掉的引用。所以 pstack 有一支腳本檢查文件裡的數量、連結、指令名稱是否和實際檔案一致。

值得抄的習慣是：**每次換主力模型，就排一次刪除日。**

---

## 八、一個小時就能開始的版本

1. 列出最近 30 天你糾正 Agent 的事，找出出現兩次以上的。
2. 選最常見的那一個，寫成 lint，錯誤訊息要寫出替代做法。
3. 用過去的真實錯誤驗證它會失敗。
4. 如果 `AGENTS.md` 有對應的文字，刪掉。
5. 在 `AGENTS.md` 建立規則表，填上「由誰執行」。

你的第一條 lint 可以請 Agent 自己寫。這是它做得很好的工作：規格清楚、可以驗證，而且範圍小。

不適合的情況也要說：探索期的專案，慣例每週都在變，太早上鎖會拖慢你。等同一個錯誤出現第二次再動手，剛好是合理的門檻。

---

## 重點整理

- 沒有東西會失敗的規則只是願望。順序是架構 → 型別與 lint → 測試 → 文字。
- lint 的錯誤訊息是時機最好的 prompt，一定要寫出替代方案。
- 舊違規多就只擋新增；新檢查要用真實錯誤證明會失敗；例外要有到期日。
- 解釋 workaround 的註解，是底下程式碼有問題的線索。
- 文字也要通過實驗：先定刪除規則，再盲測。
- pstack 自己也會膨脹，靠定期、大塊的刪除維持。換模型時就是刪除的時機。

下一篇離開 pstack，看它所在的 repo 怎麼安全地管理 507 個 plugin。

---

本站延伸閱讀：[如何衡量 AI 的準確度（一）](/posts/ai-accuracy-evaluation-part1-zh/)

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
- **（十一）回饋迴圈：把糾正變成 lint（本篇）**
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
