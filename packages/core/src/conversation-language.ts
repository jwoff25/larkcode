import { currentLanguage, LANGUAGE_NAMES, type Language, msg, textOf } from "@larkcode/i18n";
import { estimateTokens, type ModelProvider } from "@larkcode/providers";
import type { Role } from "@larkcode/schema";
import { conversationLanguage } from "./document-language.js";
import { HarnessStore } from "./store.js";

/** What only holds for one language, added to its rule. */
const LANGUAGE_STYLE: Readonly<Record<Language, string>> = {
  en: "",
  ja:
    " Write natural Japanese, not a word-for-word translation: polite (です・ます) where you speak to the user, and plain " +
    "and short in titles, lists and code comments. Write technical terms the way Japanese programmers do. A title that " +
    "should start with a verb becomes a short Japanese phrase that ends in one (such as 「設定を保存する」). Where a " +
    "limit is given in words, count two or three Japanese characters as one word.",
};

const ENGLISH_NAMES: Readonly<Record<Language, string>> = { en: "English", ja: "Japanese" };

/** The parts of the app the chat tells the user to look at or press, by the names they have on screen. */
const SCREEN_NAMES = [
  msg("Plan"),
  msg("Changes"),
  msg("Code"),
  msg("Terminal"),
  msg("History"),
  msg("Quiz"),
  msg("Manual tests"),
  msg("Approve"),
  msg("Reject"),
  msg("Next"),
  msg("Back"),
  msg("Settings"),
  msg("API keys…"),
  msg("Write the LLD"),
];

/** Tells a model to write in `language`; `role` gets what only it needs. */
export function languageRule(language: Language, role: Role): string {
  const name = ENGLISH_NAMES[language];
  const shownAs = language === "en" ? name : `${name} (${LANGUAGE_NAMES[language]})`;
  return (
    "# Language\n\n" +
    `The user chose ${shownAs} for this project. Write everything a person reads in ${name}: your replies and ` +
    "questions, titles, designs, diagrams, plans, explanations, notes, quizzes, manual tests, reasons, summaries and " +
    "reviews, and the comments and doc comments in the code you write. This wins over the language of these " +
    "instructions and their examples, of the code around yours, of the designs you are given and of what the user " +
    `writes.${LANGUAGE_STYLE[language]}\n\n` +
    "Keep as they are: the JSON keys and the fixed values the answer's schema names, identifiers, file names and paths, " +
    "commands, and the names of products and libraries. Copy text you quote from a file exactly, or it can't be found " +
    "there. Leave comments that are already in the code as they are, unless you change what they describe.\n\n" +
    "The text the product itself shows its own users follows the request and the project's interface instead. Use " +
    `${name} for it when neither settles the language.${role === "planner" ? screenNames() : ""}`
  );
}

/** What LarkCode's own screen calls its parts, when the screen isn't in English as the instructions are. */
function screenNames(): string {
  const shown = currentLanguage();
  if (shown === "en") return "";
  const names = SCREEN_NAMES.map((name) => `${name.message} = ${textOf(name, shown)}`);
  return (
    `\n\nLarkCode's own screen is in ${ENGLISH_NAMES[shown]}. When you tell the user where to look or what to press, ` +
    `use the names they see: ${names.join("; ")}.`
  );
}

/**
 * `provider`, made to write in the project's conversation language. Read on every request, so a change in Settings
 * reaches the next model call. A project that sets no language, in a LarkCode shown in English, gets no rule: the
 * models then answer as they always have.
 */
export function withConversationLanguage(provider: ModelProvider, role: Role, projectRoot: string): ModelProvider {
  const store = new HarnessStore(projectRoot);
  const rule = async (): Promise<string | undefined> => {
    const own = (await store.exists()) ? (await store.readConfig()).language : undefined;
    const language = conversationLanguage({ language: own });
    return own === undefined && language === "en" ? undefined : languageRule(language, role);
  };
  return {
    id: provider.id,
    capabilities: {
      ...provider.capabilities,
      addedPromptTokens: async () =>
        ((await provider.capabilities.addedPromptTokens?.()) ?? 0) + estimateTokens((await rule()) ?? ""),
    },
    async generateText(request) {
      const added = await rule();
      return provider.generateText(
        added === undefined ? request : { ...request, system: `${request.system ?? ""}\n\n${added}`.trimStart() },
      );
    },
  };
}
