import {
  DeleteObjectsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { pool } from '../db';
import { errorResponse } from '../errors';
import type { Policy } from '../types';
import { promptText, responseText } from './archive-text';

const BUCKET = 'ai-archive';
const TEAM_TTL_MS = 30_000;
const SEARCH_CHARS = 50_000;
// The tag format of the cost logs module, so one x-proxy-tags header works for both.
const MAX_TAGS = 10;
const TAG = /^[a-z0-9_.-]{1,32}=[\w.:/@-]{1,64}$/i; // key=value

// AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY, AWS_ENDPOINT_URL_S3, and AWS_REGION are injected.
const s3 = new S3Client({
  region: process.env.AWS_REGION,
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  forcePathStyle: true,
});

// A team lookup is cached in the isolate, so adding or removing a team
// takes effect within 30 seconds.
const teamCache = new Map<string, { on: boolean; until: number }>();

async function teamArchives(team?: string): Promise<boolean> {
  if (!team) return false;
  const hit = teamCache.get(team);
  if (hit && hit.until > Date.now()) return hit.on;
  const { rowCount } = await pool.query('SELECT 1 FROM archive_teams WHERE team = $1', [team]);
  const on = (rowCount ?? 0) > 0;
  teamCache.set(team, { on, until: Date.now() + TEAM_TTL_MS });
  return on;
}

export const archive: Policy = {
  name: 'archive',

  async before(ctx) {
    const pairs = (ctx.req.headers.get('x-proxy-tags') ?? '')
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
    if (pairs.length > MAX_TAGS || !pairs.every((p) => TAG.test(p))) {
      const message = `x-proxy-tags must be up to ${MAX_TAGS} comma-separated key=value pairs`;
      return errorResponse(ctx, 400, 'invalid_tags', message);
    }
    const tags: Record<string, string> = Object.fromEntries(pairs.map((p) => p.split('=')));
    const skip = ctx.req.headers.get('x-proxy-archive') === 'off';
    if (skip || ctx.req.dialect === 'models') return;

    const flag = ctx.caller.meta.archive;
    const on = typeof flag === 'boolean' ? flag : await teamArchives(ctx.caller.team);
    if (!on) return;
    ctx.captureResponse = true;
    ctx.state.archive = { tags };
  },

  async after(ctx, res, usage) {
    const opts = ctx.state.archive as { tags: Record<string, string> } | undefined;
    if (!opts || ctx.state.blockedBy) return;

    const startedAt = new Date(ctx.startedAt);
    const day = startedAt.toISOString().slice(0, 10).replaceAll('-', '/');
    const objectKey = `requests/${day}/${ctx.caller.keyId}/${ctx.requestId}.json`;
    const prompt = promptText(ctx.req.dialect, ctx.req.body);
    const response = responseText(ctx.req.dialect, res.status, res.body);
    const firstByteMs = ctx.firstByteAt ? ctx.firstByteAt - ctx.startedAt : null;
    const durationMs = Date.now() - ctx.startedAt;
    // Postgres text can't hold NUL characters, so the row's copies of the text drop them.
    const pgText = (text: string) => text.replaceAll('\u0000', '');

    const record = {
      id: ctx.requestId,
      createdAt: startedAt.toISOString(),
      caller: {
        keyId: ctx.caller.keyId,
        name: ctx.caller.name,
        userId: ctx.caller.userId ?? null,
        team: ctx.caller.team ?? null,
        source: ctx.caller.source,
      },
      userAgent: ctx.req.headers.get('user-agent'),
      tags: opts.tags,
      prompt,
      request: {
        dialect: ctx.req.dialect,
        method: ctx.req.method,
        path: ctx.req.path,
        model: ctx.req.model ?? null,
        stream: ctx.req.stream,
        body: ctx.req.body ?? null,
      },
      response: { status: res.status, completed: res.completed, ...response },
      usage,
      timings: { firstByteMs, durationMs },
    };

    await s3.send(
      new PutObjectCommand({
        Bucket: BUCKET,
        Key: objectKey,
        Body: JSON.stringify(record),
        ContentType: 'application/json',
      })
    );
    await pool.query(
      `INSERT INTO archive_records
         (request_id, created_at, object_key, key_id, user_id, team, dialect, model, stream,
          status, input_tokens, output_tokens, first_byte_ms, duration_ms, tags, preview, search)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
               to_tsvector('english', $17))
       ON CONFLICT (request_id) DO NOTHING`,
      [
        ctx.requestId,
        startedAt,
        objectKey,
        ctx.caller.keyId,
        ctx.caller.userId ?? null,
        ctx.caller.team ?? null,
        ctx.req.dialect,
        ctx.req.model ?? null,
        ctx.req.stream,
        res.status,
        usage?.inputTokens ?? null,
        usage?.outputTokens ?? null,
        firstByteMs,
        durationMs,
        JSON.stringify(opts.tags),
        pgText(prompt.slice(0, 200)),
        pgText(`${prompt.slice(0, SEARCH_CHARS)}\n${response.text.slice(0, SEARCH_CHARS)}`),
      ]
    );
  },

  routes(app) {
    // A schedule trigger calls this route. Neon strips client-set X-Neon-* headers,
    // so the header's presence shows the call came from Neon's trigger system.
    app.post('/_proxy/archive/retention', async (c) => {
      if (!c.req.header('x-neon-trigger-invocation-id')) {
        return c.json({ error: 'not a trigger call' }, 401);
      }
      const days = Number(process.env.ARCHIVE_RETENTION_DAYS ?? 30);
      // Records from days before the cutoff day are deleted.
      const cutoff = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
      let objects = 0;
      for (const prefix of await dayPrefixes()) {
        // requests/2026/12/01/ -> 2026-12-01
        if (prefix.slice(9, 19).replaceAll('/', '-') < cutoff) {
          objects += await deletePrefix(prefix);
        }
      }
      const { rowCount } = await pool.query(
        'DELETE FROM archive_records WHERE created_at < $1::timestamptz',
        [`${cutoff}T00:00:00Z`]
      );
      console.log(`archive retention: cutoff ${cutoff}, ${objects} objects, ${rowCount} rows`);
      return c.json({ cutoff, objects, rows: rowCount });
    });
  },
};

// Lists the folders one level below a prefix, for example requests/2026/ -> requests/2026/12/.
async function folders(prefix: string): Promise<string[]> {
  const out: string[] = [];
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: BUCKET,
        Prefix: prefix,
        Delimiter: '/',
        ContinuationToken: token,
      })
    );
    out.push(...(page.CommonPrefixes ?? []).map((p) => p.Prefix!));
    token = page.NextContinuationToken;
  } while (token);
  return out;
}

// requests/YYYY/MM/DD/ for every day that has records.
async function dayPrefixes(): Promise<string[]> {
  const days: string[] = [];
  for (const year of await folders('requests/')) {
    for (const month of await folders(year)) days.push(...(await folders(month)));
  }
  return days;
}

// Deletes every object under a prefix, 1,000 keys per request.
async function deletePrefix(prefix: string): Promise<number> {
  let deleted = 0;
  let token: string | undefined;
  do {
    const page = await s3.send(
      new ListObjectsV2Command({
        Bucket: BUCKET,
        Prefix: prefix,
        ContinuationToken: token,
      })
    );
    const keys = (page.Contents ?? []).map((o) => ({ Key: o.Key! }));
    if (keys.length) {
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: BUCKET,
          Delete: { Objects: keys, Quiet: true },
        })
      );
      deleted += keys.length;
    }
    token = page.NextContinuationToken;
  } while (token);
  return deleted;
}
