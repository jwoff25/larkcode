import { describe, expect, it } from "vitest";
import { unwiredFileIssues, unwiredFiles, type WiringProject, wordsPattern } from "./wiring.js";

/** A project from `files` (path → contents, the chunk applied) and the paths it had before the chunk. */
function project(files: Record<string, string>, basePaths: readonly string[]): WiringProject {
  const paths = Object.keys(files);
  return {
    basePaths,
    paths,
    contents: new Map(Object.entries(files)),
    linesNaming: async (words) => {
      const pattern = new RegExp(wordsPattern(words), "i");
      return Object.entries(files).flatMap(([path, content]) =>
        content
          .split("\n")
          .filter((text) => pattern.test(text))
          .map((text) => ({ path, text })),
      );
    },
  };
}

/** The debate project's chunk 007: a courtroom scene that App.jsx never mounts (it still renders a stub). */
const STUB_APP = [
  "import { RoomProvider } from './context/RoomContext';",
  "/** Stub courtroom layout until the full Courtroom component arrives. */",
  "function CourtroomStub() {",
  "  return <main><h1>Courtroom Debate</h1></main>;",
  "}",
  "export default function App() {",
  "  return <RoomProvider><CourtroomStub /></RoomProvider>;",
  "}",
].join("\n");

const COURTROOM = [
  "import StickFigure from './StickFigure';",
  "import Grandstand from './Grandstand';",
  "export default function Courtroom() {",
  "  return <section><StickFigure /><Grandstand /></section>;",
  "}",
].join("\n");

const GRANDSTAND =
  "import StickFigure from './StickFigure';\nexport default function Grandstand() { return <StickFigure />; }";

const DEBATE_BASE = ["client/src/main.jsx", "client/src/App.jsx", "client/src/context/RoomContext.jsx"];

function debateFiles(app: string): Record<string, string> {
  return {
    "client/src/main.jsx": "import App from './App';\nrender(<App />);",
    "client/src/App.jsx": app,
    "client/src/context/RoomContext.jsx": "export function RoomProvider() {}",
    "client/src/components/Courtroom.jsx": COURTROOM,
    "client/src/components/Grandstand.jsx": GRANDSTAND,
    "client/src/components/StickFigure.jsx": "export default function StickFigure() { return <svg />; }",
    "client/src/styles/sketch.css": ".courtroom {}",
    "client/src/components/Courtroom.test.jsx": "import Courtroom from './Courtroom';",
  };
}

const DEBATE_ADDED = [
  "client/src/components/Courtroom.jsx",
  "client/src/components/Grandstand.jsx",
  "client/src/components/StickFigure.jsx",
  "client/src/styles/sketch.css",
  "client/src/components/Courtroom.test.jsx",
];

describe("unwiredFiles", () => {
  it("finds a new component nothing renders, though a stub, a heading, a comment and a test name it", async () => {
    expect(await unwiredFiles(DEBATE_ADDED, project(debateFiles(STUB_APP), DEBATE_BASE))).toEqual([
      "client/src/components/Courtroom.jsx",
    ]);
  });

  it("passes the component once the app imports it in place of the stub", async () => {
    const wired =
      "import Courtroom from './components/Courtroom';\nexport default function App() { return <Courtroom />; }";

    expect(await unwiredFiles(DEBATE_ADDED, project(debateFiles(wired), DEBATE_BASE))).toEqual([]);
  });

  it("checks nothing while the project has no entry point in the file's language to wire into", async () => {
    const files = { "src/sum.mjs": "export const sum = (a, b) => a + b;", "build.mjs": "run();" };

    expect(await unwiredFiles(["src/sum.mjs"], project(files, ["build.mjs"]))).toEqual([]);
  });

  it("reads Python, Rust and Go imports, and folder names for index files", async () => {
    const files = {
      "app/main.py": "from app.services import courtroom\nfrom .voting import tally",
      "app/services/courtroom.py": "def scene(): ...",
      "app/voting.py": "def tally(): ...",
      "app/judge.py": "def score(): ...",
      "src/main.rs": "mod rooms;\nfn main() {}",
      "src/rooms/mod.rs": "pub fn open() {}",
      "src/timers.rs": "pub fn start() {}",
      "main.go": 'package main\nimport "example.com/debate/judge"\nfunc main() {}',
      "judge/judge.go": "package judge",
      "votes/votes.go": "package votes",
      "web/src/index.ts": "import { rooms } from './rooms';",
      "web/src/rooms/index.ts": "export const rooms = [];",
    };
    const added = [
      "app/services/courtroom.py",
      "app/voting.py",
      "app/judge.py",
      "src/rooms/mod.rs",
      "src/timers.rs",
      "judge/judge.go",
      "votes/votes.go",
      "web/src/rooms/index.ts",
    ];

    expect(
      await unwiredFiles(added, project(files, ["app/main.py", "src/main.rs", "main.go", "web/src/index.ts"])),
    ).toEqual(["app/judge.py", "src/timers.rs", "votes/votes.go"]);
  });

  it("finds Java and Ruby code by its type name, and leaves framework-loaded files alone", async () => {
    const files = {
      "src/Main.java": "public class Main { public static void main(String[] a) { new Courtroom(); } }",
      "src/Courtroom.java": "public class Courtroom {}",
      "src/Judge.java": "public class Judge {}",
      "src/VoteController.java": "@RestController\npublic class VoteController {}",
      "app/main.rb": "StickFigure.new",
      "app/stick_figure.rb": "class StickFigure; end",
      "pages/about.tsx": "export default function About() {}",
      "app/main.tsx": "",
    };
    const added = [
      "src/Courtroom.java",
      "src/Judge.java",
      "src/VoteController.java",
      "app/stick_figure.rb",
      "pages/about.tsx",
    ];

    expect(await unwiredFiles(added, project(files, ["src/Main.java", "app/main.rb", "app/main.tsx"]))).toEqual([
      "src/Judge.java",
    ]);
  });

  it("tells the chunker to wire the file in and that it may change the existing file to do so", () => {
    expect(unwiredFileIssues(["client/src/components/Courtroom.jsx"])[0]).toMatch(
      /^client\/src\/components\/Courtroom\.jsx is new in this chunk, but nothing in the project uses it.*replacing any stub or placeholder.*You may change that existing file/,
    );
  });
});
