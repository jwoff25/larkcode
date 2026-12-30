# Python

Commands

- With uv (uv.lock, or uv installed): `uv sync`, `uv run pytest`, `uv run python -m pkg`. Otherwise a virtual environment: `python3 -m venv .venv`, then `.venv/bin/python -m pip install -r requirements.txt` and `.venv/bin/python -m pytest`. Never install into the system Python: Homebrew and Linux distributions refuse it.
- A check command is one program without a shell, so write setup with two steps as `["sh", "-c", "python3 -m venv .venv && .venv/bin/python -m pip install -r requirements.txt"]`, and call tools by their path in .venv; nothing is activated.
- There is no compile step. When the project has mypy, pyright or ruff, that is the build check; else `python3 -m compileall -q src` at least finds syntax errors.
- One test file: `pytest tests/test_x.py`. pytest exits with 5 when it finds no tests.

Setup that breaks imports

- Tests import the package only when it is installed (`pip install -e .`, which needs a `[build-system]`) or pytest is told where it is (`pythonpath = ["src"]` under `[tool.pytest.ini_options]`).
- Set `requires-python` and don't use syntax newer than it.
- Don't name a file like a module it imports (`random.py`, `types.py`, `email.py`).

Watch out for

- Default arguments are made once: no `def f(items=[])`; use `None`. Closures in a loop see the last value.
- `if x:` is false for 0, "" and empty lists: write `is None` when you mean missing.
- `bool` is an `int`: rule it out when you validate numbers. `round(2.5)` is 2. Money is `Decimal`, made from a string.
- Use aware times (`datetime.now(timezone.utc)`), and never compare them with naive ones.
- Pass `encoding="utf-8"` when you open text; `newline=""` for csv.
- Catch the exception you expect, never a bare `except:`; `raise ... from err` keeps the cause. `assert` is dropped by `-O`, so it doesn't validate input.
- A blocking call (`requests`, `time.sleep`) inside `async def` stops everything else. Keep a reference to tasks from `create_task`.
- `subprocess.run([...], check=True)` with a list, not `shell=True`. No `pickle`, `eval` or `yaml.load` on outside data.
- Code that runs on import (a server, argument parsing) goes under `if __name__ == "__main__":`.

Tests

- Use `tmp_path`, `monkeypatch` and `capsys` rather than real folders, environment and output. Patch a name where it is used, not where it is defined. Compare floats with `pytest.approx`.

Style: type hints on public functions, docstrings.
