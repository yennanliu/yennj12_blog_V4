---
title: "AI Coding Interview Prep - Part 3 - Working with LLMs"
date: 2026-12-02T11:00:00+08:00
draft: false
description: "The working loop for coding with an AI: what context to give, how big a task to hand over, when to take the keyboard back, and how to use AI in a live interview."
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "LLM", "Prompt Engineering", "Context Engineering", "AI Agents"]
authors: ["yen"]
readTime: "11 min"
weight: 3
series: ["ai-coding-interview-prep"]
---

> Most people use an AI assistant like a vending machine: type a wish, take what comes out, type again.
> That works for small things and falls apart on anything with real context.
> Strong engineers run it like pairing with a fast, well-read colleague who has no memory and no stake in the outcome:
> they own the context, the task size and the verification, and let the model do the drafting.

[Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output/) explained what LLM output
is. [Part 2](/posts/ai-coding-interview-prep-part2-checking-output-quality/) explained how to check
it. This part covers the work in between: **how to collaborate with the model so that there is
less to fix.**

The thesis: **the quality of AI output is mostly decided before generation, by three things you
control: the context you give, the size of the task, and whether the model can check its own
work.** Clever wording matters much less than any of these.

---

## 1. Split the roles

Before tactics, settle who does what. Most frustration with AI coding comes from handing the model
a job it is bad at, or keeping a job it is good at.

| You own | The model is good at |
|---|---|
| What problem to solve, and why | Drafting code for a well-defined step |
| Which context is relevant | Reading a lot of code quickly and summarising it |
| Breaking work into reviewable steps | Boilerplate, glue code, test scaffolding |
| Deciding what "done" means | Proposing options and tradeoffs to react to |
| Final review and accountability | Explaining unfamiliar code or errors |

The model has no stake in the outcome and no memory between sessions except what you give it. It
will not notice that the requirement itself is wrong unless you ask. Responsibility stays with
you, which is also the line interviewers want to hear: *"I own every line I submit."*

---

## 2. The working loop: explore, plan, implement, verify

Jumping straight to "write the code" is the most common mistake. A loop with explicit stages
catches wrong assumptions while they are still cheap to fix.

```mermaid
flowchart LR
    E[Explore<br/>read code, ask questions] --> P[Plan<br/>steps + files + tests]
    P -->|you approve| I[Implement<br/>one step at a time]
    I --> V[Verify<br/>run tests, read diff]
    V -->|pass| C[Commit<br/>checkpoint]
    V -->|fail| I
    C -->|next step| I
    P -->|plan is wrong| E
```

*What to notice: there are two points where you step in, approving the plan and reviewing each
verified step. A wrong assumption caught at the plan stage costs one message; caught after
implementation it costs a rewrite.*

**Explore.** Ask the model to read the relevant code and explain how the current behaviour works
*before* changing anything. Tell it explicitly not to write code yet. If its explanation is wrong,
you have found a context gap for free.

**Plan.** Ask for a short plan: which files change, in what order, and which tests prove each
step. Read it like a design review. This is the cheapest place to correct the approach.

**Implement.** One step at a time, each producing a diff small enough to review in a few minutes.

**Verify.** Run the checks from Part 2: types, tests, the diff. Ideally the model runs them itself
(Section 5) and you read the output.

**Commit.** Make a checkpoint after each verified step. If a later step goes wrong, you roll back
to a known-good state instead of untangling a large mixed diff.

---

## 3. Context: what to give, what to leave out

The model only knows your project through its context window. Good context is **relevant,
specific and current**, not maximal.

### What to give

- **The exact error**: the full stack trace and command output, pasted verbatim. A paraphrase
  like "it crashes on login" throws away the line numbers the model needs.
- **The files that matter**: the function being changed, its callers, the types it uses, and an
  existing test as a style example.
- **Constraints**: language and library versions, "no new dependencies", "must stay backward
  compatible with v2 clients", performance budgets.
- **The why**: "we're adding this because support tickets about duplicate charges doubled". The
  reason lets the model make sensible choices the instructions did not cover.
- **What done looks like**: the tests that should pass, or the command whose output should change.

### What to leave out

- **Entire repositories pasted in.** More text dilutes attention. Long-context research (Part 1)
  found that information in the middle of a long input is used less reliably than information at
  the start or end.
- **Stale conversation.** A long session carries every abandoned approach. The model may pick a
  rejected idea back up, or contradict a constraint you set long ago.

### Context budget

Picture the context window as a budget. In long agent sessions, more of it goes to accumulated
tool output than to anything you wrote.

```
 Context window (illustrative, long agent session)
 ┌──────────────────────────────────────────────────────────────────────┐
 │▓▓▓│░░░░░░│████████████████████████████████████████│▒▒▒▒▒▒▒│          │
 └──────────────────────────────────────────────────────────────────────┘
  sys  task   tool output: file reads, test logs, earlier attempts   now  free
  rules spec
```

*What to notice: your task spec is a small slice that gets further from the end as the session
grows. That is why long sessions "forget" instructions.*

Practical habits that follow:

- **Start fresh for new tasks.** One task per session is a good default.
- **Reset with a summary.** When a session is going in circles, ask for a short summary of what
  was learned and what was decided, start a new session, and paste the summary in.
- **Keep durable rules in a project instruction file.** Most coding agents read a file at the repo
  root on every session (for example `CLAUDE.md` or `AGENTS.md`, depending on the tool). Put build
  commands, test commands and conventions there once, instead of repeating them in every prompt.
  Keep it short and current. A long, stale instruction file costs context on every request.

See [the context window deep dive](/posts/claude-code-context-window-deep-dive-zh/) for how one
agent manages this in practice.

---

## 4. Task size: one reviewable diff

How much should one request ask for? A useful rule: **one request should produce one diff you
can review properly in one sitting.**

| Task size | Typical result | Why |
|---|---|---|
| "Rename this variable" | Fine, but faster by hand or with an IDE refactor | Overhead exceeds value |
| "Add input validation to this endpoint, with tests" | Usually good | Clear scope, clear check |
| "Implement the export feature" | Mixed | Many hidden decisions the model guesses at |
| "Refactor the billing module" | Often poor | Unbounded scope, hard to review, easy to break things quietly |

When a task is too big, **decompose it before asking**: data model, then storage, then API, then
UI, each with its own tests. Or ask the model to propose the decomposition, then review it (that
is the Plan stage again).

The right size grows with the tooling around the model. An agent that can run the full test suite
and has a precise spec (Part 5) can take on a bigger task than a chat window can, because more of
the checking happens automatically.

---

## 5. Let the model check its own work, with real tools

Part 2's main point was that executed checks beat reading. The same holds when the model is
working: **a model that can run the tests corrects many of its own mistakes before you see
them.** A model that can only reread its code mostly cannot.

Research supports this. "Large Language Models Cannot Self-Correct Reasoning Yet" (Huang et al.,
2023) found that asking a model to review its own answer, without new information, often did not
help and sometimes made answers worse. Feedback from outside the model, such as a test failure,
a compiler error or a tool result, is what makes self-correction work.

In practice:

- Give the agent the **exact commands** to run: `make test`, `npm run typecheck`,
  `pytest tests/billing -x`.
- Ask for **test-first** on bug fixes: write a test that reproduces the bug, confirm it fails,
  then fix the code and confirm it passes. The failing test proves the bug is understood.
- Make **"run the full suite and show me the output"** the last step of every task, so the
  final report contains evidence rather than claims.

---

## 6. Prompt patterns that consistently help

None of these are tricks. Each one adds information or adds a check.

| Pattern | Example | Why it helps |
|---|---|---|
| Ask before acting | "Before writing code, list anything ambiguous and ask me." | Surfaces guesses as questions |
| Plan first | "Propose a plan: files, steps, tests. Don't edit yet." | Cheap point to correct direction |
| Show an example | "Follow the pattern in `handlers/orders.py`." | Style and conventions from real code |
| Constrain the output | "Only change `rate_limit.py` and its test." | Prevents scope creep |
| Ask for options | "Give two approaches with tradeoffs; recommend one." | Avoids anchoring on the first idea |
| Ask a neutral question | "Is the cache the bottleneck? Show evidence either way." | Counters the tendency to agree with you |

And some that add little: role-play preambles ("you are a world-class engineer"), threats or
all-caps urgency, and very long lists of generic rules ("write clean, maintainable code"). Spend
those words on context instead.

---

## 7. When to take the keyboard back

Not every problem is worth delegating, and some sessions are not worth continuing.

```
 Is the model making progress?
        │
        ├── Yes ──▶ continue the loop
        │
        └── No: same kind of mistake twice?
                 │
                 ├── Missing context?   ──▶ add the file / error / constraint
                 ├── Task too big?      ──▶ split it, restart in a fresh session
                 ├── Going in circles?  ──▶ summarise, reset the session
                 └── You know the fix   ──▶ write it yourself (often 2 min vs 20)
```

*What to notice: "rephrase the same request" is not on the list. If two corrections have not
worked, the problem is usually the input, not the wording (Part 4 goes deeper).*

Also write it yourself when the change is small and precise, when it is in code you know far
better than the model can from its context, or when explaining it would take longer than doing it.

---

## 8. Using AI in a live coding interview

If the interview allows an assistant, the interviewer is watching how you *direct* it. A
structure for a 45-minute round:

| Time | You do | AI does |
|---|---|---|
| 0–8 min | Clarify requirements with the interviewer; state edge cases and test cases | Nothing yet |
| 8–12 min | Outline the approach and data structures out loud | Optionally: sanity-check the approach |
| 12–30 min | Direct implementation in small steps; read every line it produces | Drafts code step by step |
| 30–38 min | Run your test cases; diagnose failures out loud | Helps with fixes you have diagnosed |
| 38–45 min | Discuss complexity, risks, what you'd add with more time | Nothing |

Behaviours that read well:

- **You think first, the tool types.** Never paste the problem statement in before you have
  understood it yourself.
- **You read everything.** If you accept a line you cannot explain and the interviewer asks
  about it, it costs you.
- **You catch its mistakes out loud.** "It used a list here; lookups are O(n), so I'll switch to a
  set." Catching a mistake is a stronger signal than the AI never making one.
- **You narrate decisions**: why this structure, why this test, why you rejected a suggestion.

Behaviours that read badly: long silent stretches of prompting, accepting a large block without
reading it, and being unable to explain your own submission.

---

## 9. Practice questions

**Q1. "Walk me through how you'd use an AI agent to fix a bug in an unfamiliar codebase."**
Explore first: have it read the relevant code and explain the current behaviour, and check that
explanation. Then reproduce: write a failing test. Then plan the fix, implement it, and run the
full suite. Point out the two places you step in (approving the plan, reviewing the diff) and that
the failing test is evidence that the bug was understood.

**Q2. "A session has been going for two hours and the model keeps reintroducing a bug you
fixed. Why, and what do you do?"**
Context: the fix and the constraint are buried in a long history, possibly compressed away, and
earlier failed attempts are still in view. Ask for a summary of decisions, start a fresh session
with that summary, and add a test that locks in the fix so any regression fails right away.

**Q3. "What would you put in a project instruction file for a coding agent?"**
Build, test and lint commands; project structure in a few lines; conventions that are not obvious
from the code; things never to do (edit generated files, touch migrations without asking). Keep it
short, and explain that it costs context on every request.

**Q4. "When is it faster not to use AI?"**
Small precise edits, code you know deeply, problems where explaining the context takes longer than
writing the fix, and debugging where you already have a strong hypothesis to test.

**Q5. "How do you stop an agent from making unrelated changes?"**
Constrain scope in the request (files and boundaries), keep tasks small, review the file list
before the content, and revert anything outside scope instead of accepting it because it looks
harmless.

---

## Summary

- **Split the roles**: you own the problem, the context, the decomposition and the final review;
  the model drafts.
- Run the loop **explore → plan → implement → verify → commit**, and step in at the plan and at
  every verified diff.
- Give **relevant, specific, current** context (exact errors, the right files, constraints, the
  why), and reset long sessions with a summary.
- Size tasks to **one reviewable diff**, and let the model **run real checks**, because external
  feedback is what makes self-correction work.
- In an interview, **think first, read everything, narrate your decisions**, and catch the model's
  mistakes out loud.

Part 4 covers what to do when the output is still not good enough: how to find which input failed
and improve it systematically.

---

### Series navigation

- [Part 1 - Understanding LLM Output](/posts/ai-coding-interview-prep-part1-understanding-llm-output/)
- [Part 2 - Checking Output Quality](/posts/ai-coding-interview-prep-part2-checking-output-quality/)
- **Part 3 - Working with LLMs** (you are here)
- [Part 4 - Improving Results](/posts/ai-coding-interview-prep-part4-improving-results/)
- [Part 5 - Writing Specs for Agents](/posts/ai-coding-interview-prep-part5-specs-for-agents/)

Related: [Claude Code development workflow](/posts/claude-code-development-workflow-zh/)
