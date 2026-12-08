import { FormEvent, useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Logo } from "../components/Logo";
import { LanguageSwitcher, useI18n } from "../i18n";
import {
  createApiToken,
  createStudio,
  getConfig,
  getMe,
  listApiTokens,
  listStudios,
  logout,
  requestMagicLink,
  revokeApiToken,
  type AccountMe,
  type ApiTokenScope,
  type PublicApiToken,
  type StudioRecord,
} from "../lib/api";

export function Home() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const { t } = useI18n();
  const [me, setMe] = useState<AccountMe | null | undefined>(undefined);
  const [github, setGithub] = useState(false);
  const [external, setExternal] = useState(false);
  const [studios, setStudios] = useState<StudioRecord[]>([]);
  const [title, setTitle] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const titleValue = title ?? t("homeDefaultTitle");

  useEffect(() => {
    if (params.get("auth") === "invalid") setError(t("homeInvalidLink"));
  }, [params, t]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const cfg = await getConfig().catch(() => ({
        github: false,
        signin: "default" as const,
        signedIn: false,
        livekitUrl: "",
        maxOnStage: 6,
        x: false,
        destinationChat: { youtube: false, x: false },
      }));
      if (cancelled) return;
      setGithub(cfg.github);
      setExternal(cfg.signin === "external");
      if (!cfg.signedIn) {
        setMe(null);
        return;
      }
      try {
        const account = await getMe();
        const listed = await listStudios();
        if (cancelled) return;
        setMe(account);
        setStudios(listed.studios);
      } catch {
        if (!cancelled) setMe(null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function onSignIn(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await requestMagicLink(email);
      setSentTo(email.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : t("homeSendFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const studio = await createStudio(titleValue);
      navigate(`/studio/${studio.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("homeOpenFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function onLogout() {
    await logout().catch(() => undefined);
    setMe(null);
    setStudios([]);
  }

  return (
    <div className="home">
      <div className="home-inner">
        <header>
          <Logo dark />
          <div className="home-tools">
            {me ? (
              <div className="home-account">
                <span>{me.email || me.name}</span>
                <button className="btn quiet" type="button" onClick={() => void onLogout()}>
                  {t("homeSignOut")}
                </button>
              </div>
            ) : null}
            <LanguageSwitcher tone="light" />
          </div>
        </header>

        {me === undefined ? <p className="lede">{t("loading")}</p> : null}

        {me === null ? (
          <>
            <h1>{t("homeSignIn")}</h1>
            {external ? (
              <p className="lede">{t("homeSignInExternal")}</p>
            ) : (
              <p className="lede">{t("homeSignInLede")}</p>
            )}
            {external ? null : sentTo ? (
              <p className="sent-note">{t("homeLinkSent", { email: sentTo })}</p>
            ) : (
              <form onSubmit={onSignIn}>
                <input
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  aria-label={t("homeEmail")}
                  placeholder={t("homeEmailPlaceholder")}
                  required
                />
                <button className="btn primary" type="submit" disabled={busy}>
                  {busy ? t("homeSending") : t("homeEmailMe")}
                </button>
                {github ? (
                  <a className="btn" href="/api/auth/github">
                    {t("homeGitHub")}
                  </a>
                ) : null}
                {error ? <p className="err">{error}</p> : null}
              </form>
            )}
          </>
        ) : null}

        {me ? (
          <>
            <h1>{t("homeOpenStudio")}</h1>
            <p className="lede">{t("homeOpenLede")}</p>
            <form onSubmit={onCreate}>
              <input
                value={titleValue}
                onChange={(e) => setTitle(e.target.value)}
                aria-label={t("homeStudioTitle")}
                maxLength={80}
              />
              <button className="btn primary" type="submit" disabled={busy}>
                {busy ? t("homeOpening") : t("homeOpen")}
              </button>
              {error ? <p className="err">{error}</p> : null}
            </form>
            <ApiTokens />
            {studios.length ? (
              <section className="studio-list">
                <h2>{t("homeYourStudios")}</h2>
                {studios.map((s) => (
                  <div className="studio-block" key={s.id}>
                    <a className="studio-row" href={`/studio/${s.id}`}>
                      <b>{s.title}</b>
                      <span>{s.role === "owner" ? t("roleOwner") : t("roleCohost")}</span>
                    </a>
                    {s.replays?.length ? (
                      <ul className="replay-list">
                        {s.replays.map((r) => (
                          <li className="replay-row" key={r.id}>
                            <a href={`/watch/${r.id}`}>{r.title}</a>
                            <span>{r.visibility === "public" ? t("replayPublic") : t("replayPrivate")}</span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    {s.clips?.length ? (
                      <ul className="replay-list">
                        {s.clips.map((clip) => (
                          <li className="replay-row" key={clip.id}>
                            <a href={`/api/clips/${clip.id}/file`}>{clip.title}</a>
                            <span>
                              {clip.visibility === "public" ? t("replayPublic") : t("replayPrivate")}
                              {" · "}
                              <a href={`/api/clips/${clip.id}/file`}>{t("clipDownload")}</a>
                            </span>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                ))}
              </section>
            ) : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

function ApiTokens() {
  const { t } = useI18n();
  const [tokens, setTokens] = useState<PublicApiToken[] | null>(null);
  const [label, setLabel] = useState("");
  const [scope, setScope] = useState<ApiTokenScope>("read");
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let cancelled = false;
    listApiTokens()
      .then((data) => {
        if (!cancelled) setTokens(data.tokens);
      })
      .catch(() => {
        if (!cancelled) setTokens([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function onCreate(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    setRevealed("");
    try {
      const created = await createApiToken(label, scope);
      setRevealed(created.token);
      setLabel("");
      setTokens((prev) => [
        { id: created.id, label: created.label, scope: created.scope, createdAt: created.createdAt, lastUsedAt: created.lastUsedAt },
        ...(prev ?? []),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : t("homeApiTokenFailed"));
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke(id: string) {
    setError("");
    try {
      await revokeApiToken(id);
      setTokens((prev) => (prev ?? []).filter((row) => row.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : t("homeApiTokenRevokeFailed"));
    }
  }

  return (
    <section className="studio-list">
      <h2>{t("homeApiTokens")}</h2>
      <p className="lede">{t("homeApiTokensLede")}</p>
      <form onSubmit={(e) => void onCreate(e)}>
        <input
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          aria-label={t("homeApiTokenLabel")}
          placeholder={t("homeApiTokenLabelPlaceholder")}
          maxLength={40}
        />
        <select
          aria-label={t("homeApiTokenScope")}
          value={scope}
          onChange={(e) => setScope(e.target.value === "write" ? "write" : "read")}
        >
          <option value="read">{t("homeApiTokenRead")}</option>
          <option value="write">{t("homeApiTokenWrite")}</option>
        </select>
        <button className="btn" type="submit" disabled={busy}>
          {busy ? t("homeApiTokenCreating") : t("homeApiTokenCreate")}
        </button>
      </form>
      {revealed ? (
        <p className="token-once">
          <span>{t("homeApiTokenCreated")}</span>
          <code>{revealed}</code>
        </p>
      ) : null}
      {error ? <p className="err">{error}</p> : null}
      {(tokens ?? []).map((row) => (
        <div className="studio-block" key={row.id}>
          <div className="studio-row">
            <b>{row.label}</b>
            <span>
              {row.scope === "write" ? t("homeApiTokenWrite") : t("homeApiTokenRead")}
              {" · "}
              <button className="btn quiet" type="button" onClick={() => void onRevoke(row.id)}>
                {t("homeApiTokenRevoke")}
              </button>
            </span>
          </div>
        </div>
      ))}
    </section>
  );
}
