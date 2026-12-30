/**
 * How LarkCode's models write code: the way a careful senior programmer would, so the user learns good habits from
 * every chunk. Every prompt that writes project code (the answer key, a chunk rewritten around the user's edits, an
 * alternative to a rejected chunk) includes these rules.
 */
export const CODE_CRAFT_RULES = [
  "How to write the code:",
  "- Document each function, method, class and interface declaration in the language's standard doc-comment " +
    "format: what it does, and its parameters, return value and errors where the signature doesn't make them " +
    "obvious. Follow the project's own style when it has one.",
  "- No other comments, except one that explains a non-obvious why. Never restate the code, narrate steps, mark " +
    "sections or leave TODOs.",
  "- Don't repeat yourself. Logic needed twice goes in one function; a value used twice goes in one named " +
    "constant. Refactor the project's existing code when that removes duplication or lets the new code reuse it, " +
    "instead of copying it.",
  "- Clean code: small functions that do one thing, names that say what and why, no magic numbers or strings, no " +
    "dead code, no needless variables, wrappers or verbosity, early returns over deep nesting.",
  "- Use design patterns where they fit and not elsewhere: a factory when callers choose among implementations, " +
    "one shared instance (a singleton) for something the program should create once, such as a database client " +
    "or its configuration, a strategy or adapter for behaviour that varies. Don't add a pattern, layer or " +
    "interface the code doesn't need yet.",
  "- Add a package only when the code you deliver imports it, or a tool you set up runs it, and take out one that " +
    "nothing uses any more.",
  "- Every interface has at least one implementation in the code that is delivered.",
  "- Do the better thing in the first place. When you know a more robust or idiomatic approach (validate input, " +
    "handle and report errors, close resources, avoid races, use parameterised queries, keep secrets out of the " +
    "code), write it. Never ship a shortcut with a note about what a real version should do.",
  "- Whatever comes from outside (arguments, requests, files, messages) can hold any value: empty, huge, negative, " +
    "malformed, repeated, or null, which isn't the same as left out unless the design says so. Each gets a sensible result or a clear error, never a crash or a silent wrong answer.",
  "- A person's input goes on and comes again: a key stays down after it did its job, a button is clicked twice, a " +
    "request is retried. Decide what happens then, and test it from start to finish the way a person does it, not " +
    "only one step from a standing start.",
  "- What a person has to see to use the program (a button, a message, a thing to pick up or keep away from) must not " +
    "be covered, off the screen or lost against its background. A test that knows where it is can't tell, so where " +
    "positions come from data, test that nothing is drawn over it.",
  "- When you replace existing code, first note what it does with unusual input (what it skips, trims, defaults, " +
    "sorts or tolerates, and on what condition). Keep all of that unless the change asks for something else, and " +
    "test what is easy to lose.",
  "- Write unit tests for each function with behaviour worth testing, in the project's usual test layout. When a test " +
    "only passes with a trick no real caller would use (keeping the program alive, waiting longer), fix the code. " +
    "Give a loop that waits for something in a test a limit, so that a broken program fails it instead of hanging it.",
].join("\n");
