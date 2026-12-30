# Go

Commands

- Setup `go mod download`, build `go build ./...` (or `go vet ./...`, which also compiles the tests), test `go test ./...`. One package: `go test ./internal/store`; one test: add `-run '^TestName$'`.
- `go test -race ./...` when goroutines share anything (it needs a C compiler).
- go.mod names every imported module; `go mod tidy` corrects it and go.sum. An unused import or variable is a compile error.

Layout

- One package per folder, and `package main` only for programs (`cmd/<name>/`). Import cycles don't compile: put the shared type in the package that both use. `internal/` keeps packages private.
- Define an interface where it is used, small, and only once something needs it; return concrete types.

Watch out for

- Handle every error, and add context with `fmt.Errorf("load config: %w", err)`; compare with `errors.Is` and `errors.As`, not `==` or text. No `panic` for ordinary failures.
- A nil pointer stored in an interface isn't `== nil`: return a plain `nil` error.
- Writing to a nil map panics. `append` may or may not share memory with the original: use `slices.Clone` before you keep or change a slice someone else holds.
- A nil slice encodes to JSON as `null`, an empty one as `[]`. Only exported fields are encoded. A missing field and a zero look the same: use a pointer when it matters.
- Map order is random: sort the keys before you print or compare.
- Every goroutine has a way to end (a context, a closed channel), and someone waits for it. Only the sender closes a channel. Don't copy a struct that holds a `sync.Mutex`.
- `defer` runs at the end of the function, not of the loop's round. Check the error of `Close` on files you wrote.
- `http.DefaultClient` has no timeout. Close `resp.Body`. After `http.Error`, return. Set timeouts on `http.Server`.
- `len(s)` counts bytes; `range` gives runes. Integer division cuts off, and overflow is silent.
- The loop variable is new in every round since `go 1.22` in go.mod; before that, closures share it.

Tests

- Table tests with `t.Run`, `t.TempDir()`, `t.Setenv`, `t.Cleanup`, and `httptest` for handlers. `t.Fatal` only from the test's own goroutine. Wait on a channel or use `testing/synctest`, not `time.Sleep`.

Doc comments start with the name they describe. gofmt's layout is not a matter of taste.
