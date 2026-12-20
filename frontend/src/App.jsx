import { useEffect, useState, useCallback } from 'react';

const DEFAULT_EXTRACTOR = `function extract(request, response) {
  let $ = cheerio.load(response.body);
  return [{
    'name': $('title').text(),
    'url': request.url,
    'description':
      $('meta[property="og:description"]').attr('content') ||
      $('meta[name="description"]').attr('content') || $('p').text()
  }];
}`;

const PAGE_RESOLVER_HINT = `// Opcional. Vacío = todos los <a href> del mismo sitio.
// function pageResolver(request, response) {
//   let $ = cheerio.load(response.body);
//   var links = [];
//   $("a").each(function () { links.push($(this).attr("href")); });
//   return links;
// }`;

const EMPTY_SITE = { name: '', url: '', depth: 2, frequencyMinutes: 60, extractor: DEFAULT_EXTRACTOR, pageResolver: '' };
const fmt = (d) => (d ? new Date(d).toLocaleString() : '—');

export default function App({ user, getToken, onLogout }) {
  const api = useCallback(async (path, { method = 'GET', body } = {}) => {
    const token = await getToken();
    const res = await fetch(`/api${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }) },
      body: body && JSON.stringify(body),
    });
    if (res.status === 204 || res.status === 202) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.errors?.join('\n') || data.error || `HTTP ${res.status}`);
    return data;
  }, [getToken]);

  const [view, setView] = useState({ name: 'sites' });
  const [error, setError] = useState('');
  const guard = (fn) => async (...a) => { setError(''); try { await fn(...a); } catch (e) { setError(e.message); } };

  return (
    <div className="app">
      <header>
        <h1 onClick={() => setView({ name: 'sites' })}>Search Service</h1>
        <span>{user}</span>
        {onLogout && <button className="secondary" onClick={onLogout}>Salir</button>}
      </header>
      <ApiKey api={api} guard={guard} />
      {error && <pre className="error">{error}</pre>}
      {view.name === 'sites' && <Sites api={api} guard={guard} setView={setView} />}
      {view.name === 'form' && <SiteForm api={api} guard={guard} site={view.site} done={() => setView({ name: 'sites' })} />}
      {view.name === 'runs' && <Runs api={api} guard={guard} site={view.site} setView={setView} />}
      {view.name === 'docs' && <Documents api={api} guard={guard} site={view.site} run={view.run} setView={setView} />}
    </div>
  );
}

function ApiKey({ api, guard }) {
  const [account, setAccount] = useState(null);
  useEffect(() => { guard(async () => setAccount(await api('/me')))(); }, [api]);
  if (!account) return null;
  const searchUrl = `${window.location.origin}/search?q=palabra1+palabra2`;
  return (
    <section className="card">
      <b>API Key:</b> <code>{account.apiKey}</code>{' '}
      <button className="secondary" onClick={() => navigator.clipboard.writeText(account.apiKey)}>Copiar</button>{' '}
      <button className="secondary" onClick={guard(async () => {
        if (confirm('¿Regenerar? La key actual deja de funcionar.')) setAccount(await api('/me/apikey', { method: 'POST' }));
      })}>Regenerar</button>
      <pre>curl "{searchUrl}" -H "Authorization: {account.apiKey}"</pre>
    </section>
  );
}

function Sites({ api, guard, setView }) {
  const [sites, setSites] = useState([]);
  const load = guard(async () => setSites(await api('/sites')));
  useEffect(() => { load(); }, []);
  return (
    <section>
      <div className="row"><h2>Sitios</h2><button onClick={() => setView({ name: 'form', site: EMPTY_SITE })}>+ Nuevo sitio</button></div>
      {sites.length === 0 ? <p>No hay sitios registrados.</p> : (
        <table>
          <thead><tr><th>Nombre</th><th>URL</th><th>Niveles</th><th>Frecuencia</th><th>Próxima corrida</th><th /></tr></thead>
          <tbody>{sites.map((s) => (
            <tr key={s._id}>
              <td>{s.name}</td><td><a href={s.url} target="_blank" rel="noreferrer">{s.url}</a></td>
              <td>{s.depth}</td><td>{s.frequencyMinutes} min</td><td>{fmt(s.nextRunAt)}</td>
              <td className="actions">
                <button onClick={() => setView({ name: 'runs', site: s })}>Corridas</button>
                <button className="secondary" onClick={guard(async () => { await api(`/sites/${s._id}/run`, { method: 'POST' }); load(); })}>Correr ahora</button>
                <button className="secondary" onClick={() => setView({ name: 'form', site: s })}>Editar</button>
                <button className="danger" onClick={guard(async () => {
                  if (confirm(`¿Borrar "${s.name}" con todas sus corridas?`)) { await api(`/sites/${s._id}`, { method: 'DELETE' }); load(); }
                })}>Borrar</button>
              </td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}

function SiteForm({ api, guard, site, done }) {
  const [f, setF] = useState(site);
  const set = (k, num) => (e) => setF({ ...f, [k]: num ? Number(e.target.value) : e.target.value });
  const save = guard(async (e) => {
    e.preventDefault();
    const body = { name: f.name, url: f.url, depth: f.depth, frequencyMinutes: f.frequencyMinutes, extractor: f.extractor, pageResolver: f.pageResolver };
    await api(f._id ? `/sites/${f._id}` : '/sites', { method: f._id ? 'PUT' : 'POST', body });
    done();
  });
  return (
    <form className="card form" onSubmit={save}>
      <h2>{f._id ? 'Editar sitio' : 'Nuevo sitio'}</h2>
      <label>Nombre<input required value={f.name} onChange={set('name')} /></label>
      <label>URL<input required type="url" value={f.url} onChange={set('url')} placeholder="https://example.com/" /></label>
      <label>Niveles (1 = solo la home)<input required type="number" min="1" max="5" value={f.depth} onChange={set('depth', true)} /></label>
      <label>Frecuencia (minutos)<input required type="number" min="1" value={f.frequencyMinutes} onChange={set('frequencyMinutes', true)} /></label>
      <label>Document extractor <small>(disponibles: cheerio, $, request.url, response.body)</small>
        <textarea required rows="12" value={f.extractor} onChange={set('extractor')} spellCheck="false" /></label>
      <label>Page resolver (opcional)
        <textarea rows="7" value={f.pageResolver} onChange={set('pageResolver')} placeholder={PAGE_RESOLVER_HINT} spellCheck="false" /></label>
      <div className="row"><button type="submit">Guardar</button><button type="button" className="secondary" onClick={done}>Cancelar</button></div>
    </form>
  );
}

function Runs({ api, guard, site, setView }) {
  const [runs, setRuns] = useState([]);
  useEffect(() => {
    const load = guard(async () => setRuns(await api(`/sites/${site._id}/runs`)));
    load();
    const t = setInterval(load, 5000); // monitoreo en vivo de las corridas
    return () => clearInterval(t);
  }, [site._id]);
  return (
    <section>
      <div className="row"><button className="secondary" onClick={() => setView({ name: 'sites' })}>← Sitios</button><h2>Corridas de {site.name}</h2></div>
      {runs.length === 0 ? <p>Todavía no hay corridas (el crawler revisa cada pocos segundos).</p> : (
        <table>
          <thead><tr><th>Inicio</th><th>Fin</th><th>Estado</th><th>Páginas</th><th>Documentos</th><th>Errores</th><th /></tr></thead>
          <tbody>{runs.map((r) => (
            <tr key={r._id}>
              <td>{fmt(r.startedAt)}</td><td>{fmt(r.finishedAt)}</td>
              <td><span className={`status ${r.status}`}>{r.status}</span></td>
              <td>{r.pagesVisited}</td><td>{r.documentsCount}</td>
              <td>{r.errors?.length ? <details><summary>{r.errors.length}</summary>{r.errors.map((e, i) => <div key={i}><code>{e.url}</code> {e.message}</div>)}</details> : 0}</td>
              <td><button onClick={() => setView({ name: 'docs', site, run: r })}>Ver documentos</button></td>
            </tr>
          ))}</tbody>
        </table>
      )}
    </section>
  );
}

function Documents({ api, guard, site, run, setView }) {
  const [page, setPage] = useState({ documents: [], skip: 0, total: 0 });
  const load = (skip) => guard(async () => setPage(await api(`/runs/${run._id}/documents?skip=${skip}`)))();
  useEffect(() => { load(0); }, [run._id]);
  return (
    <section>
      <div className="row">
        <button className="secondary" onClick={() => setView({ name: 'runs', site })}>← Corridas</button>
        <h2>Snapshot del {fmt(run.startedAt)} — {page.total} documentos</h2>
      </div>
      {page.documents.map((d) => (
        <div className="card" key={d._id}>
          <a href={d.url} target="_blank" rel="noreferrer">{d.url}</a>
          <pre>{JSON.stringify(d.data, null, 2)}</pre>
        </div>
      ))}
      <div className="row">
        <button className="secondary" disabled={page.skip === 0} onClick={() => load(Math.max(0, page.skip - 50))}>Anterior</button>
        <button className="secondary" disabled={page.skip + 50 >= page.total} onClick={() => load(page.skip + 50)}>Siguiente</button>
      </div>
    </section>
  );
}
