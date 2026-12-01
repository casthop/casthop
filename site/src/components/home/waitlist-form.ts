export function bindWaitlistForm(): void {
  const form = document.querySelector<HTMLFormElement>("[data-waitlist-form]");
  if (!form || form.dataset.bound === "1") return;
  form.dataset.bound = "1";
  const status = form.querySelector<HTMLElement>("[data-waitlist-status]");
  const submit = form.querySelector<HTMLButtonElement>("[data-waitlist-submit]");
  const confirmed = new URLSearchParams(location.search).get("waitlist") === "confirmed";
  if (confirmed) {
    show(form, status, "ok", true);
    return;
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void send(form, status, submit);
  });
}

async function send(
  form: HTMLFormElement,
  status: HTMLElement | null,
  submit: HTMLButtonElement | null,
): Promise<void> {
  if (submit) submit.disabled = true;
  setStatus(status, "", "");
  const data = new FormData(form);
  const body = {
    email: String(data.get("email") ?? ""),
    use_case: String(data.get("use_case") ?? ""),
    source: String(data.get("source") ?? "site"),
    company: String(data.get("company") ?? ""),
  };
  try {
    const res = await fetch("/api/waitlist", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (res.status === 400) {
      show(form, status, "invalid");
      return;
    }
    if (!res.ok) {
      show(form, status, "error");
      return;
    }
    const payload = (await res.json().catch(() => null)) as { emailed?: unknown } | null;
    show(form, status, "ok", payload?.emailed === true);
  } catch {
    show(form, status, "error");
  } finally {
    if (submit && form.dataset.state !== "ok") submit.disabled = false;
  }
}

function show(
  form: HTMLFormElement,
  status: HTMLElement | null,
  kind: "ok" | "invalid" | "error",
  emailed = false,
): void {
  form.dataset.state = kind;
  if (kind === "ok") {
    for (const el of form.querySelectorAll("[data-waitlist-fields]")) {
      if (el instanceof HTMLElement) el.hidden = true;
    }
  }
  const msg =
    kind === "ok"
      ? emailed
        ? form.dataset.ok ?? ""
        : form.dataset.saved ?? ""
      : kind === "invalid"
        ? form.dataset.invalid ?? ""
        : form.dataset.error ?? "";
  setStatus(status, msg, kind === "ok" ? "ok" : "err");
}

function setStatus(status: HTMLElement | null, text: string, kind: string): void {
  if (!status) return;
  status.textContent = text;
  status.dataset.kind = kind;
  status.hidden = !text;
}
