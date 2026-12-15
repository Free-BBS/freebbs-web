const { inflateSync, deflateSync } = require('node:zlib');
const { PDFName, PDFRawStream } = require('pdf-lib');
const sharp = require('sharp');

// Each bit uses one insignificant whitespace character in the compressed
// page program, including pages without any pictures.
function pageMark(trace) {
  if (!trace) return '';
  const lines = [];
  for (const byte of trace) {
    lines.push(byte.toString(2).padStart(8, '0').replaceAll('0', ' ').replaceAll('1', '\t'));
  }
  return `q\n${lines.join('\n')}\nQ\n`;
}

async function markImage(stream, trace, budget) {
  const { dict } = stream;
  const get = (key) => dict.lookup(PDFName.of(key));
  if (
    get('Subtype') !== PDFName.of('Image') ||
    get('BitsPerComponent')?.asNumber() !== 8 ||
    get('Mask') ||
    get('Decode') ||
    get('DecodeParms') ||
    get('ImageMask')
  )
    return null;
  const space = get('ColorSpace');
  const channels = space === PDFName.of('DeviceRGB') ? 3 : 1;
  if (channels === 1 && space !== PDFName.of('DeviceGray')) return null;
  const width = get('Width').asNumber();
  const height = get('Height').asNumber();
  const pixels = width * height;
  if (pixels < trace.length * 8 || pixels > 4_000_000 || pixels > budget.pixels) return null;
  const filter = get('Filter');
  const original = stream.getContents();
  budget.pixels -= pixels;
  let data;
  if (filter === PDFName.of('DCTDecode') && channels === 3) {
    // Decode JPEG once and save losslessly: re-encoding as JPEG destroys low bits.
    const image = sharp(original, { limitInputPixels: 4_000_000, ignoreIcc: true });
    const meta = await image.metadata();
    if (
      meta.format !== 'jpeg' ||
      meta.space !== 'srgb' ||
      meta.width !== width ||
      meta.height !== height
    )
      return null;
    data = await image.raw().toBuffer();
  } else if (filter === PDFName.of('FlateDecode')) {
    data = inflateSync(original, { maxOutputLength: pixels * channels });
  } else if (!filter) data = Buffer.from(original);
  else return null;
  if (data.length !== pixels * channels) return null;
  // Touch only one low bit per pixel (blue or gray), never alpha or a palette.
  /* eslint-disable no-bitwise */
  for (let i = 0; i < trace.length * 8; i += 1) {
    const offset = (i + 1) * channels - 1;
    const bit = (trace[i >> 3] >> (7 - (i % 8))) & 1;
    data[offset] = (data[offset] & 254) | bit;
  }
  /* eslint-enable no-bitwise */
  const encoded = deflateSync(data, { level: 2 });
  const extra = Math.max(0, encoded.length - original.length);
  if (extra > budget.extra) return null;
  budget.extra -= extra;
  const next = dict.clone();
  next.set(PDFName.of('Filter'), PDFName.of('FlateDecode'));
  return PDFRawStream.of(next, encoded);
}

async function markIllustrations(pdf, trace) {
  if (!trace) return;
  const budget = { pixels: 12_000_000, extra: 2 * 1024 * 1024 };
  let marked = 0;
  const objects = pdf.context.enumerateIndirectObjects();
  const masks = new Set();
  for (const [, stream] of objects) {
    if (stream instanceof PDFRawStream) {
      masks.add(stream.dict.get(PDFName.of('SMask')));
      masks.add(stream.dict.get(PDFName.of('Mask')));
    }
  }
  for (const [ref, stream] of objects) {
    if (!(stream instanceof PDFRawStream) || masks.has(ref)) continue;
    const replacement = await markImage(stream, trace, budget).catch(() => null);
    if (replacement) {
      pdf.context.assign(ref, replacement);
      marked += 1;
      if (marked === 4) break;
    }
  }
}

module.exports = { pageMark, markIllustrations };
