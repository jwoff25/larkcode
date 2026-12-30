# Rust

Commands

- Setup `cargo fetch`, build `cargo build` (add `--all-targets` so tests and examples compile too), test `cargo test`. One module's tests: `cargo test walls::`; one file in `tests/`: `cargo test --test walls`.
- Many projects also hold `cargo fmt --check` and `cargo clippy --all-targets -- -D warnings`: write code that passes both.
- The first build takes minutes with big dependencies: add few, with only the features you use. Commit Cargo.lock.

Layout

- In a workspace with a root crate, plain `cargo test` and `cargo clippy` skip the other crates: list them all in `default-members`.
- A new file is compiled only once a `mod` line names it. Put the logic in `src/lib.rs` and keep `main.rs` thin: files in `tests/` and `examples/` can't reach into a binary.
- Unit tests go in the same file under `#[cfg(test)] mod tests`; tests of the public API in `tests/`.
- Set `edition = "2024"` in a new crate. Dead code gives a warning, so don't add functions before they are used.

Watch out for

- No `unwrap`, `expect` or indexing on anything from outside; return `Result` with `?`. An `expect` that can't fail says why.
- Errors: an enum per library (`thiserror` when the project has it) that keeps its cause, and a message that names the file or value. `main` prints errors with Display, not Debug.
- `env!("CARGO_MANIFEST_DIR")` is a folder on the build machine: embed files with `include_str!`, or find them beside `current_exe()`. A crate can't be packaged with files from outside its folder.
- Integer arithmetic panics on overflow in debug and wraps in release: use `checked_`, `saturating_` or `wrapping_`. `as` cuts off or saturates silently: use `try_from`. `usize` subtraction below 0 is the classic one.
- Floats: `f32` runs out of precision near edges and after many additions. Compare with a tolerance.
- `&s[a..b]` panics inside a character: use `chars` or `char_indices`. Borrow `&str` and `&[T]` in parameters.
- Restructure before you add `clone`, `Rc<RefCell>` or lifetimes to please the borrow checker. Two `borrow_mut` at once panic.
- Never hold a `std` lock over an `.await`, or block inside async code (`spawn_blocking` is for that). A future does nothing until it is awaited.
- `HashMap` order is random: sort, or use `BTreeMap`, when output or a test depends on it.
- No `unsafe` unless the task needs it, and then a `// SAFETY:` comment.

Tests

- `cargo test` runs tests at the same time in one process: no shared files, ports, environment variables or current folder. A test can return `Result` and use `?`.

Doc comments: `///`, and `//!` for a module. Their examples are compiled and run by `cargo test`.
