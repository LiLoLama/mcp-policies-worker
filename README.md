# MCP Policies Worker

Minimaler MCP HTTP Server für Cloud Run mit stubbed Policy-Tools.

## Struktur
- `src/` TypeScript Server
- `data/policies.json` Dummy-Policies
- `Dockerfile` Cloud Run kompatibler Container

## Konfiguration (ENV)
- `PORT` (default: 8080)
- `APP_ENV` (default: development)
- `LOG_LEVEL` (default: info)
- `CSRF_TOKEN` **erforderlich** für alle nicht-GET Requests

## Start lokal
```bash
npm install
npm run build
CSRF_TOKEN=dev-token npm start
```

## Health Check
```bash
curl http://localhost:8080/health
```

## MCP Requests
```bash
curl -X POST http://localhost:8080/mcp \
  -H 'Content-Type: application/json' \
  -H 'X-CSRF-Token: dev-token' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

## Cloud Run
Der Container lauscht auf `PORT` und liefert `GET /health` mit `ok`.

