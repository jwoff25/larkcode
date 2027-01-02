import { defaultTrustFile, EndpointTrustStore, keyedEndpoints, LarkCodeError, trustQuestion } from "@larkcode/core";
import { t } from "@larkcode/i18n";
import { askYesNo, openStore, singlePath } from "./command-utils.js";
import type { Io } from "./io.js";

/**
 * `larkcode trust [path]`: asks, one at a time, whether each custom endpoint the project's config sends an API key to
 * may have it, and remembers each yes outside the project. Only on a terminal: an agent or script can't allow one.
 */
export async function trustCommand(args: string[], io: Io): Promise<number> {
  const root = singlePath("trust", args, io);
  const config = await (await openStore(root, io)).readConfig();
  const endpoints = keyedEndpoints(config, io.env);
  if (endpoints.length === 0) {
    io.out(t`No model of this project sends an API key to a custom endpoint, so there is nothing to allow.`);
    return 0;
  }
  const store = new EndpointTrustStore(defaultTrustFile(io.env));
  const ask = io.ask;
  let refused = 0;
  for (const endpoint of endpoints) {
    const label = `${endpoint.apiKeyEnv} → ${endpoint.baseUrl} (${endpoint.roles.join(", ")})`;
    if (await store.isTrusted(endpoint)) {
      io.out(t`Already allowed: ${label}`);
      continue;
    }
    if (!ask) {
      throw new LarkCodeError(t`"larkcode trust" asks before allowing an endpoint, so run it in a terminal.`);
    }
    if (await askYesNo(ask, t`${trustQuestion(endpoint)} Allow it? (y/N)`)) {
      await store.trust([endpoint]);
      io.out(t`Allowed: ${label}`);
    } else {
      refused += 1;
      io.out(t`Not allowed: ${label}`);
    }
  }
  return refused === 0 ? 0 : 1;
}
