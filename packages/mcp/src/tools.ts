import { casthopRequest, saveDownload, type CasthopEnv } from "./client.ts";

export type McpTool = {
  name: string;
  description: string;
  inputSchema: {
    type: "object";
    properties: Record<string, unknown>;
    required?: string[];
  };
};

export const tools: McpTool[] = [
  {
    name: "list_studios",
    description: "List studios this token can access.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "create_studio",
    description: "Create a studio. Needs a write-scoped token.",
    inputSchema: {
      type: "object",
      properties: { title: { type: "string", description: "Studio title" } },
    },
  },
  {
    name: "get_studio",
    description: "Studio state. Destination stream keys are never included.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "Studio id" } },
      required: ["id"],
    },
  },
  {
    name: "set_destinations",
    description: "Replace destinations. Needs write scope. Do not log stream keys.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        destinations: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              kind: { type: "string", enum: ["youtube", "linkedin", "x", "custom"] },
              label: { type: "string" },
              url: { type: "string", description: "RTMP URL including stream key" },
              enabled: { type: "boolean" },
              aspect: { type: "string", enum: ["landscape", "portrait"] },
            },
            required: ["id", "kind"],
          },
        },
      },
      required: ["id", "destinations"],
    },
  },
  {
    name: "go_live",
    description: "Start the live mix and RTMP outputs. Needs write scope.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "stop_live",
    description: "Stop the live mix. Needs write scope.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "list_recordings",
    description: "List mixed filename, captions, and per-person tracks.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "download_track",
    description: "Download a per-person recording to CASTHOP_DOWNLOAD_DIR.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, trackId: { type: "string" } },
      required: ["id", "trackId"],
    },
  },
  {
    name: "get_captions",
    description: "Download captions.vtt for the studio.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "get_chat",
    description: "Studio chat log (last 100 messages), including Super Chats, memberships, and subs.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "list_polls",
    description: "List live and saved polls for a studio, with vote counts.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "create_poll",
    description: "Start a poll with 2 to 5 options. Viewers vote in chat with 1, 2, 3. Needs write scope.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        question: { type: "string" },
        options: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 5 },
      },
      required: ["id", "question", "options"],
    },
  },
  {
    name: "end_poll",
    description: "End the open poll. Needs write scope.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, pollId: { type: "string" } },
      required: ["id", "pollId"],
    },
  },
  {
    name: "show_poll",
    description: "Show or hide the poll results bar on the stream. Needs write scope.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        pollId: { type: "string" },
        show: { type: "boolean" },
      },
      required: ["id", "pollId", "show"],
    },
  },
  {
    name: "get_poll",
    description: "One poll with vote counts.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, pollId: { type: "string" } },
      required: ["id", "pollId"],
    },
  },
  {
    name: "get_poll_csv",
    description: "Download poll results as CSV.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" }, pollId: { type: "string" } },
      required: ["id", "pollId"],
    },
  },
  {
    name: "list_clips",
    description: "List clips for a studio.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
  {
    name: "download_clip",
    description: "Download a clip file to CASTHOP_DOWNLOAD_DIR.",
    inputSchema: {
      type: "object",
      properties: { clipId: { type: "string" } },
      required: ["clipId"],
    },
  },
  {
    name: "list_replays",
    description: "List HLS replays of the mixed show.",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
    },
  },
];

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export async function callTool(cfg: CasthopEnv, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (name === "list_studios") return (await casthopRequest(cfg, "GET", "/api/studios")).json;
  if (name === "create_studio") {
    return (await casthopRequest(cfg, "POST", "/api/studios", { title: asString(args.title) })).json;
  }
  if (name === "get_studio") {
    return (await casthopRequest(cfg, "GET", `/api/studios/${encodeURIComponent(asString(args.id))}`)).json;
  }
  if (name === "set_destinations") {
    return (
      await casthopRequest(cfg, "POST", `/api/studios/${encodeURIComponent(asString(args.id))}/destinations`, {
        destinations: args.destinations,
      })
    ).json;
  }
  if (name === "go_live") {
    return (await casthopRequest(cfg, "POST", `/api/studios/${encodeURIComponent(asString(args.id))}/live`, { live: true })).json;
  }
  if (name === "stop_live") {
    return (await casthopRequest(cfg, "POST", `/api/studios/${encodeURIComponent(asString(args.id))}/live`, { live: false })).json;
  }
  if (name === "list_recordings") {
    return (await casthopRequest(cfg, "GET", `/api/studios/${encodeURIComponent(asString(args.id))}/recordings`)).json;
  }
  if (name === "download_track") {
    const id = asString(args.id);
    const trackId = asString(args.trackId);
    const res = await casthopRequest(cfg, "GET", `/api/studios/${encodeURIComponent(id)}/recordings/iso/${encodeURIComponent(trackId)}`);
    const bytes = res.bytes ?? new TextEncoder().encode(res.text ?? "");
    const path = await saveDownload(cfg, `${trackId}.webm`, bytes);
    return { path, bytes: bytes.byteLength };
  }
  if (name === "get_captions") {
    const res = await casthopRequest(cfg, "GET", `/api/studios/${encodeURIComponent(asString(args.id))}/recordings/captions.vtt`);
    return { contentType: res.contentType, text: res.text ?? "" };
  }
  if (name === "get_chat") {
    return (await casthopRequest(cfg, "GET", `/api/studios/${encodeURIComponent(asString(args.id))}/chat`)).json;
  }
  if (name === "list_polls") {
    return (await casthopRequest(cfg, "GET", `/api/studios/${encodeURIComponent(asString(args.id))}/polls`)).json;
  }
  if (name === "create_poll") {
    return (
      await casthopRequest(cfg, "POST", `/api/studios/${encodeURIComponent(asString(args.id))}/polls`, {
        question: asString(args.question),
        options: Array.isArray(args.options) ? args.options : [],
      })
    ).json;
  }
  if (name === "end_poll") {
    return (
      await casthopRequest(
        cfg,
        "POST",
        `/api/studios/${encodeURIComponent(asString(args.id))}/polls/${encodeURIComponent(asString(args.pollId))}`,
        { end: true },
      )
    ).json;
  }
  if (name === "show_poll") {
    return (
      await casthopRequest(
        cfg,
        "POST",
        `/api/studios/${encodeURIComponent(asString(args.id))}/polls/${encodeURIComponent(asString(args.pollId))}`,
        { show: args.show === true },
      )
    ).json;
  }
  if (name === "get_poll") {
    return (
      await casthopRequest(
        cfg,
        "GET",
        `/api/studios/${encodeURIComponent(asString(args.id))}/polls/${encodeURIComponent(asString(args.pollId))}`,
      )
    ).json;
  }
  if (name === "get_poll_csv") {
    const res = await casthopRequest(
      cfg,
      "GET",
      `/api/studios/${encodeURIComponent(asString(args.id))}/polls/${encodeURIComponent(asString(args.pollId))}/csv`,
    );
    return { contentType: res.contentType, text: res.text ?? "" };
  }
  if (name === "list_clips") {
    return (await casthopRequest(cfg, "GET", `/api/studios/${encodeURIComponent(asString(args.id))}/clips`)).json;
  }
  if (name === "download_clip") {
    const clipId = asString(args.clipId);
    const res = await casthopRequest(cfg, "GET", `/api/clips/${encodeURIComponent(clipId)}/file`);
    const bytes = res.bytes ?? new TextEncoder().encode(res.text ?? "");
    const path = await saveDownload(cfg, `${clipId}.mp4`, bytes);
    return { path, bytes: bytes.byteLength };
  }
  if (name === "list_replays") {
    return (await casthopRequest(cfg, "GET", `/api/studios/${encodeURIComponent(asString(args.id))}/replays`)).json;
  }
  throw new Error(`unknown tool: ${name}`);
}
