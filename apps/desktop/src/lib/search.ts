/**
 * Text as a search compares it (#320): in one case however it is spelled in that case (ß and ss, ς
 * and σ), and without the accents that combine with letters, so "Café" and "cafe" are the same.
 * Punctuation typed on its own, such as ^ or `, stays.
 */
function plain(text: string): string {
  return (
    text
      // Capitals first: ß becomes SS, and ﬁ becomes FI, which lower case then makes ss and fi.
      .toUpperCase()
      .toLowerCase()
      // Lower case makes a sigma ς at the end of a word and σ elsewhere: one is enough.
      .replaceAll("ς", "σ")
      .normalize("NFD")
      .replaceAll(/\p{M}/gu, "")
  );
}

/** Whether a name or its description (a setting, a package, a session) contains every word typed. */
export function matchesSearch(
  setting: { label: string; description: string },
  query: string,
): boolean {
  const words = plain(query).split(/\s+/u).filter(Boolean);
  const text = plain(`${setting.label} ${setting.description}`);
  return words.every((word) => text.includes(word));
}
