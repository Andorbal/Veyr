/**
 * Rows changed per step in a PostgreSQL database: a snapshot of every table
 * before and after. Right for a test database; too slow for a large one.
 * Uses the project's own `pg` package.
 */
import { createRequire } from 'node:module';
import path from 'node:path';
import type { ProviderEvent } from '@veyr/sdk';
import type { Observer } from '../collector/collector.js';
import type { ObserverConfig } from '../config.js';

interface PgClient {
  connect(): Promise<void>;
  end(): Promise<void>;
  query(text: string): Promise<{ rows: Record<string, unknown>[] }>;
}

type Snapshot = Map<string, Map<string, string>>;

export function postgresRows(config: ObserverConfig, root: string): Observer {
  const schema = config.schema ?? 'public';
  if (!/^\w+$/.test(schema)) throw new Error(`postgres-rows: "${schema}" is not a schema name`);
  const connection = config.connection?.startsWith('env:')
    ? process.env[config.connection.slice(4)]
    : config.connection;
  if (!connection) throw new Error('postgres-rows needs "connection": a connection string, or "env:NAME"');

  let client: PgClient | null = null;
  let previous: Snapshot = new Map();

  const snapshot = async (db: PgClient): Promise<Snapshot> => {
    const tables = await db.query(
      `select table_name from information_schema.tables where table_schema = '${schema}' and table_type = 'BASE TABLE' order by 1`
    );
    const rows: Snapshot = new Map();
    for (const { table_name: table } of tables.rows as { table_name: string }[]) {
      const result = await db.query(
        `select to_jsonb(t) as r from "${schema}"."${table.replace(/"/g, '""')}" t`
      );
      const byKey = new Map<string, string>();
      for (const { r } of result.rows as { r: Record<string, unknown> }[]) {
        const text = JSON.stringify(r);
        byKey.set(r.id === undefined || r.id === null ? text : JSON.stringify(r.id), text);
      }
      rows.set(table, byKey);
    }
    return rows;
  };

  return {
    name: 'postgres-rows',
    async start() {
      let pg: { Client: new (options: { connectionString: string }) => PgClient };
      try {
        const loaded = createRequire(path.join(root, 'package.json'))('pg') as typeof pg & {
          default?: typeof pg;
        };
        pg = loaded.default ?? loaded;
      } catch {
        throw new Error(
          'postgres-rows uses your project\'s "pg" package, and could not find it from the repository root'
        );
      }
      client = new pg.Client({ connectionString: connection });
      await client.connect();
      previous = await snapshot(client);
    },
    async mark() {
      if (!client) return [];
      const now = await snapshot(client);
      const events: ProviderEvent[] = [];
      for (const [table, rows] of now) {
        const was = previous.get(table) ?? new Map<string, string>();
        for (const [key, text] of rows) {
          const old = was.get(key);
          if (old === undefined)
            events.push({
              type: 'rows',
              table,
              op: 'insert',
              before: null,
              after: JSON.parse(text) as Record<string, unknown>,
            });
          else if (old !== text) {
            events.push({
              type: 'rows',
              table,
              op: 'update',
              before: JSON.parse(old) as Record<string, unknown>,
              after: JSON.parse(text) as Record<string, unknown>,
            });
          }
        }
        for (const [key, text] of was) {
          if (!rows.has(key))
            events.push({
              type: 'rows',
              table,
              op: 'delete',
              before: JSON.parse(text) as Record<string, unknown>,
              after: null,
            });
        }
      }
      previous = now;
      return events;
    },
    async stop() {
      await client?.end();
      client = null;
    },
  };
}
