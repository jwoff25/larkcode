# Elixir

Commands

- Setup `mix deps.get`, build `mix compile --warnings-as-errors`, test `mix test`. One file: `mix test test/cart_test.exs`, one test: add `:line`. Many projects also hold `mix format --check-formatted`.
- On a new machine Mix needs `mix local.hex --force` and `mix local.rebar --force` once.
- With Ecto, `mix test` needs a running database; Phoenix has an alias in mix.exs that creates it.
- Settings read when the program starts (secrets, URLs) go in `config/runtime.exs`: `config.exs` is read when compiling.

Watch out for

- Data never changes: use the returned value. Assigning inside an `if` or `case` doesn't change the variable outside it.
- `{:ok, value}` and `{:error, reason}` for expected failures, `with` for several in a row; functions with `!` raise. Only match `{:ok, x} =` when a failure should crash.
- Never `String.to_atom` on outside data (atoms are never freed): `String.to_existing_atom`. Don't mix atom and string keys in one map: params from outside have string keys.
- `map.key` raises when the key is missing, `map[:key]` gives nil. Structs don't support `[]`.
- `length/1` walks the list, and `++` copies the left side: build a list by prepending, then reverse.
- A process runs one message at a time: no slow work inside a GenServer call (5 s limit), and no GenServer where a plain module will do. Start processes under a supervisor, with `Task.Supervisor` for background work.
- `a / b` is always a float: `div` and `rem`. Money is Decimal or whole cents. `and`/`or` need booleans, `&&`/`||` don't.
- Compare dates with `Date.compare` or `Date.after?`, not `<`.
- Ecto: every write through a changeset; `unique_constraint` with the index behind it; preload what a view reads; `Ecto.Multi` or a transaction for changes that belong together; `^` for values in queries.
- LiveView: `mount` runs twice, so subscribe and start timers only when `connected?(socket)`. Streams for long lists. Check permissions in every `handle_event`.

Tests

- `use ExUnit.Case, async: true` unless the test changes something global (application settings, a named process). `start_supervised!` for processes, `assert_receive` rather than `Process.sleep`. Files end in `_test.exs`.

Doc comments: `@moduledoc`, `@doc` with `iex>` examples run by `doctest`, `@spec` on public functions.
