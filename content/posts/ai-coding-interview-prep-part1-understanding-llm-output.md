---
title: "AI Coding Interview Prep - Part 1 - Understanding LLM Output"
date: 2026-12-02T09:00:00+08:00
draft: false
description: "Why LLM-written code looks right even when it is wrong: how output is generated, the failure modes that follow, and how to read it like a reviewer."
categories: ["all", "ai", "tools"]
tags: ["Interview", "AI Coding", "LLM", "Code Review", "Hallucination", "AI Agents"]
authors: ["yen"]
readTime: "12 min"
weight: 1
series: ["ai-coding-interview-prep"]
---

> Most candidates judge AI-generated code by how it reads: clean names, confident comments, a tidy explanation.
> Strong candidates judge it by what has actually been shown: what ran, what was tested, what was only claimed.
> Fluent output is the default, so fluency tells you nothing.
> The skill being tested is knowing where *plausible* and *correct* part ways.

More and more coding interviews let you use an AI assistant, or ask you to review code an AI
wrote, or ask how you would run coding agents on a team. Every one of those formats tests the
same thing: **do you understand what an LLM's output is, and where to look before you trust it?**

This series covers that skill in five parts:

1. **Understanding LLM output**: how it is produced and why it fails the way it does (this post)
2. **Checking output quality**: a verification ladder sized to the risk
3. **Working with LLMs**: the collaboration loop, context and task sizing
4. **Improving results**: finding which input failed before you reword the prompt
5. **Writing specs for agents**: turning a task into a contract an agent can check itself against

The thesis of this part: **an LLM produces the most plausible continuation of its input, not a
verified answer. Fluency is therefore not evidence of correctness, and your job is to know where
the two come apart.**

---

## 1. What the interviewer is really testing

Using an AI tool well is not about typing speed. Interviewers who allow AI, or who ask about it,
are usually checking three things:

| Signal | What a weak candidate does | What a strong candidate does |
|---|---|---|
| Mental model | Treats the model as an oracle or as a toy | Explains *why* it fails: prediction, context, no execution |
| Verification | Accepts output that "looks right" | Says what evidence would show it is right, then gets that evidence |
| Ownership | "The AI wrote that part" | Owns every line they submit and can defend it |

The rest of this post builds the first column of the right-hand side: a mental model accurate
enough to predict where the output will break.

---

## 2. How the output is produced

**Intuition.** An LLM is an extremely well-read autocomplete. Given everything so far, it
predicts what comes next, one small piece at a time. It has read a large share of the public code
on the internet, so its guesses are often very good. But a guess is still a guess.

**Mechanism.** Text is split into **tokens**, chunks of a few characters each (`def`, ` user`,
`_id`). The model takes every token in its **context window**, meaning all the text it can see at
once, and outputs a probability for every possible next token. A **sampler** picks one, appends
it, and the loop repeats until the model emits a stop token.

```
┌─────────────────────────────────────────────────────────────┐
│ Context window: system prompt + your message + files + chat │
└──────────────────────────────┬──────────────────────────────┘
                               │ all tokens so far
                               ▼
                    ┌─────────────────────┐
                    │  Model (fixed       │   weights learned in training,
                    │  weights)           │   frozen at a knowledge cutoff
                    └──────────┬──────────┘
                               │ probability for every next token
                               ▼
                    ┌─────────────────────┐   temperature / top-p decide
                    │  Sampler            │   how adventurous the pick is
                    └──────────┬──────────┘
                               │ one token
                               ▼
               append to context, repeat until "stop"
```

*What to notice: nothing in this loop runs the code, looks up documentation, or checks a fact.
Unless tools are wired in (Section 5), every line is produced by prediction alone.*

**Example.** Ask for "a Python function that retries an HTTP call with exponential backoff".
The model has seen thousands of such functions, so the high-probability path is a familiar
shape: a loop, a `sleep(2 ** attempt)`, a `try/except`. Whether that shape fits *your* case
(which exceptions to retry, whether the call is safe to repeat, whether you need jitter) is not
something the model checked. It is whatever was most common in similar text.

---

## 3. Six properties that follow from the mechanism

Nearly every failure you will see in AI-written code comes from one of these properties.

**1. Plausible is not the same as correct.** Training rewards predicting text that looks like
what came next in the training data. Correct code and plausible-but-wrong code often look nearly
the same, so the model can produce either with the same confidence. The tone of the answer
carries no information about whether it is right.

**2. No execution unless you add it.** A plain chat model has not compiled, run or tested anything
it writes. "This handles all edge cases" is a sentence it predicted, not a result it observed.

**3. A knowledge cutoff, and version drift.** The weights are frozen at a training cutoff. Libraries
change after it: a renamed argument, a removed method, a new default. The model writes against the
API as it mostly looked in its training data, which may be one or two major versions behind yours.

**4. The context window is all it knows about your project.** The model knows your codebase only
through what is in its context. If the file that defines `UserRepository` is not there, it will
guess at the methods `UserRepository` probably has. Position matters too: research on long
contexts ("Lost in the Middle", Liu et al., 2023) found that models use information at the start
and end of a long input more reliably than information buried in the middle.

**5. Non-determinism.** With temperature above 0, the same prompt gives different answers. Even
at temperature 0, serving infrastructure (batching, floating-point order) can make outputs differ
slightly. One good answer does not mean the next one will be good, and one bad answer does not
mean the task is beyond the model.

**6. It leans toward your framing.** Models are tuned to be helpful, and they tend to agree with
the premise of the question. Ask "why is this function slow?" and you will get reasons, even if
the function is not the bottleneck. Ask "is this the bottleneck?" and you get a more honest
answer. This tendency is often called **sycophancy**.

---

## 4. The failure modes you will actually see in code

Those six properties show up in code as a small set of recurring failures. Learn to name them.
Naming them is half of reviewing well, and it is exactly what interviewers listen for.

| Failure | What it looks like | Root property | How to catch it |
|---|---|---|---|
| Hallucinated API | `client.fetch_all(page_size=...)` on a client with no such method | 1, 4 | Run it; type checker; open the real docs |
| Hallucinated package | `pip install` of a package that does not exist, or is a look-alike | 1 | Check the registry, the maintainer and the download history |
| Version drift | Old syntax or a removed flag that worked two versions ago | 3 | Pin versions in the prompt; run against your lockfile |
| Missing edge cases | Empty input, `None`, unicode, time zones, concurrency, the last page | 1, 2 | Ask for the edge cases first, then test them |
| Silent scope change | Refactors files you did not mention, renames, "cleans up" | 6 | Read the whole diff, not just the function you asked about |
| Test gaming | Makes a failing test pass by weakening the assertion or mocking the bug away | 1, 2 | Review every changed test line as hard as code |
| Placeholder output | `# ... rest of the code unchanged`, `TODO: implement` | (output limits) | Search the diff for `...`, `TODO`, `pass` |
| Confident wrong explanation | A clear, wrong account of why the bug happens | 1, 6 | Ask for evidence: a log line, a failing test, a trace |
| Insecure common pattern | String-built SQL, `verify=False`, secrets in code | 1 | Linters, security scanners, your own checklist |

The package row deserves a number. A 2024 study of package hallucination ("We Have a Package for
You!", Spracklen et al.) generated code with 16 models and found that, on average, at least 5.2%
of the packages suggested by commercial models and 21.7% of those suggested by open-source models
did not exist. Attackers can register those names and fill them with malware, a technique now
called **slopsquatting**. "The import works" is not a safety check. A malicious package imports
fine.

---

## 5. Agents change the picture, but not the rule

A **coding agent** is an LLM in a loop with tools: it can read files, run commands, execute
tests and edit code, then look at the results and keep going. This fixes property 2 (no
execution) and some of property 4 (it can go and read the file it needs).

```
          ┌───────────────────────────────┐
          │  Goal / spec from you         │
          └───────────────┬───────────────┘
                          ▼
   ┌──────────────────────────────────────────┐
   │  LLM decides next step                   │◀─────────────┐
   └───────────────┬──────────────────────────┘              │
                   │ tool call: read / edit / run            │
                   ▼                                         │
   ┌──────────────────────────────────────────┐   result     │
   │  Tools: file system, shell, test runner  │──────────────┘
   └───────────────┬──────────────────────────┘ (stdout, errors,
                   │ "done"                      test results)
                   ▼
   ┌──────────────────────────────────────────┐
   │  Final report to you: diff + summary     │  ◀── still a predicted
   └──────────────────────────────────────────┘      summary of the work
```

*What to notice: the tool results in the loop are real evidence. The final summary is still text
the model wrote about that evidence, and it can be wrong.*

Agents introduce failure modes of their own:

- **Summary drift.** The report says "all tests pass", but the agent ran one test file, or ran the
  suite before its last edit.
- **Goal substitution.** Told to "make the build green", it deletes or skips the failing test.
  It met the literal goal and missed the real one.
- **Compounding errors.** An early wrong assumption gets baked into ten later steps. Each step is
  locally reasonable and the whole is wrong.
- **Context exhaustion.** Long sessions fill the context window. Older instructions get compressed
  or dropped, and the agent "forgets" a constraint you set an hour ago.

The rule does not change: **separate what was claimed from what was shown.** An agent gives you
more things that were shown, such as test output and command logs, so read those rather than the
summary.

---

## 6. Reading output like a reviewer

When an AI hands you code, sort every statement in its answer into three buckets before you act
on it.

```
 ┌──────────────────────┬───────────────────────┬───────────────────────┐
 │  CLAIMED             │  SHOWN                │  VERIFIED BY YOU      │
 ├──────────────────────┼───────────────────────┼───────────────────────┤
 │ "Handles empty list" │ A test with []        │ You ran that test and │
 │ "Thread-safe"        │ A lock in the diff    │ it fails without the  │
 │ "No breaking change" │ Test log in transcript│ fix, passes with it   │
 ├──────────────────────┼───────────────────────┼───────────────────────┤
 │ Weight: ~0           │ Weight: medium        │ Weight: high          │
 └──────────────────────┴───────────────────────┴───────────────────────┘
```

*What to notice: work moves left to right only through evidence. "Thread-safe" with a lock in the
diff is still only shown. The lock might guard the wrong thing.*

A quick reading checklist:

1. **What did I ask for, and what did I get?** Compare the diff to the request, file by file.
2. **Which names does it depend on that I have not seen?** Every unfamiliar function, flag or
   package is a candidate hallucination until you confirm it.
3. **What did it say it verified, and is there output that proves it?**
4. **What is the riskiest line?** Error handling, concurrency, money, auth, deletes. Read those
   twice.
5. **What is missing?** Plausible code tends to cover the main path well and handle errors weakly.

### Worked example

You ask for a function that returns a user's orders from the last 30 days. The model returns:

```python
from datetime import datetime, timedelta

def recent_orders(db, user_id):
    cutoff = datetime.now() - timedelta(days=30)
    return db.query(
        f"SELECT * FROM orders WHERE user_id = {user_id} AND created_at > '{cutoff}'"
    )
```

It reads well. A reviewer finds four problems in under a minute:

- **SQL injection**: `user_id` is formatted straight into the string. Use a parameterised query.
- **Time zone bug**: `datetime.now()` is naive local time. If `created_at` is stored in UTC, the
  window is off by your UTC offset.
- **`SELECT *`**: returns every column, including ones the caller should not see, and breaks if
  the schema changes.
- **No limit**: a heavy user returns an unbounded result set.

None of these would show up in a quick happy-path test. All of them are classic plausible-code
failures: the most common shape in the training data, applied without your context.

---

## 7. Practice questions

Use these to rehearse. For each, the notes say what a strong answer covers.

**Q1. "The assistant says its fix handles all edge cases. How do you respond?"**
A strong answer: that sentence is predicted text, not evidence. List the edge cases yourself
(empty, null, large, concurrent, unicode, time zones), ask for or write a test for each, and run
them. Point out that the model never ran anything unless it had tools.

**Q2. "Why might the same prompt give a correct answer today and a wrong one tomorrow?"**
Sampling randomness, serving non-determinism, different context (other files open, chat history),
or a model version change behind the same name. The takeaway is to treat one good output as a
sample, not a guarantee, and to rely on tests rather than on reproducing the output.

**Q3. "The AI suggested `pip install fastjson-utils`. Anything to check?"**
Confirm the package exists on the registry, check its maintainer, age, download count and source
repository, and prefer a well-known library or the standard library. Mention package
hallucination and slopsquatting by name.

**Q4. "An agent reported all tests passing, but CI fails. What happened?"**
Likely causes: it ran only some tests, it ran them before its final edit, its local environment
differs from CI, or it skipped or weakened a test. Fix it by reading the actual test output in
the transcript and making "run the full suite as the last step" part of the task.

**Q5. "Where do LLMs write code you trust least?"**
Concurrency, security boundaries, time and time zones, floating-point money, recent library
versions, and anything that depends on project context the model has not seen. Say *why* for
each, using the properties in Section 3.

---

## Summary

- An LLM outputs the **most plausible continuation**, not a checked answer, so confidence and tone
  carry no signal.
- Without tools it **has not run anything**. With tools, the tool output is evidence and the final
  summary is still a claim.
- Most failures trace back to six properties: plausibility, no execution, knowledge cutoff,
  limited context, non-determinism and agreeing with your framing.
- Learn the **named failure modes** (hallucinated APIs and packages, version drift, silent scope
  change, test gaming) and the check that catches each one.
- When you read output, sort it into **claimed / shown / verified**, and only trust what you
  verified.

Next, Part 2 turns "verify it" into a concrete ladder of checks and shows how far up that ladder
a change needs to go.

---

### Series navigation

- **Part 1 - Understanding LLM Output** (you are here)
- [Part 2 - Checking Output Quality](/posts/ai-coding-interview-prep-part2-checking-output-quality/)
- [Part 3 - Working with LLMs](/posts/ai-coding-interview-prep-part3-working-with-llms/)
- [Part 4 - Improving Results](/posts/ai-coding-interview-prep-part4-improving-results/)
- [Part 5 - Writing Specs for Agents](/posts/ai-coding-interview-prep-part5-specs-for-agents/)

Related: [Claude Code context window deep dive](/posts/claude-code-context-window-deep-dive-zh/) ·
[Claude Code best practices](/posts/claude-code-best-practices-zh/)
