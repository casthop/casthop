import { randomId } from "./security";
import type { ChatMessage, PublicPoll, StudioState } from "./types";

export const POLL_OPTIONS_MIN = 2;
export const POLL_OPTIONS_MAX = 5;
export const POLL_QUESTION_MAX = 120;
export const POLL_OPTION_MAX = 48;
export const POLL_HISTORY_MAX = 50;

const VOTE_SOURCES = new Set<ChatMessage["source"]>(["studio", "youtube", "twitch", "kick"]);

export function publicPoll(poll: PublicPoll | null | undefined): PublicPoll | null {
  if (!poll) return null;
  return {
    id: poll.id,
    question: poll.question,
    options: poll.options.map((o) => ({ label: o.label, votes: o.votes })),
    status: poll.status,
    showOnStream: Boolean(poll.showOnStream),
    startedAt: poll.startedAt,
    endedAt: poll.endedAt,
    total: poll.total,
  };
}

export function listedPolls(state: Pick<StudioState, "poll" | "polls">): PublicPoll[] {
  const out: PublicPoll[] = [];
  const seen = new Set<string>();
  for (const row of state.polls ?? []) {
    const pub = publicPoll(row);
    if (!pub || seen.has(pub.id)) continue;
    seen.add(pub.id);
    out.push(pub);
  }
  const current = publicPoll(state.poll);
  if (current && !seen.has(current.id)) out.push(current);
  return out.slice(-POLL_HISTORY_MAX);
}

/** Viewer types 1–5 (optionally `#1`, `2.`, `3)`). Other chat is ignored. */
export function parseVote(text: string, optionCount: number): number | null {
  const m = /^#?\s*([1-5])(?:\b|[.)\-:]\s|$)/.exec(text.trim());
  if (!m) return null;
  const n = Number(m[1]);
  if (n < 1 || n > optionCount) return null;
  return n - 1;
}

export function voterKey(source: ChatMessage["source"], from: string): string {
  return `${source}:${from}`.slice(0, 96);
}

/** Last vote from a viewer on a platform wins. Returns whether counts changed. */
export function applyPollVotes(state: StudioState, msgs: readonly ChatMessage[]): boolean {
  const poll = state.poll;
  if (!poll || poll.status !== "open") return false;
  const n = poll.options.length;
  if (n < POLL_OPTIONS_MIN) return false;
  const votes = { ...(state.pollVotes ?? {}) };
  let changed = false;
  for (const msg of msgs) {
    if (!VOTE_SOURCES.has(msg.source)) continue;
    if (poll.startedAt && msg.at && msg.at < poll.startedAt) continue;
    const choice = parseVote(msg.text, n);
    if (choice === null) continue;
    const key = voterKey(msg.source, msg.from);
    if (!key) continue;
    const prev = votes[key];
    if (prev === choice) continue;
    if (typeof prev === "number" && poll.options[prev]) {
      poll.options[prev].votes = Math.max(0, poll.options[prev].votes - 1);
    }
    votes[key] = choice;
    const opt = poll.options[choice];
    if (!opt) continue;
    opt.votes += 1;
    changed = true;
  }
  if (!changed) return false;
  state.pollVotes = votes;
  poll.total = poll.options.reduce((sum, o) => sum + o.votes, 0);
  return true;
}

function cleanLabel(raw: unknown, max: number): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, max);
}

export function parsePollCreate(body: Record<string, unknown>): { question: string; options: string[] } | null {
  const question = cleanLabel(body.question, POLL_QUESTION_MAX);
  if (!question) return null;
  const raw = Array.isArray(body.options) ? body.options : [];
  const options: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const label = cleanLabel(item, POLL_OPTION_MAX);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    options.push(label);
    if (options.length === POLL_OPTIONS_MAX) break;
  }
  if (options.length < POLL_OPTIONS_MIN) return null;
  return { question, options };
}

export function createPoll(input: { question: string; options: string[] }, now = Date.now()): PublicPoll {
  return {
    id: randomId(8).toLowerCase(),
    question: input.question,
    options: input.options.map((label) => ({ label, votes: 0 })),
    status: "open",
    showOnStream: false,
    startedAt: now,
    endedAt: null,
    total: 0,
  };
}

export function archivePoll(state: StudioState, poll: PublicPoll): void {
  const snapshot = publicPoll(poll);
  if (!snapshot) return;
  const list = [...(state.polls ?? [])];
  const i = list.findIndex((row) => row.id === snapshot.id);
  if (i >= 0) list[i] = snapshot;
  else list.push(snapshot);
  state.polls = list.slice(-POLL_HISTORY_MAX);
}

export function startNewPoll(
  state: StudioState,
  input: { question: string; options: string[] },
  now = Date.now(),
): PublicPoll | null {
  if (state.poll?.status === "open") return null;
  if (state.poll) archivePoll(state, state.poll);
  const poll = createPoll(input, now);
  state.poll = poll;
  state.pollVotes = {};
  return poll;
}

export function endPoll(state: StudioState, now = Date.now()): boolean {
  const poll = state.poll;
  if (!poll || poll.status !== "open") return false;
  poll.status = "closed";
  poll.endedAt = now;
  archivePoll(state, poll);
  return true;
}

export function setPollShow(state: StudioState, show: boolean): boolean {
  if (!state.poll) return false;
  if (state.poll.showOnStream === show) return true;
  state.poll.showOnStream = show;
  if (state.poll.status === "closed") archivePoll(state, state.poll);
  return true;
}

export function findPoll(state: StudioState, id: string): PublicPoll | null {
  if (state.poll?.id === id) return publicPoll(state.poll);
  const row = (state.polls ?? []).find((p) => p.id === id);
  return publicPoll(row ?? null);
}

function csvCell(value: string): string {
  if (/[",\n\r]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

export function writePollCsv(poll: PublicPoll): string {
  const header = "question,option,label,votes,percent,status,started_at,ended_at";
  const started = new Date(poll.startedAt).toISOString();
  const ended = poll.endedAt ? new Date(poll.endedAt).toISOString() : "";
  const total = poll.total || poll.options.reduce((sum, o) => sum + o.votes, 0);
  const rows = poll.options.map((opt, i) => {
    const percent = total > 0 ? Math.round((opt.votes / total) * 1000) / 10 : 0;
    return [
      csvCell(poll.question),
      String(i + 1),
      csvCell(opt.label),
      String(opt.votes),
      String(percent),
      poll.status,
      started,
      ended,
    ].join(",");
  });
  return `${header}\n${rows.join("\n")}\n`;
}

