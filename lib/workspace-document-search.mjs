import path from 'node:path';
import { inspectWordDocument } from './office-documents.mjs';
import { inspectPresentationDocument } from './presentation-documents.mjs';
import { PDF_LIMITS, searchPdfPages } from './pdf-documents.mjs';
import { searchSpreadsheetInWorker } from './spreadsheet-reader-worker.mjs';
import { literalExcerpt } from './literal-search-excerpt.mjs';

export const searchDocumentExtensions = ['.pdf', '.docx', '.xlsx', '.pptx'];
export const isSearchDocument = file => searchDocumentExtensions.includes(path.extname(file).toLowerCase());

export function searchLines(lines, excerpt, limit) {
  const matches = [];
  for (let i = 0; i < lines.length; i++) {
    const hit = excerpt(lines[i]);
    if (!hit) continue;
    if (matches.length === limit) return { matches, truncated: true };
    matches.push({ line: i + 1, ...hit });
  }
  return { matches, truncated: false };
}

export async function searchDocument(file, bytes, args, limit, signal) {
  if (bytes.length > PDF_LIMITS.inputBytes)
    throw Object.assign(new Error('Document search supports files up to 10 MiB.'), { code: 'WORKSPACE_DOCUMENT_LIMIT' });
  const ext = path.extname(file).toLowerCase(), { query, caseSensitive } = args;
  if (ext === '.docx') {
    const word = inspectWordDocument(bytes, { signal });
    if (!word) throw Object.assign(new Error('This file is not a supported Word document.'), { code: 'OFFICE_DOCUMENT_INVALID' });
    return searchLines(word.text.split('\n'), literalExcerpt(query, caseSensitive), limit);
  }
  if (ext === '.pptx') {
    const presentation = inspectPresentationDocument(bytes, { signal });
    if (!presentation) throw Object.assign(new Error('This file is not a supported PowerPoint presentation.'), { code: 'OFFICE_DOCUMENT_INVALID' });
    const matches = [], excerpt = literalExcerpt(query, caseSensitive);
    for (let index = 0; index < presentation.lines.length; index++) {
      const { text, ...location } = presentation.lines[index], hit = excerpt(text);
      if (!hit) continue;
      if (matches.length === limit) return { matches, truncated: true, coverage: presentation.coverage };
      matches.push({ line: index + 1, ...location, ...hit });
    }
    return { matches, truncated: false, coverage: presentation.coverage };
  }
  if (ext === '.xlsx') return searchSpreadsheetInWorker(bytes, { query, caseSensitive, limit, signal });
  const page = await searchPdfPages(bytes, { query, caseSensitive, limit: Math.min(limit, PDF_LIMITS.searchMatches),
    startPage: args.startPage, startChar: args.startChar, pageCount: args.pageCount, signal });
  return { matches: page.matches, truncated: page.nextPage !== null || page.emptyTextPages.length > 0,
    ...(page.emptyTextPages.length ? { emptyTextPages: page.emptyTextPages } : {}),
    ...(page.nextPage !== null ? { nextSearch: { action: 'search', path: file, query, caseSensitive, startPage: page.nextPage, startChar: page.nextChar } } : {}) };
}
