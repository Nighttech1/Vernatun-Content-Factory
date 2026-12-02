export function embedUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.origin === "https://drive.google.com") {
      const file = /^\/file\/d\/([A-Za-z0-9_-]+)\/view\/?$/.exec(url.pathname)?.[1];
      return file ? `https://drive.google.com/file/d/${file}/preview` : null;
    }
    const code = /^\/reel\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1];
    if (url.protocol === "https:" && ["www.instagram.com", "instagram.com"].includes(url.host) && code)
      return `https://www.instagram.com/reel/${code}/embed/`;
  } catch { /* Only canonical allowlisted hosts can be embedded. */ }
  return null;
}
