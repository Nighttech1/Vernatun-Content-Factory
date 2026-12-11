"use client";

import { useRef, useState } from "react";
import { CloudDownload } from "lucide-react";
import { errorText, ProductionError, productionRequest, type Card } from "../production/client";

type Props = {card:Card; csrf:string; refresh:() => Promise<void>; onExpired:() => void};

export function ReelFolderImport({card, csrf, refresh, onExpired}: Props) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef<string | null>(null);

  async function takeFolder() {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      requestId.current ??= crypto.randomUUID();
      await productionRequest("/cards/" + card.id + "/reel-folder", {
        method:"POST", body:JSON.stringify({requestId:requestId.current}),
      }, csrf);
      await refresh();
      requestId.current = null;
    } catch (err) {
      if (err instanceof ProductionError && err.status === 401) onExpired();
      else setError(errorText(err));
      if (err instanceof ProductionError && err.status < 500) requestId.current = null;
    } finally {
      setPending(false);
    }
  }

  return <div className="mb-2 flex flex-wrap items-center gap-2">
    <button type="button" data-testid="reel-folder-import" disabled={!csrf || pending} onClick={takeFolder}>
      <CloudDownload size={17} aria-hidden/>{pending ? "Получаем файлы…" : "Взять из Google Диска"}
    </button>
    <a className="text-sm underline" href="/settings#settings-reels" target="_blank" rel="noreferrer">Настроить папку</a>
    {error && <p role="alert" className="w-full">{error}</p>}
  </div>;
}
