/**
 * Makes a CSV cell inert in spreadsheet software. An apostrophe is placed
 * before the original text when its first non-whitespace character can begin
 * a spreadsheet formula. JSON exports remain the fidelity-preserving format.
 */
export function neutralizeSpreadsheetFormula(value: string | number | boolean | undefined | null): string {
  const text = String(value ?? "");
  return /^\s*[=+\-@]/.test(text) ? `'${text}` : text;
}
