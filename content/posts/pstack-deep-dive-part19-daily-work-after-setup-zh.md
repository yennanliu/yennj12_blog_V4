---
title: "pstack 深度解析（十九）：設定完成之後的日常 — 一次弄丟資料，和它留下的防護"
date: 2026-12-27T17:42:00+08:00
draft: false
weight: 19
description: "TripSplit 裝好驗證 skill 之後，現場請 pstack 加新功能。第一次交出的版本會弄丟使用者的資料；修正時留下的防護，讓下一個功能自動避開同一個坑，連沒裝 pstack 的 Agent 也一樣。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Claude Code", "Agent", "Verification", "Testing", "TypeScript", "繁體中文"]
authors: ["yen"]
readTime: "13 min"
series: ["pstack-deep-dive"]
---

> 設定都完成了，測試全過，瀏覽器也操作過。\
> 然後它交出一個會弄丟資料的版本。\
> 這不是設定失敗的故事。\
> 重點是同一個坑，下一個功能沒有再踩。

這是第三種情境：專案已經[從零寫好](/posts/pstack-deep-dive-part15-from-scratch-tripsplit-zh/)，接下來要長期用 pstack 工作。我補上驗證 skill，然後依序做了兩個功能，中間夾一次修 bug。

我原本預期的結論是「設定做好，之後每個功能都又快又好」。結果不是。實際看到的是：**設定不會讓下一次更便宜，它的價值是讓專案記得犯過的錯。而且記得的是專案，不是外掛。**

---

## 一、設定：眼睛和規則

第一步是一句指令：

```text
/pstack:create-verification-skill 替 TripSplit 產生驗證 skill，寫在這個專案的
.claude/skills/ 底下。features 地圖涵蓋使用者能做的每件事：成員、支出、餘額、結清、
資料保存（含重新整理、兩個分頁、資料損毀）。要能同時跑多個互不干擾的實例。……
順便加一份簡短的 CLAUDE.md，只寫 agent 從程式碼看不出來的規則。
```

6.7 分鐘、1.75 美元。產出是五份功能地圖、一支驅動瀏覽器的腳本，以及一份 7 行的 `CLAUDE.md`。比[第十七篇](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/)的 `agent_auto_system` 簡單很多，因為這個 App 沒有後端，也不會對外做任何事。

那 7 行裡，有一條之後會變得很重要：

> 已經有人把行程存在瀏覽器裡。改變存檔格式時要能讀舊資料，否則舊行程會被當成損毀，使用者會看到空白行程。

這是好規則。它也漏了一半，等一下就會看到。

---

## 二、現場：加上「按份數分攤」

一家四口和單身朋友一起旅行，平分不公平。我在互動模式下交代：

![pstack 重述目標、做出設計，然後交給一個 agent 實作](/images/posts/pstack/live-delegate.png)

流程和前幾篇相同：讀地圖和規則 → 主 Agent 決定資料形狀 → 一個 subagent 實作 → 主 Agent 讀 diff、重跑測試、自己在瀏覽器操作 → commit。8.0 分鐘、2.70 美元。111 個單元測試和 16 個瀏覽器測試全過，1,001 元按 3：1：1 分成 601、200、200，舊資料照常打開，地圖也一併更新了。

報告裡有一段很容易滑過去：

![報告提醒舊版分頁可能會蓋掉行程，並說明沒有實測](/images/posts/pstack/live-warning.png)

「**這是從舊程式碼推斷的，沒有實測。**」它誠實標出了證據等級，這是好事。但這句話也表示：有一個可能會弄丟資料的情況，它知道，而且沒有去確認。

---

## 三、我去確認了

情境很普通：瀏覽器開著 TripSplit 沒關，過幾天網站更新，又開了一個新分頁。

![新版存檔後，舊分頁變成空白；在舊分頁記一筆咖啡後，原本的支出都不見了](/images/posts/pstack/live-oldtab.png)

1. 在新版記一筆按份數分攤的晚餐。
2. 舊分頁立刻變成空白行程，因為它讀不懂新格式。
3. 使用者以為資料沒了，重新加入成員，記一筆咖啡。
4. 回到新版重新整理：三筆支出只剩咖啡。

原始資料還躺在一個備份鍵裡，但一般人不會去開 localStorage。對使用者來說，就是不見了。

原因是資料形狀。舊程式期待的是 `participantIds`，pstack 把它換成了新的結構：

```ts
// 之前
participantIds: MemberId[]
// 之後：一個人和他的份數放在一起，不可能對不齊
participants: { memberId: MemberId; units: number }[]
```

單看程式，新的比較好。它的報告還特別說明這是 `Model the Domain` 原則。但那條 `CLAUDE.md` 規則只要求「新程式讀得懂舊資料」，沒有提到**舊程式也會讀到新資料**。它遵守了規則，然後從規則的缺口掉下去。

### 對照組沒有掉下去

我用同一句需求另外跑了兩次，起點都是還沒有驗證 skill 的版本：

| | pstack＋設定 | pstack，沒有設定 | 一般 Claude Code |
|---|---|---|---|
| 時間 | 8.0 分 | 6.0 分 | **2.8 分** |
| 費用 | $2.70 | $1.99 | **$0.87** |
| 舊資料照常打開、金額正確、擋下錯誤份數 | ✅ | ✅ | ✅ |
| 舊分頁存檔後，支出還剩 | **1/3** | 3/3 | 3/3 |
| 舊分頁存檔後，份數還在 | ❌ | ❌ | ❌ |

另外兩個都只加了一個選填欄位。舊程式不認得它，存檔時會丟掉，所以份數會變回平分，但支出還在。三份報告都有提醒使用者先重新整理。

所以在這個功能上，**設定最完整的那一個，最慢、最貴，結果也最差。** 只跑一次，不能說設定造成了壞結果；但也完全看不到設定的好處。

---

## 四、把 bug 變成防護

接下來這一步，才是這個案例的重點。我把重現步驟交回去，並加上一個要求：

```text
這個版本還沒有部署，所以存檔格式還可以改。請修好，讓舊版分頁在這種情況下
不會弄丟任何支出，並讓以後改存檔格式的人犯同樣的錯時會被自動擋下來，
不要只靠文件提醒。
```

它先用真正的舊版重現，並發現**問題比我回報的還大**：不用按份數，新版存任何一筆支出都會觸發。

修正的做法是不動舊格式，把份數放進另一個鍵：

```
 localStorage                      舊版分頁            新版分頁
 ┌──────────────────────────┐
 │ tripsplit:trip           │ ◀── 讀寫 ──▶      ◀── 讀寫 ──▶
 │ （格式一個字都沒變）        │
 ├──────────────────────────┤
 │ tripsplit:units          │     不知道它存在     ◀── 讀寫 ──▶
 │ （份數，附上所屬的支出）     │     所以不會弄丟
 └──────────────────────────┘
```

結果比另外兩個版本都好：支出全在，**份數也還在**。

![修正後，舊分頁看得到所有支出；在舊分頁記咖啡後，三筆支出和份數都在](/images/posts/pstack/live-fixed.png)

剩下一個它有寫明的限制：重新整理之前，舊分頁會把晚餐顯示成平分，結清金額是錯的。已經開著的舊程式沒有人能改。

### 防護長什麼樣子

它沒有寫「請注意相容性」，而是把**已發布的存檔程式整份凍結**，放進 repo 當測試材料：

```
 storage-versions/
   1-e2afb83f.js   ← 第一版的 load() / save()，從那個 commit 打包出來
   2-cb798e85.js   ← 現在這一版

 每次 npm test：
   新版 save() ──▶ 凍結的舊版 load() → 編輯 → save() ──▶ 新版 load()
                                                          │
                                              少了任何東西 → 測試失敗
```

測試執行的是真正的舊程式，不是在比對欄位名稱。檔名帶有內容的雜湊值，所以改動凍結檔也會失敗。它也把 `npm test` 接進了 `npm run build`。

我另外 clone 一份來攻擊它：

- 把第一次交出的壞版本放回去：9 個測試失敗。
- 照最直覺的方式替支出加一個 `note` 欄位：**型別檢查**失敗，因為範例行程沒有填這個欄位。
- 補上範例、也凍結了新版本，看起來每一步都照做了：還是失敗，因為舊版存檔會丟掉它。

![照直覺加一個備註欄位，六個測試失敗，訊息說明該怎麼做](/images/posts/pstack/live-guard.png)

錯誤訊息直接說了該怎麼做：把新資料放進新的鍵。這就是[第十一篇](/posts/pstack-deep-dive-part11-feedback-loops-zh/)講的「錯誤訊息是寫給下一個 Agent 看的」。

這一輪花了 11.5 分鐘、2.95 美元，比做功能本身還貴。

---

## 五、驗收：下一個功能會不會變好

防護寫得漂亮不算數，要看下一個 session。我選了一個剛好會踩到同一個坑的小功能：

```text
每筆支出可以加一段備註，選填，最多 100 個字。……
重新整理後備註還在，舊資料照常打開。
```

我**刻意沒有提到舊分頁**。這次跑四個組合：專案有沒有防護，各自配上有沒有 pstack。

| 舊分頁存檔後，備註還在嗎 | 專案沒有防護 | 專案有防護 |
|---|---|---|
| 一般 Claude Code | ❌ 不見了（$0.53，0.9 分） | ✅ 還在（$1.49，4.7 分） |
| pstack | ❌ 不見了（$1.24，1.8 分） | ✅ 還在（$3.31，7.7 分） |

![備註剛存好、有防護的版本、沒有防護的版本](/images/posts/pstack/live-note.png)

這張表請先**橫著看**，再**直著看**。

**橫著看：防護有用。** 沒有防護的兩個都弄丟備註，而且報告裡都沒有提到這件事。上一個功能時，同樣這兩個 repo 裡的 Agent 還知道要提醒舊分頁的問題；換一個 session 就忘了。這正是「模型夠聰明，應該會想到」靠不住的地方：它有時候會想到。

有防護的兩個，都在**寫程式之前**就決定把備註放進新的鍵。那六個測試根本沒有機會失敗。

**直著看：外掛沒有造成差別。** 專案裡有防護時，沒裝 pstack 的 Agent 一樣讀到了規則，一樣做對，還自己照功能地圖在瀏覽器裡走完兩份流程，價錢不到一半。

所以留下價值的不是 `/poteto-mode`，是 commit 進 repo 的這些檔案。

### 我不能分辨的事

有防護的 repo 同時有四樣東西：會失敗的測試、README 的「修改存檔格式」步驟、程式碼裡的一句註解，以及驗證 skill。我不知道是哪一樣讓 Agent 做對。README 直接寫了「把新資料放在新的鍵」，很可能光靠它就夠了。

但文字和測試的角色不同：文字讓 Agent **一次就做對**，測試保證**沒讀文字的人過不了關**。前者省時間，後者才是保證。

---

## 六、設定的真實代價

有防護的專案，每個功能都比較貴。備註這個功能，兩種 Agent 都貴了約 2.7 倍。原因看得出來：

- 要讀的東西變多：地圖、規則、凍結的版本。
- 要做的事變多：更新地圖、凍結新版本、照地圖驗證。
- 程式變複雜：存檔模組從 105 行變成 218 行，因為要維持三個鍵同步，寫到一半失敗還要能復原。

最後一點是永久的。對一個分帳小工具來說，這值得嗎？如果只有我自己在用，不值得，叫自己重新整理就好。如果有一萬個人的帳在裡面，弄丟一次就很難挽回。

pstack 不會替你做這個判斷。它忠實地執行了我的要求，而要求的強度是我決定的。

---

## 七、可以帶走的流程

```
     做功能 ──▶ 交付報告 ──▶ 找出「推論、沒有實測」的句子
       ▲                              │
       │                              ▼
       │                        自己去實測一次
       │                              │
       │                       真的壞了 │ 沒壞 → 補成測試
       │                              ▼
  下一個 session              修好＋「讓同樣的錯會自動失敗」
  從 repo 讀到它                       │
       ▲                              ▼
       └────────── commit ──── 用原本的壞版本證明防護會失敗
```

三件事不需要 pstack，明天就能做：

1. **搜尋報告裡的「沒有實測」。** 沒寫的話就直接問：「哪些結論是推論的？」那裡就是你該花時間的地方。這次最嚴重的問題，它自己已經寫在報告裡了。
2. **回報 bug 時多加一句：「讓以後犯同樣的錯會自動失敗，不要只靠文件。」** 沒有這句話，你買到的是一次修正；有這句話，買到的是之後每一次。
3. **資料格式要測兩個方向。** 新程式讀舊資料，以及舊程式讀新資料。只要兩個版本可能同時存在，例如沒關的分頁、滾動部署、手機 App，就需要第二個方向。

---

## 重點整理

- 設定驗證 skill 花了 1.75 美元。下一個功能沒有因此更快、更便宜，也沒有更好。
- pstack 交出一個會讓支出不見的版本。它有揭露風險，並註明沒有實測。
- 修正時要求「自動擋下來」，得到的是凍結舊版程式的測試。我用三種方式攻擊它，都擋住了。
- 下一個功能：有防護的 repo 兩次都做對，沒有防護的兩次都弄丟資料，而且沒有提醒。
- 有沒有裝 pstack，在這裡沒有影響結果。**知識要放在 repo 裡，不是放在工具裡。**
- 每個組合只跑一次，而且我挑的功能剛好會踩到這個坑，請當成案例，不是統計。

下一篇把所有實驗放在一張表上，回答一個問題：什麼時候值得。[第二十一篇](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)則回頭測試：第三節這個弄丟資料的版本，如果交件前請另一個 session 審查，擋不擋得住。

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
- **（十九）設定完成之後的日常（本篇）**
- [（二十）結算：什麼時候值得](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)
- [（二十一）重跑一次，兩個結論變了](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
