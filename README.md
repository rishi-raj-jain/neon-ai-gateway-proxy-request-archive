# Archive Neon AI Gateway requests and responses in Object Storage

![](https://neon.com/api/og?title=QXJjaGl2ZSBOZW9uIEFJIEdhdGV3YXkgcmVxdWVzdHMgYW5kIHJlc3BvbnNlcyBpbiBPYmplY3QgU3RvcmFnZQ==)

<p>
  An API-compatible proxy for Neon AI Gateway on a Neon Function, with a module that saves each request and its final response as a JSON object in a Neon Object Storage bucket. A Postgres row per record holds the object key and a full-text index, and a daily Function Trigger deletes old records.
</p>

Guide &rarr; https://neon.com/guides/ai-gateway-proxy-request-archive

## Get started

You need a Neon project with [AI Gateway prepaid credits](https://neon.com/docs/ai-gateway/prepaid-credits) in a region with Neon Functions, AI Gateway, and Object Storage, the [Neon CLI](https://neon.com/docs/cli/install) 9.19.0 or later, and Node.js 24.

```bash
git clone https://github.com/rishi-raj-jain/neon-ai-gateway-proxy-request-archive
cd neon-ai-gateway-proxy-request-archive
npm install
cp .env.example .env.local
neon link
neon psql -- -f schema.sql
neon psql -- -f archive.sql
neon deploy
```

`neon deploy` creates the `ai-archive` bucket and the `archive-retention` trigger, prints the function URL, and writes the bucket's credentials to `.env.local`. Create a proxy key with the archive turned on:

```bash
node --env-file=.env.local scripts/keys.ts create --name alex-archive --user alex --meta '{"archive": true}'
```

The [guide](https://neon.com/guides/ai-gateway-proxy-request-archive) covers turning the archive on per key or team, tags, reading and searching records, exporting an evals dataset, retention, and preview branches.

## What's in the repo

- `src/` is the proxy from [Run an API-compatible proxy for Neon AI Gateway on Neon Functions](https://neon.com/guides/ai-gateway-proxy-neon-functions). `src/policies/archive.ts` is the archive module, and `src/policies/archive-text.ts` rebuilds the prompt and the final response from each API's body or stream.
- `schema.sql` creates the proxy's tables, and `archive.sql` creates `archive_teams` and `archive_records`.
- `neon.ts` declares the function, the bucket, the retention setting, and the daily trigger.
- `scripts/keys.ts` creates, lists, and revokes proxy keys. `scripts/archive.ts` reads, exports, and deletes records.
- `examples/` has one client per SDK that sends `x-proxy-tags` or `x-proxy-archive` through the proxy. Each one reads `PROXY_URL` and `PROXY_KEY` from the environment.

## License

MIT
