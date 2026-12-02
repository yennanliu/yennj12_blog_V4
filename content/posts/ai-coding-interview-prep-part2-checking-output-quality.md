---
title: "AI Coding Interview Prep - Part 2 - Checking Output Quality"
date: 2026-12-02T10:00:00+08:00
draft: false
description: "A verification ladder for AI-generated code: which checks to run, how far to go for a given risk, and how to review the tests an AI wrote."
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "LLM", "Code Review", "Testing", "Evals"]
authors: ["yen"]
readTime: "10 min"
weight: 2
series: ["ai-coding-interview-prep"]
---

> Most people check AI code by reading it and running the happy path once.
> That catches typos. It does not catch the bugs LLMs actually write.
> Strong engineers pick checks the model cannot fake (types, execution, tests they designed),
> and they go further up that list the more a mistake would cost.

[Part 1](/posts/ai-coding-interview-prep-part1-understanding-llm-output/) showed why fluent output
says nothing about correctness. This part answers the follow-up an interviewer will always ask:
**"So how do you know it's right?"**

The thesis: **verify in proportion to the blast radius, and prefer evidence the model cannot
produce by writing persuasive text: compilers, type checkers, executed tests you designed, and an
independent review.** Reading the code is necessary but it is the weakest check, because the code
was optimised to look right.

---

## 1. Why reading is not enough

Code review was built for code written by people. Human bugs tend to look like bugs: a messy
section, an odd name, a comment saying "hack". You learn to slow down where the code looks rough.

LLM code breaks that habit. It is uniformly tidy, so the buggy line looks just like the correct
lines around it. The places where LLMs fail (edge cases, wrong assumptions about your system,
hallucinated APIs) are exactly the places a reader skims, because the code there *looks* routine.

So the job changes from "read until something looks wrong" to **"collect evidence until enough
has been shown to be right"**.

---

## 2. The verification ladder

Each rung catches a class of bug the rungs below it miss, and each costs more. You do not climb
every rung for every change. Section 3 tells you where to stop.

```
  cost ▲
       │  ┌────────────────────────────────────────────────────────┐
   8   │  │ Production signals: canary, metrics, alerts, rollback  │ real traffic
       │  ├────────────────────────────────────────────────────────┤
   7   │  │ Independent review: a human, or a fresh model session  │ wrong intent
       │  ├────────────────────────────────────────────────────────┤
   6   │  │ Property / fuzz tests: random inputs, invariants hold  │ edge cases
       │  ├────────────────────────────────────────────────────────┤
   5   │  │ New tests YOU specified: cases chosen before the code  │ logic bugs
       │  ├────────────────────────────────────────────────────────┤
   4   │  │ Existing test suite: full run, not a subset            │ regressions
       │  ├────────────────────────────────────────────────────────┤
   3   │  │ Run it: execute the real path once, look at output     │ crashes, fake APIs
       │  ├────────────────────────────────────────────────────────┤
   2   │  │ Static checks: compile, type check, lint, sec scanner  │ fake APIs, typos
       │  ├────────────────────────────────────────────────────────┤
   1   │  │ Read the diff: scope, deletions, changed tests, deps   │ scope creep
       │  └────────────────────────────────────────────────────────┘
       └──────────────────────────────────────────────────────────▶ confidence
```

*What to notice: rungs 2 to 6 produce evidence a machine generated. Rungs 1 and 7 are judgement.
You need both kinds: tests show the code does what the tests say, review shows the tests say the
right thing.*

A few notes on the rungs:

- **Rung 2 is very cheap and very effective against hallucinated APIs.** A type checker such as
  `mypy`, `tsc` or the compiler will reject a method that does not exist in seconds. If your
  project has no type checking, the model's invented methods survive until runtime.
- **Rung 4 means the full suite.** "I ran the tests for this module" is how regressions in other
  modules get through.
- **Rung 5 is where most of the value is.** Tests you designed *before* reading the
  implementation test your intent. Tests the model wrote alongside its own code tend to test its
  own assumptions. Section 5 covers this.
- **Rung 7 works best with a fresh context.** A second model session that sees only the diff and
  the requirement, and not the first session's reasoning, is not anchored on that reasoning.

---

## 3. How far up the ladder: size it to the blast radius

**Blast radius** means how much damage a bug does and how hard it is to undo. Use it to decide
where to stop.

| Change | Blast radius | Stop at rung | Why |
|---|---|---|---|
| One-off data exploration script | Tiny: you see the output | 3 | A wrong result is visible right away |
| Internal tool, easy to redeploy | Small | 4 | Regressions are the main risk |
| Customer-facing feature | Medium | 5–6 | Edge cases reach real users |
| Auth, payments, data deletion, migrations | Large, maybe irreversible | 7–8 | One bug can be a breach or lost data |
| Infra / IaC that touches prod | Large | 7–8 + a dry run (`plan`) | Run the plan and read it before any apply |

Two adjustments to the table:

- **Climb higher when the model was working outside its strengths**: a new library version, a
  niche framework, concurrency, time zones, or project code it never saw.
- **Climb higher when you could not follow the code.** If you cannot explain a line, you cannot
  review it. Ask for a simpler version, or treat it as untested.

---

## 4. Reviewing the diff (rung 1) with an AI-specific checklist

General code review still applies. These items target the failure modes from Part 1.

**Scope**
- [ ] Every changed file is one you expected. Unexplained edits get reverted or justified.
- [ ] No unrelated "cleanup": renames, reformatting or reordered imports bury the real change.
- [ ] Deleted code was meant to be deleted. Search the diff for removed `if` checks and removed
      error handling.

**Dependencies and APIs**
- [ ] Every new package exists, is the one you meant, and is maintained (check against the
      registry, not the model's word).
- [ ] Every unfamiliar method or flag is confirmed in the docs for *your* version.

**Completeness**
- [ ] Search for `TODO`, `FIXME`, `...`, `pass`, `NotImplemented`, "rest unchanged".
- [ ] Error paths do something useful. Watch for `except Exception: pass` and empty `catch` blocks.

**Tests**
- [ ] Changed or deleted assertions are explained. A weaker assertion is a red flag.
- [ ] No new `skip`, `xfail`, `@Ignore` or `.only` without a reason.

**Risk hot spots**
- [ ] Input that reaches a query, shell, file path or template is escaped or parameterised.
- [ ] No secrets, tokens or real customer data in code, tests or fixtures.
- [ ] Loops over user-controlled data have a bound; queries have a limit.

---

## 5. Reviewing AI-written tests

When the model writes the code and the tests together, both come from the same understanding of
the problem. If that understanding is wrong, the tests encode the same mistake and pass. These are
the patterns to look for.

**Tautological test**: the expected value is computed the same way the code computes it.

```python
# Bad: re-implements the function, so it can never disagree with it
def test_apply_discount():
    price, rate = 100, 0.15
    assert apply_discount(price, rate) == price * (1 - rate)

# Good: expected values written down by a human, including the awkward cases
@pytest.mark.parametrize("price, rate, expected", [
    (100, 0.15, 85.00),
    (19.99, 0.10, 17.99),   # rounding: 17.991 → 17.99, decided by the business
    (100, 0, 100.00),
    (100, 1, 0.00),
])
def test_apply_discount(price, rate, expected):
    assert apply_discount(price, rate) == expected

def test_rejects_rate_above_one():
    with pytest.raises(ValueError):
        apply_discount(100, 1.5)
```

**Mock that hides the bug**: the code under test calls a dependency, and the test mocks that
dependency to return exactly what the code expects. The test then checks the mock, not the code.
Prefer a fake that behaves like the real thing (an in-memory database, a local HTTP stub) at the
boundary that matters.

**Assertion-free test**: the test calls the function and asserts nothing, or only asserts
`result is not None`. It passes unless the code crashes.

**Weakened test**: an existing assertion was loosened (`==` became `in`, an exact count became
`> 0`) in the same change that "fixed" the bug.

One technique catches all four: **check that the test can fail.** Break the code on purpose,
for example by deleting the fix or flipping a condition, and confirm the test goes red. Mutation
testing tools (`mutmut` for Python, Stryker for JavaScript and others) automate this. When writing
tests is cheap, checking that they can fail is the part that keeps them honest.

---

## 6. Checking LLM features, not just LLM-written code

Sometimes the thing being checked is not code an AI wrote but a feature that *calls* an LLM: a
summariser, a classifier, a support bot. Unit tests do not work well here because the output is
open-ended and varies between runs. The tool for this is an **eval**: a fixed set of inputs scored
against criteria.

```
 ┌──────────────┐   inputs    ┌──────────────┐  outputs  ┌──────────────────┐
 │ Golden set   │────────────▶│ Prompt +     │──────────▶│ Graders          │
 │ 50–500 real  │             │ model        │           │ • exact / regex  │
 │ cases + what │             │ (version     │           │ • code checks    │
 │ good means   │             │  pinned)     │           │ • LLM-as-judge   │
 └──────────────┘             └──────────────┘           │ • human sample   │
        ▲                                                └────────┬─────────┘
        │  add every production failure                           │ score per
        │  as a new case                                          ▼ criterion
 ┌──────┴───────────────────────────────────────────────────────────────────┐
 │ Compare to last run → ship only if no criterion regresses beyond noise   │
 └──────────────────────────────────────────────────────────────────────────┘
```

*What to notice: the loop closes. Every bug found in production becomes a test case, so the
golden set grows toward the inputs that actually break the feature.*

Things interviewers expect you to know about evals:

- **Use deterministic graders where you can.** If the output is JSON, validate the schema in
  code. If it must cite a source, check the citation exists. Save model graders for qualities code
  cannot check.
- **An LLM-as-judge needs checking too.** Before trusting a model grader, compare its scores with
  human labels on a sample, for example 50–100 cases, and measure how often they agree. Known
  biases include preferring longer answers and preferring the first of two options shown, so
  randomise order and grade against a rubric rather than "which is better".
- **Account for noise.** With 100 cases, a move from 82% to 85% is three cases and may be noise.
  Run several times or grow the set before calling it an improvement.
- **Pin the model version** in the eval config, or a provider-side update will change your
  baseline without any change on your side.

For a deeper treatment, see the [AI accuracy evaluation series](/posts/ai-accuracy-evaluation-part1-zh/)
and [agent evaluation](/posts/fde-interview-guide-part12-agent-evaluation-zh/).

---

## 7. Verifying live in an interview

In an AI-allowed coding round you have perhaps 45 minutes. You cannot climb the whole ladder,
but you can show you know it exists. A pattern that works:

1. **Before generating anything, state the test cases** out loud or in a comment: normal case,
   empty input, boundary, one invalid input. This is rung 5 done first, and it takes two minutes.
2. **Generate, then read the diff** and point out anything you would question (rung 1).
3. **Run it** against your cases (rungs 3 and 5). If one fails, narrate the diagnosis rather than
   re-prompting blindly.
4. **Name what you did not check**: "With more time I'd add a property test for X and check
   behaviour under concurrent calls." Naming the remaining risk counts in your favour.

The interviewer is grading your judgement about evidence, not whether the AI got it right first
time.

---

## 8. Practice questions

**Q1. "The AI wrote the function and the tests, and all tests pass. Are you done?"**
No. Shared assumptions mean shared blind spots. Check that each test can fail (break the code,
watch it go red), add cases you chose independently, and look for tautological and mock-heavy
tests. Then decide how far up the ladder this change needs to go based on its blast radius.

**Q2. "How would you review a 2,000-line AI-generated PR?"**
Push back on the size first: ask for it to be split into reviewable pieces. If it cannot be split,
review in layers: scope (file list), dependencies, tests changed, then risk hot spots. Lean on
machine checks (types, full suite, security scan) for breadth and spend human attention on the
riskiest 10%.

**Q3. "Your team wants an LLM to auto-approve PRs. Thoughts?"**
An LLM reviewer is useful as an extra rung, especially from a fresh context, but it has the same
plausibility bias and can be persuaded by a confident PR description. Use it to flag issues, not
to approve. Keep a human approver for anything above a set blast radius, and measure the
reviewer's catch rate on PRs with known bugs before relying on it.

**Q4. "How do you know an LLM-as-judge is any good?"**
Label a sample by hand, measure agreement with the judge, and look at the disagreements. Control
for length and position bias. Re-check after changing the judge prompt or model.

**Q5. "Which single check gives the most value per minute for AI-written code?"**
A reasonable answer: type checking plus running the full existing suite, because together they
catch hallucinated APIs and regressions almost for free. Then argue for tests you designed as the
next step.

---

## Summary

- Reading is the weakest check on AI code, because the code was produced to *look* right.
- Climb the **verification ladder** (diff, static checks, run, full suite, your own tests,
  property tests, independent review, production signals) and **stop where the blast radius says**.
- **Review AI-written tests as hard as code**. Check that each test can fail, and watch for
  tautologies, mocks that hide bugs and weakened assertions.
- For LLM *features*, use **evals**: a golden set that grows from real failures, deterministic
  graders first, and an LLM judge only after checking it against human labels.
- In an interview, state your test cases before generating anything, and name the checks you
  did not have time for.

Part 3 moves from checking output to producing better output in the first place: the working loop
with an AI collaborator.

---

### Series navigation

- [Part 1 - Understanding LLM Output](/posts/ai-coding-interview-prep-part1-understanding-llm-output/)
- **Part 2 - Checking Output Quality** (you are here)
- [Part 3 - Working with LLMs](/posts/ai-coding-interview-prep-part3-working-with-llms/)
- [Part 4 - Improving Results](/posts/ai-coding-interview-prep-part4-improving-results/)
- [Part 5 - Writing Specs for Agents](/posts/ai-coding-interview-prep-part5-specs-for-agents/)
