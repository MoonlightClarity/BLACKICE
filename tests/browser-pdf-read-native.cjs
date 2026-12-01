// Run with the repository's Electron executable and a disposable user-data directory.
const {app, BrowserWindow, BaseWindow, WebContentsView} = require('electron');
const {mkdtempSync, mkdirSync} = require('node:fs');
const {tmpdir} = require('node:os');
const path = require('node:path');
const {createServer} = require('node:http');
const {once} = require('node:events');
const {pathToFileURL} = require('node:url');
const assert = require('node:assert/strict');
const root = path.resolve(__dirname, '..');
const fixture = mkdtempSync(path.join(tmpdir(), 'blackice-pdf-read-'));
const dataDir = path.join(fixture, 'data');
mkdirSync(dataDir);
app.setPath('userData', path.join(fixture, 'profile'));
app.on('window-all-closed', () => {});
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function verify() {
  const load = file => import(pathToFileURL(path.join(root, file)));
  const {ElectronBrowserDriver} = await load('desktop/browser-driver.mjs');
  const {createLiveBrowserWindow} = await load('desktop/browser-surface.mjs');
  const {BrowserWorkspace, createBrowserToolHandler} = await load('lib/browser.mjs');
  const print = new BrowserWindow({show:false, webPreferences:{sandbox:true}});
  const html = '<title>Research document</title><style>section+section{break-before:page}</style>'
    + '<section>Alpha first page.</section><section>Beta second page.</section>'
    + '<section><svg width="80" height="80"><circle cx="40" cy="40" r="35"/></svg></section>'
    + '<section>Delta fourth page.</section>';
  await print.loadURL('data:text/html,' + encodeURIComponent(html));
  const bytes = await print.webContents.printToPDF({preferCSSPageSize:true});
  print.destroy();
  const paperRequests = [];
  const http = createServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(200, {'Content-Type':'text/html'});
      return res.end('<title>Research</title><form action="/paper" method="post"><button>Open report</button></form>');
    }
    if (req.url !== '/paper') { res.writeHead(404); return res.end(); }
    paperRequests.push({method:req.method, authenticated:req.headers.cookie === 'pdf_test=allowed'});
    if (paperRequests.length !== 1 || req.method !== 'POST' || !paperRequests[0].authenticated) {
      res.writeHead(403); return res.end();
    }
    res.writeHead(200, {'Content-Type':'application/pdf', 'Cache-Control':'no-store',
      'Content-Disposition':'inline; filename="report.pdf"', 'Content-Length':bytes.length});
    res.end(bytes);
  });
  http.listen(0, '127.0.0.1'); await once(http, 'listening');
  const url = 'http://127.0.0.1:' + http.address().port;
  const driver = new ElectronBrowserDriver({dataDir, downloadDir:path.join(fixture, 'downloads'), liveSurface:true,
    createSurfaceWindow:options => createLiveBrowserWindow({BaseWindow, WebContentsView, options})});
  const browser = new BrowserWorkspace({driver});
  try {
    await driver.init();
    await driver.session.cookies.set({url, name:'pdf_test', value:'allowed'});
    const owner = {taskId:'pdf-read', runId:'test', nodeId:'reader', conversationId:'pdf-read'};
    const handler = createBrowserToolHandler({browser, owner});
    const call = async (args, handle=handler) => {
      const result = await handle({name:'relay_browser', arguments:{browser:'relay', ...args}});
      if (!result.success) throw Object.assign(Error(result.contentItems?.[0]?.text || 'Browser call failed'), {code:result.code});
      return {page:JSON.parse(result.contentItems.find(item=>item.type==='inputText').text), content:result.contentItems};
    };
    const {page:initial} = await call({action:'open', url:url+'/start'});
    const tabId = initial.tabId, wc = driver.tabs.get(tabId).window.webContents;
    assert.equal((await call({action:'read', tabId})).page.pdf, undefined);
    const navigated = once(wc, 'did-navigate');
    await wc.executeJavaScript('document.querySelector("form").requestSubmit()'); await navigated;
    let first;
    for (let attempt=0; attempt<15; attempt++) {
      // The POST commits before Chromium attaches the viewer and its PDF child.
      // A read spanning that document transition must discard the old observation.
      try {
        first = (await call({action:'read', tabId})).page;
      } catch (error) {
        if (error.code !== 'BROWSER_SNAPSHOT_DOCUMENT_CHANGED') throw error;
      }
      if (first?.pdf?.pages) break;
      await sleep(100);
    }
    assert.equal(first?.pdf?.totalPages, 4, JSON.stringify(first?.pdf));
    assert.deepEqual(first.pdf.pages.map(page=>page.page), [1,2,3]);
    assert.match(first.pdf.pages[0].text, /Alpha first page/);
    assert.match(first.pdf.pages[1].text, /Beta second page/);
    assert.equal(first.pdf.pages[2].textAvailable, false);
    assert.equal(first.pdf.nextCursor.documentId, first.documentId);
    const second = (await call({action:'read', tabId, pdfCursor:first.pdf.nextCursor})).page;
    assert.deepEqual(second.pdf.pages.map(page=>page.page), [4]);
    assert.match(second.pdf.pages[0].text, /Delta fourth page/);
    assert.equal(second.pdf.nextCursor, null);
    const found = (await call({action:'read', tabId, query:'Delta fourth'})).page;
    assert.equal(found.pdf.matches[0].page, 4);
    assert.ok((await call({action:'screenshot', tabId})).content.some(item=>item.type==='inputImage'));
    const foreign = createBrowserToolHandler({browser, owner:{taskId:'other-task',runId:'other',nodeId:'other'}});
    await assert.rejects(call({action:'read', tabId}, foreign));
    await wc.loadURL(url+'/start');
    await assert.rejects(call({action:'read', tabId, pdfCursor:first.pdf.nextCursor}), /document changed/i);
    assert.deepEqual(paperRequests, [{method:'POST', authenticated:true}]);
    assert.equal(driver.status().downloads.length, 0);
    console.log(JSON.stringify({pages:[1,2,3,4], graphicalPage:3, searchPage:4, screenshot:true,
      staleCursorRejected:true, foreignOwnerRejected:true, authenticatedPostCount:paperRequests.length, downloadsStarted:0}));
  } finally {
    await browser.close(); await new Promise(resolve=>http.close(resolve));
  }
}
app.whenReady().then(verify).then(()=>app.exit(0), error=>{console.error(error.stack);app.exit(1);});
