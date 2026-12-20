# Search Service

Trabajo final de Ingeniería de Aplicaciones. Es un sistema de microservicios que:

1. registra sitios,
2. los recorre (crawling) periódicamente y extrae información de cada página con un snippet JavaScript (Cheerio),
3. guarda cada corrida como un *snapshot* en MongoDB,
4. expone la información en una Admin App y en un endpoint de búsqueda protegido por API Key.

El acceso a la Admin App es con Single Sign On (Auth0 + Google).

## Arquitectura

```
                         ┌──────────────────────────┐
  Navegador ──(Auth0)──▶ │ frontend (React + nginx) │ :8080
                         │  /api ──▶ admin-api      │
                         └────────────┬─────────────┘
                                      ▼
                         ┌──────────────────────────┐
                         │ admin-api (Express) :4000│  sitios, API Key,
                         │  valida JWT de Auth0     │  corridas, documentos
                         └────────────┬─────────────┘
                                      │
┌────────────────────┐   ┌────────────▼─────────────┐
│ crawler (Node)     │──▶│        MongoDB           │
│ scheduler + Cheerio│   │ accounts, sites, runs,   │
└────────────────────┘   │ documents ($text index)  │
                         └────────────▲─────────────┘
                                      │
  App externa ──GET /search──▶ ┌──────┴──────────────┐
   (Authorization: API Key)    │ search-api :4001    │
                               └─────────────────────┘
```

| Servicio | Carpeta | Responsabilidad |
|---|---|---|
| `frontend` | `frontend/` | Único punto de entrada: nginx sirve la Admin App y reenvía `/api` → admin-api y `/search` → search-api. Admin App: crear/editar sitios, ver y regenerar la API Key, monitorear corridas, navegar los documentos de cada snapshot. |
| `admin-api` | `admin-api/` | API REST de administración. Cada cuenta (identificada por el `sub` de Auth0) solo ve sus propios datos. |
| `crawler` | `crawler/` | Cada 10 s busca sitios con `nextRunAt` vencido, los reclama de forma atómica (soporta varias réplicas) y ejecuta el crawl. |
| `search-api` | `search-api/` | `GET /search?q=...`, autorizado por API Key. CORS abierto para integrarlo en otros sitios. |
| `mongo` | — | Base de datos compartida. |
| `testsite` | `testsite/` | Sitio estático igual al ejemplo del enunciado (home → page1/page2 → page3/page4), para probar y hacer la demo. |

### Modelo de datos (MongoDB, base `searchservice`)

- `accounts`: `{ _id: <sub de Auth0>, apiKey: <UUID> }`
- `sites`: `{ ownerId, name, url, depth, frequencyMinutes, extractor, pageResolver, nextRunAt, lastRunId }`
- `runs` (snapshots): `{ siteId, ownerId, status: running|done|failed, startedAt, finishedAt, pagesVisited, documentsCount, errors[] }`
- `documents`: `{ runId, siteId, ownerId, url, data: <lo que devolvió el extractor>, text: <data aplanado> }`. Tiene un índice `$text` sobre `text`.

## Cómo correrlo

Requisito: Docker Desktop.

```bash
cp .env.example .env   # completar con los datos de Auth0 (ver abajo)
docker compose up -d --build
```

- Admin App: http://localhost:8080
- Search API: http://localhost:8080/search?q=... (nginx la reenvía al search-api; también está directo en :4001)
- Sitio de prueba: http://localhost:8081. **Desde la app, registralo como `http://testsite/`**, porque el crawler corre dentro de Docker.

**Modo dev:** si `AUTH0_DOMAIN` queda vacío (o no hay `.env`), todo corre sin login. Sirve solo para probar en local.

### Configurar Auth0

1. En Auth0, crear una **Application** del tipo *Single Page Application*. En *Settings* (separando varias URLs con coma):
   - Allowed Callback URLs: `http://localhost:8080` (y el dominio de producción)
   - Allowed Logout URLs: `http://localhost:8080` (y el dominio de producción)
   - Allowed Web Origins: `http://localhost:8080` (y el dominio de producción)
2. Crear una **API** propia (*Applications → APIs → Create API*) con identifier `https://search-service-api`. Ese valor es el *Audience*. No usar la "Auth0 Management API" (`.../api/v2/`), que sirve para administrar el tenant y no es para tu backend.
3. En *Authentication → Social*, verificar que la conexión **google-oauth2** esté habilitada para la aplicación.
4. Completar `.env`:
   ```
   AUTH0_DOMAIN=tu-tenant.us.auth0.com
   AUTH0_CLIENT_ID=<Client ID de la SPA>
   AUTH0_AUDIENCE=https://search-service-api
   ```
5. `docker compose up -d --build`. Hay que reconstruir porque Vite incrusta estas variables al momento del build.

## Despliegue en Coolify

1. Subir el proyecto a un repositorio Git (GitHub).
2. En Coolify: *New Resource → Docker Compose* (desde el repositorio), con el archivo `docker-compose.yml`. El archivo `docker-compose.override.yml` solo publica puertos en local y Coolify lo ignora.
3. Cargar `MONGO_URL` con la URL **interna** del MongoDB del workspace y activar *Connect to Predefined Network* (Advanced). Asignarle un dominio **solo al servicio `frontend`** (puerto 80), por ejemplo `https://search.midominio.com`. El resto queda en la red interna.
4. Cargar las variables `AUTH0_DOMAIN`, `AUTH0_CLIENT_ID` y `AUTH0_AUDIENCE` en *Environment Variables* y desplegar.
5. En Auth0, agregar el dominio de producción a Allowed Callback URLs, Logout URLs y Web Origins (separado por coma de `http://localhost:8080`).

La API de búsqueda queda en `https://<dominio>/search?q=...`.

## Uso

### 1. Registrar un sitio

| Campo | Descripción |
|---|---|
| Nombre | Nombre del sitio. |
| URL | Página inicial a crawlear. |
| Niveles | La home es el nivel 1. Con `2` se visitan home, page1 y page2; con `3` se suman page3 y page4. Máximo 5. |
| Frecuencia | Cada cuántos minutos se vuelve a crawlear. |
| Document extractor | Debe definir `function extract(request, response)` y devolver un objeto o un array de objetos (cada uno es un documento). |
| Page resolver | Opcional. Debe definir `function pageResolver(request, response)` y devolver un array de URLs. |

Dentro de los snippets están disponibles:

- `cheerio`: la librería, por ejemplo `let $ = cheerio.load(response.body)`
- `$`: el HTML de la página ya cargado
- `request.url`: la URL visitada
- `response.status`, `response.headers` y `response.body`: el HTML

Ejemplo de extractor (el del enunciado, completo):

```js
function extract(request, response) {
  let $ = cheerio.load(response.body);
  return [{
    'name': $('title').text(),
    'url': request.url,
    'description': $('meta[property="og:description"]').attr('content') ||
                   $('meta[name="description"]').attr('content') || $('p').text()
  }];
}
```

> **Ojo con el page resolver del enunciado:** usa `this.href`, que en Cheerio vale `undefined` (no es el DOM del navegador). La forma correcta es `$(this).attr('href')`. El resolver por defecto ya lo hace así.

Un sitio nuevo se crawlea apenas se crea. Después se repite según su frecuencia. El botón **Correr ahora** fuerza una corrida en el próximo tick (unos 10 s).

### 2. Monitorear corridas y navegar snapshots

Sitios → **Corridas** muestra estado, inicio, fin, páginas visitadas, documentos y errores de cada corrida, y se actualiza cada 5 s. **Ver documentos** abre los documentos extraídos en ese snapshot.

### 3. Buscar desde una app externa

La API Key se ve (y se regenera) arriba de todo en la Admin App.

```bash
curl "http://localhost:8080/search?q=palabra1+palabra2" -H "Authorization: <API Key>"
```

Respuesta:

```json
{
  "q": "notebooks",
  "count": 1,
  "results": [
    { "name": "Page 1", "url": "http://testsite/page1.html",
      "description": "Productos: notebooks y monitores",
      "site": "Test", "score": 0.55, "crawledAt": "2026-12-20T00:01:43.519Z" }
  ]
}
```

- Sin key, o con una key inválida, responde `401`. Sin `q`, responde `400`. `limit` es opcional (por defecto 20, máximo 100).
- Solo se buscan documentos de los sitios de la cuenta dueña de la key.

## Decisiones de diseño

- **Búsqueda:** usa un índice `$text` de MongoDB con `default_language: 'none'`, para no aplicar *stemming* en inglés a páginas en español. Con varias palabras (`palabra1+palabra2`), `$text` devuelve los documentos que tengan **cualquiera** de ellas, ordenados por relevancia. Para buscar una frase exacta va entre comillas: `q="frase exacta"`.
- **Snapshots:** cada corrida es una "foto" y se conservan todas para navegarlas. La búsqueda usa solo **el último snapshot completo** de cada sitio, para no devolver la misma página repetida.
- **Crawling:** recorre la página por niveles (BFS). No repite URLs, resuelve links relativos y **solo sigue links del mismo host**. Tiene tope de 200 páginas por corrida y timeouts de 10 s por página y 2 s por snippet. Si falla una página, el error queda registrado en la corrida y el crawl sigue.
- **Scheduler:** el sitio se reclama con un `findOneAndUpdate` atómico, así dos réplicas del crawler no corren el mismo sitio. Si el crawler se reinicia, las corridas que quedaron en `running` se marcan `failed`.
- **API Key:** una por cuenta, es un UUID v4 y se puede regenerar (la anterior deja de funcionar).
- **Sandbox de snippets:** se ejecutan con `node:vm` y timeout. `vm` **no** es un aislamiento de seguridad completo; alcanza porque cada usuario solo ejecuta sus propios snippets. Para un entorno multi-tenant real habría que usar `isolated-vm` o contenedores.

## Tests

- Unitarios del crawler (profundidad 1/2/3 con el ejemplo del enunciado, y timeout de snippets): `cd crawler && npm install && npm test`
- De punta a punta (`node tests/e2e.mjs`, con `docker compose` en modo dev y la base vacía): validaciones, 3 y 5 documentos según la profundidad, aislamiento entre cuentas, 401 sin key, búsqueda, "Correr ahora" y regeneración de la key.
