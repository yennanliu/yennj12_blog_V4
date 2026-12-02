---
title: "AI Coding Interview Prep - Part 4 - Improving Results"
date: 2026-12-02T12:00:00+08:00
draft: false
description: "When AI output is bad, find which input failed (context, spec, task size, feedback or model) before rewording the prompt, then make the fix stick."
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "LLM", "Prompt Engineering", "Evals", "Debugging"]
authors: ["yen"]
readTime: "10 min"
weight: 4
series: ["ai-coding-interview-prep"]
---

> When the output is bad, most people reword the prompt, add "please be careful", and try again.
> Sometimes it works, and nobody knows why, so it breaks again next week.
> Strong engineers treat a bad output like a failing test: find which input caused it,
> change that one thing, check the result, and make the fix permanent.

[Part 3](/posts/ai-coding-interview-prep-part3-working-with-llms/) covered how to set up the work
so the model produces good output. This part covers what to do when it still does not.

The thesis: **most "the model is bad at this" problems are really missing context, an ambiguous
spec, a task that is too big, or a missing check. Diagnose which one before rewording anything,
and put the fix somewhere durable (a test, a rule, an example) so it does not have to be
rediscovered.**

---

## 1. Why rewording is a weak first move

Rewording changes the input without a theory of why the output was wrong. Because generation is
non-deterministic (Part 1), a reworded prompt can produce a better answer by chance. You then
credit the new wording, keep it, and see the same failure next week.

A better approach is the one you would use for any bug: **form a hypothesis about the cause, change
one thing, and observe.**

---

## 2. Diagnose: which input failed?

Almost every bad output traces back to one of five causes. They are listed in the order you
should check them, roughly from most to least common and from cheapest to most expensive to fix.

```mermaid
flowchart TD
    A[Bad output] --> B{Did it use facts about<br/>your code that are wrong?}
    B -->|yes| C[Missing context<br/>→ add files, errors, versions]
    B -->|no| D{Could a competent human<br/>read the request two ways?}
    D -->|yes| E[Ambiguous spec<br/>→ state goal, constraints, done]
    D -->|no| F{Is the task more than<br/>one reviewable diff?}
    F -->|yes| G[Task too big<br/>→ decompose]
    F -->|no| H{Could it run anything<br/>to check its work?}
    H -->|no| I[No feedback loop<br/>→ give it tests / tools]
    H -->|yes| J[Model limit<br/>→ stronger model, more reasoning,<br/>or do it yourself]
```

*What to notice: "the model isn't capable enough" is the last box, not the first. It is the right
diagnosis sometimes, but only after the cheaper causes are ruled out.*

How each cause shows up:

| Cause | Typical symptom | Quick test |
|---|---|---|
| Missing context | Invents a helper that already exists; wrong method names; ignores a convention | Ask "which file did you base this on?" |
| Ambiguous spec | A reasonable solution to a *different* problem | Ask it to restate the requirement in its own words |
| Task too big | Starts well, then quality drops; placeholders; forgets earlier parts | Does a smaller slice come out right? |
| No feedback loop | Code that does not run; errors a compiler would catch | Did it run anything? Read the transcript |
| Model limit | Fails even on a small, clear, well-contextualised slice with tests | Try a stronger model or more reasoning on the same slice |

**Example.** You ask an agent to "add caching to the product lookup" and it adds an in-process
dictionary. Your service runs as 12 replicas, so each has its own cache and invalidation does not
work across them. Rewording ("add *good* caching") will not reliably fix this. The diagnosis is
**missing context**: the model did not know about the replicas or about the Redis cluster you
already run. Add one line: "We run 12 replicas behind a load balancer; use the existing Redis
client in `infra/cache.py`, with invalidation on product update." The output changes because the
input now contains the fact that matters.

---

## 3. Fixes that work, by cause

### Missing context

- Include the **definition** of every type and function the change touches, not just its name.
- Include **one existing example** of the pattern you want ("write it like `OrderHandler`").
- State **versions** explicitly: "Pydantic v2", "React 18", "Python 3.12".
- For libraries newer than the model's knowledge, paste the **relevant docs section** or point an
  agent at the docs. Retrieval beats recall for anything recent.

### Ambiguous spec

- Write down **what done means** as checks, not adjectives: "returns HTTP 429 after 100 requests
  per minute per API key", not "add sensible rate limiting".
- State **non-goals**: "do not change the public response format".
- Ask the model to **list its assumptions** before writing code, and correct them.

Part 5 turns this into a full spec format.

### Task too big

- Split by **layer** (schema → repository → service → API → UI) or by **behaviour** (happy path →
  validation → error handling → edge cases).
- Each slice gets its own tests and its own commit.
- If quality drops late in a long session, **reset** with a summary (Part 3) rather than pushing on.

### No feedback loop

- Give the exact **test, type check and lint commands**.
- Ask for **a failing test before the fix**.
- Turn on **structured output** where the provider supports it (a JSON schema the response must
  match) so format errors are blocked rather than parsed around.

### Model limit

- Allow **more reasoning**: many current models have an extended thinking or reasoning-effort
  setting that helps on multi-step logic, at the cost of latency and tokens.
- Try a **stronger model** on that specific slice.
- Or **do that piece yourself** and delegate the rest. The goal is the result, not maximum use of
  AI.

---

## 4. Techniques with consistent payoff

These help across most tasks, because each one adds information or a check rather than pressure.

**Examples over descriptions (few-shot).** One or two real input→output examples define a format
or style more precisely than a paragraph describing it. Use varied examples. Three examples that
look alike teach the model to copy their surface features.

**Decomposition and chaining.** Split a complex job into steps whose outputs feed the next:
*extract requirements → design → implement → review*. Each step is easier, and you can inspect
and fix the intermediate outputs.

**Ask for structure.** For anything a program will read, request JSON matching a schema, or use the
provider's structured output feature. For review tasks, ask for findings as a list with file,
line, severity and evidence. That format is easier to verify than prose.

**Separate generation from critique.** Ask one session to write and a fresh session to review the
diff against the requirement. The reviewer has not seen the writer's reasoning, so it is less
likely to share its blind spots (Part 2, rung 7).

**Give it a way to fail loudly.** Tell the model what to do when it is unsure: "If the requirement
is ambiguous or a needed file is missing, stop and ask instead of guessing." Without that
permission, models tend to guess.

---

## 5. Improve systematically: treat prompts like code

For a one-off task, the diagnosis above is enough. For anything you run repeatedly, such as a
team's agent instructions, a code-review bot, or an LLM feature in your product, you need the
same discipline you apply to code: a test set, one change at a time, and a record.

```
 ┌───────────────┐    ┌──────────────────┐    ┌──────────────────┐
 │ Eval set      │───▶│ Baseline run     │───▶│ Score per        │
 │ 30–200 real   │    │ prompt v1,       │    │ criterion        │
 │ tasks incl.   │    │ model pinned     │    │ (pass rate,      │
 │ past failures │    └──────────────────┘    │ format, cost)    │
 └───────┬───────┘                            └────────┬─────────┘
         │                                             │
         │   ┌──────────────────────────────────┐      │
         └──▶│ Change ONE thing → prompt v2     │◀─────┘
             │ Re-run same set, compare scores  │
             └────────────────┬─────────────────┘
                              │ better beyond noise, nothing regressed?
                              ▼
             ┌──────────────────────────────────┐
             │ Ship v2, version it, log why     │
             └──────────────────────────────────┘
```

*What to notice: the eval set includes past failures. Every bug you fix becomes a case, so the same
bug cannot quietly come back.*

Practical rules:

- **Change one variable at a time**: prompt wording, examples, model, temperature or context
  strategy. Changing three at once tells you nothing about which one helped.
- **Watch for noise.** On 50 cases, one case is 2 points. Re-run or enlarge the set before claiming
  a 3-point gain.
- **Track cost and latency** next to quality. A change that adds 2 points but doubles tokens may
  not be worth it.
- **Version prompts in git** with the code that uses them, so a behaviour change has a commit to
  point at.

See Part 2, Section 6, for how to build the eval set and its graders.

---

## 6. Make the fix durable

A fix that lives only in your head, or in one chat session, gets rediscovered every week. Move it
somewhere that applies automatically next time:

| You learned that… | Put the fix in… |
|---|---|
| The model keeps using the old API client | Project instruction file: "Use `ApiClientV2`; `ApiClient` is deprecated" |
| It keeps forgetting to handle an empty list | A test that fails on empty input |
| It writes string-built SQL | A lint rule or security scanner in CI |
| It doesn't know your deploy process | A short doc or a reusable skill/command the agent can load |
| A prompt variant performs better | Version control, plus the eval case that proved it |

The order of preference is: **an automated check beats a written rule, and a written rule beats
remembering.** An automated check catches the mistake whether it came from a model or a person.

---

## 7. Choosing a model, context or more checks

A common interview question is some version of "the output isn't good enough, what do you
change?" A strong answer weighs cost, not just quality. As an illustrative comparison (actual
prices and gains vary by provider and task):

| Lever | Typical cost | When it is the right lever |
|---|---|---|
| Better context | Minutes of your time; a few more input tokens | First choice almost always |
| Clearer spec / smaller tasks | Minutes of your time | Output solves the wrong problem, or degrades on big tasks |
| Add a feedback loop (tests, types) | One-time setup | Output does not run, or regresses |
| More reasoning / thinking budget | Higher latency and output tokens per call | Multi-step logic fails on a clear, small task |
| Stronger model | Often several times the price per token | All of the above are done and it still fails |
| Fine-tuning | High setup and maintenance cost | A narrow, high-volume, stable task where prompting has hit a ceiling |

The pattern is to fix the cheap, general levers first. A stronger model with poor context still
writes code against the wrong assumptions.

---

## 8. Practice questions

**Q1. "The agent keeps producing code that doesn't match our conventions. What do you do?"**
Diagnose it as missing context. Add an example file to the prompt or the project instruction file,
and enforce the conventions that matter with a linter or formatter so they are checked
automatically. Rewording ("follow our conventions") alone will not reliably fix it.

**Q2. "You changed the system prompt and the review bot seems better. How do you know?"**
Run both versions on a fixed eval set with the model version pinned, compare per-criterion scores,
check that the difference is larger than run-to-run noise, and check that no criterion regressed.
Without that, "seems better" may be sampling luck.

**Q3. "When would you move to a more expensive model?"**
After ruling out context, spec, size and feedback-loop problems, when the model still fails on a
small, clear task with tests. Consider using the stronger model only for the hard step rather than
for everything.

**Q4. "Is asking the model to review its own code useful?"**
Without new information, the benefit is limited, and research has found that unaided
self-correction can make answers worse. It becomes useful with external feedback (test failures,
compiler errors) or when the review runs in a fresh session that only sees the diff and the
requirement.

**Q5. "How do you stop the same AI mistake from coming back?"**
Turn it into a durable check: a test, a lint rule, an instruction-file entry, or an eval case. An
automated check is best because it also catches the same mistake when a human makes it.

---

## Summary

- Rewording without a theory is guessing, and non-determinism makes the guess look like it worked.
- Diagnose in order: **missing context → ambiguous spec → task too big → no feedback loop →
  model limit**.
- The techniques that pay off consistently add **information or checks**: examples, decomposition,
  structured output, separate critique, permission to stop and ask.
- For anything you run repeatedly, **treat prompts like code**: an eval set that includes past
  failures, one change at a time, versioned in git.
- Make every fix **durable**, preferring an automated check over a written rule over memory.

Part 5 takes "clearer spec" all the way: how to write a spec an agent can work from and check
itself against.

---

### Series navigation

- [Part 1 - Understanding LLM Output](/posts/ai-coding-interview-prep-part1-understanding-llm-output/)
- [Part 2 - Checking Output Quality](/posts/ai-coding-interview-prep-part2-checking-output-quality/)
- [Part 3 - Working with LLMs](/posts/ai-coding-interview-prep-part3-working-with-llms/)
- **Part 4 - Improving Results** (you are here)
- [Part 5 - Writing Specs for Agents](/posts/ai-coding-interview-prep-part5-specs-for-agents/)
