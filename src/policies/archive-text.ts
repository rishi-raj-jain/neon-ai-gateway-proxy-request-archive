// Reads the prompt from a request body and rebuilds the final response from each
// dialect's JSON body or SSE stream.
import type { Dialect } from '../types';

export interface ToolCall {
  id?: string;
  name: string;
  arguments: string;
}

export interface ArchivedResponse {
  text: string;
  toolCalls: ToolCall[];
  finishReason?: string;
  error?: unknown;
  embeddings?: { count: number; dimensions: number };
}

// The last text part of a message, which is the typed prompt when a client puts
// context (such as Claude Code's system reminders) in earlier parts.
const lastText = (content: unknown, types: string[]): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = content.filter((p) => p && types.includes(p.type) && typeof p.text === 'string');
  return parts.at(-1)?.text ?? '';
};

// Every text part of a message, joined.
const allText = (content: unknown, types: string[]): string => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((p) => p && types.includes(p.type) && typeof p.text === 'string')
    .map((p) => p.text)
    .join('');
};

// The text of the last user turn that has text, skipping turns that only carry tool results.
export function promptText(dialect: Dialect, body: any): string {
  if (!body) return '';
  if (dialect === 'embeddings') {
    return Array.isArray(body.input)
      ? body.input.filter((s: unknown) => typeof s === 'string').join('\n')
      : String(body.input ?? '');
  }
  if (dialect === 'responses' && typeof body.input === 'string') return body.input;
  const turns: any[] =
    dialect === 'gemini'
      ? (body.contents ?? [])
      : dialect === 'responses'
        ? (body.input ?? [])
        : (body.messages ?? []);
  for (let i = turns.length - 1; i >= 0; i--) {
    const t = turns[i];
    if (t?.role !== 'user') continue;
    const text =
      dialect === 'gemini'
        ? ((t.parts ?? []).filter((p: any) => typeof p.text === 'string').at(-1)?.text ?? '')
        : lastText(t.content, ['text', 'input_text']);
    if (text) return text;
  }
  return '';
}

// Each JSON payload in a response: every `data:` line of an SSE stream, a JSON array, or one JSON body.
function payloads(raw: string): any[] {
  const trimmed = raw.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? parsed : [parsed];
    } catch {
      // Fall through: a stream cut off mid-array is parsed line by line below.
    }
  }
  const out: any[] = [];
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try {
      out.push(JSON.parse(data));
    } catch {
      // A partial last line from a dropped connection.
    }
  }
  return out;
}

function fromResponsesObject(r: any, out: ArchivedResponse) {
  for (const item of r?.output ?? []) {
    if (item.type === 'message') out.text += allText(item.content, ['output_text']);
    if (item.type === 'function_call')
      out.toolCalls.push({
        id: item.call_id,
        name: item.name,
        arguments: item.arguments ?? '',
      });
  }
  out.finishReason = r?.status;
}

export function responseText(dialect: Dialect, status: number, raw = ''): ArchivedResponse {
  const out: ArchivedResponse = { text: '', toolCalls: [] };
  const events = payloads(raw);
  if (status >= 400) {
    out.error = events[0] ?? raw.slice(0, 2000);
    return out;
  }
  if (dialect === 'embeddings') {
    const data = events[0]?.data ?? [];
    out.embeddings = {
      count: data.length,
      dimensions: data[0]?.embedding?.length ?? 0,
    };
    return out;
  }
  const calls = new Map<number, ToolCall>();
  for (const e of events) {
    // Anthropic and the Responses API can send an error event inside a 200 stream.
    if (e.type === 'error') out.error = e.error ?? { code: e.code, message: e.message };
    if (dialect === 'chat') {
      const choice = e.choices?.[0];
      if (!choice) continue;
      if (choice.message) {
        out.text += choice.message.content ?? '';
        for (const tc of choice.message.tool_calls ?? []) {
          out.toolCalls.push({
            id: tc.id,
            name: tc.function?.name,
            arguments: tc.function?.arguments ?? '',
          });
        }
      }
      if (choice.delta) {
        out.text += choice.delta.content ?? '';
        for (const tc of choice.delta.tool_calls ?? []) {
          const call = calls.get(tc.index) ?? {
            id: tc.id,
            name: '',
            arguments: '',
          };
          call.name += tc.function?.name ?? '';
          call.arguments += tc.function?.arguments ?? '';
          calls.set(tc.index, call);
        }
      }
      out.finishReason = choice.finish_reason ?? out.finishReason;
    } else if (dialect === 'responses') {
      if (e.object === 'response') fromResponsesObject(e, out);
      else if (['response.completed', 'response.incomplete', 'response.failed'].includes(e.type)) {
        out.text = '';
        out.toolCalls = [];
        fromResponsesObject(e.response, out);
        if (e.response?.error) out.error = e.response.error;
      } else if (e.type === 'response.output_text.delta') out.text += e.delta ?? '';
    } else if (dialect === 'anthropic') {
      if (e.type === 'message') {
        for (const b of e.content ?? []) {
          if (b.type === 'text') out.text += b.text;
          if (b.type === 'tool_use')
            out.toolCalls.push({
              id: b.id,
              name: b.name,
              arguments: JSON.stringify(b.input),
            });
        }
        out.finishReason = e.stop_reason;
      } else if (e.type === 'content_block_start' && e.content_block?.type === 'tool_use') {
        calls.set(e.index, {
          id: e.content_block.id,
          name: e.content_block.name,
          arguments: '',
        });
      } else if (e.type === 'content_block_delta') {
        if (e.delta?.type === 'text_delta') out.text += e.delta.text;
        if (e.delta?.type === 'input_json_delta') {
          const call = calls.get(e.index);
          if (call) call.arguments += e.delta.partial_json;
        }
      } else if (e.type === 'message_delta')
        out.finishReason = e.delta?.stop_reason ?? out.finishReason;
    } else if (dialect === 'gemini') {
      const cand = e.candidates?.[0];
      for (const p of cand?.content?.parts ?? []) {
        if (typeof p.text === 'string' && !p.thought) out.text += p.text;
        if (p.functionCall)
          out.toolCalls.push({
            id: p.functionCall.id,
            name: p.functionCall.name,
            arguments: JSON.stringify(p.functionCall.args ?? {}),
          });
      }
      out.finishReason = cand?.finishReason ?? out.finishReason;
    }
  }
  out.toolCalls.push(...calls.values());
  return out;
}
