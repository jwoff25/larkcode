import { describe, expect, it } from "vitest";
import { isDestructiveCommand } from "./command-risk.js";

const words = (command: string) => command.split(" ");

describe("isDestructiveCommand", () => {
  it.each([
    "rm -rf dist",
    "/bin/rm x",
    "C:\\\\Windows\\\\cmd.exe /c x",
    "Remove-Item x",
    "sudo rm x",
    "sudo -u bob /bin/rm x",
    "env A=1 rm x",
    "xargs -n1 rm",
    "nohup sudo sh x.sh",
    "npx rimraf dist",
    "pnpm dlx rimraf dist",
    "find . -delete",
    "find . -name x -exec rm {} +",
    "xargs find -delete",
    "git clean -fd",
    "git reset --hard",
    "git -C lib reset --hard",
    "git -c a=b --no-pager reset --har HEAD~",
    "git checkout .",
    "git checkout -- a.ts",
    "git checkout -qf main",
    "git switch --discard-changes main",
    "git restore a.ts",
    "git restore --staged --worktree a.ts",
    "git branch -D old",
    "git branch -d --force old",
    "git stash drop",
    "git stash clear",
    "git rm a.ts",
    "git push --force",
    "git push -uf origin main",
    "git push --force-with-lease",
    "git push origin +main",
    "git push origin :old",
  ])("%s", (command) => {
    expect(isDestructiveCommand(words(command))).toBe(true);
  });

  it.each([
    "git status",
    "git -C lib status",
    "git reset HEAD~",
    "git checkout main",
    "git checkout -b feature",
    "git restore --staged a.ts",
    "git branch -d merged",
    "git stash",
    "git rm --cached a.ts",
    "git push -u origin main",
    "npm install rimraf",
    "npx prettier --write .",
    "find . -name rm",
    "find . -exec grep x {} +",
    "sudo ls",
  ])("not %s", (command) => {
    expect(isDestructiveCommand(words(command))).toBe(false);
  });

  it("looks inside a command given as one argument", () => {
    expect(isDestructiveCommand(["env", "-S", "rm -rf x"])).toBe(true);
  });

  it("is quick with many launchers in a row", () => {
    expect(isDestructiveCommand(Array.from({ length: 64 }, () => "env"))).toBe(false);
  });
});
