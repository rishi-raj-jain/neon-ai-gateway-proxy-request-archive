import OpenAI from 'openai';

const client = new OpenAI({
  baseURL: `${process.env.PROXY_URL}/openai/v1`,
  apiKey: process.env.PROXY_KEY,
});

const stream = await client.responses.create(
  { model: 'gpt-5-4-mini', stream: true, input: 'Name one mountain.' },
  { headers: { 'x-proxy-tags': 'topic=sdk-demo' } }
);
for await (const event of stream) {
  if (event.type === 'response.output_text.delta') process.stdout.write(event.delta);
}
