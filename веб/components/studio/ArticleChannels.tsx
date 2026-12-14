import { ArticleQueue } from "./ArticleQueue";
import { articlePlan, siteArticles, type SitePublications } from "@/lib/articles/site-publications";

export function ArticleChannels({ publications,session }: { publications?: SitePublications;session?:string|null }) {
  const links = "underline decoration-current/50 underline-offset-4";
  return <section aria-label="Публикация статей" className="grid gap-3 rounded-xl border border-[var(--border-glass)] p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold">Публикация статей</h2>
      <nav aria-label="Редакция статей" className="flex flex-wrap gap-4">
        <a className={links} href={articlePlan} target="_blank" rel="noreferrer">План редакции</a>
        <a className={links} href={siteArticles} target="_blank" rel="noreferrer">Статьи на сайте</a>
      </nav>
    </div>
    <ArticleQueue session={session}/>
    {publications?.available ? <>
      <p><a className={links} href={siteArticles + "/rss.xml"} target="_blank" rel="noreferrer">Полнотекстовая RSS-лента для подключения в Дзене</a>.</p>
      {publications.articles.length > 0 ? <ul className="grid gap-1">{publications.articles.map(article =>
        <li key={article.slug}><a className={links} href={article.url} target="_blank" rel="noreferrer">{article.title}</a></li>)}</ul>
        : <p>Пока нет статей, переданных на распространение.</p>}
    </> : <p role="status">Список статей для Дзена и Telegram сейчас недоступен. Опубликованные материалы можно открыть на сайте клуба.</p>}
  </section>;
}
