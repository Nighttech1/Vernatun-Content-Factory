export const siteArticles = "https://vernatunspeakclub.com/articles";
export const articlePlan = "https://docs.google.com/spreadsheets/d/1kOJ1CjMK5rNldM1IGNLdiVXqHTMeCuG35yP6_w6Y5Ls/edit#gid=1168447911";
export type ArticlePublication = { slug: string; title: string; url: string };
export type SitePublications = { available: boolean; articles: ArticlePublication[] };

export async function sitePublications(): Promise<SitePublications> {
  try {
    const res = await fetch(siteArticles + "/releases.json", {
      next: { revalidate: 300 }, redirect: "error", signal: AbortSignal.timeout(4500),
    });
    if (!res.ok) throw new Error("Unavailable article index");
    const data = await res.json();
    if (data?.version !== 1 || !Array.isArray(data.articles)) throw new Error("Invalid article index");
    const articles: ArticlePublication[] = [];
    for (const entry of data.articles) {
      if (typeof entry?.slug === "string" && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(entry.slug) &&
          entry.url === siteArticles + "/" + entry.slug && typeof entry.title === "string") {
        articles.push({ slug: entry.slug, url: entry.url, title: entry.title });
      }
    }
    return { available: true, articles };
  } catch {
    return { available: false, articles: [] };
  }
}
