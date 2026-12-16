// Loaded only for oversized PDFs. The original stays on the lecturer's device.
const vendor = '/vendor/';
const assets = `${vendor}pdfjs-dist/`;
const minEdge = 1400;

class HandoutError extends Error {
  name = 'HandoutError';
}

function jpeg(canvas, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob?.type === 'image/jpeg') resolve(blob);
        else reject(new HandoutError('无法生成页面图片，请使用电脑浏览器重试'));
      },
      'image/jpeg',
      quality,
    );
  });
}

async function encodePage(canvas, budget, signal) {
  let image = await jpeg(canvas, 0.9);
  if (image.size <= budget) return image;

  // Resize from the original canvas each time. Keep fine handwriting readable
  // even if that means asking the lecturer to split a very dense document.
  const smaller = document.createElement('canvas');
  const edge = Math.max(canvas.width, canvas.height);
  let scale = 1;
  try {
    for (const quality of [0.84, 0.78]) {
      signal.throwIfAborted();
      scale = Math.max(minEdge / edge, scale * Math.sqrt(budget / image.size));
      smaller.width = Math.max(1, Math.round(canvas.width * scale));
      smaller.height = Math.max(1, Math.round(canvas.height * scale));
      const context = smaller.getContext('2d');
      context.imageSmoothingQuality = 'high';
      context.drawImage(canvas, 0, 0, smaller.width, smaller.height);
      image = await jpeg(smaller, quality);
      if (image.size <= budget) break;
    }
    return image;
  } finally {
    smaller.width = 0;
    smaller.height = 0;
  }
}

export default async function compressHandout(file, { maxBytes, signal, onProgress }) {
  const [pdfjs, { PDFDocument }] = await Promise.all([
    import(`${assets}legacy/build/pdf.min.mjs`),
    import(`${vendor}pdf-lib/dist/pdf-lib.esm.min.js`),
  ]);
  signal.throwIfAborted();
  pdfjs.GlobalWorkerOptions.workerSrc = `${assets}legacy/build/pdf.worker.min.mjs`;
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  const loading = pdfjs.getDocument({
    data,
    cMapUrl: `${assets}cmaps/`,
    standardFontDataUrl: `${assets}standard_fonts/`,
    wasmUrl: `${assets}wasm/`,
    iccUrl: `${assets}iccs/`,
    canvasMaxAreaInBytes: 32 * 1024 * 1024,
    stopAtErrors: true,
    verbosity: pdfjs.VerbosityLevel.ERRORS,
  });
  let render;
  const cancel = () => {
    render?.cancel();
    loading.destroy().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const canvas = document.createElement('canvas');
  try {
    const pdf = await loading.promise;
    const total = pdf.numPages;
    if (!total || total > 500) throw new HandoutError('讲义最多 500 页，请拆分 PDF 后重试');
    const output = await PDFDocument.create();
    const tooLarge = '压缩后仍超过 50 MB，请拆分 PDF 后上传';
    // Leave room for the page dictionaries, image objects and cross-reference table.
    let remaining = maxBytes - 4096 - total * 1024;
    for (let num = 1; num <= total; num += 1) {
      signal.throwIfAborted();
      onProgress(num, total);
      const page = await pdf.getPage(num);
      signal.throwIfAborted();
      const { width, height } = page.getViewport({ scale: 1 });
      if (![width, height].every((n) => Number.isFinite(n) && n >= 1))
        throw new HandoutError('PDF 页面尺寸无效，请重新导出');
      const budget = Math.floor(remaining / (total - num + 1));
      // Estimate JPEG size at roughly 12 pixels per byte, then adapt to actual size.
      const edge = Math.max(minEdge, Math.min(2600, Math.sqrt(budget * 12)));
      const viewport = page.getViewport({ scale: edge / Math.max(width, height) });
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      render = page.render({
        canvas,
        viewport,
        background: '#ffffff',
        annotationMode: pdfjs.AnnotationMode.ENABLE,
      });
      await render.promise;
      render = null;
      page.cleanup();
      signal.throwIfAborted();
      const image = await encodePage(canvas, budget, signal);
      remaining -= image.size;
      if (remaining < 0) throw new HandoutError(tooLarge);
      const embedded = await output.embedJpg(await image.arrayBuffer());
      output.addPage([width, height]).drawImage(embedded, { width, height });
    }
    signal.throwIfAborted();
    const bytes = await output.save();
    if (bytes.length > maxBytes) throw new HandoutError(tooLarge);
    return new Blob([bytes], { type: 'application/pdf' });
  } finally {
    canvas.width = 0;
    canvas.height = 0;
    signal.removeEventListener('abort', cancel);
    if (!signal.aborted) await loading.destroy();
  }
}
