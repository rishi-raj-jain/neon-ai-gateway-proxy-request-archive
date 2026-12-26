import { createNeon } from '@neon/ai-sdk-provider';
import { generateText } from 'ai';

// Every request from this provider skips the archive.
const neon = createNeon({
  baseURL: process.env.PROXY_URL,
  apiKey: process.env.PROXY_KEY,
  headers: { 'x-proxy-archive': 'off' },
});

const { text } = await generateText({
  model: neon('claude-haiku-5-5'),
  prompt: 'Draft a reply to a customer asking for a refund.',
});
console.log(text);
