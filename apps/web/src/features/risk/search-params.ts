/** Keeps only the named, single-valued search parameters, to seed client-side filters. */
export function pickFilters(params: Record<string, string | string[] | undefined>, keys: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    const value = params[key];
    if (typeof value === "string" && value.length <= 120) out[key] = value;
  }
  return out;
}
