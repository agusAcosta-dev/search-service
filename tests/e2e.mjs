// Prueba de punta a punta. Requiere `docker compose up` en MODO DEV (sin AUTH0_DOMAIN) y la base vacía. Uso: node tests/e2e.mjs
const A = 'http://localhost:4000/api', S = 'http://localhost:4001/search';
const extractor = `function extract(request, response) {
  let $ = cheerio.load(response.body);
  return [{ name: $('title').text(), url: request.url,
    description: $('meta[property="og:description"]').attr('content') || $('meta[name="description"]').attr('content') || $('p').text() }];
}`;
const call = async (user, path, method = 'GET', body) => {
  const r = await fetch(A + path, { method, headers: { 'content-type': 'application/json', 'x-dev-user': user }, body: body && JSON.stringify(body) });
  return r.status === 202 || r.status === 204 ? r.status : { status: r.status, body: await r.json().catch(() => null) };
};
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

const bad = await call('alice', '/sites', 'POST', { name: '', url: 'ftp://x', depth: 9, frequencyMinutes: 0, extractor: 'function extract( {' });
ok(bad.status === 400 && bad.body.errors.length === 5, `validación rechaza sitio inválido: ${JSON.stringify(bad.body.errors)}`);

const a = (await call('alice', '/sites', 'POST', { name: 'Test d2', url: 'http://testsite/', depth: 2, frequencyMinutes: 60, extractor })).body;
const b = (await call('bob', '/sites', 'POST', { name: 'Test d3', url: 'http://testsite/', depth: 3, frequencyMinutes: 60, extractor })).body;
const keyA = (await call('alice', '/me')).body.apiKey, keyB = (await call('bob', '/me')).body.apiKey;
ok(keyA && keyB && keyA !== keyB, 'cada cuenta tiene su API Key UUID');

const waitRun = async (user, id) => { for (let i = 0; i < 30; i++) { const r = (await call(user, `/sites/${id}/runs`)).body; if (r[0]?.status === 'done') return r[0]; await new Promise(s => setTimeout(s, 1000)); } };
const ra = await waitRun('alice', a._id), rb = await waitRun('bob', b._id);
ok(ra?.documentsCount === 3, `depth 2 => 3 docs (got ${ra?.documentsCount})`);
ok(rb?.documentsCount === 5, `depth 3 => 5 docs (got ${rb?.documentsCount})`);
const docs = (await call('alice', `/runs/${ra._id}/documents`)).body.documents;
ok(docs.map(d => d.data.name).sort().join() === 'Home,Page 1,Page 2', 'documentos del snapshot: ' + docs.map(d => d.data.name));
ok((await call('bob', `/runs/${ra._id}/documents`)).status === 404, 'bob no puede ver el snapshot de alice');

const search = async (q, key) => { const r = await fetch(`${S}?q=${q}`, { headers: key ? { authorization: key } : {} }); return { status: r.status, body: await r.json() }; };
ok((await search('notebooks')).status === 401, 'sin API Key => 401');
ok((await search('notebooks', 'cualquiera')).status === 401, 'key inválida => 401');
const sa = await search('notebooks', keyA), sb = await search('notebooks', keyB);
ok(sa.body.count === 1 && sa.body.results[0].name === 'Page 1', `alice (d2) "notebooks" => solo Page 1: ${sa.body.results.map(r => r.name)}`);
ok(sb.body.count === 2, `bob (d3) "notebooks" => Page 1 y Page 3: ${sb.body.results.map(r => r.name)}`);
const sc = await search('soporte+contacto', keyB);
ok(sc.body.count === 2, `palabra1+palabra2 (OR) => ${sc.body.results.map(r => r.name)}`);
console.log(JSON.stringify(sb.body.results[0], null, 1));

// Correr ahora => segundo snapshot; búsqueda no duplica
await call('alice', `/sites/${a._id}/run`, 'POST');
await new Promise(s => setTimeout(s, 13000));
const runs = (await call('alice', `/sites/${a._id}/runs`)).body;
ok(runs.length === 2 && runs[0].status === 'done', `"correr ahora" genera nuevo snapshot (${runs.length} corridas)`);
ok((await search('notebooks', keyA)).body.count === 1, 'búsqueda usa solo el último snapshot (sin duplicados)');
const regen = (await call('alice', '/me/apikey', 'POST')).body.apiKey;
ok((await search('notebooks', keyA)).status === 401 && (await search('notebooks', regen)).status === 200, 'regenerar key invalida la anterior');
