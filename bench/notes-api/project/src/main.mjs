import { createNotesServer } from "./server.mjs";
import { NoteStore } from "./store.mjs";

const port = Number(process.env.PORT ?? 3000);
createNotesServer(new NoteStore()).listen(port, () => console.log(`Notes on http://localhost:${port}`));
