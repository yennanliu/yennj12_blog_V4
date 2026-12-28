---
title: "pstack 深度解析（十三）：該抄什麼、不該抄什麼 — 導入順序與限制"
date: 2026-12-27T08:13:00+08:00
draft: false
weight: 13
description: "理論篇的總結。把前十二篇收斂成五條工程原理、一條不能跳步的導入順序，以及一份誠實的限制清單：成本、證據強度、個人風格，和我不同意 pstack 的地方。"
categories: ["all", "ai", "business"]
tags: ["pstack", "Agent", "Engineering Practice", "Productivity", "Software Factory", "繁體中文"]
authors: ["yen"]
readTime: "11 min"
series: ["pstack-deep-dive"]
---

> 看完一套厲害的工作流，最常見的反應是：全部裝起來。\
> 兩週後，沒人記得哪個指令做什麼，又回到直接打字。\
> 工具可以一天裝完，信任不行。\
> 值得抄的是順序，不是檔案。

這是理論部分的最後一篇，從[第十四篇](/posts/pstack-deep-dive-part14-install-and-first-run-zh/)開始是實際執行的紀錄，只想看結論可以直接跳到[一頁速查表](/posts/pstack-deep-dive-cheatsheet-zh/)。前面拆解了 pstack 怎麼運作，這一篇回答：你該拿它怎麼辦？

論點是：**pstack 最有價值的部分不需要安裝。** 它是一組關於「怎樣才敢信任 Agent」的判斷，而那些判斷可以用你現有的工具實現。

---

## 一、五條貫穿全部的原理

十二篇的細節，其實是同樣五個想法在不同地方重複出現：

### 1. 證據取代聲稱

| 出現在 | 形式 |
|---|---|
| 驗證 | 重新打開筆記，而不是看「已儲存」 |
| interrogate | 沒有可重跑指令的發現就丟掉 |
| Shipping | 合併後讀回實際狀態 |
| 過夜執行 | 紀錄要能對上 transcript |

### 2. 沒有消息不是好消息

| 出現在 | 形式 |
|---|---|
| swarm | 沒回報的切片算缺口 |
| watch-pr | 查詢失敗有自己的結束碼 |
| 驗證 | INCONCLUSIVE 不算通過 |
| 形式化驗證 | 沒看過它失敗的檢查，什麼都沒證明 |

### 3. 做的人不判定自己

評審換一家廠商、驗證者沒寫過程式碼、放寬閘門要另一個人簽核、紀錄由別的模型稽核。

### 4. 能用結構，就不用文字

架構 → 型別 → lint → 測試 → 文字。pstack 本身是文字，卻一直在想辦法讓自己變少。

### 5. 每段文字都要付房租

延遲載入、路由器砍半、每句話都要能改變一個決定、換模型就刪一輪。

```
              ┌───────────────────────────────┐
              │  敢讓它在你睡覺時 merge 嗎？     │
              └───────────────┬───────────────┘
        ┌──────────────┬──────┴───────┬──────────────┐
        ▼              ▼              ▼              ▼
     看得到結果      知道漏了什麼    有人獨立確認    錯過一次就擋住
     （原理 1）      （原理 2）      （原理 3）      （原理 4、5）
```

如果只能記一件事：**信任 = 證據 × 獨立性 × 會失敗的檢查。** 任何一項是零，結果就是零。

---

## 二、導入順序：不要跳步

演講給的順序是：lint 擋住新的 → 清理舊的 → 加強驗證 → 最後才自動化。pstack 指南同樣要求先有驗證 skill 再跑迴圈。下面把它展開成更細的步驟，第 0、4、5 步是我補的：

```
 第 0 步  量現況     記錄兩週內你糾正 Agent 的每一件事
            │
            ▼
 第 1 步  止血       最常見的錯誤 → lint，只擋新增的          → 第 11 篇
            │
            ▼
 第 2 步  清理       刪掉會被複製的壞範例                     → 第 1、11 篇
            │
            ▼
 第 3 步  眼睛和手   驗證 skill + 3～5 個功能的地圖            → 第 7 篇
            │
            ▼
 第 4 步  流程       bug fix 與 opening-a-pr 兩份 playbook    → 第 3 篇
            │
            ▼
 第 5 步  平行       subagent 合約、swarm                     → 第 5、6 篇
            │
            ▼
 第 6 步  無人看管   過夜執行 → 自動化                        → 第 9、10 篇
```

為什麼不能從第 6 步開始？因為每一步都依賴前一步提供的訊號。沒有驗證（第 3 步）的平行化（第 5 步），產出的是大量沒檢查的程式碼；沒有清理（第 2 步）的平行化，會把壞範例複製得更快。

作者自己花了六個月。她有全職投入、工具團隊的資源，以及很深的經驗。**預期你會更慢，是合理的。**

### 還沒有使用者？先不要蓋工廠

如果產品還在找方向，連這張順序表都可以先放著。作者的建議是[把「factory」這個詞設成靜音](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=4770s)：沒有使用者、沒有回報，自動化處理回報的系統就沒有東西可以處理。這時該縮短的是「發布 → 收到意見 → 修改」這個迴圈，手動做也沒關係。

對談中有個很好的比喻：剛學網球就買最貴的球拍和全套裝備。沉迷於調整 Agent 工作流，[卻沒有交付任何東西](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=4000s)，是同一種陷阱。

### 第一週的具體清單

- [ ] 選一個最常犯的錯誤，寫成 lint，錯誤訊息附上替代做法（一小時）
- [ ] 寫下 App 的啟動指令和「就緒」的判斷方式，請 Agent 照做三次都成功（半天）
- [ ] 把 Bug fix 的六個步驟改寫成你團隊的版本（一小時）
- [ ] PR 範本加上「如何驗證」與「證據等級」（十分鐘）
- [ ] 刪掉 `AGENTS.md` 裡重述設定檔的句子（半小時）

（時間是由人來做的粗略估計。）

這五件事都不需要 pstack，也不限定哪一家的 Agent。

---

## 三、直接安裝、改寫、還是只借想法？

| 情況 | 建議 |
|---|---|
| 個人使用 Cursor，想體驗完整流程 | 裝在一個專案裡試兩週，只在錯誤不容易自己現形的工作用 `/poteto-mode` |
| 個人使用 Claude Code | 同上，並接受跨廠商評審會失效。日常小任務不用裝 |
| 小團隊，已經有自己的慣例 | 挑 3～5 個 skill 改寫，不要整包引入 |
| 大型組織 | 借原理，用自己的 lint、CI、權限系統實現 |
| Codebase 沒有測試、啟動很麻煩 | 先別裝。先修環境，任何 Agent 工作流都救不了這件事 |

（前兩列在實測後改寫過。原本我建議直接裝；[第二十篇](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)的結果是六組比較只有一組較好，[重做後](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)差距又變小，所以改成有條件地用。）

如果要改寫，pstack 有 `/automate-me`，它會根據你過去的紀錄產生你自己的版本。README 也主動說你可能不會想要完全一樣的東西。

值得單獨拿出來的 skill，依「投入產出比」排序是我的主觀意見：

1. `correct`：與工具無關，馬上有用（[實測](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)）。
2. `create-verification-skill`：最費工，但其他一切都靠它。
3. `blast-radius`：一個人就能用，審查品質立刻提升。
4. `show-me-your-work`：只有一支 42 行的腳本和一個格式。
5. `interrogate`：「跑給我看」的規則，貼到任何審查 prompt 都能用（[實測](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)）。

---

## 四、限制：要誠實看待的部分

### 證據的強度

3,000 個 PR、0.5% revert 率，都是單一團隊的自述。沒有對照組，revert 率不包含「之後再修」的 bug。這段期間模型也在進步，很難說有多少功勞屬於工作流。我相信方向是對的，但不會拿這些數字去向主管承諾任何事。

另外，**PR 數量不是價值。** README 自己也說目標不是程式碼行數。演講中的效能數據（冷啟動減少 39%，但視窗縮放變慢、閒置記憶體增加）比 PR 數更有參考價值，而它是有得有失的。

### 成本

預設組態很貴：xhigh 推理、三個模型的評審團、每個 PR 一個獨立驗證者。演講引用的「70% token 用於驗證」，代表成本結構和「請 Agent 寫一寫」完全不同。

在我自己的實測裡（Claude Code、`medium` 預算、六組小任務，每組各一次），pstack 花的費用和時間都是一般 Claude Code 的約 2.1 倍。

一個粗略的判斷法：如果一個 bug 上線的代價是幾小時的工程時間，多花的驗證 token 很划算；如果是內部小工具，壞了重開就好，多半不值得。先用 `small` 預算開始，看結果再往上調。

作者自己也被問過這個問題，[回答很坦白](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=2869s)：在 AI 公司上班，token 沒有上限，所以不能說每個人都該用同樣的方式做。提出的辯護是投資報酬率：前期重構和加限制很花 token，但之後連較小的模型、設計師和 PM 都能安全地貢獻。那次把整個 App 搬到新架構，[用了超過 600 個 PR](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=2040s)。

另一個論點對預算有限的人更重要：金字塔愈下層愈貴。lint 和編譯器檢查[不花 token](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=2479s)，而 rules 與 skills 每次對話都要付費，還要定期重跑 eval。所以**預算愈緊，愈該從 lint 開始**，而不是從收集 skill 開始。

### 個人風格與公共產品

pstack 幾乎由一個人維護。優點是一致，缺點是改動快而且品味強烈。10 月有 79 個 commit，11 月路由器一次砍半。跟著最新版走，你的工作流會在沒有預告的情況下改變。Claude Code 對第三方市集預設不自動更新，會停在你安裝的版本，這反而是好的預設值。**團隊使用請固定版本，升級當成相依套件升級來審。**

### 對人的影響

當人不再讀每一行程式碼，兩件事會變弱：對系統的理解，以及新人學習的途徑。pstack 有 `how`、`teach`、`recall` 這類幫助理解的 skill，但需要你主動去用。這是目前整個產業都沒有好答案的問題，不只是 pstack。

---

## 五、我不同意的地方

**「沒有規劃 skill」對單人成立，對團隊不一定。** 計畫的一個用途是讓**其他人**在動工前反對。用原型取代計畫，資訊更準，但也更容易讓人覺得「都做出來了，就這樣吧」。跨團隊的介面，我仍然會先寫一頁文件。

**幾乎禁止註解太激進。** 對 Agent 大量改寫的產品程式碼，我理解這個選擇。但「為什麼不用更明顯的做法」這類資訊，型別和測試表達不了，全部丟給 git 歷史等於假設有人會去查。我會採用較弱的版本：解釋 workaround 的註解要伴隨一張 ticket 或一個到期日。

**59 個隱藏 skill 的可發現性是個真問題。** 路由器解決了主要路徑，但使用者很難知道 `blast-radius` 或 `recall` 存在。對團隊來說，少而顯眼可能比多而隱藏好。

**可逆性的界線畫得偏寬。** 「團隊聊天、更新 ticket 可以直接做」在一個人的工作流裡沒問題。在組織裡，一百個 Agent 都能自由在頻道留言，是另一種 slop。

---

## 六、回到最初的問題

第一篇問：有人一個月 merge 3,000 個 PR，為什麼敢？

走完一圈，答案其實不神祕。她沒有找到一段神奇的 prompt。她把每一次「我不敢相信這個」都追問下去：為什麼不敢？缺什麼證據？這個錯誤能不能變成不可能？然後把答案寫成 lint、型別、腳本、驗證流程，最後才是文字。做了六個月。

這就是一般的工程紀律。差別在於以前跳過這些步驟，代價由經驗豐富的人默默吸收；現在寫程式的是看不到全貌、會複製最近範例、走最短路徑的 Agent，**每一個省略的步驟都會以百倍的速度回到你面前。**

好消息是反過來也成立。你修好的每一個環境問題，也會以百倍的速度回報。

---

## 重點整理

- 五條原理：證據取代聲稱、沒消息不是好消息、做的人不判定自己、結構優於文字、文字要付房租。
- 順序：止血 → 清理 → 驗證 → 流程 → 平行 → 無人看管。跳步等於放大錯誤。
- 第一週不需要裝任何東西：一條 lint、一份可靠的啟動說明、一份 bug fix 步驟、一個 PR 範本欄位、一次刪減。
- 對數字保持懷疑，對成本先設上限，對版本要釘住。
- 不要照抄風格。抄的是「我為什麼不敢信任它」這個問題，以及把答案變成檢查的習慣。

---

## 延伸閱讀

- [pstack 原始碼與指南](https://github.com/cursor/plugins/tree/main/pstack)
- 演講：[All Code Is Slop (Except Mine)](https://www.youtube.com/watch?v=O_zcc6Xl12g)
- 分享：[信任曲線、驗證 skill 與 pstack 的由來](https://www.youtube.com/watch?v=EWSUvEyFwjc&t=0s)（55 分鐘，第三方頻道上傳）
- 對談：[Software factories 與 poteto pyramid v2](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=0s)（93 分鐘，與 Matt Palmer）
- 本站：[Claude Code 最佳實踐](/posts/claude-code-best-practices-zh/)、[寫給 Agent 的規格](/posts/ai-coding-interview-prep-part5-specs-for-agents-zh/)、[Cloudflare 安全稽核 skill 解析](/posts/cloudflare-security-audit-skill-part1-pipeline-zh/)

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
- **（十三）導入指南與限制（本篇）**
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
