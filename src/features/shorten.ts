/**
 * Text that has to fit, cut where a reader would stop: after a whole sentence
 * when one fills at least half of the room, else after a whole word, with "…".
 */
export function shorten(text: string, max: number): string {
  const s = text.trim();
  if (s.length <= max) return s;
  // One character more, to see whether a word or a sentence ends right there.
  const room = s.slice(0, max + 1);
  const sentence = /^.*[.!?](?=\s)/s.exec(room)?.[0];
  if (sentence && sentence.length >= max / 2) return sentence;
  const fits = s.slice(0, max - 1);
  const words = /^[,;:]?\s/.test(s.slice(max - 1)) ? fits : fits.replace(/\s+\S*$/, "");
  return `${words.replace(/[\s,;:(-]+$/, "")}…`;
}
