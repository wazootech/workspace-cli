/** Count the single-character edits that turn `a` into `b`. */
function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      const replaced = row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1);
      next.push(Math.min(replaced, row[j] + 1, next[j - 1] + 1));
    }
    row = next;
  }
  return row[b.length];
}

/**
 * closest returns the option that `word` most likely misspells, ignoring case,
 * or undefined when more than about a third of the word would have to change.
 */
export function closest(word: string, options: string[]): string | undefined {
  const [best] = options
    .map((option) => ({
      option,
      edits: editDistance(word.toLowerCase(), option.toLowerCase()),
    }))
    .sort((a, b) => a.edits - b.edits);
  return best && best.edits <= Math.ceil(word.length / 3)
    ? best.option
    : undefined;
}
