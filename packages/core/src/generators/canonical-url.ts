/** The URL parser accepts quotes, commas and semicolons in a host, so the host is checked here. */
const PLAIN_HOST_RE = /^(?:[a-z0-9_-]+(?:\.[a-z0-9_-]+)*\.?|\[[0-9a-f:.]+\])$/;

/** The parser drops tabs and line breaks silently, so they are looked for before it runs. */
// eslint-disable-next-line no-control-regex
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/** What would end the `<...>` target of a Link header, or be cut off by a line oriented reader. */
const UNSAFE_TARGET_RE = /[\s<>"]/;

/**
 * An absolute http(s) URL as the URL parser writes it, or null. The result can stand
 * between `<` and `>` in a Link header: the parser encodes `<`, `>`, quotes and spaces.
 */
export function httpUrl(value: string): string | null {
  const text = value.trim();
  if (!/^https?:\/\//i.test(text) || CONTROL_RE.test(text)) {
    return null;
  }
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (url.username || url.password || !PLAIN_HOST_RE.test(url.hostname)) {
    return null;
  }
  return UNSAFE_TARGET_RE.test(url.href) ? null : url.href;
}

/** True when the value can be written into a Link header as it is. */
export function isLinkTarget(value: string): boolean {
  return !UNSAFE_TARGET_RE.test(value) && httpUrl(value) !== null;
}

/** The URL of a page of the site, or null when the site is no http(s) URL. */
export function pageUrl(siteUrl: string, pagePath: string): string | null {
  try {
    const url = new URL(siteUrl);
    // The setter encodes `?` and `#`: a page path comes from a file name and has no query.
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${pagePath.replace(/^\//, '')}`;
    url.search = '';
    url.hash = '';
    url.username = '';
    url.password = '';
    return httpUrl(url.href);
  } catch {
    return null;
  }
}
