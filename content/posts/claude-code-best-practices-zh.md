---
title: "Claude Code 最佳實踐指南：提升 AI 輔助開發效率的 20 個技巧"
date: 2026-01-17T12:00:00+08:00
draft: false
authors: ["yen"]
categories: ["all", "ai", "tools"]
tags: ["AI", "Claude Code", "最佳實踐", "工作流程", "Developer Tools"]
description: "完整的 Claude Code 最佳實踐指南：從基礎使用到進階技巧，涵蓋提示工程、檔案管理、錯誤處理與團隊協作，幫助開發者充分發揮 AI 輔助開發的潛力。"
readTime: "24 min"
---

本文對 Claude Code 功能的描述於 2026-12 對照官方文件查核，產品更新頻繁，指令與工具名稱請以[官方文件](https://code.claude.com/docs/)為準。

Claude Code 作為 Anthropic 官方推出的 AI 驅動開發工具，正在改變軟體開發的工作方式。然而，要充分發揮其潛力，需要掌握正確的使用方法和最佳實踐。本文彙整了 20 個實用技巧，幫助開發者更有效地使用 Claude Code。

## 🎯 為什麼需要最佳實踐？

在深入技巧之前，先理解為什麼最佳實踐如此重要：

```
❌ 常見錯誤使用方式：
使用者: "幫我修這個 bug"
Claude: [不知道要看哪個檔案]
使用者: "檢查 app.js"
Claude: [讀取後發現需要其他檔案]
使用者: "還需要 utils.js"
...反覆來回多次...

✅ 最佳實踐方式：
使用者: "在 src/app.js 的第 45 行有個錯誤，當使用者
      登入時會拋出 'undefined is not a function'。
      可能與 src/utils/auth.js 的 validateToken
      函式有關。請幫我診斷並修復。"
Claude: [一次性理解問題背景，高效解決]
```

差別在於來回次數：第一次就給足檔案、行號、錯誤訊息與懷疑的方向，Claude 可以直接開始診斷，不必先花幾輪釐清問題。

## 📋 最佳實踐總覽

本文將最佳實踐分為五大類別：

```
┌──────────────────────────────────────────────────┐
│             Claude Code 最佳實踐架構             │
│                                                  │
│  ┌────────────────┐      ┌────────────────┐      │
│  │  溝通技巧      │      │  專案管理      │      │
│  │                │      │                │      │
│  │ • 清晰指令     │      │ • 檔案組織     │      │
│  │ • 提供背景     │      │ • 版本控制     │      │
│  │ • 分步驟       │      │ • 文件維護     │      │
│  └────────────────┘      └────────────────┘      │
│                                                  │
│  ┌────────────────┐      ┌────────────────┐      │
│  │  效率優化      │      │  品質保證      │      │
│  │                │      │                │      │
│  │ • Context 管理 │      │ • 程式碼審查   │      │
│  │ • 工具使用     │      │ • 測試策略     │      │
│  │ • 批次處理     │      │ • 安全檢查     │      │
│  └────────────────┘      └────────────────┘      │
│                                                  │
│  ┌────────────────┐                              │
│  │  團隊協作      │                              │
│  │                │                              │
│  │ • 共享規範     │                              │
│  │ • 知識傳承     │                              │
│  │ • 工作流程     │                              │
│  └────────────────┘                              │
└──────────────────────────────────────────────────┘
```

## 🗣️ 類別一：有效溝通技巧

### 1. 提供清晰、具體的指令

**❌ 不好的做法：**
```
"幫我優化這個函式"
"這裡有個 bug"
"讓這個程式更快"
```

**✅ 好的做法：**
```
"優化 src/utils/dataProcessor.js:processLargeDataset()
函式的效能。目前處理 10,000 筆資料需要 5 秒，目標
是降到 1 秒以內。可能的優化方向：
1. 使用 Map 取代陣列查找
2. 實作批次處理
3. 考慮使用 Web Workers"
```

**範例對比：**

```typescript
// ❌ 模糊指令
"改善這個 API"

// ✅ 具體指令
"重構 src/api/userService.ts 的 fetchUserData() 方法：
1. 加入請求快取機制（5 分鐘過期）
2. 實作錯誤重試邏輯（最多 3 次，指數退避）
3. 加入 TypeScript 型別定義
4. 新增單元測試
5. 使用現有的 axios 實例（src/config/axios.ts）"
```

### 2. 提供充足的背景資訊

**背景資訊檢查清單：**

```markdown
在請求協助前，確認是否提供：

✓ 專案背景
  - 專案類型（React SPA、Node.js API、Python CLI 等）
  - 技術棧（使用的框架、函式庫）
  - 開發環境（Node 版本、套件管理工具）

✓ 問題背景
  - 預期行為 vs 實際行為
  - 重現步驟
  - 錯誤訊息（完整的 stack trace）
  - 相關檔案路徑

✓ 限制條件
  - 必須使用的技術或方法
  - 不能修改的部分
  - 效能或安全性要求
  - 相容性需求
```

**實際範例：**

```
// ❌ 缺乏背景
"使用者無法登入"

// ✅ 完整背景
"在生產環境中，使用者嘗試用 Google OAuth 登入時失敗。

【環境資訊】
- Next.js 14.0 with App Router
- next-auth 5.0.0
- 部署在 Vercel

【錯誤訊息】
OAuthAccountNotLinked: Another account already exists with
the same email address

【重現步驟】
1. 使用者先用 email/password 註冊（user@example.com）
2. 登出
3. 嘗試用 Google 帳號登入（同樣的 email）
4. 出現上述錯誤

【相關檔案】
- src/app/api/auth/[...nextauth]/route.ts
- src/lib/auth.ts
- prisma/schema.prisma

【預期行為】
應該自動連結現有帳號，或顯示友善的錯誤訊息"
```

### 3. 將複雜任務分解為小步驟

**為什麼要分步驟？**

```
大任務（一次完成）：
┌────────────────────────────────────┐
│ 建立完整的電商網站                  │
│ • 前端 UI                           │
│ • 後端 API                          │
│ • 資料庫設計                        │
│ • 使用者認證                        │
│ • 支付整合                          │
│ • Email 通知                        │
└────────────────────────────────────┘
         ↓
    ❌ 問題：
    • 難以追蹤進度
    • 錯誤難以定位
    • 無法逐步驗證
    • 容易超出 context

小步驟（逐步完成）：
┌──────────┐   ┌──────────┐   ┌──────────┐
│ Step 1   │ → │ Step 2   │ → │ Step 3   │
│ 資料庫   │   │ API 基礎 │   │ 使用者   │
│ Schema   │   │ 架構     │   │ CRUD     │
└──────────┘   └──────────┘   └──────────┘
         ↓            ↓            ↓
    ✅ 優點：
    • 逐步驗證功能
    • 問題容易定位
    • 可隨時調整方向
    • Context 保持清晰
```

**實際步驟規劃範例：**

```markdown
任務：實作使用者認證系統

【Step 1: 資料庫設計】
- 設計 User schema（Prisma）
- 包含必要欄位：email, password hash, roles
- 建立 migration

【Step 2: 註冊功能】
- POST /api/auth/register endpoint
- Email 驗證
- 密碼雜湊（bcrypt）
- 寫入資料庫
- 單元測試

【Step 3: 登入功能】
- POST /api/auth/login endpoint
- 驗證憑證
- 產生 JWT token
- 單元測試

【Step 4: JWT 中介層】
- 建立 authenticateToken middleware
- 驗證 token 有效性
- 將 user 資訊附加到 request

【Step 5: 保護路由】
- 套用 middleware 到需要認證的路由
- 測試保護機制

【Step 6: 前端整合】
- 登入/註冊表單
- Token 儲存（httpOnly + Secure + SameSite cookie；放 localStorage 會被 XSS 直接讀走）
- API 呼叫攔截器
- 錯誤處理

每個步驟完成後都要測試驗證！
```

### 4. 使用範例和參考資料

**提供範例的好處：**

```typescript
// ❌ 只描述需求
"建立一個 API endpoint 來取得使用者資料"

// ✅ 提供參考範例
"建立一個類似現有 getProducts 的 API endpoint 來取得
使用者資料。參考 src/api/products.ts:

現有範例：
export async function getProducts(req: Request, res: Response) {
  try {
    const products = await db.product.findMany({
      where: { active: true },
      include: { category: true }
    });
    return res.json({ data: products });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
}

請建立類似的 getUsers endpoint，但需要：
1. 只回傳 active users
2. Include user's roles 和 profile
3. 支援 pagination（page, limit 參數）
4. 加入 search 功能（by email or name）"
```

### 5. 明確指出不要改動的部分

**範例：**

```typescript
// ✅ 明確標示不可修改的部分
"重構 src/services/paymentService.ts，改善錯誤處理。

⚠️ 不要修改：
- processPayment() 的函式簽名
- PAYMENT_GATEWAY_URL 常數
- 現有的 webhook 處理邏輯

✅ 可以修改：
- 錯誤處理方式
- 重試邏輯
- 日誌記錄
- 型別定義"
```

## 📁 類別二：專案與檔案管理

### 6. 維護清晰的檔案結構

**良好的專案結構：**

```
src/
├── components/          # UI 元件
│   ├── common/         # 共用元件
│   ├── features/       # 功能特定元件
│   └── layouts/        # 版面配置
├── services/           # API 服務層
│   ├── api/           # API 呼叫
│   └── business/      # 業務邏輯
├── utils/             # 工具函式
│   ├── validation/    # 驗證函式
│   └── formatting/    # 格式化函式
├── types/             # TypeScript 型別定義
├── hooks/             # React Hooks
├── contexts/          # React Contexts
└── config/            # 設定檔

【原則】
✓ 沿用專案既有的分組方式，並保持一致
✓ 每個資料夾有明確的職責
✓ 避免巢狀超過 3 層
✓ 相關檔案放在一起
```

### 7. 使用描述性的檔案和函式命名

**命名對比：**

```typescript
// ❌ 不好的命名
data.ts
utils.ts
helper.ts
function doStuff() {}
function handle() {}

// ✅ 好的命名
userDataTransformer.ts
dateFormatUtils.ts
authenticationHelper.ts
function transformUserDataForDisplay() {}
function handleUserLoginSuccess() {}
```

**命名規範範例：**

```typescript
// 檔案命名
userAuthenticationService.ts    // 服務類別
formatUserName.ts              // 工具函式
UserProfileCard.tsx            // React 元件
useUserData.ts                 // Custom Hook
UserContext.tsx                // React Context

// 函式命名（動詞開頭）
function fetchUserData() {}         // 取得資料
function validateEmail() {}         // 驗證
function transformToDTO() {}        // 轉換
function calculateTotalPrice() {}   // 計算
function isUserAuthenticated() {}   // 布林判斷

// 變數命名（名詞）
const userData = ...
const isLoading = ...
const hasError = ...
const userCount = ...
```

### 8. 用 permissions.deny 排除不需讀取的檔案

Claude Code 沒有 `.claudeignore` 這種檔案；要阻止 Claude 讀取特定檔案（尤其是機密），請在專案的 `.claude/settings.json` 設定 `permissions.deny`。規則會套用到 Read 等檔案工具，以及 Claude Code 能辨識的 Bash 讀檔指令（例如 `cat .env`），但擋不住自行開檔的腳本，因此不是完整的安全邊界。真正的機密應放在專案目錄之外，或再啟用 [sandbox](https://code.claude.com/docs/en/sandboxing)：

**範例 `.claude/settings.json`：**

```json
{
  "permissions": {
    "deny": [
      "Read(./.env)",
      "Read(./.env.*)",
      "Read(./secrets/**)",
      "Read(./node_modules/**)",
      "Read(./dist/**)",
      "Read(./build/**)",
      "Read(./coverage/**)",
      "Read(./data/raw/**)"
    ]
  }
}
```

**哪些檔案該排除：**

```
✅ 應該忽略：
- 第三方套件（node_modules）
- 編譯產物（dist, build）
- 大型資料檔案
- 二進位檔案
- 機密資訊（.env）

❌ 不應該忽略：
- 原始碼檔案
- 設定檔（tsconfig.json, package.json）
- 測試檔案
- 文件檔案
```

### 9. 保持程式碼庫的文件更新

先建立 `CLAUDE.md`：它放在專案根目錄，Claude Code 每次開啟 session 都會自動載入。執行 `/init` 可以產生初稿，再補上建置與測試指令、程式碼慣例、不可修改的區域。README 不會自動載入，內容要由 Claude 自行讀取或在 `CLAUDE.md` 裡以 `@README.md` 引用。

**常見的文件類型：**

```markdown
專案根目錄/
├── CLAUDE.md              # 給 Claude Code 的專案說明（自動載入）
├── README.md              # 專案概述、快速開始
├── CONTRIBUTING.md        # 貢獻指南
├── ARCHITECTURE.md        # 架構說明
└── docs/
    ├── API.md            # API 文件
    ├── DEPLOYMENT.md     # 部署指南
    └── DEVELOPMENT.md    # 開發指南
```

**CLAUDE.md 範本：**

```markdown
# 專案名稱

React 18 + TypeScript 前端，REST API，狀態管理用 Zustand。

## 指令
- 啟動開發伺服器：`npm run dev`
- 執行單一測試：`npm test -- <檔名>`
- 提交前必跑：`npm run lint && npm test`

## 慣例
- API 呼叫一律透過 `src/services/`，元件內不直接用 axios
- 新元件要附測試

## 不要修改
- `src/generated/`（由 schema 自動產生）
```

### 10. 定期進行程式碼審查（Code Review）

**使用 Claude Code 進行 Code Review：**

```bash
# 使用內建的 /code-review，後面接 PR 編號
/code-review 123

# 或明確指示審查重點
"審查 Pull Request #123，重點檢查：
1. 安全性漏洞（SQL injection, XSS）
2. 效能問題（N+1 queries, 記憶體洩漏）
3. 程式碼品質（複雜度、可讀性）
4. 測試覆蓋率
5. 文件完整性"
```

**PR 檢查清單範本（`.github/PULL_REQUEST_TEMPLATE.md`）：**

```markdown
## 變更描述
<!-- 描述這次 PR 的變更內容 -->

## 變更類型
- [ ] Bug 修復
- [ ] 新功能
- [ ] 重構
- [ ] 文件更新
- [ ] 效能優化

## 檢查清單
- [ ] 程式碼遵循專案風格指南
- [ ] 已新增/更新相關測試
- [ ] 所有測試通過
- [ ] 已更新文件
- [ ] 無安全性疑慮
- [ ] 已執行 ESLint/Prettier
- [ ] PR 標題清楚描述變更
```

## ⚡ 類別三：效率優化技巧

### 11. 善用 Claude Code 的內建工具

**常用工具與使用時機：**

```typescript
// 1. Read Tool - 讀取檔案
"讀取 src/components/UserProfile.tsx 檢查錯誤"

// 2. Edit Tool - 精確編輯
"在 src/utils/format.ts:23 將 formatDate 改為使用
date-fns 而非 moment.js"

// 3. Write Tool - 建立新檔案
"建立 src/hooks/useAuth.ts，實作自訂的認證 Hook"

// 4. Bash Tool - 執行命令
"執行 npm test 檢查測試結果"

// 5. 搜尋程式碼與檔案
"在整個專案中搜尋所有使用 'localStorage' 的地方"
"找出所有 .test.ts 檔案"
```

不需要指定工具名稱，Claude 會自行挑選。以搜尋為例，Windows 上使用 Grep 與 Glob 工具，macOS 與 Linux 預設則透過 Bash 執行搜尋指令。重點是把目標與範圍說清楚。

**工具使用最佳實踐：**

```
✅ 有效使用：
"找出所有包含 'TODO' 的檔案，然後逐一處理"
"列出 src/components 下的 React 元件，檢查哪些沒有測試檔"

❌ 無效使用：
"搜尋整個專案" （太模糊）
"看看有什麼檔案" （無明確目標）
```

### 12. 批次處理相似任務

**範例：批次重構**

```typescript
// ❌ 逐一處理
"重構 UserCard.tsx"
"重構 ProductCard.tsx"
"重構 OrderCard.tsx"
...

// ✅ 批次處理
"批次重構所有 Card 元件（UserCard, ProductCard,
OrderCard, CommentCard），統一：
1. 將 class components 改為 functional components
2. 使用 TypeScript interface 定義 props
3. 套用統一的樣式結構
4. 加入 data-testid 屬性

請找出所有 *Card.tsx 檔案並逐一處理"
```

**批次任務規劃：**

```markdown
【批次任務範本】

任務：將所有 API 呼叫從 fetch 遷移到 axios

Step 1: 掃描識別
- 找出所有包含 'fetch(' 的檔案
- 列出受影響的檔案清單

Step 2: 建立遷移計畫
- 為每個檔案規劃變更內容
- 識別共通模式

Step 3: 批次執行
- 按優先順序逐一遷移
- 每個檔案遷移後執行測試

Step 4: 驗證
- 執行完整測試套件
- 手動測試關鍵功能
```

### 13. 利用 Skills 簡化重複工作

**建立自訂 Skill 範例：**

Skill 是放在 `.claude/skills/<name>/` 的資料夾，核心是一份帶 YAML front matter 的 `SKILL.md`；Claude 會依 `description` 判斷何時載入。下例是 `.claude/skills/create-react-component/SKILL.md`，front matter 的 `---` 必須在檔案第一行：

```markdown
---
name: create-react-component
description: 建立標準的 React 元件（含測試和 Storybook 故事）。當使用者要求新增 React 元件時使用。
---

# 建立 React 元件

給定元件名稱（PascalCase），在 `src/components/<Name>/` 下建立：

1. `<Name>.tsx`：函式元件；使用者要求狀態管理時才加入 `useState`
2. `<Name>.test.tsx`：至少一個 render 測試
3. `<Name>.stories.tsx`：預設 story
4. `index.ts`：`export { <Name> } from './<Name>';`

完成後執行 `npm test -- <Name>` 確認測試通過。
```

**使用 Skill：**

```text
使用者: 幫我建立一個有狀態的 UserAvatar 元件
# 也可以直接輸入 /create-react-component UserAvatar

# 結果：Claude 載入 create-react-component Skill，自動產生
# - UserAvatar.tsx
# - UserAvatar.test.tsx
# - UserAvatar.stories.tsx
# - index.ts
```

### 14. 設定合適的編輯器整合

**VS Code 設定範例：**

```jsonc
// .vscode/settings.json
{
  // 編輯器設定
  "editor.formatOnSave": true,
  "editor.codeActionsOnSave": {
    "source.fixAll.eslint": "explicit"
  },

  // TypeScript 設定
  "typescript.tsdk": "node_modules/typescript/lib",
  "typescript.enablePromptUseWorkspaceTsdk": true,

  // 只影響 VS Code 檔案總管的顯示，不會限制 Claude Code 讀取
  "files.exclude": {
    "**/node_modules": true,
    "**/dist": true,
    "**/.next": true
  }
}
```

**推薦的 VS Code 擴充套件：**

```jsonc
// .vscode/extensions.json
{
  "recommendations": [
    "anthropic.claude-code",         // Claude Code 官方擴充
    "dbaeumer.vscode-eslint",        // ESLint
    "esbenp.prettier-vscode",        // Prettier
    "bradlc.vscode-tailwindcss",     // Tailwind CSS
    "formulahendry.auto-rename-tag", // HTML 標籤重命名
    "streetsidesoftware.code-spell-checker" // 拼字檢查
  ]
}
```

### 15. 使用任務清單追蹤進度

任務清單由 `TaskCreate`、`TaskUpdate` 等工具維護（舊版是 `TodoWrite`，現已預設停用）。是否預設提供依模型而定，見[官方說明](https://code.claude.com/docs/en/tools-reference)。沒有提供時，直接請 Claude 把計畫寫成一份 Markdown checklist，效果相同。

**何時使用任務清單：**

```typescript
// ✅ 應該使用任務清單的情況：

// 1. 複雜的多步驟任務
"實作使用者認證系統（包含註冊、登入、JWT、密碼重設）"

// 2. 需要追蹤進度的功能開發
"建立電商購物車功能"

// 3. 有多個子任務的重構工作
"重構整個資料層以使用 TypeScript"

// ❌ 不需要任務清單的情況：

// 1. 簡單的單一修改
"修正 Button 元件的樣式"

// 2. 快速的 bug 修復
"修正拼字錯誤"

// 3. 簡單的查詢或問答
"解釋這個函式的作用"
```

**任務清單範例（示意）：**

```typescript
// 請 Claude 建立任務清單並隨進度更新

任務：實作使用者認證系統

✓ 完成：設計 User schema（Prisma）
✓ 完成：實作註冊 API endpoint
🔄 進行中：實作登入功能
⏳ 待處理：建立 JWT middleware
⏳ 待處理：保護需要認證的路由
⏳ 待處理：前端整合（登入表單）
⏳ 待處理：撰寫整合測試

【優點】
• 清楚追蹤進度
• 隨時了解剩餘工作
• 容易從中斷處繼續
• 可以隨時調整優先順序
```

## 🎯 類別四：品質保證

### 16. 要求測試覆蓋

**測試策略：**

```typescript
// 明確要求測試類型

"實作 calculateShippingCost() 函式，並包含以下測試：

【單元測試】（calculateShippingCost.test.ts）
- 基本運費計算
- 重量超過限制的情況
- 偏遠地區加價
- 無效輸入的錯誤處理
- 邊界值測試（0, 負數, 極大值）

【整合測試】（shippingService.integration.test.ts）
- 與實際 API 的整合
- 資料庫查詢
- 快取機制

【期望覆蓋率】（門檻依專案調整）
- 語句覆蓋率 > 90%
- 分支覆蓋率 > 85%
- 函式覆蓋率 = 100%"
```

**測試驅動開發（TDD）流程：**

```
1. 先寫測試
   "為 UserService.createUser() 撰寫測試，包含：
   - 成功建立使用者
   - Email 已存在的錯誤
   - 無效 Email 格式
   - 密碼強度不足"

2. 實作功能
   "根據上述測試實作 UserService.createUser()"

3. 重構優化
   "重構 createUser() 以提升可讀性，保持測試通過"
```

### 17. 進行安全性檢查

**安全檢查清單：**

```typescript
"審查 src/api/userController.ts 的安全性，檢查：

【注入攻擊】
✓ SQL Injection 防護
✓ NoSQL Injection 防護
✓ Command Injection 防護

【XSS 防護】
✓ 輸入驗證
✓ 輸出編碼
✓ Content Security Policy

【認證與授權】
✓ 密碼雜湊（Argon2id 或 bcrypt，不是 MD5/SHA-256）
✓ JWT token 驗證
✓ 角色權限檢查
✓ Rate limiting

【敏感資訊】
✓ 無密碼或 API key 寫在程式碼中
✓ 錯誤訊息不洩漏內部資訊
✓ 日誌不記錄敏感資料

【依賴套件】
✓ 無已知漏洞的套件
✓ 套件版本仍在維護期內，並有 lockfile"
```

**常見安全漏洞範例：**

```typescript
// ❌ 不安全的程式碼
app.get('/user/:id', (req, res) => {
  const query = `SELECT * FROM users WHERE id = ${req.params.id}`;
  db.query(query); // SQL Injection 風險
});

// ✅ 安全的程式碼
app.get('/user/:id', async (req, res) => {
  const userId = Number(req.params.id);  // parseInt('12abc') 會得到 12，所以不用它
  if (!Number.isInteger(userId) || userId <= 0) {
    return res.status(400).json({ error: 'Invalid user ID' });
  }

  const user = await db.query(
    'SELECT * FROM users WHERE id = ?',
    [userId]
  );
  res.json(user);  // 正式環境還要檢查登入者是否有權讀取這位使用者
});

// 請 Claude Code 檢查
"審查上述程式碼的安全性，並提供改善建議"
```

### 18. 要求效能優化說明

**效能分析要求：**

```typescript
"分析 src/components/DataTable.tsx 的效能問題：

【目前狀況】
- 渲染 1000 筆資料需要 3 秒
- 捲動時有明顯卡頓
- 每次篩選都重新渲染整個表格

【請執行】
1. 根據我附上的 React DevTools Profiler 匯出檔識別瓶頸
2. 列出效能問題清單
3. 提供優化方案，並說明如何量測每項改善
4. 實作最有效的 3 個優化
5. 測試優化後的效能

【優化技術參考】
- React.memo()
- useMemo() / useCallback()
- 虛擬捲動（react-window）
- 分頁或無限捲動
- Web Workers"
```

**效能優化對比：**

```typescript
// ❌ 效能不佳
function DataTable({ data }) {
  return (
    <table>
      {data.map(item => (
        <Row
          key={item.id}
          data={item}
          onEdit={() => handleEdit(item)}  // 每次都建立新函式
        />
      ))}
    </table>
  );
}

// ✅ 效能優化（react-window 1.x API；2.x 改為 List 元件，寫法不同）
import { memo, useMemo, useCallback } from 'react';
import { FixedSizeList } from 'react-window';

// 定義在元件外並用 memo 包起來；style 決定每列的位置，一定要套用。
// 虛擬清單以 div 絕對定位，因此不能使用 <tr>
const Row = memo(({ index, style, data }) => {
  const item = data.items[index];
  return (
    <div style={style}>
      {item.name}
      <button onClick={() => data.onEdit(item)}>編輯</button>
    </div>
  );
});

function DataTable({ data }) {
  const handleEdit = useCallback((item) => {
    // 處理編輯
  }, []);

  // 先複製再排序：sort() 會直接改動傳入的 props
  const items = useMemo(() => [...data].sort((a, b) => a.id - b.id), [data]);
  const itemData = useMemo(() => ({ items, onEdit: handleEdit }), [items, handleEdit]);

  return (
    <FixedSizeList
      height={600}
      width="100%"
      itemCount={items.length}
      itemSize={50}
      itemData={itemData}
    >
      {Row}
    </FixedSizeList>
  );
}
```

### 19. 驗證邊界情況和錯誤處理

**完整的錯誤處理範例：**

```typescript
"實作 processPayment() 函式，包含完整的錯誤處理：

【輸入驗證】
- 金額必須 > 0
- 只接收支付服務商前端 SDK 產生的 payment token，
  卡號與 CVV 不經過我們的伺服器

【錯誤情境處理】
- 網路逾時（30 秒）
- API 回傳 4xx 錯誤
- API 回傳 5xx 錯誤
- 餘額不足
- 信用卡過期
- 信用卡被拒

【重試策略】
- 每筆交易帶 idempotency key，避免重試造成重複扣款
- 網路錯誤：重試 3 次，指數退避
- 5xx 錯誤：重試 2 次
- 4xx 錯誤：不重試，直接回傳錯誤

【日誌記錄】
- 成功交易：記錄金額、時間
- 失敗交易：記錄錯誤原因、重試次數
- 敏感資訊：不記錄 token 與完整卡號（最多後 4 碼）"
```

**邊界測試範例：**

```typescript
// 測試邊界情況
describe('calculateDiscount', () => {
  it('handles zero amount', () => {
    expect(calculateDiscount(0, 0.1)).toBe(0);
  });

  it('handles negative amount', () => {
    expect(() => calculateDiscount(-100, 0.1))
      .toThrow('Amount must be positive');
  });

  it('handles 100% discount', () => {
    expect(calculateDiscount(100, 1)).toBe(0);
  });

  it('handles discount > 100%', () => {
    expect(() => calculateDiscount(100, 1.5))
      .toThrow('Discount cannot exceed 100%');
  });

  it('handles very large amounts', () => {
    expect(calculateDiscount(Number.MAX_SAFE_INTEGER, 0.1))
      .toBeLessThan(Number.MAX_SAFE_INTEGER);
  });

  it('handles floating point precision', () => {
    expect(calculateDiscount(0.1 + 0.2, 0.1))
      .toBeCloseTo(0.27, 2);
  });
});
```

### 20. 要求程式碼文件

**文件要求範例：**

```typescript
"為 src/services/emailService.ts 新增完整的 JSDoc 文件：

【要求】
- 每個 public 函式都要有 JSDoc
- 描述函式用途、參數、回傳值
- 包含使用範例
- 說明可能拋出的錯誤
- 標註 @since 版本資訊"
```

**良好的文件範例：**

```typescript
/**
 * 發送歡迎郵件給新註冊的使用者
 *
 * 此函式會根據使用者的語言偏好發送對應語言的歡迎郵件。
 * 郵件包含帳號啟用連結，有效期限為 24 小時。
 *
 * @param {string} email - 使用者的電子郵件地址
 * @param {string} username - 使用者名稱
 * @param {string} [locale='en'] - 語言代碼（en, zh-TW, ja 等）
 * @returns {Promise<EmailResult>} 郵件發送結果
 *
 * @throws {InvalidEmailError} 當 email 格式無效時
 * @throws {EmailServiceError} 當郵件服務發生錯誤時
 *
 * @example
 * // 發送英文歡迎郵件
 * await sendWelcomeEmail('user@example.com', 'John');
 *
 * @example
 * // 發送繁體中文歡迎郵件
 * await sendWelcomeEmail('user@example.com', '王小明', 'zh-TW');
 *
 * @since 1.0.0
 */
export async function sendWelcomeEmail(
  email: string,
  username: string,
  locale: string = 'en'
): Promise<EmailResult> {
  // 實作...
}

/**
 * 郵件發送結果
 *
 * @typedef {Object} EmailResult
 * @property {boolean} success - 是否發送成功
 * @property {string} messageId - 郵件訊息 ID
 * @property {number} timestamp - 發送時間戳記
 */
```

## 🤝 類別五：團隊協作

### 團隊使用 Claude Code 的最佳實踐

**建立團隊規範：**

```markdown
# 團隊 Claude Code 使用規範

## 1. 提示詞風格指南

### 命名規則
- 使用清晰、描述性的變數名稱
- 遵循專案的命名慣例（camelCase, PascalCase）
- 避免縮寫（除非是廣為人知的）

### 程式碼風格
- 遵循 ESLint 規則
- 使用 Prettier 格式化
- 優先使用 TypeScript

### 文件要求
- 所有 public API 必須有 JSDoc
- 複雜邏輯需要註解說明
- README 保持更新

## 2. Git 工作流程

### Commit 訊息格式
feat: 新增使用者認證功能
fix: 修復登入按鈕樣式
refactor: 重構資料處理邏輯
docs: 更新 API 文件
test: 新增單元測試

### Branch 命名
feature/user-authentication
bugfix/login-button-style
refactor/data-processing
docs/api-documentation

## 3. Code Review 標準

- 安全性檢查
- 效能考量
- 測試覆蓋率
- 文件完整性
- 程式碼可讀性

## 4. 使用 Claude Code 的時機

✅ 適合使用：
- 實作新功能
- 重構舊程式碼
- 撰寫測試
- 文件生成
- Bug 診斷

⚠️ 謹慎使用：
- 關鍵安全性程式碼（需人工審查）
- 複雜的架構決策（需團隊討論）
- 生產環境熱修復（需多重驗證）
```

## 📋 最佳實踐總結檢查清單

**使用前檢查：**

```markdown
☐ 提供清晰、具體的指令
☐ 包含充足的背景資訊
☐ 將複雜任務分解為小步驟
☐ 指明參考資料或範例
☐ 標示不可修改的部分
```

**專案設定檢查：**

```markdown
☐ 專案結構清晰且合邏輯
☐ 檔案命名具描述性
☐ `.claude/settings.json` 的 permissions.deny 已排除機密與產物
☐ CLAUDE.md 已建立並保持簡短、正確
☐ 編輯器整合已設定
```

**程式碼品質檢查：**

```markdown
☐ 包含適當的測試
☐ 進行安全性審查
☐ 效能已優化
☐ 錯誤處理完整
☐ 文件齊全
```

## 🎯 實戰範例：完整開發流程

**情境：實作一個使用者註冊功能**

```typescript
// Step 1: 明確需求
"實作使用者註冊功能，包含以下需求：

【功能需求】
- Email 和密碼註冊
- Email 格式驗證
- 密碼強度檢查（最少 8 字元，含大小寫和數字）
- Email 重複檢查
- 註冊成功後發送驗證郵件

【技術棧】
- Backend: Node.js + Express + TypeScript
- Database: PostgreSQL + Prisma
- Email: SendGrid

【檔案結構】
src/
├── api/
│   └── auth/
│       └── register.ts
├── services/
│   ├── userService.ts
│   └── emailService.ts
├── validators/
│   └── authValidator.ts
└── types/
    └── user.ts

【要求】
1. 包含完整的錯誤處理
2. 撰寫單元測試（Jest）
3. 加入 JSDoc 文件
4. 遵循 RESTful API 慣例"

// Step 2: 使用任務清單追蹤進度（示意）
// ✓ 建立 User type 定義
// ✓ 實作 auth validator
// 🔄 實作 userService.createUser()
// ⏳ 實作 emailService.sendVerificationEmail()
// ⏳ 實作 API endpoint
// ⏳ 撰寫測試

// Step 3: 逐步實作並驗證
// 每個步驟完成後執行測試

// Step 4: Code Review
"/code-review high"  // 審查目前的 diff；安全性可另外執行 /security-review

// Step 5: 文件更新
"更新 API.md，新增註冊 endpoint 的文件"

// Step 6: Commit
"把這次的變更 commit，訊息遵循 Conventional Commits"
```

## 🚀 結論：持續改進

使用 Claude Code 是一個持續學習和改進的過程：

### **進階技巧學習路徑：**

```
初級
├─ 基本指令使用
├─ 檔案讀寫操作
└─ 簡單的程式碼修改

中級
├─ 複雜任務分解
├─ 多檔案協調
├─ 測試與文件
└─ Sub-agent 使用

進階
├─ 自訂 Skills
├─ MCP 整合
├─ 工作流程優化
└─ 團隊協作規範

專家級
├─ 架構設計諮詢
├─ 效能深度優化
├─ 安全審計
└─ 最佳實踐貢獻
```

### **關鍵心態：**

1. **Claude Code 是助手，不是替代品** - 仍需人工判斷和決策
2. **明確溝通比速度重要** - 花時間寫清楚需求可節省後續時間
3. **持續驗證和測試** - 不要盲目信任 AI 生成的程式碼
4. **文件和註解很重要** - 幫助 Claude 理解專案背景
5. **從錯誤中學習** - 記錄有效和無效的提示方式

### **下一步行動：**

```markdown
☐ 執行 `/init` 建立 CLAUDE.md，並補上專案慣例
☐ 在 `.claude/settings.json` 設定 permissions.deny
☐ 設定編輯器整合
☐ 與團隊分享使用規範
☐ 建立常用 Skills（`.claude/skills/<name>/SKILL.md`）
☐ 定期進行 Code Review
☐ 持續學習新功能和最佳實踐
```

---

## 延伸閱讀

- [深入理解 Claude Code Context Window](/posts/claude-code-context-window-deep-dive-zh/)
- [Claude Code 開發工作流程完整指南](/posts/claude-code-development-workflow-zh/)
- [深入理解 Claude Code 架構](/posts/claude-code-architecture-explained-zh/)
