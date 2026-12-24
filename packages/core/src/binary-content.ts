/** How a binary file's contents read as text (see `GitHelper.showFile`): its blob, so it can be written back. */
const BINARY_STAND_IN = /^\(binary file ([0-9a-f]{40}|[0-9a-f]{64})\)$/;

/** What stands for the contents of a binary file wherever a file's text is expected. */
export function binaryStandIn(blob: string): string {
  return `(binary file ${blob})`;
}

/** The blob `content` stands for (see `binaryStandIn`), or undefined when it is ordinary content. */
export function binaryBlobOf(content: string): string | undefined {
  return BINARY_STAND_IN.exec(content)?.[1];
}

/** Whether `content` came from a binary file: it stands for one, or holds a NUL as git's own check looks for. */
export function isBinaryContent(content: string): boolean {
  return content.includes("\0") || binaryBlobOf(content) !== undefined;
}
