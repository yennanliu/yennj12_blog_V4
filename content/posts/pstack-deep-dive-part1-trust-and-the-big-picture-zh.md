---
title: "pstack 深度解析（一）：一個月 3,000 個 PR 背後，是一套「信任」工程"
date: 2026-12-27T08:01:00+08:00
draft: false
weight: 1
description: "Cursor 官方 plugin repo 裡的 pstack，把一位工程師的工作紀律寫成 60 個 skill。本篇從作者的演講出發，說明 Agent 時代的瓶頸為什麼是信任而不是產量，並畫出整個系列的地圖。"
categories: ["all", "ai", "tools"]
tags: ["pstack", "Cursor", "Agent", "Agent Skills", "Code Quality", "Software Factory", "繁體中文"]
authors: ["yen"]
readTime: "12 min"
series: ["pstack-deep-dive"]
---

> 多數人用 Coding Agent 的方式：多開幾個，產量就上去了。\
> 然後發現每個 PR 都要自己讀，瓶頸從「寫」搬到「看」。\
> pstack 的作者反過來做：先讓一個 Agent 值得信任，再把它複製成一百個。\
> 差別不在 prompt 寫得多漂亮，在於 Agent 能不能自己證明做對了。

[`cursor/plugins`](https://github.com/cursor/plugins) 是 Cursor 官方的 plugin repo。裡面有 507 個 plugin，大多數是第三方服務的 MCP 連線設定。真正值得花時間讀的是其中一個目錄：[`pstack/`](https://github.com/cursor/plugins/tree/main/pstack)。

pstack 的作者是 Lauren Tan（網路上叫 poteto；[作者說](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=822s) pstack 的 p 就是 potato，名字是在跟 Garry Tan 的 GStack 開玩笑）。README 的自我介紹寫著在 Meta、Netflix、Cursor 處理過數百萬行程式碼，也是 React core team 成員、React Compiler 的維護者之一。pstack 是她每天在用的一整套 Agent 工作方式：60 個 skill、22 份 playbook、24 條原則、2 個 subagent。

本系列的論點只有一句：**pstack 有用，不是因為它教模型寫程式，而是因為它把「怎樣才算做對」變成 Agent 自己能執行的檢查。** 這一篇先回答「為什麼需要這種東西」，第二到十三篇逐一拆開設計，第十四篇之後實際安裝並和沒裝的版本比較。

---

## 一、先看數字，也看數字沒說的部分

Lauren 在 AI Engineer Code Summit 2026 的演講〈[All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g)〉給了這些數字（「slop」指粗製濫造的 AI 產出）：

| 指標 | 數值 | 來源 |
|---|---|---|
| 個人單月 merge 進 production 的 PR | 3 月 68 個 → 10 月 3,127 個 | 演講投影片 |
| 團隊單月 merge 的 PR | 6 月 809 個 → 10 月 10,926 個 | 演講投影片 |
| 10 月至少貢獻一個 PR 的人數 | 227 人 | 演講 |
| PR 被 revert 的比例 | 約 0.5%，隨產量上升反而下降後持平 | 演講 |
| 冷啟動時間（與 5 月比） | 減少 39% | 演講投影片 |
| 長對話的打字延遲中位數（與 5 月比） | 減少 65% | 演講投影片 |

光看這張表會覺得是業配。所以要把另一半也列出來：

- **0.5% 只計算 revert。** 出了 bug 之後再開一個 PR 修掉，不會算進去。它是品質的一個側面，不是缺陷率。
- **有些指標變差了。** 同一張投影片上，視窗縮放從 3.0 ms 變成 6.9 ms，閒置記憶體從 488 MiB 變成 545 MiB。
- **這是單一團隊的自述。** 沒有對照組，也沒有公開原始資料。
- **花了六個月。** 演講裡說，她花了六個月才走到「很多 PR 在睡覺時送出」的狀態。

我的讀法是：這些數字不能證明「裝了 pstack 就會有 3,000 個 PR」，但足以說明**有人在這個量級上運作，而且她把方法公開了**。值得研究的是方法。

---

## 二、瓶頸搬家了：從產出到信任

以前一個工程師一天審兩三個 PR。演講裡的說法是，2024 年她上班時要審的是同事寫的 3 個 PR，現在這個數字比較接近 300。寫的速度變成一百倍，讀的速度沒變。

```
  以前                               現在
  ┌──────┐   3 PR/天   ┌──────┐      ┌──────┐  300 PR/天  ┌──────┐
  │ 人寫 │────────────▶│ 人審 │      │ Agent│═══════════▶│ 人審 │ ← 塞住
  └──────┘             └──────┘      └──────┘            └──────┘

  三條出路：
  ① 不審了，直接 merge   → 快，但錯誤以同樣的速度累積
  ② 全部都審             → 安全，但 Agent 的速度等於沒用
  ③ 讓變更自己帶著證據來 → 人只看證據，機器負責產生證據
```

pstack 選第三條。README 的說法是 "fearless parallelism"：當你能把一個 Agent 用到很深、信任它寫出可驗證的程式碼，平行化才有意義。

換個角度想：平行化是一個乘法。內圈迴圈（寫、檢查、修）如果有 30% 的產出是壞的，開一百個 Agent 就是一百倍的壞產出，外加修它們的 token。演講的原話是，如果內圈產生 slop，把它自動化只會產生更多 slop。**所以順序不能反：先修內圈，再複製。**

### 信任是一條曲線，不是開關

在[另一場分享](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=120s)裡，作者用管理來比喻：主管不信任團隊時，就只能微觀管理。對 Agent 也一樣，連一個 Agent 的產出都不信任，就不可能放心開一百個。當時的狀態是，某天早上醒來有大約 20 個 PR 已經自動合併，審查是[合併之後在 main 上做的](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=230s)。

同一段也說得很明白：從「盯著每個輸出」到「自動合併」沒有捷徑，直接跳到幾百個雲端 Agent 只會[浪費大量 token](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=1590s)。

---

## 三、信任金字塔：力氣該花在哪一層

演講的核心是一張倒金字塔，說明投資 Agent 環境時的優先順序。愈上面愈寬，代表該放愈多東西進去：

```
 ┌──────────────────────────────────────────────────────┐
 │ ① Codebase 本身：API 設計、架構、重構                 │  確定性
 │    讓錯的寫法「寫不出來」                             │  便宜、可重跑
 └──┬────────────────────────────────────────────────┬──┘
    │ ② 靜態分析：lint、型別、編譯器、各種測試        │     確定性
    │    寫得出來，但馬上被擋下                       │
    └──┬──────────────────────────────────────────┬──┘
       │ ③ 驗證：runtime 驗證 + formal 驗證        │      半確定性
       │    行為真的對嗎？意圖有理解對嗎？         │
       └──┬────────────────────────────────────┬──┘
          │ ④ Prose：rules、skills、AGENTS.md   │        靠模型自律
          │    只放需要判斷、無法編碼的事       │
          └──┬──────────────────────────────┬──┘
             │ ⑤ 人工審查                    │           最貴
             └──────────────────────────────┘
```

（①到④是演講明講的順序；投影片說明指出成本往尖端的人工審查遞增，所以我把它畫成⑤。）

這張圖有兩個反直覺的地方。

**第一，寫 prompt 排在很後面。** 大多數人遇到 Agent 犯錯，第一個動作是在 `AGENTS.md` 加一行「請不要這樣做」。這是第④層，Agent 沒看到或沒照做時，什麼都不會發生。Lauren 的建議是把每次糾正都當成一個訊號，問自己：能不能改 API 讓這個錯誤寫不出來？不能的話，能不能寫一條 lint？

**第二，pstack 自己就在第④層。** 它是一堆 Markdown。作者對此很清楚，所以 pstack 裡有好幾個 skill 專門做「把 Markdown 變成程式碼，再把 Markdown 刪掉」這件事（`/correct`、`/no-prose`、`/no-comments`，第十一篇會談）。一套 prompt 工具最積極的功能之一是減少 prompt，這是它和多數 prompt 合集最大的不同。

### Codebase 是最大的 prompt

為什麼①最重要？因為 Agent 寫程式時讀得最多的不是你的指示，而是你的程式碼。演講舉了一個 Cursor 的實例：

```
 9/9    有個 Agent 用 0 延遲的 timer 修掉畫面閃爍
          │  旁邊附一段註解，說明「為什麼這裡用 timer 是合理的」
          ▼
 10/3   同樣的寫法進到共用模組
          │  下一個 Agent 讀到：「喔，這裡的慣例是用 timer」
          ▼
 10/17  整個 codebase 有 183 個 timer
          │  反覆建立與銷毀 → 大量 major GC → 整個 App 變卡
          ▼
        沒有任何一個 PR 單獨看起來是錯的
```

每一次複製都讓下一次複製更合理。演講把 codebase 比喻成花園：雜草不拔，會自己長滿。這個機制解釋了 pstack 為什麼對「刪除」這麼執著，也解釋了作者團隊為什麼把程式碼註解從 65,824 則砍到 1,227 則：註解給了 Agent 一個替壞寫法辯護的地方，而且沒有任何東西會強制執行註解的內容。

---

## 四、pstack 把這套想法切成幾塊

知道「為什麼」之後，再看 repo 的結構就很清楚了：

```
 你輸入一句話：/poteto-mode 重試之後使用者會收到兩次通知，先重現再修
                          │
                          ▼
 ┌────────────────────────────────────────────────────────┐
 │ poteto-mode（路由器）            1,719 字，唯一常用入口  │
 │  非協商規則 · 24 條原則的索引 · subagent 規則 · 自主權   │
 └───────┬──────────────────┬───────────────────┬─────────┘
         │ 選一份           │ 需要時才讀        │ 派工
         ▼                  ▼                   ▼
 ┌───────────────┐  ┌────────────────┐  ┌──────────────────┐
 │ 22 playbooks  │  │ 24 principles  │  │ poteto-agent     │
 │ 每種任務的步驟 │  │ 每條一個檔案    │  │ 依角色選模型      │
 └───────┬───────┘  └────────────────┘  └──────────────────┘
         │ 步驟會呼叫
         ▼
 ┌────────────────────────────────────────────────────────┐
 │ 36 個指令型 skill                                       │
 │  理解  how / why / recall / teach / blast-radius         │
 │  設計  architect / arena / swarm / interrogate           │
 │  驗證  create-verification-skill / benchmark-checklist / │
 │        create-formal-verification-skill / statechart     │
 │  留痕  show-me-your-work / figure-it-out                 │
 │  回饋  correct / no-prose / no-comments / reflect        │
 └────────────────────────────────────────────────────────┘
```

三個設計選擇貫穿全部檔案，先記住它們，後面會反覆出現：

1. **使用者只需要記一個入口。** 60 個 skill 裡有 59 個設定成模型不會自動觸發，平常由 `/poteto-mode` 依任務叫出需要的那幾個，你也可以直接輸入指令使用其中任何一個。
2. **每份 playbook 開頭都寫明「你擁有什麼」。** Bug fix 是「你擁有這個任務」，Shipping 是「你擁有最後 merge 進去的東西」，Autopilot 是「你擁有判決，但不擁有 PR」。責任邊界用一句話釘住。
3. **每份 playbook 結尾都規定回報的內容。** 而且要求的是證據（重現的輸出、前後數字、檔案路徑），不是形容詞。

---

## 五、它和「一包好用的 prompt」差在哪

| | 一般的 prompt 合集 | pstack |
|---|---|---|
| 觸發方式 | 使用者自己挑 | 一個路由器依任務挑 |
| 內容 | 「你是一位資深工程師，請寫出高品質程式碼」 | 具體的觸發條件、步驟、可判定的測試 |
| 完成的定義 | 模型說完成就完成 | 可以通過或失敗的 predicate，加上證據 |
| 隨時間的變化 | 只會變長 | 11 月一次 commit 就讓所有 SKILL.md 的總字數少了約 18% |
| 失敗時 | 再加一條規則 | 先問能不能用架構、型別、lint 消滅它 |

最後兩列是重點。大部分的規則集會隨時間膨脹，因為加規則不用負責。pstack 的 git 歷史裡有一串標題是「cut 19 more instructions Opus 5.5 does not need」這樣的 commit：模型變強了，就把不再需要的指令刪掉。

它也有明顯的限制，先說清楚：

- **它是一個人的風格。** README 直接寫「你可能不想要完全一樣的東西」，並提供 `/automate-me` 讓你生成自己的版本。
- **它很花 token。** 預設的程式碼角色跑 Opus 5.5 的 xhigh 推理等級，重要設計還會同時跑三個模型。
- **它預設在 Cursor 環境。** Claude Code 可以裝，但雲端 Agent、Automations 等功能會跳過。
- **小任務用不上。** 改一個錯字不需要 playbook。

---

## 六、這個系列怎麼讀

- **只有五分鐘：** 看[一頁速查表](/posts/pstack-deep-dive-cheatsheet-zh/)，有決策表、費用、可以貼的規則和陷阱。
- **只有十分鐘：** 看[第二十篇](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)的結算，有費用、勝負和不安裝也能用的規則。
- **想直接帶走工程實踐：** 第四篇（原則）、第七篇（驗證）、第十一篇（回饋迴圈）。
- **在做自己的 skill 或 plugin：** 第二、三、五篇，再加第十二篇。
- **想讓 Agent 長時間自己跑：** 第七、九、十篇，順序不要跳。
- **想看實際跑起來的樣子：** 第十四篇安裝，第十五到十九篇是有對照組的案例，包括 pstack 輸掉和弄丟資料的那幾次。
- **想知道該不該導入：** 先看第二十、二十一篇的實測結果，再看第十三篇的導入步驟。

所有對 repo 的描述都以 commit `3f7f415`（2026-12-24，pstack 0.15.51）為準。這個專案改得很快，光 10 月就有 79 個 commit 動到 pstack，你讀到時細節可能已經不同，但背後的理由應該還在。

---

### 影片來源

除了 repo，本系列還引用作者的三段影片。影片內容依自動字幕整理，引用處附時間點：

| 影片 | 長度 | 主要用在 |
|---|---|---|
| [All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g) | 17 分鐘 | 第一、七、十一篇 |
| [信任、驗證與 pstack 的由來](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=0s) | 55 分鐘 | 第二、七、十一、十三篇 |
| [Software factories 對談（與 Matt Palmer）](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=0s) | 93 分鐘 | 第四、十、十一、十三篇 |

第二段是由第三方頻道上傳的，標題與說明欄的宣傳文字不是影片裡的論點，本系列只引用影片中實際說的內容。

---

## 重點整理

- Agent 讓「寫」變便宜之後，瓶頸變成**信任**：你敢不敢讓它在你睡覺時 merge。
- 信任來自環境，不是來自 prompt。優先順序是：架構 → 靜態檢查 → 驗證 → 文字規則 → 人工審查。
- Codebase 是 Agent 讀得最多的 prompt。壞寫法會自我複製，所以清理舊程式碼就是在改善下一個 Agent 的輸入。
- 先讓一個 Agent 可靠，再平行化。順序反過來，是在放大錯誤。

下一篇從最底層開始：一個 skill 到底是什麼，以及 60 個 skill 怎麼做到幾乎不佔 context。

---

本站延伸閱讀：[Claude Code 最佳實踐指南](/posts/claude-code-best-practices-zh/)

> 本文依據 [`cursor/plugins`](https://github.com/cursor/plugins) commit `3f7f415`（2026-12-24，pstack 0.15.51）整理。專案更新頻繁，細節請以 repo 現況為準。

### 系列導航

- **（一）一個月 3,000 個 PR 背後的信任工程（本篇）**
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
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
