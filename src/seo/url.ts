/**
 * A URL in a form for a compare: no fragment, and each percent escape in upper case.
 * RFC 3986 says that `%c3%a7` and `%C3%A7` are the same. The URL class keeps the letter case of the source.
 */
export function comparableUrl(url: string): string {
  let text = url;
  try {
    const parsed = new URL(url);
    parsed.hash = '';
    text = parsed.href;
  } catch {
    // Text that is not a URL compares as it is.
  }
  return text.replace(/%[0-9a-f]{2}/gi, (hex) => hex.toUpperCase());
}
