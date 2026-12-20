/** Only called after the user chooses the Google translation command. */
export function translationUrl(text: string, language: string): string {
  const tl = language.split("-")[0] || "en";
  const params = new URLSearchParams({ sl: "auto", tl, text, op: "translate" });
  return `https://translate.google.com/?${params}`;
}
