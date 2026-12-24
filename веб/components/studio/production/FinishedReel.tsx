import { driveUrl } from "./client";
import styles from "./production.module.css";

export function FinishedReel({ title, url }: { title: string; url: string }) {
  const drive = driveUrl(url);
  const post = /^https:\/\/www\.instagram\.com\/(?:reel|p)\/[\w-]{1,64}\/$/.test(url);
  return <section aria-label="Готовый рилс" className={styles.section}>
    <h2>{title}</h2>
    {drive || post
      ? <a className={styles.download} href={drive || url} target="_blank" rel="noopener noreferrer">
          {drive ? "Открыть на Google Диске" : "Открыть в Instagram"}
        </a>
      : <p role="alert">Ссылку на ролик нужно проверить.</p>}
  </section>;
}
