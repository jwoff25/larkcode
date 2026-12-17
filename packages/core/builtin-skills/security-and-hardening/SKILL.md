---

name: security-and-hardening
description: Use when a change handles user input, authentication, sessions, secrets, file uploads, data storage, server-side fetches, new dependencies, personal data or LLM output. Threat model first, then apply the hardening controls.
license: MIT (see LICENSE). Adapted for LarkCode from addyosmani/agent-skills.
---

# Security and Hardening

## Overview

Security-first development practices for web applications. Treat every external input as hostile, every secret as
sacred, and every authorization check as mandatory. Security isn't a phase: it's a constraint on every line of code
that touches user data, authentication or external systems.

## In LarkCode

- **Design (HLD):** when the feature crosses a trust boundary, write its threat model into the design: the boundaries,
  the assets and the abuse cases. Put the "Ask First" items below to the user as open questions rather than deciding
  them yourself.
- **Plan (LLD):** give each abuse case its test, in the same chunk as the control that stops it. Keep each control
  close to the boundary it guards.
- **Chunk:** in the explanation, name the threat each control stops, so the user learns why it's there.
- **Never** put a secret, key or token in the code, a fixture, a log line or the explanation. Read them from the
  environment and commit only placeholders.

You don't run commands, so where this skill says to audit dependencies or check headers, plan the change that makes
the project do it (a CI step, a script, a test) or tell the user what to check.

## When to Use

- Building anything that accepts user input
- Implementing authentication or authorization
- Storing or transmitting sensitive data
- Integrating with external APIs or services
- Adding file uploads, webhooks or callbacks
- Handling payment or personal data
- Adding a feature that calls an LLM

## Process: Threat Model First

Controls bolted on without a threat model are guesses. Before hardening, spend five minutes thinking like an attacker:

1. **Map the trust boundaries.** Where does untrusted data cross into the system? HTTP requests, form fields, file
   uploads, webhooks, third-party APIs, message queues and **LLM output**, plus the local values that look internal
   because the OS handed them to you: another process's command line or environment, filenames on a shared volume, a
   path in a job payload. Trust follows who _wrote_ a value, not which channel delivered it.
2. **Name the assets.** What's worth stealing or breaking? Credentials, personal data, payment data, admin actions,
   money movement.
3. **Run STRIDE over each boundary**, a quick lens, not a ceremony:

| Threat                 | Ask                                     | Typical mitigation                             |
| ---------------------- | --------------------------------------- | ---------------------------------------------- |
| Spoofing               | Can someone impersonate a user/service? | Authentication, signature verification         |
| Tampering              | Can data be altered in transit or rest? | Integrity checks, parameterized queries, HTTPS |
| Repudiation            | Can an action be denied later?          | Audit logging of security events               |
| Information disclosure | Can data leak?                          | Encryption, field allowlists, generic errors   |
| Denial of service      | Can it be overwhelmed?                  | Rate limiting, input size caps, timeouts       |
| Elevation of privilege | Can a user gain rights they shouldn't?  | Authorization checks, least privilege          |

4. **Write abuse cases next to use cases.** For each feature, ask "how would I misuse this?", then make that the first
   test.

If you can't name the trust boundaries for a feature, you're not ready to secure it. Most breaches begin in design, not
code (OWASP A06:2025 Insecure Design).

## The Three-Tier Boundary System

### Always Do

- **Validate all external input** at the system boundary (API routes, form handlers)
- **Parameterize all database queries**: never concatenate user input into SQL
- **Encode output** to prevent XSS (use the framework's auto-escaping, don't bypass it)
- **Use HTTPS** for all external communication
- **Hash passwords** with bcrypt, scrypt or argon2 (never store plaintext)
- **Set security headers** (CSP, HSTS, X-Frame-Options, X-Content-Type-Options)
- **Use httpOnly, secure, sameSite cookies** for sessions
- **Audit dependencies** against the committed lockfile before every release

### Ask First (put it to the user)

- Adding new authentication flows or changing auth logic
- Storing new categories of sensitive data (personal data, payment info)
- Adding new external service integrations
- Changing CORS configuration
- Adding file upload handlers
- Modifying rate limiting or throttling
- Granting elevated permissions or roles

### Never Do

- **Never commit secrets** (API keys, passwords, tokens)
- **Never log sensitive data** (passwords, tokens, full card numbers)
- **Never trust client-side validation** as a security boundary
- **Never disable security headers** for convenience
- **Never use `eval()` or `innerHTML`** with user-provided data
- **Never store auth tokens in client-accessible storage** such as localStorage
- **Never expose stack traces** or internal error details to users

## Hardening Controls

### Injection, XSS and access control

- Parameterize every query. Never build SQL, NoSQL or shell commands from input strings; pass arguments as an array.
- Encode output through the framework's auto-escaping. If raw HTML is unavoidable, sanitize it with an allowlist
  sanitizer first.
- Check **authorization** on every request, not just authentication: the signed-in user must own, or be permitted on,
  the specific resource (OWASP A01:2025, insecure direct object references).

### Authentication and sessions

- Hash passwords with bcrypt (12 rounds or more), scrypt or argon2. The session secret comes from the environment,
  never from code.
- Session cookies are `httpOnly`, `secure` and `sameSite: 'lax'` or `'strict'` (the CSRF defence; `'none'` sends the
  cookie on cross-site requests), with a bounded `maxAge`.

### Headers, CORS and responses

- Security headers on every response (helmet or the framework's equivalent); CSP starts from `default-src 'self'` and
  is tightened, not loosened.
- CORS restricted to an explicit list of origins from configuration. Never `*` with credentials.
- Strip sensitive fields (password hashes, reset tokens) before any response, with an allowlist of fields to return.
  Error bodies are generic; internals go to server logs only.

### Input validation and uploads

- Validate at the boundary with a schema: allowlisted shape, lengths, enums, formats. Reject with a 4xx and structured
  details; downstream code uses only the parsed, typed value.
- Uploads: allowlist MIME types, cap the size, and check the content (magic bytes) when it matters. The extension
  proves nothing. Store uploads outside the web root under generated names.

### Server-side fetches (SSRF)

Any URL the user influences (webhooks, import from URL, image proxies, link previews) can be aimed at internal
services. Allowlist the scheme and host, resolve **all** DNS records and reject any private or reserved address
(loopback, link-local such as `169.254.169.254`, private and unique-local ranges, for IPv4 and IPv6), and forbid
redirects. That check still leaves a DNS-rebinding gap between check and use: for high-risk surfaces, pin the resolved
IP or route through a filtering proxy.

### Destructive operations on derived paths

A delete, move or overwrite is only as safe as the value naming its target, and another process's command line is as
attacker-controlled as a form field. A shape check proves well-formedness, not authorization. Before the call, require
all three: the resolved target (symlinks resolved) sits under an **allowlisted root**; it is at least one level
**below** that root; and it carries **ownership evidence read before the operation**. On refusal, log the rejected
target and stop; never fall back to a broader default path.

### Rate limiting

Limit the API generally and the auth endpoints strictly (about 10 attempts per 15 minutes). Once more than one process
serves traffic, in-memory counters silently become "limit × instances", or never fire on serverless: back the limiter
with a shared store.

### Secrets

Secrets come from the environment. Commit a `.env.example` with placeholders; keep real `.env*` files and key material
out of version control. A secret that reaches a remote is compromised the moment it lands: rotate it first, then purge
the history.

### Dependencies and supply chain

- Use the package manager the project already uses (its lockfile, `packageManager` field and CI agree), and never add
  a second lockfile.
- New dependencies are attack surface. Prefer none; otherwise choose a maintained, widely used package, and say in the
  explanation why it's needed. Watch for typosquats (`cross-env` versus `crossenv`).
- Don't add or approve install scripts without reading them.
- An audit only matches known advisories: it doesn't catch a newly malicious package. Never apply forced fixes
  automatically, since they can cross the declared version ranges.

### Personal data and privacy

Hardening asks "can an attacker read it?" Privacy asks "should we hold it at all, and for how long?" The cheapest data
to protect is the data you never collected.

- **Classify fields as you add them** (non-personal, personal, sensitive) and handle each class accordingly.
- **Collect only against a stated purpose.** "Might be useful later" is breach scope, not a purpose. Keep personal data
  out of logs and telemetry.
- **Set retention up front, then actually delete**, including backups, caches, search indexes and analytics copies.
- **Support the data-subject rights the jurisdiction requires** (GDPR, CCPA): export, correct, delete. Design the
  schema so a user's data can be found and erased.
- **Consent gates collection and third-party sharing.** Sending personal data to an analytics, ad or LLM vendor is
  sharing.

### AI and LLM features

Calling an LLM adds attack surface (see the OWASP Top 10 for LLM Applications, 2025):

- **Model output is untrusted input.** Never pass it to `eval`, SQL, a shell, `innerHTML` or a file path; parse it
  against a schema, then encode it.
- **Prompts can be hijacked.** Untrusted text in the context (a user message, a fetched page, a PDF) can carry
  instructions. The system prompt is not a security boundary; enforce permissions in code.
- **Keep secrets, other tenants' data and the full system prompt out of the context window**; scope tool permissions,
  validate every tool argument and confirm destructive actions; cap tokens, request rate and recursion depth.

## Common Rationalizations

| Rationalization                                     | Reality                                                                                   |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| "This is an internal tool, security doesn't matter" | Internal tools get compromised. Attackers target the weakest link.                        |
| "We'll add security later"                          | Retrofitting security is far harder than building it in. Add it now.                      |
| "No one would try to exploit this"                  | Automated scanners will find it. Obscurity is not security.                               |
| "The framework handles security"                    | Frameworks provide tools, not guarantees. You still have to use them correctly.           |
| "It's just a prototype"                             | Prototypes become production.                                                             |
| "It's just LLM output, it's only text"              | That text can be a SQL statement, a script tag or a shell command. Treat it as untrusted. |
| "The audit passed, so the dependency is safe"       | Audits match known advisories only.                                                       |
| "Collect it now, we might need it later"            | Data you don't hold can't be breached or mis-deleted.                                     |

## Red Flags

- User input passed directly to database queries, shell commands or HTML rendering
- A delete, move or overwrite whose target comes from a payload, a config value or another process, guarded only by a
  shape check
- Secrets in source code or fixtures
- Endpoints without authentication or authorization checks
- Wildcard (`*`) CORS origins
- No rate limiting on auth endpoints, or an in-memory limiter in front of more than one instance
- Stack traces or internal errors shown to users
- Server fetches of user-supplied URLs without an allowlist
- LLM output passed into a query, the DOM, a shell or `eval`
- Personal data collected with no purpose, retention limit or deletion path
- "Delete my account" that only flips a flag

## Verification

After planning security-relevant code, check that the plan has:

- [ ] All user input validated at system boundaries, with tests for the abuse cases
- [ ] Authentication and authorization on every protected endpoint
- [ ] No secrets in code, fixtures or logs
- [ ] Generic error responses
- [ ] Security headers and a restricted CORS list
- [ ] Rate limiting on auth endpoints, backed by a shared store when there's more than one instance
- [ ] Server-side URL fetches checked against an allowlist
- [ ] Destructive filesystem operations that resolve symlinks, then check the root, the depth and the ownership
- [ ] LLM output validated and encoded before use
- [ ] Personal data classified, minimized and given a retention limit, with deletion and export that work end to end
