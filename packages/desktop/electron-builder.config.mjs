// electron-builder reads this file. The configuration itself is in src/build/builder-config.ts (tested there); Node
// 22.18+ runs that TypeScript file directly.
import { builderConfig, emptySigningVariables } from "./src/build/builder-config.ts";

// electron-builder reads these itself, after this file, and takes an empty one for a certificate in this folder.
for (const name of emptySigningVariables(process.env)) delete process.env[name];

export default builderConfig(process.env);
