import { type Message, msg, textOf } from "@larkcode/i18n";
import type { Io } from "./io.js";

/**
 * Larkun, the LarkCode bird, in plain ASCII so it renders in every terminal (including Windows consoles without
 * UTF-8): the graph-arrow head, the round body, the mask with its one eye, the yellow belly and the feet. Each line is the same width so
 * the text beside it lines up.
 */
const BIRD = [
  "  \\._/\\._/> ",
  "  /  (o)  \\  ",
  " |#########| ",
  "  \\ \\___/ /  ",
  "   '-...-'   ",
  "    /|  |\\   ",
] as const;

/** The belly, coloured with the brand yellow when colour is on. */
const BELLY = "\\___/";

const YELLOW = "\u001b[33m";
const BOLD = "\u001b[1m";
const RESET = "\u001b[0m";

/** Text printed to the right of the bird, by bird line. */
const CAPTION: Readonly<Record<number, Message>> = {
  1: msg("LarkCode"),
  2: msg("plans everything, then"),
  3: msg("teaches you the code"),
};

/** The bird banner as lines, with ANSI colour only when `color` is true. */
export function birdBanner(options: { color: boolean }): string[] {
  const { color } = options;
  return BIRD.map((line, index) => {
    const bird = color ? line.replace(BELLY, `${YELLOW}${BELLY}${RESET}`) : line;
    const caption = CAPTION[index];
    if (caption === undefined) return bird.trimEnd();
    const text = color && index === 1 ? `${BOLD}${textOf(caption)}${RESET}` : textOf(caption);
    return `${bird}  ${text}`;
  });
}

/**
 * Whether to print the banner: only for a person at a terminal, so piped output, scripts, agent tools and CI logs
 * stay plain. `LARKCODE_NO_BANNER` (any value but "" or "0") turns it off, as does `TERM=dumb`.
 */
export function shouldShowBanner(io: Pick<Io, "env" | "stdoutIsTTY">): boolean {
  if (io.stdoutIsTTY !== true) return false;
  const off = io.env.LARKCODE_NO_BANNER;
  if (off !== undefined && off !== "" && off !== "0") return false;
  if (io.env.CI !== undefined && io.env.CI !== "" && io.env.CI !== "false") return false;
  return io.env.TERM !== "dumb";
}

/** Colour follows the NO_COLOR convention (https://no-color.org): any non-empty value turns it off. */
export function useColor(env: Io["env"]): boolean {
  return (env.NO_COLOR ?? "") === "" && env.TERM !== "dumb";
}

/** Prints the banner and a blank line when `shouldShowBanner` allows it. */
export function printBanner(io: Pick<Io, "env" | "stdoutIsTTY" | "out">): void {
  if (!shouldShowBanner(io)) return;
  for (const line of birdBanner({ color: useColor(io.env) })) io.out(line);
  io.out("");
}
