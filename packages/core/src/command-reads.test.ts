import { describe, expect, it } from "vitest";
import { filesOnlyRead } from "./command-reads.js";

/** Splits on spaces, so each case reads like the command. */
const files = (command: string) => filesOnlyRead(command.split(" "));

describe("filesOnlyRead", () => {
  it.each([
    ["sed -n 340,410p src/store.test.ts", ["src/store.test.ts"]],
    ["sed -n -e 1p -e $p a.txt b.txt", ["a.txt", "b.txt"]],
    ["sed -ne /start/,/end/p a.txt", ["a.txt"]],
    ["sed s/a\\/b/c/g a.txt", ["a.txt"]],
    ["sed -E s|[a-z]+|x|2g;5q a.txt", ["a.txt"]],
    ["sed /[[:space:]]$/!d a.txt", ["a.txt"]],
    ["find src -type f ( -name *.ts -o -name *.js )", ["src"]],
    ["git log --oneline -5", []],
    ["git show HEAD:src/a.ts", ["src/a.ts"]],
    ["git diff --stat main..topic -- src/a.ts", ["main..topic", "src/a.ts"]],
    ["git log -L1,5:.env", [".env"]],
    ["git branch -a", []],
    ["git stash list", []],
    ["rg -n -g *.ts /api/users src", ["src"]],
    ["rg --files src", ["src"]],
    ["rg -e a -e b", []],
    ["jq -r .name package.json", ["package.json"]],
    ["sort -k 2 a.txt", ["a.txt"]],
  ])("knows that %s only reads", (command, expected) => {
    expect(files(command)).toEqual(expected);
  });

  it.each([
    // sed writes in place, writes files with w, runs programs with e, and reads scripts and files it isn't given.
    "sed -i s/a/b/ a.txt",
    "sed -n -i.bak 1p a.txt",
    "sed -ni 1p a.txt",
    "sed --in-place s/a/b/ a.txt",
    "sed -f script.sed a.txt",
    "sed wout.txt a.txt",
    "sed 1e a.txt",
    "sed 1r/etc/passwd a.txt",
    "sed s/a/b/w a.txt",
    "sed s/a/b/gw/tmp/x a.txt",
    "sed s/a/b/e a.txt",
    "sed p;w/tmp/x a.txt",
    "sed s/[/]/x/w/p a.txt",
    "sed s/[]/]/x/w/p a.txt",
    "sed -n -- 1p a.txt",
    "find . -delete",
    "find . -exec rm {} ;",
    "find . -fprint out",
    "find -L . -name x",
    "git diff --output=x",
    "git diff --outp=x",
    "git log --ext-diff",
    "git -c core.pager=x log",
    "git branch topic",
    "git branch -D topic",
    "git tag v1",
    "git stash",
    "git grep -O a",
    "git checkout .",
    "rg --pre ./x a",
    "rg --pre=./x a",
    "rg -L a",
    "sort -o out a.txt",
    "sort -no out a.txt",
    "sort --compress-program=x a.txt",
    "uniq a.txt out.txt",
    "tree -o out",
    "jq env.SECRET a.json",
    "jq -f x a.json",
    "awk {print} a.txt",
    "./sed -n 1p a.txt",
    "constructor a",
    "node x.js",
  ])("doesn't take %s for one that only reads", (command) => {
    expect(files(command)).toBeUndefined();
  });

  it("reads a sed script with spaces and lines, and no w hidden after one", () => {
    expect(filesOnlyRead(["sed", "-n", "1,5 p; 10 p\n$ =", "a"])).toEqual(["a"]);
    expect(filesOnlyRead(["sed", "-n", "1p\nw out", "a"])).toBeUndefined();
    expect(filesOnlyRead(["sed", "s/a/b\\\nc/\nw out", "a"])).toBeUndefined();
  });
});
