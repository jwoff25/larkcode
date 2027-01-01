import { z } from "zod";
import { LarkCodeError } from "./errors.js";

// How LarkCode goes about a bug: the cause first, from evidence, then the change. Without this a model told that its
// fix "still doesn't work" wrote working code again and again, while the user's server ran the version before the fix.

/**
 * How the chat looks into a bug the user reports, before it has any code changed. The same for every language: what is
 * specific to a project comes from looking at it.
 */
export const FIND_CAUSE_GUIDE =
  "When the user says that something is broken, or that a fix didn't help, find the cause before you have any code " +
  "changed, as an experienced programmer would:\n" +
  '1. Read the evidence. Use the "app" tool: the error is often in what the Terminal panel printed, and it lists what ' +
  "runs from the project. Read the project's own log files too, when it writes any. Then read the code the evidence " +
  "points to.\n" +
  "2. Ask whether the user runs the code you are reading. The prompt lists the programs running from the project and " +
  "the files changed since each started. A program that loads its code once goes on running the old code until it is " +
  "started again, in any language. One that reloads itself may not reload everything: a page can update by itself " +
  "while the server behind it doesn't. Look at how the program is started to tell. A build that wasn't made again, a " +
  "container, a cache, other settings or other data do the same.\n" +
  "3. When the code is right and what runs is old or different, don't change code: choose answer, say what you saw " +
  "that shows it, and what to do, such as pressing Ctrl+C in the Terminal panel and running the command again. Say " +
  "what restarting loses, if you can tell. They can write back if it still fails.\n" +
  "4. When the code is at fault, route the fix as usual, and put the evidence in the brief or note: the exact error, " +
  "where it comes from, what the user did, and whether you know the cause or only suspect it.\n" +
  "5. When the evidence doesn't tell, don't guess: choose answer and ask for the one thing that would settle it, such " +
  "as the error text or what they clicked, and say where to find it.\n" +
  'When the user says "it still doesn\'t work" after a fix, the explanation behind that fix may be wrong. Start again at ' +
  "1 instead of adding to it, and check 2 first: did what they run start before the fix? Skip all this for something " +
  "plain from the code or the message, such as a typo, a wording, a colour or spacing, and for an error whose cause " +
  "the message already shows: a small fix should start quickly.";

/** How the chunker goes about a fix. */
export const PROVE_CAUSE_RULES =
  "- See the problem happen before you change anything, when a test or a command you have can show it: the same steps, " +
  "on the code as it is. Once it is fixed, run the same again. Don't change code on a guess: when you can't make it " +
  "happen and the evidence doesn't name the cause, make the code report what goes wrong there (the error it swallows, " +
  "say), and tell the user that this is what you did.\n" +
  "- When the user says an earlier fix didn't help, the explanation behind it may be wrong. Start again from the " +
  "evidence, rather than add to that fix.\n";

/** Added to `PROVE_CAUSE_RULES` for a model that works in steps, which can finish without changing a file. */
export const NOT_THE_CODE_RULE =
  "- When the code already does what the user wants where you ran it, and the cause lies elsewhere (a program that was " +
  "started before the last change, an old build, a cache, settings or data of theirs), change nothing and call " +
  "`finish` with `notTheCode`. Never use it only because you couldn't find the cause.\n";

/** What `finish` takes for a fix, next to its own fields. */
export const notTheCodeField = z
  .string()
  .trim()
  .max(1500)
  .optional()
  .describe(
    "Only when you changed nothing because the code isn't at fault: what you ran that shows it works, what is probably " +
      "wrong instead, and what the user should do now, such as starting their app again. For the user, in plain words",
  );

/**
 * A fix the user asked for that needs no change to the code, because the code works and the cause is somewhere else.
 * The message says what was found and what to do, for the user.
 */
export class NotTheCodeError extends LarkCodeError {
  override name = "NotTheCodeError";
}
