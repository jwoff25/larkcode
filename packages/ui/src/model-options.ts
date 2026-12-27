import type { ModelListView } from "@larkcode/rpc";

/** A model to choose from. */
export type ModelOption = ModelListView["models"][number];

/** The models whose id or name has every word of `query`, in their order, with an exact id first. */
export function matchingModels(models: readonly ModelOption[], query: string): ModelOption[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const matches = models.filter((model) => {
    const text = `${model.id} ${model.name}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
  const exact = matches.find((model) => model.id === query.trim());
  return exact ? [exact, ...matches.filter((model) => model !== exact)] : matches;
}

/** A context window in short, such as `200k` or `1.05M`. */
export function formatContextWindow(tokens: number): string {
  if (tokens < 1000) return String(tokens);
  if (tokens < 999_500) return `${Math.round(tokens / 1000)}k`;
  return `${Number((tokens / 1_000_000).toFixed(2))}M`;
}
