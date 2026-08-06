/** Offline OCR for uploaded images and scanned PDFs. */
import { createRequire } from "node:module";
import path from "node:path";

// The server bundle is CommonJS on Vercel, so avoid import.meta.url here.
const require = createRequire(path.join(process.cwd(), "package.json"));
const importPdfJs = new Function("specifier", "return import(specifier)") as (specifier: string) => Promise<any>;
const MAX_PAGES = 12;
const SCALE = 2.5;

function assetPath(specifier: string): string {
  try {
    return require.resolve(specifier);
  } catch (error) {
    throw new Error(`OCR runtime asset is missing from the server bundle: ${specifier}`);
  }
}

/** All OCR assets are npm dependencies bundled into the deployment. */
async function recognize(image: Buffer): Promise<string> {
  const { createWorker } = await import("tesseract.js");
  const workerPath = assetPath("tesseract.js/src/worker-script/node/index.js");
  const corePath = assetPath("tesseract.js-core/tesseract-core.wasm.js");
  const trainedData = assetPath("@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz");
  const worker = await createWorker("eng", 1, {
    workerPath,
    corePath,
    langPath: path.dirname(trainedData),
    cacheMethod: "none",
    gzip: true,
    logger: () => {},
  });
  try {
    return (await worker.recognize(image)).data.text ?? "";
  } finally {
    await worker.terminate();
  }
}

export async function ocrImageBuffer(buf: Buffer): Promise<string> {
  return recognize(buf);
}

async function imageObjectToPng(image: any): Promise<Buffer | null> {
  if (!image?.data || !image.width || !image.height) return null;
  const { createCanvas, ImageData } = await import("@napi-rs/canvas");
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  const rgba = image.data.length === image.width * image.height * 4
    ? new Uint8ClampedArray(image.data)
    : null;
  if (!rgba) return null;
  context.putImageData(new ImageData(rgba, image.width, image.height), 0, 0);
  return canvas.toBuffer("image/png");
}

async function pageImages(page: any, pdfjs: any): Promise<Buffer[]> {
  const operatorList = await page.getOperatorList();
  const names = operatorList.fnArray
    .map((fn: number, index: number) => fn === pdfjs.OPS.paintImageXObject ? operatorList.argsArray[index]?.[0] : null)
    .filter(Boolean);
  const images: Buffer[] = [];
  for (const name of [...new Set<string>(names)]) {
    try {
      const object = await new Promise<any>((resolve) => page.objs.get(name, resolve));
      const png = await imageObjectToPng(object);
      if (png && png.length > 1_000) images.push(png);
    } catch { /* malformed embedded image; rendered page remains available */ }
  }
  return images;
}

async function renderPage(page: any): Promise<Buffer> {
  const { createCanvas } = await import("@napi-rs/canvas");
  const viewport = page.getViewport({ scale: SCALE });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
  return canvas.toBuffer("image/png");
}

/** Extract embedded page images first, then render the whole page as fallback. */
export async function ocrScannedPdfBuffer(pdfBuf: Buffer, pageCount: number): Promise<string> {
  const pdfjs: any = await importPdfJs("pdfjs-dist/legacy/build/pdf.mjs");
  const document = await pdfjs.getDocument({
    data: new Uint8Array(pdfBuf), disableWorker: true, useWorkerFetch: false,
    isEvalSupported: false, useSystemFonts: true,
  }).promise;
  try {
    const texts: string[] = [];
    const count = Math.min(document.numPages, pageCount || document.numPages, MAX_PAGES);
    for (let number = 1; number <= count; number++) {
      const page = await document.getPage(number);
      const embedded = await pageImages(page, pdfjs);
      let pageText = "";
      for (const image of embedded) pageText += `\n${await recognize(image)}`;
      if (pageText.replace(/\s/g, "").length < 20) pageText = await recognize(await renderPage(page));
      if (pageText.trim()) texts.push(pageText.trim());
      page.cleanup();
    }
    return texts.join("\n\n");
  } finally {
    await document.destroy();
  }
}
