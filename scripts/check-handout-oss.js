// Explicit, opt-in integration check. It uses no course data or database.
const assert = require('node:assert/strict');
const { PDFDocument } = require('pdf-lib');
const { createHandoutStore } = require('../backend/training-oss');

async function check() {
  if (process.env.TRAINING_HANDOUT_STORAGE !== 'oss' || process.argv[2] !== '--probe')
    throw new Error('Set TRAINING_HANDOUT_STORAGE=oss and pass --probe');
  const store = createHandoutStore('.', process.env);
  const pdf = await PDFDocument.create();
  pdf.addPage([200, 200]).drawText('Storage probe');
  const bytes = Buffer.from(await pdf.save());
  const record = await store.put(bytes);
  try {
    assert.deepEqual(await store.get(record, bytes.length), bytes);
    const { TRAINING_OSS_BUCKET: bucket, TRAINING_OSS_REGION: region } = process.env;
    const anonymous = await fetch(
      `https://${bucket}.oss-${region}-internal.aliyuncs.com/training/handouts/${record.fileKey}`,
      { redirect: 'error', signal: AbortSignal.timeout(10000) },
    );
    await anonymous.body?.cancel();
    if (anonymous.status !== 403) {
      throw Object.assign(new Error('Expected anonymous access denial'), {
        code: `ANONYMOUS_HTTP_${anonymous.status}`,
      });
    }
  } finally {
    await store.remove(record.fileKey).catch((error) => {
      console.error('Check probe cleanup', record.fileKey);
      throw error;
    });
  }
}

check().then(
  () => console.log('Private handout OSS round trip and anonymous access denial passed'),
  (error) => {
    console.error('OSS probe failed', error.code || error.name);
    process.exitCode = 1;
  },
);
