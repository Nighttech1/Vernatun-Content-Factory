"use client";

import { useEffect, useState } from "react";
import type { FeedPost, FeedResponse } from "@/lib/studio/feed-types";

const metrics = [["likes", "Лайки"], ["views", "Просмотры"], ["shares", "Поделились"], ["sends", "Отправки в Direct"]] as const;

export function ReelPublicationMetrics() {
  const [posts, setPosts] = useState<FeedPost[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const result = await fetch("/api/studio/custom-reels/feed", {signal: controller.signal, cache: "no-store"});
        if (!result.ok) throw new Error();
        const feed: FeedResponse = await result.json();
        if (!controller.signal.aborted) setPosts(feed.ours.filter(post => post.sourceMode === "live" && post.mediaType === "VIDEO"));
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load();
    return () => controller.abort();
  }, []);
  return <section>
    <h2 className="mb-2 text-xl font-semibold">Опубликованные рилсы клуба</h2>
    {posts?.length ? <ul className="grid gap-3">{posts.map(post => <li key={post.id} className="rounded-xl border border-[var(--border-glass)] p-3">
      <strong>{post.title}</strong>
      <dl className="mt-2 grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">{metrics.map(([key,label]) =>
        <div key={key}><dt className="text-[var(--text-muted)]">{label}</dt><dd>{post.reelMetrics?.[key]?.toLocaleString("ru") ?? "—"}</dd></div>)}</dl>
    </li>)}</ul> : <p className="text-sm text-[var(--text-muted)]">{failed ? "Не удалось загрузить публикации." : posts ? "В ленте клуба пока нет подтверждённых публикаций." : "Загружаем публикации…"}</p>}
  </section>;
}
