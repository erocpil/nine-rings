/** WebKit versions in some desktop WebViews match the low half of a
 * valid pair when testing for Unicode surrogate characters with a regex.
 * Check the actual code units before handing text to a native UTF-8 API. */
export function isWellFormedUnicode(value: unknown): value is string {
  if (typeof value !== "string") return false;
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(++i);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}
