/**
 * A stand-in for the Claude API (POST /v1/messages) for tests and demo mode. It keeps every request it was sent and
 * answers with the next scripted reply. It checks what the real one would refuse on Claude Sonnet 5.6, so a request that
 * could only work here fails. It says nothing about how good a real answer is.
 */
import { Response as MfResponse } from "miniflare";

export const CLAUDE_HOST = "api.anthropic.com";
type Block = Record<string, unknown>;
export interface Reply {
  status?: number;
  stop?: string;
  content?: Block[];
  usage?: Record<string, number>;
  /** Wait this long before answering. */
  delayMs?: number;
  /** A 200 whose body can't be read: answered and billed, but what it cost is not known. */
  garbled?: boolean;
}
export const say = (text: string, usage?: Record<string, number>): Reply => ({ stop: "end_turn", content: [{ type: "text", text }], ...(usage ? { usage } : {}) });
let n = 0;
export const lookup = (name: string, input: unknown): Block => ({ type: "tool_use", id: `toolu_${++n}`, name, input });
export const look = (...calls: Block[]): Reply => ({ stop: "tool_use", content: [{ type: "thinking", thinking: "", signature: "sig-test" }, ...calls] });

export class FakeClaude {
  seen: { key: string | null; path: string; body: any }[] = [];
  script: (Reply | ((body: any) => Reply))[] = [];
  /** Used when the script has run out. */
  fallback: ((body: any) => Reply) | null = null;
  handles = (host: string): boolean => host === CLAUDE_HOST;

  /** The text of every lookup result sent in the last request. */
  results(): { text: string; error: boolean }[] {
    const last = this.seen.at(-1)?.body.messages ?? [];
    return last.flatMap((m: any) => (Array.isArray(m.content) ? m.content : [])).filter((b: any) => b.type === "tool_result").map((b: any) => ({ text: b.content, error: b.is_error === true }));
  }

  handle = async (request: Request): Promise<MfResponse> => {
    const body = JSON.parse(await request.text());
    this.seen.push({ key: request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? null, path: new URL(request.url).pathname, body });
    const wrong = request.headers.get("anthropic-version") !== "2026-10-21" ? "anthropic-version" : refuse(body);
    if (wrong) return MfResponse.json({ type: "error", error: { type: "invalid_request_error", message: wrong } }, { status: 400 });
    const next = this.script.shift() ?? this.fallback;
    if (!next) return MfResponse.json({ type: "error", error: { type: "api_error", message: "leak-check-claude-text: nothing scripted" } }, { status: 500 });
    const reply = typeof next === "function" ? next(body) : next;
    if (reply.delayMs) await new Promise((r) => setTimeout(r, reply.delayMs));
    if (reply.garbled) return new MfResponse("{", { headers: { "Content-Type": "application/json" } });
    if (reply.status) return MfResponse.json({ type: "error", error: { type: "api_error", message: "leak-check-claude-text" } }, { status: reply.status });
    return MfResponse.json({
      id: "msg_test", type: "message", role: "assistant", model: body.model, content: reply.content ?? [], stop_reason: reply.stop ?? "end_turn", stop_sequence: null,
      usage: { input_tokens: 1000, output_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, ...reply.usage },
    });
  };
}

function refuse(b: any): string | null {
  if (b.model !== "claude-sonnet-5-6") return "model";
  if ("temperature" in b || "top_p" in b || "top_k" in b) return "sampling";
  if (b.thinking && b.thinking.type !== "adaptive") return "thinking";
  if (b.tool_choice && !["auto", "none"].includes(b.tool_choice.type)) return "forced tool_choice";
  if (b.messages.at(-1)?.role !== "user") return "prefill";
  for (const t of b.tools ?? []) if (t.strict && t.input_schema.additionalProperties !== false) return "strict tool schema";
  // Every lookup asked for is answered in the very next message, and nothing else is.
  for (let i = 0; i < b.messages.length; i++) {
    const asked = b.messages[i].role === "assistant" ? b.messages[i].content.filter((c: any) => c.type === "tool_use").map((c: any) => c.id) : [];
    const given = asked.length ? (b.messages[i + 1]?.content ?? []).filter((c: any) => c.type === "tool_result").map((c: any) => c.tool_use_id) : [];
    if (asked.join() !== given.join()) return "tool_use without tool_result";
  }
  return null;
}
