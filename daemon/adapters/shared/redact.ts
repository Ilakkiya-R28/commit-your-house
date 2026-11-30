/**
 * Replace every occurrence of `token` in `text` with `***`.
 * Literal match (not a regex). An empty token returns `text` unchanged.
 */
export function redact(text: string, token: string): string {
  if (token === "") return text;
  return text.split(token).join("***");
}
