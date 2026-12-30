# Shell scripts

Commands

- Check syntax with `bash -n script.sh`, and with `shellcheck script.sh` when it is installed. Test by running the script on a temporary folder; bats when the project has it.
- The first line names the shell the script needs. `#!/bin/sh` means no arrays, no `[[ ]]`, no `pipefail` on older systems. macOS has bash 3.2: no associative arrays, `mapfile` or `${x,,}` there.
- A new script has to be executable; otherwise run it as `bash script.sh`.

Watch out for

- `set -euo pipefail` at the top of a bash script, but know its gaps: `-e` is off inside `if`, `&&`, `||` and functions called from them, and `local x=$(cmd)` hides the failure (declare first, then assign). `grep` without a match exits with 1.
- Quote every expansion: `"$file"`, `"$@"`, `"${files[@]}"`. Loop over files with a glob or `find ... -print0 | while IFS= read -r -d '' f`, never over `$(ls)`. Put `--` before names that may start with a dash.
- A `while` loop behind a pipe runs in a subshell, and its variables are lost: `done < <(cmd)` in bash.
- `rm -rf "${dir:?}/"` so that an empty variable stops the script. Make temporary folders with `mktemp -d` and remove them in `trap ... EXIT`.
- `cd "$dir" || exit 1`, and find files by the script's own folder, not by where the user stands.
- macOS and Linux differ: `sed -i ''` or `sed -i`, `date -d` or `date -v`, `readlink -f`, `stat`. Use what works on both.
- Errors go to stderr (`>&2`) with an exit code that isn't 0. Check that needed programs exist (`command -v jq`) and say which one is missing.
- No `eval` and no `curl | sh` in what you write; no secrets as arguments, where every user can see them.
- `[ "$a" -eq "$b" ]` for numbers, `=` for text. `$((010))` is 8.

Comments: a short header says what the script does, its arguments and an example.
