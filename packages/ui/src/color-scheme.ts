import { useSyncExternalStore } from "react";
import type { ColorScheme } from "./highlight.js";

const DARK_QUERY = "(prefers-color-scheme: dark)";

function subscribe(onChange: () => void): () => void {
  const query = window.matchMedia?.(DARK_QUERY);
  query?.addEventListener("change", onChange);
  return () => query?.removeEventListener("change", onChange);
}

function snapshot(): ColorScheme {
  return window.matchMedia?.(DARK_QUERY).matches ? "dark" : "light";
}

/** The operating system's light or dark preference, kept up to date. */
export function useColorScheme(): ColorScheme {
  return useSyncExternalStore(subscribe, snapshot, () => "light");
}
