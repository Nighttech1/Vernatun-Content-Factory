"use client";

import {useEffect, useState} from "react";
import {errorText, productionRequest, type Card, type CardSummary} from "../production/client";
import type {DriveVideo} from "@/lib/studio-production/server-contract";
import styles from "./prototypes.module.css";

type Choice = {url: string; title: string};

function savedVideos(card: Card) {
  const videos = new Map<string, Choice>();
  const add = (title: string, video?: DriveVideo) => {
    if (video?.downloadVerified !== true || !/^[\w-]+$/.test(video.driveId)) return;
    const url = `https://drive.google.com/file/d/${video.driveId}/view`;
    if (!videos.has(url)) videos.set(url,{url,title});
  };
  for (const asset of card.assets) if (asset.mime.startsWith("video/")) add(asset.name,asset.driveVideo);
  for (const job of card.jobs) {
    add(`Мастер · ${card.title}`, job.driveVideo);
    for (const artifact of job.artifacts || []) {
      if (artifact.mimeType.startsWith("video/")) add(artifact.name,artifact.driveVideo);
    }
  }
  return [...videos.values()];
}

export function ProductionVideoPicker({pick}:{pick:(choice:Choice)=>void}) {
  const [cards,setCards] = useState<CardSummary[] | null>(null);
  const [id,setId] = useState("");
  const [videos,setVideos] = useState<Choice[] | null>(null);
  const [error,setError] = useState("");
  const [attempt,setAttempt] = useState(0);
  useEffect(() => {
    const ctrl = new AbortController();
    setError("");
    const failed = (err:unknown) => {if (!ctrl.signal.aborted) setError(errorText(err));};
    if (id) {
      setVideos(null);
      productionRequest<Card>(`/cards/${encodeURIComponent(id)}`, {signal:ctrl.signal})
        .then(card => {if (!ctrl.signal.aborted) setVideos(savedVideos(card));}).catch(failed);
    } else {
      productionRequest<{cards:CardSummary[]}>("/cards?format=custom-reels", {signal:ctrl.signal})
        .then(({cards:rows}) => {if (!ctrl.signal.aborted) setCards(rows);}).catch(failed);
    }
    return () => ctrl.abort();
  }, [id, attempt]);
  return <div className={styles.form}>
    <label>Карточка со снятым рилсом<select aria-label="Карточка со снятым рилсом" value={id} onChange={e => setId(e.target.value)}>
      <option value="">{cards === null ? "Загружаем…" : cards.length ? "Выберите карточку" : "Производственных карточек пока нет"}</option>
      {cards?.map(card => <option value={card.id} key={card.id}>{card.title}</option>)}</select></label>
    {id && !error && (videos === null ? <small role="status">Ищем видео…</small> : videos.length ? <label>Видео, сохранённое на Диске<select aria-label="Видео, сохранённое на Диске" value="" onChange={e => {
      const choice = videos.find(v => v.url === e.target.value); if (choice) pick(choice);
    }}><option value="">Выберите видео</option>{videos.map(v => <option value={v.url} key={v.url}>{v.title}</option>)}</select></label> :
      <small>В этой карточке ещё нет видео с подтверждённой копией на Google Диске.</small>)}
    {error && <div role="alert">{error} <button type="button" onClick={() => setAttempt(v => v+1)}>Повторить</button></div>}
  </div>;
}
