import { createNeon } from '@neon/ai-sdk-provider';
import { streamText } from 'ai';

const neon = createNeon({
  baseURL: process.env.PROXY_URL,
  apiKey: process.env.PROXY_KEY,
});

const result = streamText({
  model: neon('claude-haiku-5-5'),
  prompt: 'Name one river.',
  headers: { 'x-proxy-tags': 'topic=sdk-demo' },
});
for await (const text of result.textStream) process.stdout.write(text);
