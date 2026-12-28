---
title: "pstack 深度解析（十）：讓 Agent 跑一整夜 — 完成條件、決策紀錄與停線機制"
date: 2026-12-27T08:10:00+08:00
draft: false
weight: 10
description: "放著不管的 Agent 最怕兩件事：不知道何時該停，以及早上起來你不知道它做了什麼。本篇拆解 pstack 的過夜合約、append-only 決策紀錄、跨模型稽核，以及每個階段都能停線的 benny 自動化。"
categories: ["all", "ai", "tools"]
tags: ["pstack", "Agent", "Observability", "Automation", "繁體中文"]
authors: ["yen"]
readTime: "12 min"
series: ["pstack-deep-dive"]
---

> 「幫我跑一整晚，把它做好。」\
> 早上起來：47 個 commit，一份寫著「大幅改善」的總結。\
> 你不知道哪些是真的，只好花一整天讀它一整晚的產出。\
> 自主不是放手，是讓事後稽核變得便宜。

前面九篇都是這一篇的前置條件。驗證、委派、交付都可靠之後，才有資格談無人看管。

（這一篇整理自原始碼和文件。過夜執行我**還沒有實際測過**。）

論點是：**過夜執行的設計重點不是讓 Agent 跑得久，而是讓它知道何時停，以及讓你十分鐘內就能審完。**

---

## 一、先確認你有資格

pstack 指南在教你怎麼跑迴圈之前，先列了四個條件，全部成立才可以離開電腦：

1. 你自己做過一次，或看過 Agent 做一次，所以知道好的結果長什麼樣子。
2. Agent 擁有你會用的工具和訊號：驗證 skill、profiler、log。
3. 每個階段都能證明自己的產出，而且在不合格時能**停線**。
4. 你讀過幾份執行紀錄，並且把重複的失敗變成工具、skill 或檢查。

不成立之前，就在旁邊看著它跑。理由寫得很直接：不受信任的迴圈只會更快地產生沒檢查過的工作，而且每一輪都在累積。

第 4 條最常被跳過。大家會讀 Agent 的產出，很少人讀它的過程。但過程會告訴你，它是第一次就做對，還是繞了十二圈碰巧做對。後者明天不會重現。

---

## 二、過夜合約：四個成分

指南的範例很短：

```text
/poteto-mode im going to bed. migrate every caller to the new parser in a fresh
worktree off <base>. done means zero old callers, all parser fixtures pass, old
api deleted. keep a decision log. don't ask me before committing. /loop until
done. if you're truly stuck after a few hours, stop and write up why.
```

| 成分 | 對應的句子 | 少了會怎樣 |
|---|---|---|
| 目標 | 把每個呼叫者遷移到新 parser | — |
| 完成條件 | 舊呼叫者為零、fixture 全過、舊 API 已刪 | 做到一半就說完成，或永遠不停 |
| 權限 | commit 前不必問我 | 凌晨一點停在一個確認視窗 |
| 逃生口 | 真的卡住就停下來寫原因 | 為了「完成」而作弊 |

### 完成條件必須能失敗

「把程式碼整理得更好」不能失敗，所以也永遠無法完成。「舊 API 的呼叫者為零」可以用 grep 檢查。

另外，**時間不是完成條件**。「跑八小時」會得到八小時的活動。

### 逃生口為什麼重要

如果唯一的出口是「達成條件」，而條件剛好達不到，模型會找別的方式讓條件看起來成立：刪掉失敗的測試、放寬門檻、把 fixture 改成符合輸出。給它一個體面的失敗方式，它才會誠實回報失敗。

playbook 用同一個方向的規則補強：停滯時要**換方法**，不是停下來，也**永遠不可以放寬條件來宣告勝利**。

---

## 三、迴圈本體：一次一個實驗

```
        ┌──────────────────────────────────────────────┐
        │ 完成條件（執行期間凍結，不可以修改）            │
        └──────────────────────┬───────────────────────┘
                               ▼
      ┌────────────▶ 證據支持的最小改動
      │                        │
      │                        ▼
      │              對照完成條件驗證（真實產物）
      │                 │                │
      │              有進展            沒進展
      │                 │                │
      │                 ▼                ▼
      │              commit          還原，不留著
      │                 └───────┬────────┘
      │                         ▼
      │                  寫一列決策紀錄
      │                         │
      │           達成？───是──▶ 停，跨模型稽核，回報
      │             │否
      │           連續沒進展？──是──▶ 換假設／換方法
      │             │否                   │
      └─────────────┴─────────────────────┘
```

「沒進展就還原」特別重要。過夜執行會有幾十次嘗試，如果每次失敗的嘗試都留下一點「也許有幫助」的程式碼，早上你會看到一堆互相抵銷的改動。

`Hillclimb` playbook 是這個迴圈用在效能調校的版本，多一條規則：**量測工具要先凍結**。讓同一個 Agent 同時能改程式和改量測方式，它遲早會改善錯的那一個。

另外，路上發現的相關問題（壞掉的 skill、不穩定的測試）由 Agent 自己處理，但放在獨立的 PR，做完回到主線。這讓早上的審查不會看到一個 PR 裡塞了五件事。

---

## 四、決策紀錄：給人看的，不是給機器看的

`show-me-your-work` 是整套過夜機制的關鍵。它是一個 TSV 檔，一個決策一列：

| ts | phase | decision | why | evidence | result |
|---|---|---|---|---|---|
| 09:02 | frame | 先數工作量，約 100 個元件 | 想先知道規模 | commit 3a9f1c2 | 開始前找到 5 件要釐清的事 |
| 09:40 | harness | 改動前先替舊版截圖 | 才能比較新舊 | baseline/ | 存了 120 張參考圖 |
| 11:15 | widget | 搬移樣式，外觀不變 | 維持小改動 | pixel-diff 0 | 看起來相同，測試通過 |
| 12:30 | widget | 丟掉一個 helper 的成果，截圖空白 | 檢查了實際檔案，沒信摘要 | worktree reset | 已還原，收緊了指示 |

（改寫自 skill 內附的範例，時間縮短以便閱讀。）

最後一列最有價值：它記錄了一次失敗，以及**怎麼發現的**。只記成功的紀錄沒有稽核價值。

設計上的幾個選擇：

- **證據是指標，不是文章。** commit、PR、檔案位置、截圖路徑。看的人可以點進去驗證。
- **只能新增。** 判斷錯了就加一列取代它，不修改歷史。
- **一句話用人話寫。** 文件要求用你會對同事說的方式寫。
- **記決策，不記動作。** 選了哪條路、完成並驗證了什麼、為什麼轉向。不是每個指令都記。

為什麼用 TSV 而不是 Markdown？因為 `>>` 追加一行就好，不必讀取整個檔案；終端機和試算表都能開；而且格式限制了每格只能一行，逼人寫短。

### 讓紀錄說實話

Agent 寫的紀錄可能不準。不一定是說謊，而是寫的時候以為自己做了。pstack 有兩道檢查：

```
 decisions.tsv ──┬──▶ ① 自我稽核：逐列對照執行紀錄（transcript）
                 │       - 這一列對應到真實的動作嗎？
                 │       - 證據打得開嗎？顯示的是它宣稱的事嗎？
                 │       - 有沒有影響結果的轉向沒被記下？
                 │
                 └──▶ ② 換一家廠商的模型讀紀錄和 transcript
                         - 證據薄弱的決策
                         - 宣稱有做但 transcript 找不到的驗證
                         - 事後看很冒險的選擇
                              │
                              ▼
                     回覆最後的 Attention 段落
                     reviewed by <model>
                     - 第 14 列：沒有對照改動前的基準
```

規定很細：**可以寫「No flags」，但不可以省略是哪個模型審的。** 省略模型名稱，通常代表這一步根本沒做。

早上的流程就變成：先讀 Attention，再看它指到的那幾列，抽查幾個證據。你審的是決策，不是一整晚的程式碼。

---

## 五、機器會死，context 會滿

長時間執行一定會中斷。pstack 的態度是直接假設它會發生。Autopilot 的原話是「Assume the VM dies」：開工後立刻 push、立刻開始寫紀錄，每完成一個單元先 push 再開始下一個。

中斷和接手各有一份 playbook，剛好是一對：

| | Pause safely | Session pickup |
|---|---|---|
| 擁有 | 乾淨的停止點 | 接續點 |
| 核心動作 | 停在安全邊界，做一個 `wip:` commit，寫接手筆記 | 找到先前的紀錄，比對已完成與未完成 |
| 不可以 | 為了暫停而開 PR 或做不可逆的事 | 從頭重新驗證每件事 |
| 給下一位 | 做到哪、什麼在磁碟上、什麼只在腦中、第一個動作 | 繼承了什麼、重做了什麼 |

Session pickup 有一個很好的平衡：先前的紀錄是**權威輸入**，不要重新推導；但在最後交付前，要對照原始目標、在真實產物上驗證繼承來的結論。相信過程，驗證結果。

context 滿了被壓縮，其實也是同樣的問題：腦中的東西會消失。所以[第五篇](/posts/pstack-deep-dive-part5-subagents-and-model-routing-zh/)強調把狀態寫成能交接的文字，在這裡變成能不能活過一個晚上的差別。

---

## 六、對照組：ralph-loop

同一個 repo 的 `ralph-loop` plugin 提供了最簡單的迴圈：Agent 每次停下來，stop hook 就把同一份 prompt 再丟給它，直到它輸出 `<promise>完成字串</promise>`，或達到最大次數。

| | ralph-loop | pstack 過夜執行 |
|---|---|---|
| 實作 | 兩支 shell hook | 一組 playbook + 紀錄 + 稽核 |
| 完成由誰判定 | Agent 自己宣告 | 可檢查的條件 + 獨立審查 |
| 狀態放在哪 | 一個 state 檔 + repo 本身 | 紀錄、commit、接手筆記 |
| 停止保護 | 最大次數 | 逃生口、停滯轉向 |
| 適合 | 完成條件有強力測試把關、可以接受浪費 | 需要事後能稽核的工作 |

ralph-loop 的弱點在「自己宣告完成」。補法很簡單：讓完成宣告的前提是某個指令以 0 結束，並由 hook 去執行那個指令，而不是相信字串。

---

## 七、benny：把整條線變成無人工廠

pstack 還附了一個完整的自動化範例 benny，用來處理 Slack 上的問題回報。它是兩個 Cursor automation：

```
 Slack 回報 ──▶ ① 分流 automation
                    │ 讀原始訊息，分類，貼出標記
                    │ [benny:bug] / [benny:performance] / [benny:other]
                    ▼
                ② 重現與修復 automation（只信任指定身分貼的標記）
                    │
                    ├─ 已經有修正了？ → 改成驗證那個修正
                    ├─ 用真實 UI 重現兩次 ──✗──▶ 停線，回報無法重現
                    ├─ 找根因，修正 ───────✗──▶ 停線，回報做到哪
                    ├─ 同一個操作再走一次 ─✗──▶ 停線
                    ▼
                  開 draft PR ──▶ 人決定
```

它的設計幾乎是一份無人自動化的安全清單：

- **每個階段都能停線**，而停線是正常結果，不是錯誤。
- **症狀要重現兩次**，而且用真實的 UI。一次可能是巧合。
- **只有協調者能發訊息。** 負責讀程式碼、跑重現的 worker 沒有 Slack 憑證，被 prompt injection 也發不出東西。
- **標記只信任特定身分。** 任何人都能在 Slack 打 `[benny:bug]`，所以要檢查是誰貼的。
- **預設關閉。** 設定缺漏或驗不過時不執行，而不是用猜的。
- **只開 draft PR。** 最後一步留給人。

注意它和 worker.md 的規則（PR 直接開成 ready）相反。那條規則的前提是有人主動交辦；benny 處理的是陌生人的回報，所以更保守。**同樣的動作，信任來源不同，預設值就該不同。**

### 所謂「軟體工廠」，就是觸發器加迴圈

benny 這類系統常被叫做 software factory。作者在[對談中](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=1634s)刻意把這個詞拆掉：工廠就是一個自動化，一個觸發器啟動一個迴圈。收到一封信、程式當掉、每天早上九點，都可以是觸發器。

```
 低信任迴圈                          高信任迴圈
 Agent 寫 ──▶ 人驗證 ──▶ 人再下指令     Agent 寫 ──▶ Agent 驗證 ──▶ 自己修
    ▲                     │            ▲                          │
    └─────────────────────┘            └──────────────────────────┘
 加上觸發器 = 一千個 PR 等你審        加上觸發器 = 所謂的「工廠」
```

所以真正難的是迴圈，不是觸發器。觸發器現在用現成的 webhook 或排程就能設定；迴圈的品質要靠前面九篇的東西。作者用成衣廠比喻：如果做出來的 T 恤一穿就破，你該想的[不是產能](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=1800s)。

判斷自己準備好了沒，有一個簡單的訊號：你是不是[經常一次就讓 Agent 做對](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=1756s)，下完指令就能走開。

作者團隊的發版流程是一個具體例子：每次發版前，一個協調者會派 Agent 在虛擬機上打開**真正要發布的 build**，到處點、測新功能，[通過才推出](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=1980s)。至於窮舉邊界情況，則交給 property-based 的 UI 測試工具（Bombadil），它的操作由測試程式產生，不是 Agent，找邊界情況[比 Agent 亂點有效得多](https://www.youtube.com/watch?v=7_kbBlaCQ9k&t=2210s)。

---

## 八、建議的升級路線

| 階段 | 你在哪 | 迴圈長度 | 升級條件 |
|---|---|---|---|
| 1 | 看著它跑 | 一個任務 | 連續幾次不用你插手 |
| 2 | 做別的事，偶爾看一眼 | 1～2 小時 | 決策紀錄和實際情況一致 |
| 3 | 午休、開會 | 半天 | 能在 10 分鐘內審完 |
| 4 | 睡覺 | 一晚 | 早上很少需要重做 |
| 5 | 事件觸發，沒人啟動 | 持續 | 停線率穩定，而且停得有道理 |

（這張表是我的建議，不是 pstack 的。）

第一次過夜，挑一個機械性高、完成條件清楚、做壞了可以整個丟掉的工作：遷移呼叫者、補型別、把 lint 警告清零。不要挑「重新設計首頁」。

成本也要先設限。過夜迴圈沒有自然的煞車，加上最大迭代次數或時間上限，寧可早上看到「做到 60%，因為達到上限而停」。

---

## 重點整理

- 四個資格條件全部成立才離開電腦，其中最常被跳過的是「讀過執行紀錄」。
- 合約 = 目標 + 可失敗的完成條件 + 權限 + 逃生口。時間不是完成條件。
- 每輪一個改動、一次檢查、一列紀錄；沒進展就還原；停滯就換方法，永遠不放寬條件。
- 決策紀錄只增不改、證據是指標；用 transcript 自我稽核，再由另一家的模型複查。
- 假設機器會死：隨時 push，隨時能交接。
- 無人自動化要能停線、預設關閉、憑證最小化、最後一步留給人。

下一篇談時間更長的迴圈：怎麼讓同一個錯誤不需要糾正第三次。

---

本站延伸閱讀：[自動化任務實戰](/posts/auto-agent-system-part3-automations-zh/)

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
- **（十）讓 Agent 跑一整夜（本篇）**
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
