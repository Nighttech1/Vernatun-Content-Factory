import { ExternalLink, Camera, MessageSquareText, Send } from "lucide-react";
import styles from "./club-reviews.module.css";

export function ClubReviews() {
  return <section className={styles.block} data-testid="growth-reviews" aria-label="Отзывы о клубе">
    <h2><MessageSquareText size={21} aria-hidden/>Отзывы о клубе</h2>
    <p>Сбор ещё не подключён.</p>
    <div className={styles.links}>
      <a href="https://www.instagram.com/mosarmclub.vibe/" target="_blank" rel="noopener noreferrer"><Camera aria-hidden size={16}/>Instagram<ExternalLink aria-hidden size={12}/></a>
      <a href="https://t.me/mosarmclub" target="_blank" rel="noopener noreferrer"><Send aria-hidden size={16}/>Telegram<ExternalLink aria-hidden size={12}/></a>
    </div>
  </section>;
}
