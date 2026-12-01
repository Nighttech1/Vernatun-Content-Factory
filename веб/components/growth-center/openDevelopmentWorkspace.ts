"use client";

let opening: Promise<string> | undefined;

export function openDevelopmentWorkspace() {
  if (!opening) {
    opening = fetch("/api/growth-workspace/session", {
      method: "POST", credentials: "same-origin", cache: "no-store",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ publicDevelopment: true }),
    }).then(async response => {
      if (!response.ok) throw new Error("Не удалось открыть рабочую сессию. Обновите страницу.");
      const { csrfToken } = await response.json();
      if (typeof csrfToken !== "string" || !csrfToken) throw new Error("Рабочая сессия недоступна.");
      return csrfToken;
    }).finally(() => { opening = undefined; });
  }
  return opening;
}
