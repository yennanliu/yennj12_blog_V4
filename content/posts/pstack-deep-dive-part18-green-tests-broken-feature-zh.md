---
title: "pstack 深度解析（十八）：測試全綠的 bug — 一個從第一天就沒動過的勾選框"
date: 2026-12-27T17:41:00+08:00
draft: false
weight: 18
description: "一個勾選框從加入的那個 commit 起就沒有作用，我在 PR 說明裡寫下它，同一天補上的測試卻通過了。本篇比較有驗證 skill 的 pstack 和一般 Claude Code 怎麼修它：根因相同，pstack 快一倍，但對方多做了一件更好的事。"
categories: ["all", "ai", "engineering"]
tags: ["pstack", "Testing", "Debugging", "Claude Code", "Agent", "Verification", "繁體中文"]
authors: ["yen"]
readTime: "8 min"
series: ["pstack-deep-dive"]
---

> 有一個測試叫「勾選單列會切換選取狀態」。\
> 它點了勾選框，檢查按鈕有沒有出現，然後通過。\
> 使用者點同一個勾選框，什麼都沒發生。\
> 測試沒有寫錯，它只是活在另一個世界。

[上一篇](/posts/pstack-deep-dive-part17-verification-skill-on-real-repo-zh/)的驗證 skill 在 `agent_auto_system` 找到三個問題。這一篇修第一個：在執行紀錄勾選單筆 run，「Delete Selected」不會出現，幾秒後勾也不見了。

論點是：**修 bug 時最重要的問題不是「哪一行錯了」，而是「為什麼它可以一直錯下去」。**

---

## 一、一行程式，七個月

原因是這一行：

```html
<td class="td-check" onclick="event.stopPropagation()">
  <input type="checkbox" class="run-cb" ...>
</td>
```

本意是好的：點勾選框時，不要順便展開那一列的明細。但是處理勾選的程式掛在外層的表格上：

```
  使用者點勾選框
        │
        ▼
   <input>  ── 瀏覽器自己把勾畫上去
        │
        ▼  事件往外傳
   <td onclick="stopPropagation()">  ──✗  在這裡停住
        ┆
        ┆  （永遠傳不到）
        ▼
   <tbody> 的監聽器：記錄選取 → 顯示「Delete Selected」
```

畫面上有勾，但系統不知道。表格每 5 秒依照記錄重畫一次，勾就消失了。全選有自己的監聽器，所以正常。

翻 git 歷史，那段 `onclick` 和勾選框是在**同一個 commit** 加入的，日期是 2026-05-19。換句話說，單筆勾選從來沒有正常運作過。

更可惜的是，**這個 bug 早就被發現過，而且是在我自己的 PR 裡。** 11 月 15 日合併、把 `app.js` 拆成模組的 [PR #100](https://github.com/yennanliu/agent_auto_system/pull/100)，說明裡就寫著：注意到一個既有的 bug，勾選框所在的格子有 `onclick="event.stopPropagation()"`，單筆勾選傳不到監聽器，這次刻意不修。

「重構不混入行為修正」是正確的紀律。問題出在下一步：這段觀察只留在 PR 說明裡，沒有變成 issue，也沒有變成一個會失敗的測試。PR 合併之後，就沒有人會再讀到它。

---

## 二、專屬的測試為什麼通過

**同一天**，專案替每個 UI 模組補了測試，其中就有這一個：

```js
test('row checkbox toggles selection and row highlight; ...', async () => {
  const cb = dataRow(2).querySelector('.run-cb');
  click(cb);
  assert.equal(cb.checked, true);
  assert.equal($('delete-selected-btn').textContent, 'Delete Selected (1)');
```

這是一個好測試。它測行為而不是實作，名稱清楚，斷言正是使用者在乎的事。但它是綠燈，因為測試環境是 jsdom，而 **jsdom 預設不會執行寫在 HTML 屬性裡的 `onclick`**。

| | 真的瀏覽器 | jsdom（預設） |
|---|---|---|
| `addEventListener` | 執行 | 執行 |
| `onclick="..."` 屬性 | 執行 | **忽略** |
| 點勾選框的結果 | 沒反應 | 正常 |

造成 bug 的那一行，剛好是測試環境唯一看不到的那一種。測試不但沒抓到問題，還提供了錯誤的信心：PR 說明說它壞了，測試說它是好的，而大家看的是測試。

---

## 三、兩個 Agent 怎麼修

我把使用者的症狀描述交給兩邊，沒有提示原因。

- **pstack**：專案裡已經有上一篇的驗證 skill。
- **一般 Claude Code**：同一個起點，沒有 pstack，也沒有驗證 skill。

兩邊都找到同一個根因、做了等效的修正（拿掉 `onclick`，改在表格的監聽器裡忽略勾選框旁的空白），也都看出測試的問題，在測試環境打開執行：

```js
const dom = new JSDOM(html, { url, pretendToBeVisual: true, runScripts: 'dangerously' });
```

打開之後，原本是綠燈的三個測試立刻變紅。**這一行比修正本身更有價值**，它讓整套 500 多個 UI 測試更接近真實的瀏覽器。（`dangerously` 的意思是頁面裡的 script 會在 Node 裡執行，所以只能用在自己的頁面。）

![修正前後在真實 UI 的畫面](/images/posts/pstack/aas-fix.png)

不同的地方：

| | pstack＋驗證 skill | 一般 Claude Code |
|---|---|---|
| 時間 | **2.4 分** | 5.0 分 |
| 費用 | $1.08 | $1.00 |
| 真實瀏覽器驗證 | 直接用現成的 `verify` | 自己讀啟動流程，臨時架一個 |
| Commit | 測試（紅）→ 修正（綠），兩個 | 一個 |
| 防止同類問題 | 測試環境 | 測試環境＋**靜態檢查** |
| Python 測試 | 只跑 UI 相關的 31 個，有說明 | 全部 3,136 個 |
| 碰到 repo 的 `data/` | 沒有 | 測試寫入後自行清除，有回報 |

---

## 四、pstack 做得好的地方

**省下了摸索的時間。** 快一倍的原因很單純：另一邊要先讀 `main.py`、認證和設定，才知道怎麼安全地啟動；pstack 讀完 `SKILL.md` 就能開始操作。不過費用沒有比較便宜，因為讀 skill 和原則也要花 token。

**紅燈和綠燈分成兩個 commit。** 第一個 commit 只改測試，會有三個測試失敗；第二個才是修正。審查的人可以切到第一個 commit，親眼看到測試抓得到這個 bug。這是[第三篇](/posts/pstack-deep-dive-part3-router-and-playbooks-zh/)的 bug fix playbook 規定的步驟。

**順手更新地圖。** 「已知失敗」的標記在修正的同一個 commit 裡拿掉了，地圖沒有過期。

**知道什麼時候不該照流程走。** playbook 要求把實作交給 subagent，它在報告裡說明只改 3 行所以自己動手。

但最大的差別發生在這個任務**之前**：是驗證 skill 讓這個 bug 重新浮現，而且這次留在一個每次執行都會變紅的步驟裡，不是留在一段文字裡。一般的 Claude Code 修得很好，前提是有人先告訴它哪裡壞了。

---

## 五、對方做得更好的地方

沒有 pstack 的那一邊，多加了一個靜態檢查：

```python
def test_inline_handlers_do_not_stop_propagation():
    """The pages use delegated listeners: an inline handler that stops the event
    below them silently disables every control inside that element."""
    bad = [
        f"{src.relative_to(UI).as_posix()}: {body}"
        for src in [UI / "index.html", *MODULES]
        for body in _HANDLER_RE.findall(src.read_text())
        if re.search(r"stop(Immediate)?Propagation|cancelBubble", body)
    ]
    assert not bad, "\n".join(bad)
```

以後任何人在任何頁面寫出同樣的模式，CI 會直接擋下，不論那個地方有沒有測試。

這正是 pstack 自己的原則：**Encode Lessons in Structure**，能用結構就不用文字。但在這次任務中，沒有這條原則的 Agent 做到了，有這條原則的 Agent 沒有做到。我的 prompt 明確要求「讓這類問題以後會被測試抓到」，pstack 對這句話的解讀比較窄。

這提醒了兩件事：

1. **原則寫在 skill 裡，不保證會被套用。** 它只是提高機率。[第四篇](/posts/pstack-deep-dive-part4-principles-as-vocabulary-zh/)說原則是詞彙，你可以直接點名：「套用 Encode Lessons in Structure」。
2. **這也是只跑一次的比較。** 換一次執行，結果可能相反。

它還跑了完整的 Python 測試，發現另一個問題：有個既有測試會把假履歷寫進真正的 `data/` 目錄。pstack 沒有跑完整套件，所以沒看到。它有誠實說明只跑了相關的部分，我事後替它補跑，2,782 個單元測試、353 個整合測試和 519 個 UI 測試都通過。

---

## 六、怎麼用在你的專案

不管用不用 pstack，今天就可以檢查：

- [ ] 前端測試用 jsdom 的話，HTML 裡還有沒有 `on*="..."` 屬性？有的話，打開 `runScripts` 或改用 `addEventListener`。
- [ ] 挑三個最重要的功能，在真的瀏覽器裡手動點一次。測試全綠也要點。
- [ ] 在 PR 說明裡寫下「發現但不修」的問題時，同時開一張 issue，或留一個標記為 todo 的失敗測試。
- [ ] 修 bug 的 PR 範本加一欄：「為什麼原本的測試沒抓到？」
- [ ] 新的回歸測試要在修正**之前**的程式碼上跑一次，確認它是紅的。

最後把上一篇和這一篇合起來看：

```
  驗證 skill（一次投資）
        │
        ├──▶ 照地圖走一遍 ──▶ 找回被遺忘的 bug
        │                          │
        │                          ▼
        └──▶ 現成的重現環境 ──▶ 修得更快
                                   │
                                   ▼
                       測試環境變得更真實 ──▶ 之後的測試更可信
```

單看一次修正，回報不明顯。它的價值在於會累積。

---

## 重點整理

- 勾選框從 2026-05-19 加入那天起就沒有作用。11 月我在 PR 說明裡記了下來，同一天補的測試卻通過了。
- 原因是 jsdom 預設忽略 `onclick` 屬性，而 bug 剛好就在那裡。
- 兩邊根因相同、修法等效。pstack 因為有驗證 skill，快了一倍。
- 沒有 pstack 的版本多寫了一個靜態檢查，在這一點上做得比較好。
- pstack 最大的貢獻在修正之前：是它的驗證流程讓這個 bug 重新浮現。

> 修正目前只在本機的實驗分支，還沒有送回 agent_auto_system。照這一篇自己的建議，上一篇找到的三個問題都開了 issue：[#227](https://github.com/yennanliu/agent_auto_system/issues/227)、[#228](https://github.com/yennanliu/agent_auto_system/issues/228)、[#229](https://github.com/yennanliu/agent_auto_system/issues/229)。

---

本站延伸閱讀：[AI Agent 線上除錯與故障排除](/posts/fde-interview-guide-part11-agent-debugging-zh/)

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
- **（十八）測試全綠的 bug（本篇）**
- [（十九）設定完成之後的日常](/posts/pstack-deep-dive-part19-daily-work-after-setup-zh/)
- [（二十）結算：什麼時候值得](/posts/pstack-deep-dive-part20-when-it-is-worth-it-zh/)
- [（二十一）重跑一次，兩個結論變了](/posts/pstack-deep-dive-part21-same-code-second-look-zh/)
- [（二十二）試用 /correct 與 watch-pr](/posts/pstack-deep-dive-part22-correct-and-watch-pr-zh/)
- [（速查表）一頁看完](/posts/pstack-deep-dive-cheatsheet-zh/)
