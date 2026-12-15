const crypto = require('node:crypto');
const { PDFName } = require('pdf-lib');

// One fixed-width, uncompressed XMP field. Hash the whole PDF with just this
// field zeroed, so the receipt cannot be moved to another file or revision.
const PREFIX = '<fb:ReceiptV1>';
const SUFFIX = '</fb:ReceiptV1>';
const SLOT = '0'.repeat(4096);
const IV_BYTES = 12;
const TAG_BYTES = 16;
const PAYLOAD_BYTES = SLOT.length / 2 - IV_BYTES - TAG_BYTES;
const devKey = crypto.randomBytes(32);

function receiptKey(purpose) {
  const secret =
    process.env.TRAINING_RECEIPT_SECRET ||
    process.env.SETTINGS_ENCRYPTION_KEY ||
    process.env.AUTH_SECRET;
  if (!secret && process.env.NODE_ENV === 'production')
    throw new Error('Missing handout receipt secret');
  return crypto.hkdfSync('sha256', secret || devKey, '', `free-bbs/training/${purpose}/v1`, 32);
}

function addReceiptSlot(pdf) {
  const xml = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
<rdf:Description rdf:about="" xmlns:fb="https://www.free-bbs.cn/ns/training/1.0/">
${PREFIX}${SLOT}${SUFFIX}
</rdf:Description></rdf:RDF></x:xmpmeta>`;
  const stream = pdf.context.stream(xml, { Type: 'Metadata', Subtype: 'XML' });
  pdf.catalog.set(PDFName.of('Metadata'), pdf.context.register(stream));
}

function encrypt(data, purpose, digest) {
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv('aes-256-gcm', receiptKey(purpose), iv);
  if (digest) cipher.setAAD(digest);
  return Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
}

function decrypt(bytes, purpose, digest) {
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    receiptKey(purpose),
    bytes.subarray(0, IV_BYTES),
  );
  if (digest) decipher.setAAD(digest);
  decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
  try {
    const data = Buffer.concat([
      decipher.update(bytes.subarray(IV_BYTES, -TAG_BYTES)),
      decipher.final(),
    ]);
    return JSON.parse(data.toString('utf8'));
  } catch {
    return null;
  }
}

// A separate, portable hint for edited files. Never treat it as proof of integrity.
function makeTrace(record) {
  const encrypted = encrypt(Buffer.from(JSON.stringify(record)), 'trace');
  const header = Buffer.from('FBT1\0\0');
  header.writeUInt16BE(encrypted.length, 4);
  return Buffer.concat([header, encrypted]);
}

function sealReceipt(pdf, record) {
  const marker = pdf.indexOf(PREFIX);
  if (
    marker < 0 ||
    marker !== pdf.lastIndexOf(PREFIX) ||
    pdf.indexOf(PREFIX + SLOT + SUFFIX) !== marker
  )
    throw new Error('Invalid handout receipt slot');
  const payload = Buffer.from(JSON.stringify(record));
  if (payload.length > PAYLOAD_BYTES) throw new Error('Handout receipt too large');
  const padded = Buffer.alloc(PAYLOAD_BYTES, 32);
  payload.copy(padded);
  const sealed = encrypt(padded, 'receipt', crypto.createHash('sha256').update(pdf).digest());
  pdf.write(sealed.toString('hex'), marker + PREFIX.length, 'ascii');
}

function verifyReceipt({ receipt, digest, trace } = {}) {
  if (
    typeof receipt === 'string' &&
    /^[a-f0-9]{4096}$/.test(receipt) &&
    typeof digest === 'string' &&
    /^[a-f0-9]{64}$/.test(digest)
  ) {
    const record = decrypt(Buffer.from(receipt, 'hex'), 'receipt', Buffer.from(digest, 'hex'));
    if (record) return { record, intact: true };
  }
  if (typeof trace === 'string' && /^(?:[a-f0-9]{2}){29,2048}$/.test(trace)) {
    const record = decrypt(Buffer.from(trace, 'hex'), 'trace');
    if (record) return { record, intact: false };
  }
  return null;
}

module.exports = { addReceiptSlot, sealReceipt, verifyReceipt, makeTrace };
