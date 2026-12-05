"use client";

import { useRef, useState } from "react";
import { Clapperboard, ExternalLink, Pause, Play, RotateCcw, RotateCw, Square } from "lucide-react";
import { timecode } from "./timecode";
import styles from "./edit-desk.module.css";

export type MonitorSource = {
  key: string; title: string; native?: string; embed?: string; original?: string;
  assetId?: string; referenceId?: string; jobId?: string; audio?: boolean; image?: boolean;
};

export function SourceMonitor({source, emptyLabel, initialTime, onTime}: {
  source?: MonitorSource; emptyLabel: string; initialTime: number; onTime: (value: number) => void;
}) {
  const player = useRef<HTMLVideoElement>(null);
  const restorePosition = useRef(initialTime);
  const [playing, setPlaying] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [message, setMessage] = useState("");
  const [useProvider, setUseProvider] = useState(false);
  const isNative = !!source?.native && !useProvider;

  function seek(value: number) {
    const el = player.current;
    if (!el || !duration) return;
    el.currentTime = Math.max(0, Math.min(value, duration));
    setPosition(el.currentTime);
    onTime(el.currentTime);
  }
  async function toggle() {
    const el = player.current;
    if (!el) return;
    if (!el.paused) { el.pause(); return; }
    try { await el.play(); setMessage(""); }
    catch { setMessage("Браузер не смог воспроизвести этот формат."); }
  }
  return <div className={styles.monitor} data-testid="reel-source-monitor">
    <div className={styles.monitorScreen}>
      {isNative && source?.image ? <img src={source.native} alt={source.title}
        onError={() => { if (source.embed) setUseProvider(true); else setMessage("Не удалось показать изображение."); }}/> : isNative && source?.audio ? <audio controls preload="metadata" src={source.native} aria-label={source.title}
        onLoadedMetadata={e => { const el = e.currentTarget; if (Number.isFinite(el.duration)) el.currentTime = Math.min(restorePosition.current,el.duration); }}
        onTimeUpdate={e => onTime(e.currentTarget.currentTime)}
        onError={() => { if (source.embed) setUseProvider(true); else setMessage("Не удалось воспроизвести аудиофайл."); }}/> : isNative ? <video ref={player} src={source?.native} preload="metadata" playsInline aria-label={source?.title}
        onLoadedMetadata={e => {
          const el = e.currentTarget;
          if (!Number.isFinite(el.duration)) return;
          setDuration(el.duration);
          if (restorePosition.current > 0) el.currentTime = Math.min(restorePosition.current, el.duration);
          setPosition(el.currentTime);
        }}
        onDurationChange={e => { const d = e.currentTarget.duration; setDuration(Number.isFinite(d) ? d : 0); }}
        onTimeUpdate={e => { const t = e.currentTarget.currentTime; setPosition(t); onTime(t); }}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        onError={() => { if (source?.embed) setUseProvider(true); else setMessage("Этот файл не воспроизводится в браузере. Выберите MP4 с кодеком H.264 для предпросмотра."); }}
      /> : source?.embed ? <iframe src={source.embed} title={source.title} loading="lazy" allow="autoplay; encrypted-media; fullscreen; picture-in-picture" allowFullScreen referrerPolicy="strict-origin-when-cross-origin" /> :
        <div className={styles.emptyScreen}><Clapperboard size={34} strokeWidth={1.25}/><span>{emptyLabel}</span></div>}
    </div>
    {isNative && !source?.audio && !source?.image && <div className={styles.transport}>
      <div className={styles.times}><output aria-label="Текущее время">{timecode(position)}</output><span>{timecode(duration)}</span></div>
      <input className={styles.timeline} type="range" min={0} max={duration || 0} step={0.05}
        disabled={!duration} value={Math.min(position,duration)} aria-label="Позиция видео" aria-valuetext={timecode(position)}
        data-testid="reel-timeline" onChange={e => seek(Number(e.currentTarget.value))}/>
      <div className={styles.transportButtons}>
        <button type="button" onClick={() => seek((player.current?.currentTime || 0) - 5)} disabled={!duration} aria-label="Назад на 5 секунд"><RotateCcw size={17}/><small>5</small></button>
        <button type="button" className={styles.play} onClick={toggle} disabled={!duration} aria-label={playing ? "Пауза" : "Воспроизвести"}>{playing ? <Pause size={17}/> : <Play size={17}/>}</button>
        <button type="button" onClick={() => { player.current?.pause(); seek(0); }} disabled={!duration} aria-label="Стоп"><Square size={15}/></button>
        <button type="button" onClick={() => seek((player.current?.currentTime || 0) + 5)} disabled={!duration} aria-label="Вперёд на 5 секунд"><RotateCw size={17}/><small>5</small></button>
      </div>
    </div>}
    {!isNative && source?.original && <div className={styles.provider}><span>Управление во встроенном плеере</span>
      <a href={source.original} target="_blank" rel="noreferrer">Открыть оригинал <ExternalLink size={14}/></a></div>}
    {message && <p role="status">{message}</p>}
  </div>;
}
