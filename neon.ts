import { defineConfig } from '@neon/config/v1';

export default defineConfig({
  aiGateway: true,
  functions: {
    proxy: {
      name: 'AI Gateway proxy',
      source: './src/index.ts',
      env: {
        ARCHIVE_RETENTION_DAYS: {
          value: process.env.ARCHIVE_RETENTION_DAYS ?? '30',
          required: true,
          type: 'config',
        },
      },
    },
  },
  buckets: {
    'ai-archive': {},
  },
  triggers: {
    'archive-retention': {
      type: 'schedule',
      function: 'proxy',
      cron: '0 3 * * *',
      functionPath: '/_proxy/archive/retention',
    },
  },
});
