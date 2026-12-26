import OpenAI from 'openai';

const client = new OpenAI({
  baseURL: `${process.env.PROXY_URL}/v1`,
  apiKey: process.env.PROXY_KEY,
});

const completion = await client.chat.completions.create(
  {
    model: 'gpt-5-4-mini',
    messages: [{ role: 'user', content: 'Draft a reply to a customer asking for a refund.' }],
  },
  { headers: { 'x-proxy-archive': 'off' } }
);
console.log(completion.choices[0].message.content);
