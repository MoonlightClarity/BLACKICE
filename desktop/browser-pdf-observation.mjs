import {PDF_LIMITS, readPdfPages, searchPdfPages} from '../lib/pdf-documents.mjs';

export const CHROMIUM_PDF_VIEWER_URL = 'chrome-extension://mhjfbmdgcfjbbpaeojofohoefgiehjai/index.html';

export function topLevelPdfViewer(mainFrame) {
  const viewers = mainFrame?.frames?.filter(frame => frame.url === CHROMIUM_PDF_VIEWER_URL);
  return viewers?.length === 1 ? viewers[0] : null;
}

// Runs only in the built-in viewer. Read the original stream already opened by
// the plugin, including authenticated and POST responses. Calling the toolbar's
// save operation here would initiate a download or open a file picker.
async function readOriginalPdf(expectedUrl, viewerUrl, limit) {
  if (location.href !== viewerUrl) return {unavailable:'The PDF viewer changed.'};
  const api = globalThis.chrome?.pdfViewerPrivate;
  const controller = document.querySelector('pdf-viewer')?.currentController;
  if (!api?.getStreamInfo || !api.SaveRequestType?.ORIGINAL || !controller?.getSaveDataBlock)
    return {unavailable:'The viewer cannot provide the original PDF bytes.'};
  const stream = await api.getStreamInfo();
  const source = new URL(stream.originalUrl), expected = new URL(expectedUrl);
  source.hash = ''; expected.hash = '';
  if (source.href !== expected.href || stream.embedded)
    return {unavailable:'The displayed PDF no longer matches the top-level document.'};
  const type = api.SaveRequestType.ORIGINAL;
  const first = await controller.getSaveDataBlock(type, 0, 1024);
  const size = first.totalFileSize;
  if (!Number.isSafeInteger(size) || size < 1) return {unavailable:'Original PDF bytes are unavailable.'};
  if (size > limit) return {unavailable:'The PDF exceeds the 10 MiB document reader limit.'};
  const header = new Uint8Array(first.dataToSave);
  if (header.length !== Math.min(size, 1024)) return {unavailable:'The PDF stream returned an incomplete first block.'};
  if (header.length === size) return {base64:header.toBase64()};
  const last = await controller.getSaveDataBlock(type, header.length, size - header.length);
  const rest = new Uint8Array(last.dataToSave);
  if (last.totalFileSize !== size || rest.length !== size - header.length)
    return {unavailable:'The PDF stream changed during the read.'};
  const bytes = new Uint8Array(size);
  bytes.set(header); bytes.set(rest, header.length);
  return {base64:bytes.toBase64()};
}

export async function readViewedPdf({viewer, url, documentId, cursor, query, signal, assertCurrent, readFrame}) {
  assertCurrent();
  const expression = '(' + readOriginalPdf.toString() + ')('
    + [url, CHROMIUM_PDF_VIEWER_URL, PDF_LIMITS.inputBytes].map(value => JSON.stringify(value)).join(',') + ')';
  let result;
  try {
    const source = await readFrame(viewer, expression);
    assertCurrent();
    if (source?.unavailable) throw Error(source.unavailable);
    if (typeof source?.base64 !== 'string' || source.base64.length > 4 * Math.ceil(PDF_LIMITS.inputBytes / 3))
      throw Error('The PDF viewer returned an invalid byte block.');
    const bytes = Buffer.from(source.base64, 'base64');
    const options = {startPage:cursor?.startPage, startChar:cursor?.startChar, signal};
    result = query
      ? await searchPdfPages(bytes, {...options, query})
      : await readPdfPages(bytes, options);
  } catch (error) {
    assertCurrent();
    if (signal?.aborted || error?.name === 'AbortError' || error?.code === 'BROWSER_INTERACTION_PENDING'
        || error?.code === 'BROWSER_RENDERER_GONE' || error?.code === 'PDF_INVALID_ARGUMENT') throw error;
    return {format:'pdf', unavailable:true, message:error.message,
      hint:'Inspect the current screenshot or use the viewer Download control to save the original PDF.'};
  }
  assertCurrent();
  return {...result, nextCursor:result.nextPage == null ? null
    : {documentId, startPage:result.nextPage, startChar:result.nextChar ?? 0}};
}
