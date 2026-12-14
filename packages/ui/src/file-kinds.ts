import { type FileKind, fileKind } from "@larkcode/schema";

/** What each file colour means, for the tab's tooltip. */
export const FILE_KIND_LABELS: Readonly<Record<FileKind, string>> = {
  code: "Code",
  test: "Tests",
  config: "Config, build file or asset",
};

/** The class that colours a file's tab or row by what the file is for. */
export function fileKindClass(path: string): string {
  return `file-kind-${fileKind(path)}`;
}
