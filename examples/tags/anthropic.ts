import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic({
  baseURL: `${process.env.PROXY_URL}/anthropic`,
  apiKey: process.env.PROXY_KEY,
});

const stream = client.messages.stream(
  {
    model: 'claude-haiku-5-5',
    max_tokens: 200,
    messages: [{ role: 'user', content: 'Name one planet.' }],
  },
  { headers: { 'x-proxy-tags': 'topic=sdk-demo' } }
);
stream.on('text', (text) => process.stdout.write(text));
await stream.finalMessage();
