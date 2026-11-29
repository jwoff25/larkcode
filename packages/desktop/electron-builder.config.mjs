// electron-builder reads this file. The configuration itself is in src/build/builder-config.ts (tested there); Node
// 22.18+ runs that TypeScript file directly.
import { builderConfig } from "./src/build/builder-config.ts";

export default builderConfig(process.env);
