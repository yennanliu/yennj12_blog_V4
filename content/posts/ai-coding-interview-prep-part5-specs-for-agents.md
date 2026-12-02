---
title: "AI Coding Interview Prep - Part 5 - Writing Specs for Agents"
date: 2026-12-02T13:00:00+08:00
draft: false
description: "How to write a spec a coding agent can work from and check itself against: goal, boundaries, acceptance checks it can run, and when to stop and ask."
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "AI Agents", "Spec Writing", "Requirements", "LLM"]
authors: ["yen"]
readTime: "12 min"
weight: 5
series: ["ai-coding-interview-prep"]
---

> Most people hand an agent a one-line ticket and review whatever comes back.
> Every question the ticket leaves open, the agent answers by guessing, and it does not tell you which ones it guessed.
> Strong engineers hand over a contract: the goal, the boundaries, the checks that define done,
> and the conditions under which the agent should stop and ask.

The previous parts built up to this one. [Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output/)
showed that a model fills gaps with plausible guesses. [Part 3](/posts/ai-coding-interview-prep-part3-working-with-llms/)
showed that context and task size decide most of the quality. [Part 4](/posts/ai-coding-interview-prep-part4-improving-results/)
named "ambiguous spec" as a top cause of bad output. A spec is where you fix all three before the
agent starts.

The thesis: **a good agent spec is a contract the agent can check itself against: a clear goal,
explicit boundaries, acceptance criteria it can run, and stop conditions. Any ambiguity left in
the spec comes back as code you have to review and redo.**

---

## 1. Why specs matter more with agents

In a chat, a wrong guess shows up one reply later and costs one correction. An agent may work for
20 minutes and 40 tool calls on top of a wrong guess before you see anything.

```
 Ambiguity in the request
          │
          ▼
 ┌──────────────────┐  CHAT: 1 reply, you correct it at once
 │ Model guesses    │        cost: 1 message
 └────────┬─────────┘
          │            AGENT: guess → plan → edits in 9 files
          │                   → tests written to match the guess
          ▼                   → "all tests pass" summary
 ┌──────────────────┐        cost: re-review + redo
 │ Output looks     │
 │ finished         │  The tests confirm the guess, so the wrong
 └──────────────────┘  behaviour arrives looking verified.
```

*What to notice: the worst part is the last box. An agent that writes tests for its own wrong
assumption gives you passing tests that confirm the wrong behaviour (Part 2, Section 5).*

The cost of a wrong guess grows with **autonomy × ambiguity**. You usually want the autonomy, so
you have to reduce the ambiguity, and the spec is where you do it.

---

## 2. Anatomy of a spec

A good spec answers the questions the agent would otherwise guess at. Eight sections cover almost
every task. Small tasks need a line or two per section; large ones need more.

| Section | Answers | Bad (agent guesses) | Good (agent knows) |
|---|---|---|---|
| **Goal** | What outcome, and why? | "Add rate limiting" | "Stop one API key from exhausting DB connections; incident on 11-20" |
| **Context** | What exists that it must use? | (nothing) | "Redis client in `infra/cache.py`; middleware pattern in `api/middleware/auth.py`" |
| **Scope** | Which files may change? | (implied: anything) | "`api/middleware/`, `config/`, tests. Nothing else." |
| **Non-goals** | What not to do, even if it seems helpful? | (nothing) | "No per-user limits; don't change response bodies" |
| **Constraints** | Versions, performance, compatibility | "Make it fast" | "Adds < 2 ms p99; Python 3.12; no new dependencies" |
| **Acceptance criteria** | How do we know it's done? | "Works correctly" | "101st request in 60 s returns 429 with `Retry-After`" |
| **Verification** | Which commands prove it? | (nothing) | "`make test`, `make typecheck`, `make lint` all pass; show output" |
| **Stop conditions** | When to stop and ask instead of guessing | (nothing) | "If a schema change is needed, or a criterion seems wrong, stop and ask" |

Two of these do most of the work:

- **Acceptance criteria** turn "done" from an opinion into something checkable. If the agent can
  run a check, it can correct itself (Part 3, Section 5).
- **Stop conditions** give the agent permission not to guess. Without them, agents tend to push
  through ambiguity, because finishing the task is what they were asked to do.

---

## 3. Writing acceptance criteria an agent can check

The test for a criterion: **could two people, or the agent and you, disagree about whether it is
met?** If so, rewrite it.

| Vague | Checkable |
|---|---|
| "Handle errors gracefully" | "On Redis timeout (> 50 ms), log a warning and allow the request (fail open)" |
| "Should be performant" | "p99 added latency < 2 ms in `bench/rate_limit_bench.py` at 1,000 req/s" |
| "Good test coverage" | "Tests cover: under limit, at limit, over limit, window reset, Redis down" |
| "Don't break anything" | "Full `make test` passes; no existing test modified" |
| "Clean code" | "`make lint` and `make typecheck` pass with no new ignores" |

A format that works well is **Given / When / Then**, because it maps directly onto a test:

```
Given an API key that has made 100 requests in the current 60 s window
When  it makes another request
Then  the response is 429
 and  Retry-After = whole seconds until the window resets
 and  the request never reaches the handler
```

Write the **edge cases into the criteria yourself**: the empty case, the boundary, the failure of a
dependency. That is where models fill in plausible defaults, so it is where your decisions matter
most.

---

## 4. A complete worked example

Here is a full spec for a realistic task, sized for one agent session. Note how short each section
is. Precision matters more than length.

```markdown
# Spec: Per-API-key rate limiting

## Goal
Stop a single API key from exhausting DB connections. On 2026-11-20 one key sent
~4,000 req/min and caused a 12-minute partial outage. Limit each key to
100 requests per 60 s window, shared across all replicas.

## Context
- 12 API replicas behind a load balancer → the limit must be shared,
  not in-process.
- Use the existing Redis client: `infra/cache.py` (`get_redis()`).
- Follow the middleware pattern in `api/middleware/auth.py`.
- API key is available as `request.state.api_key` after auth middleware runs.

## Scope
May change: `api/middleware/` (new file), `api/app.py` (register middleware),
`config/settings.py`, `tests/middleware/`.
Must not change: anything else.

## Non-goals
- No per-user or per-endpoint limits.
- No changes to response bodies of existing endpoints.
- No admin UI for limits.

## Constraints
- Python 3.12, FastAPI as already pinned. No new dependencies.
- Added latency < 2 ms p99 (Redis is in-region; round trip ~0.5 ms).
- Limit and window configurable via settings; defaults 100 / 60 s.

## Acceptance criteria
1. Requests 1–100 in a window succeed as before.
2. Request 101 returns 429 with header `Retry-After: <seconds until reset>`;
   the handler is not called.
3. Counts are shared across replicas (test with two app instances on one Redis).
4. Window resets: after 60 s, requests succeed again.
5. If Redis errors or exceeds 50 ms: allow the request, log a WARNING with the
   key's ID (never the key itself). Fail open.
6. Requests without an API key are unaffected (auth middleware handles them).

## Verification
Run and include the output in your final report:
- `make test`  (full suite, not a subset)
- `make typecheck`
- `make lint`
- `python bench/rate_limit_bench.py`  (report p99 added latency)

## Stop and ask if
- Meeting a criterion seems to need a change outside Scope.
- Two criteria conflict, or one seems wrong.
- The Redis client lacks an operation you need.
Do not work around these by changing scope or weakening a test.

## Plan first
Before editing, reply with: the algorithm you'll use (fixed vs sliding window
and why), files you'll touch, and the test list. Wait for approval.
```

What this spec settles that a one-line ticket leaves open:

- **In-process vs shared**: the 12-replica fact rules out the dictionary-cache mistake from Part 4.
- **Fail open vs fail closed**: a business decision the model should not make for you. Here,
  availability wins over strictness. A payments API might choose the opposite.
- **Logging**: "never the key itself" prevents a secrets-in-logs mistake that plausible code makes
  often.
- **Algorithm choice**: left open on purpose, but the agent must explain its choice in the plan.
  "Fixed vs sliding window" is a real tradeoff (a fixed window allows up to 2× the limit across a
  window boundary), so you want to see the agent's reasoning before it builds anything.

---

## 5. The spec's place in the workflow

A spec is not a document you write once and throw over a wall. It sits in a loop with the plan
and the review.

```mermaid
sequenceDiagram
    participant You
    participant Agent
    You->>Agent: Spec (goal, scope, criteria, stop conditions)
    Agent->>You: Plan + questions + assumptions
    You->>Agent: Answers, plan approved (spec updated)
    loop Each step
        Agent->>Agent: Edit, run checks, fix failures
    end
    Agent->>You: Diff + check output + criteria status
    You->>You: Review against spec, criterion by criterion
    alt Criterion unmet or out of scope
        You->>Agent: Point to the criterion, not a rewording
    else All met
        You->>You: Merge; fold lessons into instruction file
    end
```

*What to notice: questions come back before any code, and your review checks against the spec's
criteria rather than "does this look OK?". When something is wrong, you point at the criterion
that failed, which is more precise than describing the problem again.*

Two habits make this work:

- **Ask for a criteria checklist in the final report**: each criterion, met or not, and the
  evidence (the test name or command output). That makes the review mechanical where it can be.
- **Update the spec when the plan changes it.** If you agree to a different algorithm during
  planning, write it into the spec. A spec that no longer matches the work misleads the next
  reviewer.

---

## 6. Splitting work across several agents

When several agents work in parallel, the spec also has to keep them from colliding. The rule:
**split along interfaces, define the interface first, and give each agent separate files.**

```
                 ┌──────────────────────────────────────┐
                 │ Shared contract (written FIRST, by   │
                 │ you): API schema, types, events      │
                 └───┬───────────────┬──────────────┬───┘
                     │               │              │
          ┌──────────▼────┐  ┌───────▼───────┐  ┌───▼───────────┐
          │ Agent A       │  │ Agent B       │  │ Agent C       │
          │ backend/      │  │ frontend/     │  │ tests/e2e/    │
          │ implements    │  │ consumes      │  │ tests the     │
          │ the contract  │  │ the contract  │  │ contract      │
          └──────────┬────┘  └───────┬───────┘  └───┬───────────┘
                     │ separate branches / worktrees│
                     └───────────────┬──────────────┘
                                     ▼
                 ┌──────────────────────────────────────┐
                 │ Integrate: contract tests must pass  │
                 └──────────────────────────────────────┘
```

*What to notice: no two agents own the same file, and the contract is fixed before any of them
start. If an agent needs to change the contract, that is a stop condition: it comes back to you.*

Parallel agents fail in predictable ways: two agents editing the same file, each assuming a
different version of a shared type, or one changing a shared interface and breaking the others
quietly. Separate file ownership, a frozen contract, and an isolated workspace per agent (a
separate branch or git worktree) prevent most of these.

Parallelism has a cost: every extra agent is another diff to review. Two or three well-specified
agents usually beat ten loosely-specified ones, because your review time is the bottleneck.

---

## 7. Spec anti-patterns

| Anti-pattern | What happens | Fix |
|---|---|---|
| The one-liner | Agent guesses every decision | Use the eight sections, even briefly |
| The novel | 3,000 words; the key constraint is in paragraph 14 | Keep it short; put must-knows in Constraints |
| Solution instead of goal | "Add a Redis INCR in auth.py" with no why | State the goal; the agent may know a better way |
| Adjectives as criteria | "Robust, scalable, clean" | Rewrite each as a check that can pass or fail |
| No non-goals | Helpful extra features nobody asked for | List what is out of scope |
| No stop conditions | Agent works around a blocker by widening scope | Say when to stop and ask |
| Spec drifts from work | Reviewer checks against outdated criteria | Update the spec when decisions change |

---

## 8. Specs in an interview

Spec writing shows up in interviews more and more, sometimes directly ("Write the task you would
give an agent to build X") and often indirectly, in how you clarify a problem before coding. Both
test the same skill: **turning a vague request into decisions and checks.**

A quick way to structure your answer, which works for both:

1. **Restate the goal and the why** in one sentence, and confirm it with the interviewer.
2. **Name the decisions that cannot be guessed**: fail open or closed, consistency vs latency,
   which edge cases matter, and ask about each.
3. **Write acceptance criteria** as Given/When/Then, including two or three edge cases.
4. **Set boundaries**: scope, non-goals, constraints.
5. **Say how you would verify the result**, and what would make you stop the agent and step in.

Interviewers notice when a candidate asks about fail-open vs fail-closed or about multi-replica
state without being prompted. Those are the questions an agent will not ask on its own.

---

## 9. Practice questions

**Q1. "Write the instructions you'd give an agent to add CSV export to the orders page."**
Use the eight sections. Raise the decisions: which columns, date format and time zone, maximum row
count (stream vs load into memory), permission checks (can this user see these orders?), filename,
encoding for non-ASCII names. Give acceptance criteria for an empty result, 100,000 rows, and an
unauthorised user. Add a stop condition for schema changes.

**Q2. "The agent delivered code that passes every test but isn't what you wanted. Whose fault is
it, and what changes?"**
Mostly the spec's: the tests encoded the agent's interpretation, so the criteria were not precise
enough to rule it out. Fix it by writing criteria with explicit values and edge cases, asking for
a plan and assumptions before code, and reviewing the tests against the spec.

**Q3. "How detailed should a spec be?"**
Detailed in proportion to the cost of a wrong guess and the length of time the agent runs
unattended. A ten-minute, low-risk change needs a few lines. A multi-hour change touching data or
security needs every section. The test is whether a competent new teammate could build the right
thing from it without asking you anything.

**Q4. "How would you run three agents on one feature without them conflicting?"**
Define the shared contract first, assign each agent separate files and a separate workspace, make
contract changes a stop condition, and integrate behind contract tests. Note that review capacity,
not agent count, sets the pace.

**Q5. "Should the spec tell the agent *how* to implement it?"**
Usually no. State the goal and the constraints and leave the how open, but ask for the approach in
the plan so you can review it. Specify the how only where it is a real constraint, such as an
existing client that must be used or a library that is not allowed.

---

## Summary

- With agents, the cost of a wrong guess is **autonomy × ambiguity**. You want the autonomy, so cut
  the ambiguity in the spec.
- A spec has eight parts: **goal, context, scope, non-goals, constraints, acceptance criteria,
  verification, stop conditions**. Criteria and stop conditions matter most.
- Write criteria that **cannot be disagreed about**: Given/When/Then, real values, the edge cases
  decided by you.
- Run the spec in a loop: **plan and questions before code, a criteria checklist with evidence
  after**, and keep the spec in sync with decisions.
- For parallel agents, **freeze the contract first and give each agent its own files**.

### Series wrap-up

Across the five parts, one idea repeats: **the model drafts, and you own the evidence.**

| Part | The skill | One-line version |
|---|---|---|
| 1 | Understand the output | Fluent is not correct; sort claims from evidence |
| 2 | Check quality | Climb the verification ladder as far as the blast radius says |
| 3 | Work with the model | Own context, task size and checks; let it draft |
| 4 | Improve results | Diagnose which input failed; make fixes durable |
| 5 | Write specs | Give the agent a contract it can check itself against |

---

### Series navigation

- [Part 1 - Understanding LLM Output](/posts/ai-coding-interview-prep-part1-understanding-llm-output/)
- [Part 2 - Checking Output Quality](/posts/ai-coding-interview-prep-part2-checking-output-quality/)
- [Part 3 - Working with LLMs](/posts/ai-coding-interview-prep-part3-working-with-llms/)
- [Part 4 - Improving Results](/posts/ai-coding-interview-prep-part4-improving-results/)
- **Part 5 - Writing Specs for Agents** (you are here)
