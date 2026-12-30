# SQL and databases

Commands

- Migrations run through the project's own tool, in order, and never get edited once they are shared: add a new one. Try each on an empty database and on one that has rows.
- Tests run on the same kind of database as the real one where it can be had. SQLite accepts things Postgres and MySQL refuse.

Watch out for

- Values are always parameters, never glued into the text. Table and column names can't be parameters: choose them from a fixed list.
- `NULL = NULL` isn't true: `IS NULL`. `NOT IN (...)` finds nothing when the list holds a NULL: `NOT EXISTS`. `count(column)` skips NULLs, `sum` of no rows is NULL.
- A condition on the right-hand table in `WHERE` turns a `LEFT JOIN` into an inner one: put it in `ON`. Joining two "many" sides multiplies the rows before `sum` and `count`.
- Without `ORDER BY` the order is random, and with `LIMIT` it needs a unique last column. For long lists, page by the last key seen, not by a growing `OFFSET`.
- Let the database hold the rules: `NOT NULL`, `UNIQUE`, `CHECK`, foreign keys. Checking first and then inserting is a race: insert and handle the conflict (`ON CONFLICT`, `ON DUPLICATE KEY`).
- Changes that belong together are in one transaction, without network calls inside. Read and then write needs a lock (`FOR UPDATE`) or one statement (`SET stock = stock - 1 WHERE stock > 0`), and a look at how many rows changed.
- Index what you filter, join and sort by; Postgres doesn't index foreign keys by itself. A function on a column (`lower(email)`) needs an index on that expression. No query per row.
- Money is `numeric` or whole cents; times are `timestamptz` in Postgres, UTC elsewhere.
- On a big live table, add a column as nullable, fill it in batches, then make it required; create indexes `CONCURRENTLY` in Postgres (outside a transaction). Renaming or dropping something breaks the version still running.
- SQLite: `PRAGMA foreign_keys = ON` for every connection, WAL mode and a busy timeout for more than one user, column types are only hints unless the table is `STRICT`.
- `UPDATE` and `DELETE` always have a `WHERE` you have tried as a `SELECT`.
