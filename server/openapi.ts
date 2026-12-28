export function buildOpenApiSpec(serverUrl: string) {
  return {
    openapi: '3.0.3',
    info: {
      title: 'Nuvio Account Manager PRO API',
      version: '1.0.0',
      description:
        'Zewnętrzne REST API do zarządzania kontami użytkowników Nuvio TV, weryfikacji ważności abonamentów, przedłużania subskrypcji oraz odczytu historii zdarzeń. Wszystkie endpointy (poza /health i /openapi.json) wymagają klucza API z odpowiednim zakresem uprawnień (scope).',
    },
    servers: [{ url: serverUrl, description: 'Bieżący serwer aplikacji' }],
    security: [{ ApiKeyHeader: [] }, { BearerApiKey: [] }],
    components: {
      securitySchemes: {
        ApiKeyHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
          description: 'Klucz API wygenerowany w panelu administratora (format: nvp_...).',
        },
        BearerApiKey: {
          type: 'http',
          scheme: 'bearer',
          description: 'Klucz API przekazany jako Authorization: Bearer nvp_...',
        },
      },
      schemas: {
        Account: {
          type: 'object',
          properties: {
            id: { type: 'string', format: 'uuid' },
            login: { type: 'string' },
            accountId: { type: 'string' },
            hasPassword: { type: 'boolean' },
            startDate: { type: 'string', format: 'date-time' },
            endDate: { type: 'string', format: 'date-time' },
            durationDays: { type: 'integer' },
            status: { type: 'string', enum: ['active', 'expired', 'suspended'] },
            isExpiringSoon: { type: 'boolean' },
            remainingMs: { type: 'integer' },
            notes: { type: 'string' },
            integrationStatus: {
              type: 'string',
              enum: ['not_configured', 'synced', 'pending_manual', 'error'],
            },
            createdAt: { type: 'string', format: 'date-time' },
            updatedAt: { type: 'string', format: 'date-time' },
          },
        },
      },
    },
    paths: {
      '/api/v1/health': {
        get: {
          summary: 'Sprawdzenie dostępności API',
          security: [],
          responses: { '200': { description: 'API działa poprawnie' } },
        },
      },
      '/api/v1/status': {
        get: {
          summary: 'Statystyki kont i informacje o aktywnym kluczu API',
          description: 'Wymagany scope: accounts:read',
          responses: { '200': { description: 'Statystyki systemu' }, '401': { description: 'Brak autoryzacji' } },
        },
      },
      '/api/v1/accounts': {
        get: {
          summary: 'Lista kont użytkowników',
          description: 'Wymagany scope: accounts:read',
          parameters: [
            { name: 'search', in: 'query', schema: { type: 'string' } },
            {
              name: 'status',
              in: 'query',
              schema: { type: 'string', enum: ['all', 'active', 'expired', 'suspended', 'expiring_soon'] },
            },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0, default: 0 } },
          ],
          responses: { '200': { description: 'Lista kont' } },
        },
        post: {
          summary: 'Dodanie nowego konta z abonamentem',
          description: 'Wymagany scope: accounts:write',
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['login', 'accountId', 'durationDays'],
                  properties: {
                    login: { type: 'string' },
                    accountId: { type: 'string' },
                    password: { type: 'string' },
                    startDate: { type: 'string', format: 'date-time' },
                    durationDays: { type: 'integer', minimum: 1, maximum: 3650 },
                    notes: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Konto utworzone' }, '409': { description: 'Login lub ID już istnieje' } },
        },
      },
      '/api/v1/accounts/{identifier}': {
        get: {
          summary: 'Pobranie konta po UUID, loginie lub accountId',
          description: 'Wymagany scope: accounts:read',
          parameters: [{ name: 'identifier', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Szczegóły konta' }, '404': { description: 'Nie znaleziono konta' } },
        },
        patch: {
          summary: 'Aktualizacja danych konta',
          description: 'Wymagany scope: accounts:write',
          parameters: [{ name: 'identifier', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Konto zaktualizowane' } },
        },
        delete: {
          summary: 'Usunięcie konta',
          description: 'Wymagany scope: accounts:delete',
          parameters: [{ name: 'identifier', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Konto usunięte' } },
        },
      },
      '/api/v1/accounts/{identifier}/verify': {
        get: {
          summary: 'Szybka weryfikacja ważności dostępu konta',
          description: 'Wymagany scope: accounts:read',
          parameters: [{ name: 'identifier', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Wynik weryfikacji ważności abonamentu' } },
        },
      },
      '/api/v1/accounts/{identifier}/renew': {
        post: {
          summary: 'Przedłużenie lub odnowienie abonamentu',
          description: 'Wymagany scope: subscriptions:renew',
          parameters: [{ name: 'identifier', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['durationDays'],
                  properties: {
                    durationDays: { type: 'integer', minimum: 1, maximum: 3650 },
                    mode: { type: 'string', enum: ['extend', 'from_now'], default: 'extend' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Abonament przedłużony' } },
        },
      },
      '/api/v1/accounts/{identifier}/status': {
        post: {
          summary: 'Zmiana statusu konta (active / suspended / expired)',
          description: 'Wymagany scope: accounts:write',
          parameters: [{ name: 'identifier', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['status'],
                  properties: {
                    status: { type: 'string', enum: ['active', 'suspended', 'expired'] },
                    reason: { type: 'string' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Status zaktualizowany' } },
        },
      },
      '/api/v1/history': {
        get: {
          summary: 'Historia abonamentów i dziennik zdarzeń',
          description: 'Wymagany scope: history:read',
          parameters: [
            { name: 'search', in: 'query', schema: { type: 'string' } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
          ],
          responses: { '200': { description: 'Historia operacji' } },
        },
      },
    },
  };
}
