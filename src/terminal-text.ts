/**
 * escapeControls writes invisible and control characters as `\uXXXX`, so text
 * from a file can't start a new line, change colours or reorder the output.
 */
export function escapeControls(text: string): string {
  return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (character) =>
    character
      .split("")
      .map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`)
      .join(""),
  );
}

/** quote writes a value from a file as JSON that is safe to print. */
export function quote(value: unknown): string {
  return escapeControls(JSON.stringify(value));
}
