# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Local development with draft posts visible
hugo server --buildDrafts

# Production-like preview (drafts hidden)
hugo server

# Production build
hugo --minify

# Build with explicit base URL
hugo --minify --baseURL https://yennanliu.github.io/yennj12_blog_V4/

# Create a new post from archetype
hugo new content/posts/your-post-title.md
```

Requires Hugo Extended v0.118.0+. There is no npm project; the only unit tests cover the search
ranking (`themes/uber-style/assets/js/search.js`) and use Node's built-in runner (Node 20+, no install):

```bash
node --test tests/search.test.js
```

## Architecture

This is a **Hugo static site** using a custom theme called `uber-style` (in `themes/uber-style/`). Content is written in Markdown and the site is deployed to GitHub Pages via Actions.

### Key directories

- `content/posts/` — Blog articles (Markdown). Filenames ending in `-zh` are Traditional Chinese posts.
- `content/authors/<slug>/_index.md` — Author profiles. The slug must match the `authors:` field in post front matter.
- `content/about/`, `content/tags/` — Static and taxonomy pages.
- `content/categories/<slug>/_index.md` — Definition of each category (title, description, tagline,
  `weight` for ordering). See "Category taxonomy" below.
- `themes/uber-style/` — Custom theme. Layouts live in `layouts/`, styles in `assets/scss/`.
- `themes/uber-style/assets/scss/_variables.scss` — Compile-time SCSS variables (colors, typography, spacing).
- `themes/uber-style/assets/scss/_tokens.scss` — Runtime design tokens (`:root` custom properties).
- `themes/uber-style/assets/scss/_effects.scss` — Reusable visual effects (`fx-*` / `u-*`). See "Design system" below.
- `static/` — Unprocessed assets (favicon, author avatars at `static/images/authors/`).
- `scripts/generate_nvidia_blog.py` — Python script that fetches NVIDIA Developer Blog via RSS, translates to Traditional Chinese using GPT-4, and writes a new post. Requires `OPENAI_API_KEY` and `feedparser`/`requests` packages. Its daily workflow was removed because the output was fabricated rather than translated; any post it generates must be reviewed by hand before publishing.
- `.github/workflows/` — Six workflows. `hugo-latest.yml` is the only one that deploys on push to `main`; `hugo.yml` and `deploy-alternative.yml` are manual (`workflow_dispatch`) fallbacks. `link-check.yml` and `post-review.yml` run on pull requests (see below), and `unit-tests.yml` runs the search tests on pull requests.
- `.claude/skills/` — Project skills: `tech-blog-writer`, `finance-blog-writer`, `blog-reviewer`, plus the InvestSkill `10k-digest` and `industry-map`. See "Writing and reviewing posts" below.

### Post front matter

Every post must include these fields:

```yaml
---
title: "Post Title"
date: 2026-01-01T09:00:00+08:00
draft: false
description: "Used for SEO and post cards"
categories: ["all", "engineering"]  # "all" + one or more canonical categories (see below)
tags: ["tag1", "tag2"]
authors: ["yen"]              # must match a slug under content/authors/
readTime: "10 min"
---
```

### Series

A post that is part of a series adds two fields:

```yaml
weight: 3                     # its part number
series: ["rag-series"]        # one slug, which must be a key in data/series.yaml
```

`data/series.yaml` is the registry: slug → display `title`. The "Series · Part N of M" banner
in `single.html` reads only `series` — members are the posts sharing the slug, ordered by
`weight`, and "Part N" is the post's position in that order (so a series with retired parts
still counts 1…M). The banner links to `/search/?q=series:"<slug>"`, which lists the series in
order. Starting a new series means adding its slug to `data/series.yaml` first;
`review_posts.py` fails a `series` slug missing from the registry or a series post without a
numeric `weight`, and warns on a `weight` with no `series`.

### Category taxonomy

`categories` is a **closed set**. Only these values are allowed, and every post starts with `"all"`:

| slug | title | scope |
|---|---|---|
| `all` | All Posts | Marker on every post; backs the full archive at `/categories/all/`. Never the only value. |
| `ai` | AI & LLM | LLM apps, agents, RAG, evaluation, model deployment |
| `engineering` | Engineering | Backend/frontend/full-stack, languages, data pipelines, debugging, performance |
| `architecture` | Architecture | System design, integration, real-time, enterprise |
| `infrastructure` | Cloud & Infrastructure | AWS, Kubernetes, containers, CI/CD, observability |
| `finance` | Finance & Investing | 10-K deep dives, valuation, market analysis |
| `business` | Business & Growth | Consulting, go-to-market, SEO/GEO, product strategy |
| `tools` | Developer Tools | Claude Code, MCP servers, agent tooling |
| `creative` | Creative & Media | Ambient streaming, music production, visual design |

Pick 1–3 canonical categories; anything more specific (`kubernetes`, `LangGraph`, `SEO`, `10-K`, …)
belongs in `tags`. Tags are open-ended but curated: **at most 8 per post**, reuse an existing tag
before coining one (`grep -h "^tags:" content/posts/*.md | tr ',' '\n' | sort | uniq -c | sort -rn`),
prefer one spelling per concept (`Agent` not `AI Agent`, `Kubernetes` not `K8S`, `半導體` not
`Semiconductor`, `ML` not `Machine Learning`), and do not add a tag only one post will ever carry
unless it is a ticker or a product name a reader would search for. Series tags
(`fde-interview-guide`, `fde-core-topic`, `ai-eng-from-scratch`, `10-K`, `InvestSkill`) back the
Series menu and must stay on every part. The October 2026 consolidation took the tag set from
1,013 to about 430 under these rules. Titles, descriptions, taglines and ordering live in
`content/categories/<slug>/_index.md` — that is the single source of truth, and both the nav
"Topics" dropdown and the footer topic list are generated from it, so **do not hand-edit category
lists in `hugo.toml` or `footer.html`**.

Adding a category means creating `content/categories/<slug>/_index.md` with a `title`, `weight`
(ordering) and `description`. A term used by posts but lacking an `_index.md` has weight 0 and
shows up under "Uncurated" on `/categories/` — that page is the drift alarm; it should stay empty.

### Writing and reviewing posts

Three project skills in `.claude/skills/` cover the post lifecycle:

- **`tech-blog-writer`** — software / AI / architecture / infra / tools posts. Thesis-first, the
  intuition → mechanism → example → numbers → limits ladder, 2–4 ASCII or Mermaid diagrams.
- **`finance-blog-writer`** — company analysis, valuation, sector, macro and earnings posts.
  Sourced and recomputed numbers, date-stamped market data, bull *and* bear case, disclaimer.
  For 10-K deep dives it defers to `docs/10K_DEEP_DIVE_WORKFLOW.md`.
- **`blog-reviewer`** — scores accuracy, clarity, depth, visuals, structure and format (1–5) and
  returns line-referenced findings. Both writer skills run it on their own draft before handing back.

Series rules in this file (fde-interview-guide, ai-eng-from-scratch, 10-K) override the writer
skills' defaults. The 「為什麼選 X 不選 Y」 table and 「三個演進階段」 section are the
**interview-prep house format only** (`fde-interview-guide-*`, `fde-core-concept-*`); other posts
explain tradeoffs in whatever form fits and are not scored against those counts.

A full content audit of all posts (October 2026) with per-batch findings and a prioritised
improvement plan lives on the `review/content-quality-audit` branch
(<https://github.com/yennanliu/yennj12_blog_V4/pull/19>, reference only — not merged).

The mechanical half of the review is `scripts/review_posts.py`: front matter completeness, the
closed category set and author slugs (both read from `content/`), unclosed code fences, images
missing from `static/`, and the series house rules. Errors fail; house-style **warnings** only fail
under `--strict`, because most older posts predate those rules.

```bash
python3 scripts/review_posts.py content/posts/my-post.md
python3 scripts/review_posts.py --changed-from origin/main
python3 scripts/review_posts.py            # all posts — must stay at 0 errors
```

`.github/workflows/post-review.yml` runs on every PR that touches `content/posts/`: the
`mechanical` job gates the PR on `review_posts.py` errors, and the `ai-review` job runs the
`blog-reviewer` skill through `anthropics/claude-code-action` and posts one sticky PR comment.
The AI job is advisory (`continue-on-error`) and only runs when the `ANTHROPIC_API_KEY`
repository secret is set — it skips itself otherwise, including on fork PRs.

### Site metadata and social preview cards

All `<head>` metadata is built in one place — `themes/uber-style/layouts/partials/head.html`.
Title, description and image are each resolved once into a template variable and then reused by
the `<title>`, the plain meta tags, Open Graph, the Twitter card and the JSON-LD block, so a page
cannot advertise a different title to each crawler. Add new metadata by extending that resolution
block, not by hand-writing a second copy of a value further down the file.

Resolution order:

- **Title** — `title` front matter, rendered as `<title>Post | Site</title>` and bare `Post` for
  `og:title` (the site name is already in `og:site_name`).
- **Description** — `description` front matter → `summary` front matter → `params.description` in
  `hugo.toml`. Every post sets `description` (the mechanical reviewer requires it); the `summary`
  fallback only matters for non-post pages.
- **Image** — `image` front matter → the series' shared `image` in `data/series.yaml` →
  `params.images` in `hugo.toml` (`static/images/og-default.png`). Give a series one card, not one
  per part: the preview already shows the post's title next to the image. `og:image:width`/`height` are only emitted for the site
  default, since a post's own card has unknown dimensions. `imageAlt` overrides the alt text.

A post opts into its own preview card with front matter:

```yaml
image: "images/posts/my-post-card.png"   # path under static/, or a full URL
imageAlt: "What the card shows"
```

The default card is generated, not hand-drawn — regenerate it after any branding change so it
stays in sync with `_variables.scss`:

```bash
python3 scripts/generate_og_image.py          # writes static/images/og-default.png
python3 scripts/generate_og_image.py --help   # --headline/--accent/--subtitle/--footer/--out
```

It needs Pillow and resolves fonts from the macOS system directory with a Linux fallback. Cards
are 1200×630 (the size every network crops from). Note that social networks cache aggressively by
URL — keep the filename stable and re-scrape via the platform's debugger rather than renaming.

### Internal links and the baseURL sub-path

The site is served from `https://yennj12.js.org/yennj12_blog_V4/`, so anything that resolves from
the domain root 404s in production. Three rules keep that from happening:

- **In Markdown**, write internal links and images root-absolute and *without* the sub-path —
  `[text](/posts/some-slug/)`, `[text](/tags/rag/)`, `![alt](/images/thing.png)`. The render
  hooks in `themes/uber-style/layouts/_default/_markup/` resolve them: `render-link.html` goes
  through `site.GetPage` (falling back to `/posts/<slug>` for a bare slug, then to `relURL`) and
  `render-image.html` does the same minus the page lookup, since an image names a file under
  `static/`. Either way the same source renders as `/yennj12_blog_V4/posts/some-slug/` in
  production and `/posts/some-slug/` under `hugo server`. **Never hand-write the
  `/yennj12_blog_V4/` prefix or a full `https://yennj12.js.org/...` URL in content** — that is
  what breaks local preview and what breaks again the day the sub-path changes.
- **In templates**, build every internal href/src with `relURL`, and **pass a path with no
  leading slash**. This is the trap that caused the bug: `relURL "/tags/rag/"` returns
  `/tags/rag/` untouched, while `relURL "tags/rag/"` returns `/yennj12_blog_V4/tags/rag/`.
  `absURL` behaves identically, which is why the `og:image` chain in `head.html` trims first.
  The same goes for `static/` assets and for front-matter values such as `avatar` and `image`
  that already start with `/` — pipe them through `strings.TrimPrefix "/"`. Prefer a page's own
  `.RelPermalink` when you have the page.
- **CI enforces it.** `scripts/check_links.py` reads `baseURL` out of `hugo.toml`, then fails on
  a hard-coded baseURL anywhere in `content/`, on a relative link to a Markdown file
  (`./slug.md` reaches the page verbatim and 404s), on any root-absolute `href`/`src` in `public/`
  that is missing the sub-path, and on self-referential metadata (`og:image`, `twitter:image`,
  `og:url`, `rel=canonical`) that points at our own host without it. All three deploy workflows
  run it between the build and the upload, and `link-check.yml` runs the same build and check on
  every pull request against `main` — that is the copy that can still block a change, since the
  deploy workflows only fire once it is merged. Add the check to any new workflow that builds the
  site. Run it locally the same way:

```bash
hugo --gc --minify && python3 scripts/check_links.py
python3 scripts/check_links.py --content-only   # skips the build-output half
python3 scripts/check_links.py --strict         # also fail on dead internal targets
```

  It also *warns* about internal links whose target page does not exist. None remain today, so
  keep it that way: a series-nav entry for a post that is not written yet should be plain text,
  not a link to a guessed slug. Those warnings are a content problem, not a URL-shape problem,
  so they do not fail the build; `--strict` promotes them to errors.

### Design system

Two files carry the look, and they are the only place a colour, radius, shadow, easing or
gradient should be defined:

- `_variables.scss` — **compile-time** SCSS variables (`$color-accent`, `$spacing-lg`, `$breakpoint-md`).
  Only SCSS can see these.
- `_tokens.scss` — **runtime** `:root` custom properties (`--color-gray-*`, `--accent`,
  `--gradient-accent`, `--shadow-hover`, `--ease-out-expo`, `--radius-pill`, the `--texture-*`
  data URIs, `--font-size-*`). Loaded on every page, so the inline `<style>` blocks in
  `index.html` / `posts-list.html` / `single.html` / `share.html` can use them too.

Several layouts used to keep private copies of that grey ramp and type scale, which is how
`--font-size-3xl` came to mean 2.5rem on one page and 3rem on another. **Do not re-declare a
token inside a layout `<style>` block** — add or change it in `_tokens.scss`.

`_effects.scss` holds the decoration as composable classes. `fx-*` paints a background layer,
`u-*` modifies the element it sits on:

| class | effect |
|---|---|
| `fx-panel` | Dark "ink" band: gradient surface, masked grid texture, three drifting blooms held in `--aurora-1/2/3`. Used by the CTA band and every `.page-header`. |
| `fx-panel--mono` | The same panel with the hue removed — redefines `--aurora-*` as white "stage lighting" and brightens the grid. The home hero uses it. |
| `fx-hairline` | Hairline that fades out at both ends. |
| `u-gradient-text` | Accent gradient clipped to the glyphs (with a solid-colour fallback). |
| `u-shine` | Diagonal highlight that sweeps across on hover. |
| `u-spotlight` | Soft accent highlight that follows the pointer (needs `initSpotlight`). |
| `u-rim` | Gradient border drawn as an inset ring, so hover shifts nothing. |
| `u-tabular` | Tabular figures, for numbers that animate. |

Two mechanisms are shared between the CSS and `assets/js/main.js`:

- **Scroll reveal** — mark an element `data-reveal` and, optionally, set `--reveal-i` inline to
  order the stagger. `initReveal()` reveals whatever is already on screen immediately and hands
  the rest to an IntersectionObserver.

  Hiding content from CSS is the dangerous half, so the hidden state is **opt-in and
  self-cancelling**. `[data-reveal]` is only hidden while `html.reveal-armed` is set;
  `head.html` arms it before first paint and starts a 1.5s timer that disarms it again unless
  `initReveal()` has set `html.reveal-ready`. So a `main.js` that 404s, throws, or never runs
  costs an animation rather than the content. Both reveal states are nested under
  `html.reveal-armed` in `_effects.scss` so they carry equal specificity — a top-level
  `[data-reveal].is-revealed` (0,2,0) loses to `html.reveal-armed [data-reveal]` (0,2,1) and
  nothing ever appears. Every initialiser also runs through `safeInit()`, so one failure cannot
  skip the reveal.

  The same reasoning applies to anything else JS hides: scope it to a class the script itself
  is responsible for (`.to-top` uses `html.js`), never to a bare selector.
- **Counters** — `data-count-to="N"` on an element whose text is already `N`. `initCountUp()`
  animates up to it, so no-JS and reduced-motion readers see the real number.

Everything decorative is behind `prefers-reduced-motion`: the media query at the bottom of
`_effects.scss` and a `prefersReducedMotion()` check in each JS initialiser. When adding an
effect, keep both halves honoured — and note that the CSS half cannot reach a scroll that asks
for smoothing in script, so `scrollIntoView`/`scrollTo` calls need the JS check as well.

The dark bands (`.top-banner`, `.header`, `.fx-panel`, `.footer`) all sit on the `--ink-*` ramp,
and the accent is only ever cyan → blue → violet (`--gradient-accent`). Anything decorative that
moves must be clipped by `overflow: hidden` on its own band — an unclipped sweep widens the
document and gives every page a horizontal scrollbar.

**Light / dark theme.** The header toggle (`#themeToggle`, `initThemeToggle()` in `main.js`)
sets `html[data-theme="light"|"dark"]` and saves the choice in `localStorage.theme`. An inline
script in `head.html` applies it before first paint, falling back to `prefers-color-scheme`.
The dark palette is one `theme-dark` mixin in `_tokens.scss`. It **inverts the grey ramp**
(`--color-white` becomes the dark page, `--color-black` the light text), so paired ramp values
keep their contrast without touching any component. `$color-text`/`$color-bg`/`$color-border`/
`$color-accent` in `_variables.scss` now resolve to runtime tokens (`--text`, `--bg`, `--link`, …).
That means SCSS colour functions cannot take them; use `$color-accent-base` inside
`rgba()`/`darken()`. Text on the ink bands (hero, CTA, fx-panel) must use `--on-ink`, never
`--color-white`, because the ramp flips but the bands stay dark.

**No accent literals outside `_tokens.scss`.** Every tint, hairline, ring, glow and bloom that
uses the accent composes from a named token (`--accent-soft`, `--accent-faint`, `--accent-line`,
`--accent-edge`, `--accent-select`, `--accent-pulse`, `--accent-bloom`, `--glow-accent*`,
`--glow-progress`, `--surface-quote`, `--aurora-*`). Writing a fresh `rgba(11, 107, 255, …)` in
a component means changing `--accent` no longer changes that component — add the role to
`_tokens.scss` instead. `grep -rn "rgba(11, 107, 255" themes/ | grep -v _tokens.scss` should
stay empty.

### Theme layout flow

`baseof.html` → `single.html` / `list.html` / `posts-list.html`. Partials in `themes/uber-style/layouts/partials/` are: `head.html`, `header.html`, `footer.html`, `scripts.html`, `share.html`.

Taxonomy templates: `categories/terms.html` renders the curated `/categories/` index,
`categories/list.html` a single category (newest-first), `tags/terms.html` the tag cloud and
`tags/list.html` a single tag (weight-ordered, because tags back the numbered series).

### Layout widths

The shell width and the reading-column width come from two CSS custom properties defined
at `:root` in `themes/uber-style/assets/scss/_base.scss`:

- `--container-width` — outer shell (nav, footer, card grids, list pages), used by the
  `container` mixin and by the inline `.container` rule in `index.html`.
  Steps up at 1440px and 1800px.
- `--content-width` — the reading column (article header/body, tag lists, pagination,
  tags index), used by the `content-column` mixin. Steps up at 768px, 1025px, 1440px
  and 1800px.

Widening them is what keeps wide screens from being mostly whitespace; the `100vw - N`
term inside each `clamp()` reserves the gutter that the fixed share rail in `share.html`
occupies (the rail positions itself off `--content-width` too). Do not hard-code new
`max-width: 800px` / `1200px` values for these two roles — use the properties or the
mixins so desktop and mobile stay in sync. A few standalone blocks legitimately keep
their own measure and are outside this scheme (e.g. `.hero__content`, and the narrow
600–620px lead/description paragraphs).

### Deployment

Pushing to `main` triggers `.github/workflows/hugo-latest.yml`, which builds with Hugo Extended 0.124.1 and deploys to GitHub Pages. The live site is at `https://yennj12.js.org/yennj12_blog_V4`. The `baseURL` in `hugo.toml` must match the deployment URL or relative links will break.

### Content naming convention

Chinese-language posts use the suffix `-zh.md`. Posts that are part of a series use a numbered suffix (e.g., `-part1-`, `-part2-`).

---

## fde-interview-guide post generation standards

When generating new `fde-interview-guide-part{N}-xxx-zh.md` posts, apply the following enhanced style. These rules override the generic post guidelines above.

### 1. Architecture diagrams

Include **2–4 ASCII block diagrams** per post. Each major concept gets its own diagram; flow diagrams show data moving through the system. Use box-drawing characters consistently:

```
┌─────────────────┐       ┌─────────────────┐
│  Component A    │──────▶│  Component B    │
└────────┬────────┘       └────────┬────────┘
         │                         │
         ▼                         ▼
┌─────────────────────────────────────────────┐
│  Shared Layer                               │
└─────────────────────────────────────────────┘
```

### 2. Phase-based architecture discussion

Every post must have a **「三個演進階段」section** that presents the central architecture in three evolutionary phases using `╔══╗` headers:

- **Phase 1（POC / < 10K 用戶）**: minimal viable, acceptable shortcuts, fast to build
- **Phase 2（MVP / 10K–200K）**: production-safe, team can operate without constant firefighting
- **Phase 3（Scale / 200K–1M+）**: enterprise-grade, auto-scaling, cost-optimised

For each phase show: ASCII architecture diagram, new components added vs previous phase, cost/complexity delta, what problems are solved and what problems remain.

### 3. Why X not Y

For every non-obvious design decision, include an explicit **「為什麼選 X 不選 Y」comparison table**. Cover at least 4–6 decisions per post. Standard format:

```
選擇        選 X 的理由                   不選 Y 的理由
──────────────────────────────────────────────────────
Redis       < 1ms 延遲，原生 TTL 支援      DB：連接開銷大，無原生 TTL
vs DB       Cluster 模式高可用             Memcached：無持久化，資料結構少
```

Always include the "flip condition": when does Y become the right choice instead?

### 4. Content depth and completeness

- **Concrete numbers throughout**: latency in ms, cost in $, error rates in %, scale in QPS/MAU/users
- **Annotate every tradeoff**: state explicitly when a design decision changes (e.g., "below 100 QPS, X is fine; above that, Y is necessary")
- **Code snippets**: only for non-obvious implementations; never boilerplate
- **Symptom-to-diagnosis chains**: show what signal you'd see in Traces/Metrics/Logs, not just theory
- **Minimum 600 lines per post; target 700–900**
- Section numbering: use 一, 二, 三 … 十 (Chinese numerals); do not exceed 10 sections
- Do **not** include a model-answer section under any heading (面試答題要點, 面試回答完整示範,
  範例回答, 最想聽到) — dropped from the standard format. A one-line 面試一句話 (Killer Phrase) or
  a 快速複習卡 is fine; a full worked answer is not. If a post needs an answer guide, use a
  ≤ 6-bullet 答題骨架 that references section numbers instead of restating them.

### 5. Standard section order

1. 一、核心問題/為什麼（establish the tension)
2. 二、三個演進階段（phase-based architecture with diagrams)
3. 三–七、Deep dives on each major design area
4. 八 or 九、為什麼選 X 不選 Y（consolidated decision table)
5. 十、系統效應（before/after comparison table with numbers)
6. Series navigation links

### 6. Style rules

- **No mention of "Google"** anywhere in the generated content or tags. **This rule applies ONLY to interview-prep posts** — `fde-interview-guide-*`, `fde-core-concept-*`, and any other post tagged `"Interview"`. `scripts/review_posts.py` warns on exactly that set (file prefix or `Interview` tag). Non-interview posts (general tech tutorials, the ai-eng-from-scratch curriculum, stock analysis, etc.) may freely mention Google and its products.
- The rule is about the **brand name** ("Google", "Google Cloud", "Google FDE / Google 職位"),
  not vendor neutrality: product nouns such as Vertex AI, Gemini, ADK or BigQuery are allowed.
  The checker reports how many lines match and where the first one is.
- Tags: use `"Cloud"` instead of `"Google"`; always include `"RKK"`, `"Interview"` and the series
  tag `"fde-interview-guide"` (the Series menu points at that tag)
- readTime: set based on line count — 500 lines ≈ 18 min, 700 lines ≈ 23 min, 900 lines ≈ 28 min
- Opening quote: 4-line contrast (what most people do vs what the right answer is)
- 面試情境: a single interviewer question that is specific, scenario-based, and requires architecture judgment

---

## AI 工程從零開始 series (`ai-eng-from-scratch-phase{N}-part{M}-*-zh.md`)

Traditional-Chinese engineering curriculum, 43 posts across 19 phases. Full plan, per-phase
inventory, and quality checklist: [`AI_ENG_FROM_SCRATCH_PLAN.md`](AI_ENG_FROM_SCRATCH_PLAN.md).

**This is NOT an interview-prep series.** It teaches AI engineering; it is not a study guide.
Consequences for generation:

- Do **not** add a **十、面試答題要點** (model interview answer) section. It was removed from all
  43 existing posts; the section order now ends at **十、系列導航**.
- Do not describe posts as interview material in the front-matter `description`.
- Tags: keep `"RKK"`; do not add `"Interview"`.

The **interview-prep format is not imposed on this series.** 「三個演進階段」 and the 4–6
「為什麼選 X 不選 Y」 decision tables are interview-answer scaffolding (see the fde rules above);
in a curriculum they produce padding when the lesson has no scale cliff or no real alternative to
weigh. Use either only when the topic genuinely has one, and never to hit a count. What does carry
over: 2–4 ASCII/Mermaid diagrams that show mechanism, concrete numbers with their assumptions,
section numbering in Chinese numerals capped at 十, the `"RKK"` tag, and series nav links at the
bottom. Length follows the lesson (roughly 400–900 lines); do not pad to a floor. The "no Google"
rule does **not** apply here. `scripts/review_posts.py` checks this series for diagrams, the
section cap, the leftover 面試答題要點 section and tags — not for phases, decision tables or a
line-count floor.

---

## Stock 10-K deep-dive posts (`*-10k-deep-dive-zh.md`)

Traditional-Chinese, institutional-grade digests of SEC 10-K filings, titled
`<公司> (<TICKER>) <FY> 10-K 深度解析` (e.g. `content/posts/meta-2025-10k-deep-dive-zh.md`).
Generated with the InvestSkill `10k-digest` skill (`.claude/skills/10k-digest/`) from local PDFs at
`../finance_data/10-k/<TICKER>/<TICKER>_<FILINGYEAR>_10-K.pdf`.

**Full reproducible process — read this before generating one:** [`docs/10K_DEEP_DIVE_WORKFLOW.md`](docs/10K_DEEP_DIVE_WORKFLOW.md).

Quick reminders: the filename year is the *filing* year — read the real fiscal year off the cover.
These are **finance posts, so the "no Google" rule above does NOT apply**. ~20 sections, 450–600
lines, honest per-company signal (not uniformly bullish). Verify a post via the `public/` output
after `hugo --gc --minify`, not just the exit code (note that Hugo ≥ 0.128 silently ignores the
deprecated `paginate` key in `hugo.toml` and falls back to 10 items per page, so local pagination
differs from the CI build on 0.124.1). For many companies, fan out one
subagent per company and make a single batch commit; skip GOOG as a duplicate of Alphabet's GOOGL 10-K.
