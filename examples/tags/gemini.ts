import { GoogleGenAI } from '@google/genai';

const ai = new GoogleGenAI({
  apiKey: process.env.PROXY_KEY,
  httpOptions: {
    apiVersion: 'v1beta',
    baseUrl: `${process.env.PROXY_URL}/gemini`,
  },
});

const stream = await ai.models.generateContentStream({
  model: 'gemini-3-8-flash',
  contents: 'Name one island.',
  config: { httpOptions: { headers: { 'x-proxy-tags': 'topic=sdk-demo' } } },
});
for await (const chunk of stream) process.stdout.write(chunk.text ?? '');
