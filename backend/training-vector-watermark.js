const { deflateSync, inflateSync } = require('node:zlib');
const { createCanvas, SvgExportFlag } = require('@napi-rs/canvas');
const {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFObjectCopier,
  PDFPage,
  PDFRawStream,
  concatTransformationMatrix,
  drawSvgPath,
  rgb,
} = require('pdf-lib');

const { pageMark } = require('./training-hidden-marks');

const FONT_SIZE = 80;
const PAGE_KEYS = new Set([
  'Type',
  'Parent',
  'Contents',
  'Resources',
  'Rotate',
  'MediaBox',
  'CropBox',
  'BleedBox',
  'TrimBox',
  'ArtBox',
  'UserUnit',
  'Group',
]);

// Shape the label once. Only its curves, never a selectable text object or
// a separate watermark image, are written to each page.
function outline({ fullName, studentId }) {
  const canvas = createCanvas(8192, 128, SvgExportFlag.ConvertTextToPaths);
  const ctx = canvas.getContext('2d');
  ctx.font = `${FONT_SIZE}px TrainingWatermark`;
  const text = `${fullName} · ${studentId}`;
  const width = ctx.measureText(text).width;
  ctx.fillText(text, 0, 96);
  const paths = Array.from(
    canvas
      .getContent()
      .toString()
      .matchAll(/<path d="([^"]+)"/g),
    (match) => match[1],
  );
  if (!paths.length || !width || width > canvas.width) throw new Error('Unsupported outline');
  const d = paths.join(' ').replace(/\d+\.\d+/g, (n) => String(Math.round(Number(n) * 10) / 10));
  const ops = drawSvgPath(d, { x: -width / 2, y: 64, color: rgb(0.15, 0.27, 0.31) }).join('\n');
  return { width, ops };
}

function marks(view, label, state) {
  const scale = Math.min(
    (Math.min(view.width, view.height) * 0.028) / FONT_SIZE,
    (view.width * 0.8) / label.width,
  );
  const c = Math.cos(Math.PI / 8) * scale;
  const s = Math.sin(Math.PI / 8) * scale;
  return [0.25, 0.5, 0.75]
    .map((position) => {
      // Map from the visible crop box, including page rotation and UserUnit.
      const x = view.width / 2;
      const y = view.height * position;
      const [tx, ty] = view.convertToPdfPoint(x, y);
      const [xx, xy] = view.convertToPdfPoint(x + c, y - s);
      const [yx, yy] = view.convertToPdfPoint(x - s, y - c);
      const matrix = concatTransformationMatrix(xx - tx, xy - ty, yx - tx, yy - ty, tx, ty);
      return `q ${state} gs ${matrix}\n${label.ops}\nQ\n`;
    })
    .join('');
}

function pageContent(node, context) {
  const contents = node.Contents();
  if (!contents) return [];
  const streams = contents instanceof PDFArray ? contents.asArray() : [contents];
  const chunks = [];
  let remaining = 8 * 1024 * 1024;
  for (const item of streams) {
    const stream = context.lookup(item);
    if (!(stream instanceof PDFRawStream) || stream.dict.has(PDFName.of('DecodeParms')))
      return null;
    let filter = stream.dict.lookup(PDFName.of('Filter'));
    if (filter instanceof PDFArray && filter.size() === 1) filter = filter.lookup(0);
    if (filter && filter !== PDFName.of('FlateDecode')) return null;
    const raw = stream.getContents();
    const data = filter ? inflateSync(raw, { maxOutputLength: remaining }) : raw;
    remaining -= data.length;
    if (remaining <= 0) return null;
    chunks.push(data, Buffer.from('\n'));
  }
  return chunks;
}

async function vectorWriter(source, output, identity, count) {
  const input = await PDFDocument.load(source, {
    updateMetadata: false,
    throwOnInvalidObject: true,
  });
  if (input.getPageCount() !== count || input.catalog.has(PDFName.of('OCProperties'))) return null;
  const label = outline(identity);
  const start = Buffer.from(`${pageMark(identity.trace)}q\n`);
  const { context } = input;
  const opacity = context.register(context.obj({ Type: 'ExtGState', ca: 0.16, CA: 0.16 }));
  const key = PDFName.of('ExtGState');
  // Copy only finished pages and their shared resources to a fresh catalog.
  const copier = PDFObjectCopier.for(context, output.context);
  return (index, view) => {
    const { node } = input.getPage(index);
    // Render visible annotations/forms with PDF.js. Drop link actions.
    if (
      node
        .Annots()
        ?.asArray()
        .some((ref) => context.lookup(ref).lookup(PDFName.of('Subtype')) !== PDFName.of('Link'))
    )
      return false;
    const chunks = pageContent(node, context);
    if (!chunks) return false;
    const resources = node.Resources()?.clone() || context.obj({});
    const states = resources.lookupMaybe(key, PDFDict)?.clone() || context.obj({});
    const name = states.uniqueKey('GS');
    states.set(name, opacity);
    resources.set(key, states);
    const bytes = Buffer.concat([start, ...chunks, Buffer.from(`Q\n${marks(view, label, name)}`)]);
    const stream = context.stream(deflateSync(bytes), { Filter: 'FlateDecode' });
    for (const field of node.keys()) if (!PAGE_KEYS.has(field.decodeText())) node.delete(field);
    node.set(PDFName.Resources, resources);
    node.set(PDFName.Contents, context.register(stream));
    const leaf = copier.copy(node);
    output.addPage(PDFPage.of(leaf, output.context.register(leaf), output));
    return true;
  };
}

module.exports = { vectorWriter };
