// Chrome navigation is deliberately narrower than the native urlbar. No fixup,
// search, keyword expansion, inherited schemes, or interpretation relative to chrome.
export function webDestination(input: string): string | null {
  // Reject rather than let the URL parser silently strip controls or repair slashes.
  if (/[\u0000-\u001f\u007f\\\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(input)) return null;
  const text = input.trim();
  const authority = /^https?:\/\/([^/?#]+)/i.exec(text)?.[1];
  if (!authority || authority.includes("@") || /\s/u.test(text)) return null;
  try {
    const url = new URL(text);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname && !url.username && !url.password
      ? url.href : null;
  } catch {
    return null;
  }
}

// Never echo URL credentials or the payload of a data:/javascript: document into chrome.
// Internal URLs are display-only; this function is NOT navigation approval.
export function displayLocation(spec: string): string {
  try {
    const url = new URL(spec);
    if (url.protocol === "http:" || url.protocol === "https:" || url.protocol === "file:") {
      url.username = url.password = "";
      return url.href;
    }
    return url.protocol === "about:" ? `about:${url.pathname}` : url.protocol;
  } catch {
    return "";
  }
}
