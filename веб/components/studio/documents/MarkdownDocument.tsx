import { useId } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import styles from "./markdown-document.module.css";

const components: Components = {
  a({href, title, children}) {
    if (!href) return <>{children}</>;
    const external = /^https?:\/\//i.test(href);
    return <a href={href} title={title} target={external ? "_blank" : undefined}
      rel={external ? "noopener noreferrer" : undefined}>{children}</a>;
  },
  // Images already have a separate media viewer. Reading a submission must not
  // contact third parties embedded in its Markdown.
  img({alt}) { return alt ? <span>{alt}</span> : null; },
  input({checked}) {
    return <input type="checkbox" checked={Boolean(checked)} disabled
      aria-label={checked ? "Выполнено" : "Не выполнено"}/>;
  },
  table({children}) {
    return <div className={styles.tableScroll} role="region" aria-label="Таблица документа" tabIndex={0}>
      <table>{children}</table>
    </div>;
  },
};

function documentUrl(url: string) {
  if (url.startsWith("//") || /[\u0000-\u001f\\]/.test(url)) return undefined;
  try {
    const parsed = new URL(url, "https://studio.invalid");
    if (["http:", "https:", "mailto:"].includes(parsed.protocol) && !parsed.username && !parsed.password) return url;
  } catch { /* Invalid targets stay readable as text. */ }
  return undefined;
}

export function MarkdownDocument({children}: { children: string }) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  return <div className={styles.reader} data-markdown-reading="">
    <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml urlTransform={documentUrl}
      remarkRehypeOptions={{clobberPrefix: "md-" + id + "-", footnoteLabel: "Сноски", footnoteBackLabel: "Вернуться к сноске"}}
      components={components}>{children}</ReactMarkdown>
  </div>;
}
