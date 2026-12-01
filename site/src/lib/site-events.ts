const ENDPOINT = "/api/event";

export function bindSiteEvents(): void {
  if (document.documentElement.dataset.siteEvents === "1") return;
  document.documentElement.dataset.siteEvents = "1";
  document.addEventListener(
    "click",
    (event) => {
      const el = event.target instanceof Element ? event.target.closest("[data-event]") : null;
      if (!(el instanceof HTMLElement)) return;
      const name = el.dataset.event?.trim();
      if (name) sendEvent(name);
    },
    { capture: true, passive: true },
  );
}

function sendEvent(name: string): void {
  const body = JSON.stringify({ event: name });
  try {
    const blob = new Blob([body], { type: "application/json" });
    if (navigator.sendBeacon(ENDPOINT, blob)) return;
  } catch {
    // fetch fallback below
  }
  void fetch(ENDPOINT, {
    method: "POST",
    body,
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    credentials: "omit",
  });
}
