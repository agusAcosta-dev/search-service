// Crawl de un sitio: BFS por niveles, ejecutando los snippets del usuario en un sandbox vm.
const vm = require('node:vm');
const cheerio = require('cheerio');

const SNIPPET_TIMEOUT_MS = 2000;
const FETCH_TIMEOUT_MS = 10000;
const MAX_PAGES = 200; // tope de seguridad por corrida

// El sample del enunciado usa this.href, que en cheerio es undefined: usamos attr('href').
const DEFAULT_PAGE_RESOLVER = `function pageResolver(request, response) {
  let $ = cheerio.load(response.body);
  var links = [];
  $("a").each(function () { links.push($(this).attr("href")); });
  return links;
}`;

// Ejecuta `fnName(request, response)` definido en `code`. Contexto disponible para el snippet:
// cheerio, $ (ya cargado con el HTML), request { url }, response { status, headers, body }.
// shortcut: vm no es un límite de seguridad real; para snippets de terceros no confiables usar isolated-vm.
function runSnippet(code, fnName, request, response) {
  const ctx = vm.createContext({ cheerio, $: cheerio.load(response.body), request, response });
  vm.runInContext(code, ctx, { timeout: SNIPPET_TIMEOUT_MS });
  const result = vm.runInContext(`${fnName}(request, response)`, ctx, { timeout: SNIPPET_TIMEOUT_MS });
  return JSON.parse(JSON.stringify(result ?? null)); // normaliza objetos del otro contexto
}

function normalizeLink(href, baseUrl, host) {
  if (typeof href !== 'string' || !href.trim()) return null;
  try {
    const u = new URL(href.trim(), baseUrl);
    if (!['http:', 'https:'].includes(u.protocol) || u.host !== host) return null; // solo el mismo sitio
    u.hash = '';
    return u.href;
  } catch {
    return null;
  }
}

async function fetchPage(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'follow' });
  const type = res.headers.get('content-type') || '';
  if (!type.includes('text/html')) throw new Error(`content-type no HTML: ${type}`);
  return { status: res.status, headers: Object.fromEntries(res.headers), body: await res.text() };
}

// Nivel 1 = home. depth 2 => home + sus links; depth 3 => + links de esos, etc.
// onDocument(url, data) se llama por cada objeto que devuelve el extractor.
async function crawlSite(site, onDocument) {
  const host = new URL(site.url).host;
  const resolver = site.pageResolver?.trim() ? site.pageResolver : DEFAULT_PAGE_RESOLVER;
  const visited = new Set([new URL(site.url).href]);
  let queue = [new URL(site.url).href];
  const errors = [];
  let pagesVisited = 0;

  for (let level = 1; level <= site.depth && queue.length; level++) {
    const next = [];
    for (const url of queue) {
      if (pagesVisited >= MAX_PAGES) break;
      pagesVisited++;
      try {
        const request = { url };
        const response = await fetchPage(url);
        let docs = runSnippet(site.extractor, 'extract', request, response);
        if (!Array.isArray(docs)) docs = docs ? [docs] : [];
        for (const d of docs) await onDocument(url, d);

        if (level < site.depth) {
          const links = runSnippet(resolver, 'pageResolver', request, response) || [];
          for (const href of links) {
            const link = normalizeLink(href, url, host);
            if (link && !visited.has(link)) { visited.add(link); next.push(link); }
          }
        }
      } catch (e) {
        errors.push({ url, message: String(e.message || e) });
      }
    }
    queue = next;
  }
  return { pagesVisited, errors };
}

module.exports = { crawlSite, runSnippet, normalizeLink, DEFAULT_PAGE_RESOLVER };
