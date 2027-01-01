import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.ts';

declare global {
  // eslint-disable-next-line no-var
  var _postgresPool: Pool | undefined;
}

export const createPool = () => {
  if (!global._postgresPool) {
    const databaseUrl = process.env['DATABASE_URL']?.trim();
    const needsSsl =
      Boolean(databaseUrl) &&
      (/sslmode=require/i.test(databaseUrl!) ||
        /\.render\.com(?:[:/]|$)/i.test(databaseUrl!) ||
        /\.neon\.tech(?:[:/]|$)/i.test(databaseUrl!) ||
        /\.supabase\.(?:co|com)(?:[:/]|$)/i.test(databaseUrl!));
    global._postgresPool = databaseUrl
      ? new Pool({
          connectionString: databaseUrl,
          ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
          max: 10,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 25000,
          keepAlive: true,
        })
      : new Pool({
          host: process.env['SQL_HOST'],
          user: process.env['SQL_USER'],
          password: process.env['SQL_PASSWORD'],
          database: process.env['SQL_DB_NAME'],
          max: 10,
          idleTimeoutMillis: 30000,
          connectionTimeoutMillis: 25000,
          keepAlive: true,
        });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

const pool = createPool();
export const db = drizzle(pool, { schema });
export type AppDatabase = typeof db;
