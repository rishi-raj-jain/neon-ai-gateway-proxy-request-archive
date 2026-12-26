// Read, export, and delete archived requests:
//   node --env-file=.env.local scripts/archive.ts get <request-id>
//   node --env-file=.env.local scripts/archive.ts url <request-id> [--seconds <n>]
//   node --env-file=.env.local scripts/archive.ts export --from <YYYY-MM-DD> --to <YYYY-MM-DD> [--team <team>] [--model <id>] [--tag <key=value>]
//   node --env-file=.env.local scripts/archive.ts delete --user <user-id>
import { DeleteObjectsCommand, GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { parseArgs } from 'node:util';
import pg from 'pg';

const BUCKET = 'ai-archive';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    from: { type: 'string' },
    to: { type: 'string' },
    team: { type: 'string' },
    model: { type: 'string' },
    tag: { type: 'string' },
    user: { type: 'string' },
    seconds: { type: 'string', default: '900' },
  },
});
const [command, requestId] = positionals;

const s3 = new S3Client({
  region: process.env.AWS_REGION,
  endpoint: process.env.AWS_ENDPOINT_URL_S3,
  forcePathStyle: true,
});
// Naming verify-full, the mode pg already uses for sslmode=require, stops pg's SSL warning.
const dbUrl = new URL(process.env.DATABASE_URL!);
dbUrl.searchParams.set('sslmode', 'verify-full');
const client = new pg.Client({ connectionString: dbUrl.toString() });
await client.connect();

async function objectKey(id: string): Promise<string> {
  const { rows } = await client.query(
    'SELECT object_key FROM archive_records WHERE request_id = $1',
    [id]
  );
  if (!rows[0]) throw new Error(`no archived request ${id}`);
  return rows[0].object_key;
}

async function readRecord(key: string): Promise<any> {
  const res = await s3.send(new GetObjectCommand({ Bucket: BUCKET, Key: key }));
  return JSON.parse(await res.Body!.transformToString());
}

try {
  if (command === 'get') {
    console.log(JSON.stringify(await readRecord(await objectKey(requestId)), null, 2));
  } else if (command === 'url') {
    const key = await objectKey(requestId);
    const get = new GetObjectCommand({ Bucket: BUCKET, Key: key });
    console.log(await getSignedUrl(s3, get, { expiresIn: Number(values.seconds) }));
  } else if (command === 'export') {
    if (!values.from || !values.to) throw new Error('export needs --from and --to');
    if (values.tag && !values.tag.includes('=')) throw new Error('--tag needs a key=value pair');
    const tag = values.tag ? JSON.stringify(Object.fromEntries([values.tag.split('=')])) : null;
    // One eval case per line: the prompt as input and the archived answer as expected.
    const { rows } = await client.query(
      `SELECT request_id, object_key FROM archive_records
        WHERE created_at >= $1::date AND created_at < $2::date + 1
          AND status = 200 AND dialect <> 'embeddings'
          AND ($3::text IS NULL OR team = $3) AND ($4::text IS NULL OR model = $4)
          AND ($5::jsonb IS NULL OR tags @> $5)
        ORDER BY created_at`,
      [values.from, values.to, values.team ?? null, values.model ?? null, tag]
    );
    for (const row of rows) {
      const record = await readRecord(row.object_key);
      if (!record.prompt || !record.response.text) continue;
      console.log(
        JSON.stringify({
          name: row.request_id,
          input: record.prompt,
          expected: record.response.text,
          model: record.request.model,
          tags: record.tags,
        })
      );
    }
  } else if (command === 'delete') {
    if (!values.user) throw new Error('delete needs --user');
    const { rows } = await client.query(
      'SELECT object_key FROM archive_records WHERE user_id = $1',
      [values.user]
    );
    // DeleteObjects takes up to 1,000 keys per request.
    for (let i = 0; i < rows.length; i += 1000) {
      const Objects = rows.slice(i, i + 1000).map((r) => ({ Key: r.object_key }));
      await s3.send(
        new DeleteObjectsCommand({
          Bucket: BUCKET,
          Delete: { Objects, Quiet: true },
        })
      );
    }
    await client.query('DELETE FROM archive_records WHERE user_id = $1', [values.user]);
    console.log(`deleted ${rows.length} records for ${values.user}`);
  } else {
    throw new Error('usage: archive.ts get | url | export | delete');
  }
} finally {
  await client.end();
}
