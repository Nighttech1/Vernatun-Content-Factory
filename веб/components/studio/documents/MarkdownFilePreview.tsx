"use client";

import { useEffect, useState } from "react";
import { MarkdownDocument } from "./MarkdownDocument";

const byteLimit = 1024 * 1024;

async function loadFile(url: string, signal: AbortSignal) {
  const response = await fetch(url, { credentials: "same-origin", mode: "same-origin", redirect: "error", signal });
  if (!response.ok || !response.body) throw new Error("Документ не загрузился.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let length = 0, text = "";
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return text + decoder.decode();
      length += value.byteLength;
      if (length > byteLimit) {
        await reader.cancel();
        throw new RangeError("preview_limit");
      }
      text += decoder.decode(value, {stream: true});
    }
  } finally { reader.releaseLock(); }
}

export function MarkdownFilePreview({url, name}: {url: string; name: string}) {
  const [open, setOpen] = useState(false);
  const [file, setFile] = useState<{url: string; text: string} | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!open || file?.url === url) return;
    const controller = new AbortController();
    setError("");
    loadFile(url, controller.signal)
      .then(text => { if (!controller.signal.aborted) setFile({url,text}); })
      .catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof RangeError && cause.message === "preview_limit"
          ? "Для документа больше 1 МБ доступно скачивание." : "Документ не загрузился. Закройте и откройте его ещё раз.");
      });
    return () => controller.abort();
  }, [open, url, file?.url]);

  return <details onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Читать {name}</summary>
    {open && (file?.url === url ? (file.text.trim() ? <MarkdownDocument>{file.text}</MarkdownDocument> : <p>Файл пуст.</p>)
      : <p role="status">{error || "Загружаем документ…"}</p>)}
  </details>;
}
