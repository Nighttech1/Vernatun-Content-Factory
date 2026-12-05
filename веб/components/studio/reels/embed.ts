export function embedUrl(value: string) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.origin === "https://drive.google.com") {
      const file = /^\/file\/d\/([A-Za-z0-9_-]+)\/view\/?$/.exec(url.pathname)?.[1];
      return file ? `https://drive.google.com/file/d/${file}/preview` : null;
    }
    const shorts = /^\/shorts\/([a-zA-Z0-9_-]{11})\/?$/.exec(url.pathname);
    if (shorts && ["https://youtube.com","https://www.youtube.com","https://m.youtube.com"].includes(url.origin))
      return "https://www.youtube-nocookie.com/embed/" + shorts[1];
    const tik = /^\/@[\w.-]+\/video\/(\d{6,24})\/?$/.exec(url.pathname);
    if (tik && ["https://tiktok.com","https://www.tiktok.com"].includes(url.origin))
      return "https://www.tiktok.com/player/v1/" + tik[1];
    const code = /^\/(?:[A-Za-z0-9_.]+\/)?(?:reel|p)\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1];
    if (url.protocol === "https:" && ["www.instagram.com", "instagram.com", "m.instagram.com"].includes(url.host) && code)
      return `https://www.instagram.com/reel/${code}/embed/`;
  } catch { /* Only canonical allowlisted hosts can be embedded. */ }
  return null;
}
