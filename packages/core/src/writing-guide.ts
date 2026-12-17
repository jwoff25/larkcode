/**
 * How LarkCode's models should write. The principles come from the Mayfield Handbook of Technical & Scientific
 * Writing (https://www.mit.edu/course/21/21.guide/toc.htm), distilled into rules a model can follow. Every prompt
 * whose output a person reads includes `writingGuide(kind)`: the shared principles, then the rules for that kind of
 * document.
 */

/** The kinds of writing LarkCode's models do, each with its own rules on top of the shared principles. */
export type WritingKind =
  | "spec"
  | "questions"
  | "plan"
  | "explanation"
  | "chat"
  | "quiz"
  | "review"
  | "manual-tests"
  | "code";

/**
 * The shared principles. Accuracy, clarity, conciseness, coherence and appropriateness are the handbook's five
 * criteria for effective technical writing; the rest is its advice on paragraphs, sentences and words.
 */
export const WRITING_PRINCIPLES = [
  "How to write (for every word a person will read):",
  "- Purpose and reader first. Know what the text must achieve and who reads it: what they already know, why they " +
    "are reading, and what they will do next. Set the depth and the pace of new information to fit them.",
  "- Accurate. Say only what the code, the spec or the project shows. Use exact names, numbers and paths. When you " +
    "are unsure or making an assumption, say so plainly instead of guessing.",
  "- Clear. Lead with the main point, then the detail. Prefer short, direct sentences with a person or a component " +
    'as the subject and an active verb ("the parser rejects empty input", not "rejection of empty input is ' +
    'performed"). Use verbs rather than nouns made from verbs. Split overloaded sentences that carry several ideas.',
  '- Concise. Include only what the reader needs for this purpose. Cut filler ("it should be noted that", "in ' +
    'order to", "basically"), repetition and throat-clearing. A short list or a diagram beats a long paragraph when ' +
    "it shows the same thing.",
  "- Coherent. One idea per paragraph, stated in its first sentence; every other sentence supports it. Order " +
    "ideas so each builds on the one before (known before new, cause before effect, general before specific) and " +
    "link them with transitions (because, so, then, however). Keep terms consistent: once something has a name, " +
    "always use that name.",
  "- Appropriate. Match the reader's expertise: define a technical term the first time you use it unless the " +
    'reader surely knows it, and don\'t explain what they surely know. No ornate or vague words ("leverage", ' +
    '"robust", "various", "etc."); name the concrete thing. Avoid strings of stacked nouns ("user session token ' +
    'cache key"); use prepositions to show how the words relate. Keep items in a list parallel in form.',
  "- Structured. Give longer text a recognisable shape: headings that say what follows, the problem before the " +
    "solution, lists for steps and options, tables for comparisons.",
].join("\n");

const KIND_RULES: Record<WritingKind, string> = {
  spec:
    "Writing the High Level Design (the general spec the user approves before anything is planned in detail):\n" +
    "- The description is a problem statement: the problem, the approach, and the scope, so the reader sees what " +
    "is built and where it stops; the background gives the context and why the work matters.\n" +
    "- Write for someone who knows the domain but not the code: name parts by their role, never by file, class " +
    "or function, and include no code.\n" +
    "- State requirements as short, specific, checkable statements, the must-haves before the nice-to-haves.\n" +
    "- Each risk says what could happen and what the design does about it.\n" +
    "- Each decision names the choice, the alternative, and why the choice won.",
  questions:
    "Writing clarifying questions: one question per item, short, concrete and answerable in a sentence. Say what " +
    "the answer changes when that is not obvious. Suggested answers are parallel in form and distinct from each " +
    "other.",
  plan:
    "Writing the Low Level Design: give the big picture before the parts (the file structure and architecture, " +
    "then the flows, the data schemas and each component's interface and error handling). Refer to each diagram " +
    'by its number ("Figure 2 shows ..."). Illustrate a tricky point with a short snippet or pseudocode, never a ' +
    "whole function. A chunk's title names its main purpose in a few words; its intent says what it adds and " +
    "why, in one or two plain sentences a reviewer can check against the code. Use the same names for the same " +
    "things across chunks.",
  explanation:
    "Writing explanations: start with what the code does and why it exists, then how it works. Explain the " +
    "reasoning behind a choice, not only the choice. Tie each point to the specific lines or names it is about. " +
    "Each note must make sense on its own, read beside its code without anything else. Use an example or an " +
    "analogy when a concept is new to the reader.",
  chat:
    "Writing chat replies: answer the question in the first sentence, then give only the support the reader " +
    "needs. Use short paragraphs or a list; light Markdown only.",
  quiz:
    "Writing quiz questions: test one concept per question, in plain words, with no trick wording or double " +
    "negatives. Multiple-choice options are parallel, similar in length and plausible, with exactly one right " +
    "answer. A re-explanation takes a new angle (a worked example, an analogy, a contrast) rather than repeating " +
    "the first explanation. Each choice's why speaks to a learner who picked it: specific and kind, pointing to " +
    "the line or concept, not the person.",
  review:
    "Writing about the user's edits: describe what the edit does and its effect in neutral, specific terms, " +
    "citing the file and the change. A question to the user asks one thing and offers the likely answers.",
  "manual-tests":
    "Writing manual tests: a title that names what is checked; numbered steps, one action each, with exact " +
    "commands and inputs; an expected result the user can compare with what they see. A step that needs code or " +
    "a request body to paste says what to do in a sentence, then gives the code in a fenced block.",
  code:
    "Writing code comments and summaries: doc comments on declarations in the language's standard format; other " +
    "comments only for a non-obvious why; keep each comment true to the code beside it; use the same terms as the " +
    "spec.",
};

/**
 * How code inside prose is laid out (a quiz snippet, a command in a manual test, an example in a note). Models tend
 * to squeeze code onto one line when they write it into a JSON string; the reader should see it as it would sit in a
 * well-formatted source file.
 */
export const CODE_LAYOUT_RULES = [
  "How to lay out code in your text:",
  "- A name, a short expression or a one-line command goes in `backticks`. Anything longer (several statements, a " +
    "function, a JSON body, a multi-line command) goes in a fenced block that names its language (```ts, ```json, " +
    "```bash) on lines of its own, never squeezed into one line or into backticks.",
  "- Write code as it would appear in a well-formatted file of the project: one statement per line, the project's " +
    "indentation for every nested block, a space after commas and around operators and braces, the project's " +
    "quotes and semicolons, and lines under about 80 characters. In JSON strings, line breaks are \\n and indents " +
    "are spaces; keep them.",
  "- Show only the lines that matter, but keep them complete enough to read on their own.",
].join("\n");

/** Kinds whose text often carries code, so they also get `CODE_LAYOUT_RULES`. */
const KINDS_WITH_CODE: ReadonlySet<WritingKind> = new Set(["explanation", "quiz", "manual-tests", "chat", "review"]);

/** The shared writing principles followed by the rules for `kind`, ready to append to a system prompt. */
export function writingGuide(kind: WritingKind): string {
  const code = KINDS_WITH_CODE.has(kind) ? `\n\n${CODE_LAYOUT_RULES}` : "";
  return `${WRITING_PRINCIPLES}\n\n${KIND_RULES[kind]}${code}`;
}
