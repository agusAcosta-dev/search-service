// node --test : verifica niveles de profundidad con el ejemplo del enunciado (home -> page1/2 -> page3/4).
const test = require('node:test');
const assert = require('node:assert');
const http = require('node:http');
const { crawlSite } = require('./crawl');

const pages = {
  '/': '<html><head><title>Home</title></head><body><a href="/page1">1</a><a href="page2">2</a><a href="https://otro.com/x">ext</a></body></html>',
  '/page1': '<html><head><title>Page 1</title></head><body><a href="/page3">3</a><a href="/">home</a></body></html>',
  '/page2': '<html><head><title>Page 2</title></head><body><a href="/page4#top">4</a></body></html>',
  '/page3': '<html><head><title>Page 3</title></head><body>Page 3</body></html>',
  '/page4': '<html><head><title>Page 4</title></head><body>Page 4</body></html>',
};

const extractor = `function extract(request, response) {
  let $ = cheerio.load(response.body);
  return [{ name: $('title').text(), url: request.url }];
}`;

test('profundidad 1, 2 y 3', async (t) => {
  const server = http.createServer((req, res) => {
    const body = pages[req.url];
    res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' });
    res.end(body || 'not found');
  });
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const url = `http://localhost:${server.address().port}/`;

  for (const [depth, expected] of [[1, ['Home']], [2, ['Home', 'Page 1', 'Page 2']], [3, ['Home', 'Page 1', 'Page 2', 'Page 3', 'Page 4']]]) {
    const names = [];
    const { errors } = await crawlSite({ url, depth, extractor }, async (_u, d) => names.push(d.name));
    assert.deepStrictEqual(names.sort(), expected, `depth ${depth}`);
    assert.deepStrictEqual(errors, []);
  }
});

test('error en el snippet queda registrado y no corta el crawl', async () => {
  const server = http.createServer((_q, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<p>x</p>'); });
  await new Promise((r) => server.listen(0, r));
  try {
    const { errors } = await crawlSite(
      { url: `http://localhost:${server.address().port}/`, depth: 1, extractor: 'function extract(){ while(true){} }' },
      async () => {}
    );
    assert.strictEqual(errors.length, 1);
    assert.match(errors[0].message, /timed out/);
  } finally {
    server.close();
  }
});
