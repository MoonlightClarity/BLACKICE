import { CHROMIUM_PDF_VIEWER_URL } from './browser-pdf-observation.mjs';

/** Chromium's top-level PDF scaffold can report BODY to elementFromPoint even
 * when native hit testing resolves the actual built-in viewer iframe. */
export async function pdfViewerPointerOwner(command, { documentUrl, viewerUrl, point }) {
  if (viewerUrl !== CHROMIUM_PDF_VIEWER_URL) return null;
  let source;
  try { source = new URL(documentUrl); } catch { return null; }
  if (!['http:', 'https:'].includes(source.protocol) || source.username || source.password) return null;
  const root = (await command('Page.getFrameTree')).frameTree?.frame;
  if (!root?.id || root.securityOrigin !== source.origin || root.mimeType !== 'application/pdf') return null;
  const currentUrl = new URL(root.url);
  if (root.urlFragment) currentUrl.hash = root.urlFragment;
  if (currentUrl.href !== source.href) return null;
  const targets = (await command('Target.getTargets')).targetInfos || [];
  const viewers = targets.filter(target => target.type === 'iframe' && target.url === viewerUrl &&
    (target.parentFrameId || target.parentId) === root.id);
  if (viewers.length !== 1) return null;
  const frameId = viewers[0].targetId;
  const { cssLayoutViewport: viewport } = await command('Page.getLayoutMetrics');
  if (![viewport?.pageX, viewport?.pageY, point.x, point.y].every(Number.isFinite)) return null;
  const hit = await command('DOM.getNodeForLocation', {
    x: Math.floor(point.x + viewport.pageX), y: Math.floor(point.y + viewport.pageY),
  });
  if (!Number.isSafeInteger(hit.backendNodeId) || hit.frameId !== root.id) return null;
  const owner = await command('DOM.getFrameOwner', { frameId });
  if (owner.backendNodeId !== hit.backendNodeId) return null;
  return { backendNodeId: owner.backendNodeId, frameId, parentId:root.id, viewerUrl };
}
