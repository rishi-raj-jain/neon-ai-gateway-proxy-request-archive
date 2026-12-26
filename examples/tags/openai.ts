import OpenAI from 'openai';

const client = new OpenAI({
  baseURL: `${process.env.PROXY_URL}/v1`,
  apiKey: process.env.PROXY_KEY,
});

const stream = await client.chat.completions.create(
  {
    model: 'gpt-5-4-mini',
    stream: true,
    messages: [{ role: 'user', content: 'Name one ocean.' }],
  },
  { headers: { 'x-proxy-tags': 'topic=sdk-demo' } }
);
for await (const chunk of stream) process.stdout.write(chunk.choices[0]?.delta?.content ?? '');
