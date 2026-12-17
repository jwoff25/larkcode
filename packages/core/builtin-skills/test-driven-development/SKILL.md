---

name: test-driven-development
description: Use when designing or writing any feature or bug fix, before writing implementation code. Each change ships with a test that is written first and would fail without the change.
license: MIT (see LICENSE). Adapted for LarkCode from obra/superpowers.
---

# Test-Driven Development (TDD)

## Overview

Write the test first. Make sure it would fail without the change. Write the minimal code that makes it pass.

**Core principle:** If a test couldn't fail without the change, you don't know it tests the right thing.

## In LarkCode

LarkCode delivers code in small reviewed chunks, and runs the project's build and tests after each one, so every
chunk must leave the suite green. You don't run the tests yourself, and a chunk can't be left red. Apply TDD like this:

- **Design (HLD):** name the behaviours to test, in the user's terms, as part of the requirements.
- **Plan (LLD):** give each behaviour its test in the same chunk as the code that makes it pass, and order each
  chunk's work test first: the test file's change, then the code. A bug fix's chunk starts with a test that
  reproduces the bug.
- **Chunk:** write the test as if the code weren't there yet: one behaviour, a clear name, real code. Then write the
  simplest code that passes it. In the explanation, say what the test checks and what change would make it fail, so
  the user sees the red step even though the chunk arrives green.
- **Never** loosen, skip or delete a test to make a chunk pass. Fix the code.

## When to Use

**Always:**

- New features
- Bug fixes
- Refactoring
- Behavior changes

**Exceptions (say so in the design, for the user to approve):**

- Throwaway prototypes
- Generated code
- Configuration files

## Red-Green-Refactor

### RED - Write the Test First

Write one minimal test showing what should happen.

Good:

```typescript
test("retries failed operations 3 times", async () => {
  let attempts = 0;
  const operation = () => {
    attempts++;
    if (attempts < 3) throw new Error("fail");
    return "success";
  };

  const result = await retryOperation(operation);

  expect(result).toBe("success");
  expect(attempts).toBe(3);
});
```
Clear name, tests real behavior, one thing.

Bad:

```typescript
test("retry works", async () => {
  const mock = jest
    .fn()
    .mockRejectedValueOnce(new Error())
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce("success");
  await retryOperation(mock);
  expect(mock).toHaveBeenCalledTimes(3);
});
```
Vague name, tests the mock, not the code.

**Requirements:**

- One behavior
- Clear name
- Real code (no mocks unless unavoidable)

Before writing the code, check the test would fail for the right reason: because the feature is missing, not because
of a typo or a broken import. A test that would pass without the change is testing existing behavior; fix the test.

### GREEN - Minimal Code

Write the simplest code that passes the test.

Good:

```typescript
async function retryOperation<T>(fn: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 3; i++) {
    try {
      return await fn();
    } catch (e) {
      if (i === 2) throw e;
    }
  }
  throw new Error("unreachable");
}
```
Just enough to pass.

Bad:

```typescript
async function retryOperation<T>(
  fn: () => Promise<T>,
  options?: {
    maxRetries?: number;
    backoff?: "linear" | "exponential";
    onRetry?: (attempt: number) => void;
  },
): Promise<T> {
  // YAGNI
}
```
Over-engineered.

Don't add features, refactor other code, or "improve" beyond the test. The whole suite must still pass, not just the
new test.

### REFACTOR - Clean Up

After green only, and as its own small chunk when it is more than a line or two:

- Remove duplication
- Improve names
- Extract helpers

Keep tests green. Don't add behavior.

## Good Tests

| Quality          | Good                                | Bad                                                 |
| ---------------- | ----------------------------------- | --------------------------------------------------- |
| **Minimal**      | One thing. "and" in name? Split it. | `test('validates email and domain and whitespace')` |
| **Clear**        | Name describes behavior             | `test('test1')`                                     |
| **Shows intent** | Demonstrates desired API            | Obscures what code should do                        |

### Name the break

Before writing a test, answer: **what production change should make this test fail?** A test earns its place by
catching a wrong branch, a missing side effect, a wrong argument, a boundary case or a broken contract.

**Derive expectations independently.** Use literals and hand-checked fixtures. An expectation computed by the code
under test passes no matter what that code does:

```typescript
// Mirror assertion: the same builder computes both sides, so it is always true
const expected = buildSearchQuery({ tag: "urgent" });
expect(buildSearchQuery({ tag: "urgent" })).toBe(expected);

// Hand-derived literal
expect(buildSearchQuery({ tag: "urgent" })).toBe('tag:"urgent"');
```

**No change detectors.** If only intentional decisions can fail a test (a constant's value, exact message wording,
private structure), it fires on redesign and sleeps through bugs. Test the behavior that depends on the decision:
not `expect(MAX_RETRIES).toBe(5)` but "a failing call is retried 5 times and the 6th attempt never happens."

**Your code, not the framework.** Test the contract your code makes at its boundaries: the route you register, the
query you emit, the payload you produce. Constructors, getters, constants and trivial forwarding earn tests only when
they validate, normalize, default, derive or cause side effects.

### Exercise the real thing

**The mock earns no assertions.** A mock assertion passes when the mock is present and fails when it is absent; it
says nothing about the component. Assert the real component's behavior.

**Mock at the right level.** Learn every side effect of the real method before replacing it; mock the slow or
external operation and keep what the test depends on real.

**Mirror real data completely.** Mock the complete structure as it exists in reality, not just the fields your test
reads. Partial mocks fail silently when downstream code reads an omitted field.

**Production code carries production methods only.** Cleanup that only tests need lives in test utilities, never on
the production class.

**Prefer real components over complex mocks.** When mock setup outgrows the test logic, switch to an integration test
with real components.

### The mutation check

Before finishing, mentally mutate the production code; at least one test should fail for each realistic mutation:

- Wrong constant or argument
- Wrong branch handler
- Missing state change or side effect
- Empty or default return
- Missing validation for zero, empty, nil, unauthorized, or malformed input

A mutation nothing catches marks the behavior as unprotected, or the test as tautological.

## Common Rationalizations

| Excuse                       | Reality                                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------- |
| "Too simple to test"         | Simple code breaks. The test takes 30 seconds.                                                             |
| "I'll test after"            | Tests written after pass immediately, which proves nothing. They are biased by the code you already wrote. |
| "Already manually tested"    | Manual testing is ad hoc: no record, no way to re-run it when the code changes.                            |
| "Need to explore first"      | Fine. Explore in the design, then write the test first.                                                    |
| "Test hard = design unclear" | Listen to the test. Hard to test means hard to use.                                                        |
| "Existing code has no tests" | You're improving it. Add tests for the code you change.                                                    |

## Example: Bug Fix

**Bug:** Empty email accepted

**RED** (the test, first in the chunk)

```typescript
test("rejects empty email", async () => {
  const result = await submitForm({ email: "" });
  expect(result.error).toBe("Email required");
});
```
Without the fix it fails: expected 'Email required', got undefined.

**GREEN** (the fix, in the same chunk)

```typescript
function submitForm(data: FormData) {
  if (!data.email?.trim()) {
    return { error: "Email required" };
  }
  // ...
}
```

**REFACTOR**
Extract validation for multiple fields if needed, in a later chunk.

## Checklist

Before a chunk is done:

- [ ] Every new function or behavior has a test
- [ ] Each test would fail without the chunk's code, for the expected reason
- [ ] The code is the minimum that passes
- [ ] Tests use real code (mocks only if unavoidable)
- [ ] Edge cases and errors are covered
- [ ] The explanation says what each test checks

## When Stuck

| Problem                | Solution                                                           |
| ---------------------- | ------------------------------------------------------------------ |
| Don't know how to test | Write the wished-for API. Write the assertion first. Ask the user. |
| Test too complicated   | Design too complicated. Simplify the interface.                    |
| Must mock everything   | Code too coupled. Use dependency injection.                        |
| Test setup huge        | Extract helpers. Still complex? Simplify the design.               |

Bug found? Write a test reproducing it, then fix it. The test proves the fix and prevents a regression.
