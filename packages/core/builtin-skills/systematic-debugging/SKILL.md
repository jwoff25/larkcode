---

name: systematic-debugging
description: Use when the task is a bug, a test failure or unexpected behavior, before proposing a fix. Find and state the root cause first, then fix it at the source with a test that reproduces it.
license: MIT (see LICENSE). Adapted for LarkCode from obra/superpowers.
---

# Systematic Debugging

## Overview

**Core principle:** Always find the root cause before attempting a fix. Symptom fixes are failure.

```
NO FIXES WITHOUT ROOT CAUSE INVESTIGATION FIRST
```

## In LarkCode

- **Design (HLD):** state the symptom, how to reproduce it, the root cause and the evidence for it, before any fix.
  When the evidence isn't in the project's files, say what is unknown and ask the user rather than guess.
- **Plan (LLD):** one fix, at the source. Its chunk starts with a test that reproduces the bug, then the fix. No
  "while I'm here" improvements: other changes get their own task.
- **Chunk:** the explanation says what the root cause was, how the test reproduces it, and why the fix addresses the
  cause rather than the symptom.
- When the user rejects a fix, or a fix needs a third attempt, stop fixing symptoms: question the design (Phase 4,
  step 5) and say so.

## When to Use

Any technical issue: test failures, bugs, unexpected behavior, performance problems, build failures, integration
issues. Especially when a quick fix seems obvious, when earlier fixes didn't work, or when you don't fully understand
the issue. Simple bugs have root causes too.

## The Four Phases

Complete each phase before the next.

### Phase 1: Root Cause Investigation

1. **Read error messages carefully.** Don't skip past errors or warnings; read stack traces completely; note line
   numbers, file paths and error codes.
2. **Reproduce consistently.** What are the exact steps? Does it happen every time? If it isn't reproducible, gather
   more data; don't guess.
3. **Check recent changes.** What changed that could cause this: recent commits, new dependencies, config, the
   environment?
4. **Gather evidence in multi-component systems.** When the system has several components (CI → build → signing,
   API → service → database), find which boundary breaks: what data enters and leaves each component, and whether
   configuration and environment reach each layer. Locate the failing component before investigating it.
5. **Trace the data flow** (see Root Cause Tracing below). Where does the bad value originate? What called this
   with it? Keep tracing up until you find the source. Fix at the source, not at the symptom.

### Phase 2: Pattern Analysis

1. **Find working examples.** Locate similar working code in the same codebase.
2. **Compare against references.** When implementing a pattern, read the reference implementation completely.
3. **Identify differences.** List every difference between working and broken, however small.
4. **Understand dependencies.** What components, settings, configuration and assumptions does it need?

### Phase 3: Hypothesis and Testing

1. **Form a single hypothesis.** "I think X is the root cause because Y." Be specific.
2. **Test minimally.** The smallest possible change to test the hypothesis, one variable at a time.
3. **Verify before continuing.** If it didn't hold, form a new hypothesis; don't add more fixes on top.
4. **When you don't know,** say "I don't understand X". Don't pretend to know.

### Phase 4: Implementation

1. **Create a failing test case:** the simplest reproduction, as an automated test (see the test-driven-development
   skill).
2. **Implement a single fix** that addresses the root cause. One change at a time; no bundled refactoring.
3. **Verify the fix:** the new test passes, no other test breaks, and the issue is actually resolved.
4. **If the fix doesn't work:** return to Phase 1 with the new information. Don't stack another fix on top.
5. **If 3 or more fixes failed, question the architecture.** Signs: each fix reveals new shared state or coupling
   somewhere else, fixes need massive refactoring, each fix creates new symptoms elsewhere. Is the pattern
   fundamentally sound? Discuss it with the user before attempting more fixes.

## Root Cause Tracing

Bugs often show up deep in the call stack (a command run in the wrong directory, a file created in the wrong place, a
database opened with the wrong path). The instinct is to fix where the error appears; that treats a symptom.

1. **Observe the symptom:** `Error: git init failed in ~/project/packages/core`
2. **Find the immediate cause:** `await execFileAsync('git', ['init'], { cwd: projectDir });`
3. **Ask what called it,** and with what: `projectDir = ''`. An empty `cwd` resolves to `process.cwd()`, the source
   folder.
4. **Keep tracing up** to the original trigger: a test read `context.tempDir` before its setup ran, when it was
   still `''`.
5. **Fix at the source** (make `tempDir` throw if read before setup), then add defense in depth.

When you can't trace by reading, plan instrumentation: log the inputs, the working directory and
`new Error().stack` just before the failing operation, so one run shows where the bad value came from.

## Defense in Depth

After fixing a bug caused by invalid data, one check feels sufficient, but other code paths, refactoring or mocks can
bypass it. Validate at each layer the data passes through, so the bug becomes structurally impossible:

1. **Entry point:** reject obviously invalid input at the API boundary (empty, missing, wrong type).
2. **Business logic:** check the data makes sense for this operation.
3. **Environment guards:** refuse dangerous operations in specific contexts (in tests, refuse to write outside a
   temporary folder).
4. **Debug instrumentation:** log the context before risky operations, for the next investigation.

Test each layer: bypass the first and check the second catches it.

## Red Flags

Stop and return to Phase 1 when you catch yourself thinking:

- "Quick fix for now, investigate later"
- "Just try changing X and see if it works"
- "Add several changes, then run the tests"
- "It's probably X, let me fix that"
- "I don't fully understand but this might work"
- Proposing solutions before tracing the data flow
- "One more fix attempt" after two have failed

## Common Rationalizations

| Excuse                                               | Reality                                                                  |
| ---------------------------------------------------- | ------------------------------------------------------------------------ |
| "Issue is simple, don't need process"                | Simple issues have root causes too. The process is fast for simple bugs. |
| "Emergency, no time for process"                     | Systematic debugging is faster than guess-and-check thrashing.           |
| "I'll write the test after confirming the fix works" | Untested fixes don't stick. The test first proves it.                    |
| "Multiple fixes at once saves time"                  | You can't tell what worked, and it causes new bugs.                      |
| "I see the problem, let me fix it"                   | Seeing symptoms isn't understanding the root cause.                      |

## When There Is No Root Cause

If investigation shows the issue is truly environmental, timing-dependent or external: document what was
investigated, handle it deliberately (retry, timeout, a clear error message), and add logging for next time. But most
"no root cause" cases are an incomplete investigation.
