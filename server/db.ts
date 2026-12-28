import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type AccountStatus = 'active' | 'expired' | 'suspended';
export type IntegrationStatus = 'not_configured' | 'synced' | 'pending_manual' | 'error';

export interface AdminRow {
  id: string;
  username: string;
  password_hash: string;
  role: 'admin';
  created_at: string;
  updated_at: string;
}

export interface SessionRow {
  token_hash: string;
  admin_id: string;
  username: string;
  role: 'admin';
  expires_at: string;
  created_at: string;
  user_agent: string;
  ip_address: string;
}

export interface AccountRow {
  id: string;
  login: string;
  account_id: string;
  password_hash: string | null;
  start_date: string;
  end_date: string;
  duration_days: number;
  status: AccountStatus;
  notes: string;
  integration_status: IntegrationStatus;
  last_integration_sync: string | null;
  created_at: string;
  updated_at: string;
}

export interface SubscriptionHistoryRow {
  id: string;
  account_ref_id: string | null;
  account_login: string;
  account_code: string;
  action: string;
  duration_days: number | null;
  previous_end_date: string | null;
  new_end_date: string | null;
  performed_by: string;
  created_at: string;
}

export interface AuditLogRow {
  id: string;
  event_type: string;
  actor: string;
  account_ref_id: string | null;
  account_login: string | null;
  summary: string;
  details_json: string;
  created_at: string;
}

export interface NotificationRow {
  id: string;
  type: 'warning' | 'expired' | 'info' | 'integration';
  title: string;
  message: string;
  account_ref_id: string | null;
  account_login: string | null;
  is_read: number;
  created_at: string;
}

export interface ApiKeyRow {
  id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes_json: string;
  is_active: number;
  expires_at: string | null;
  last_used_at: string | null;
  last_used_ip: string | null;
  request_count: number;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
}

export interface IntegrationSettingsRow {
  id: string;
  mode: 'disabled' | 'supabase_admin' | 'custom_http';
  base_url: string;
  api_key: string;
  webhook_secret: string;
  timeout_ms: number;
  block_on_expire: number;
  unblock_on_renew: number;
  updated_by: string;
  updated_at: string;
}

export interface AddonTokenRow {
  id: string;
  account_ref_id: string;
  token_prefix: string;
  token_hash: string;
  is_active: number;
  last_accessed_at: string | null;
  access_count: number;
  created_by: string;
  created_at: string;
  revoked_at: string | null;
}

export function initDatabase(databasePath: string): DatabaseSync {
  const dir = path.dirname(databasePath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  const db = new DatabaseSync(databasePath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin' CHECK (role = 'admin'),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      admin_id TEXT NOT NULL,
      username TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'admin' CHECK (role = 'admin'),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      user_agent TEXT NOT NULL DEFAULT '',
      ip_address TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS accounts (
      id TEXT PRIMARY KEY,
      login TEXT NOT NULL UNIQUE COLLATE NOCASE,
      account_id TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT,
      start_date TEXT NOT NULL,
      end_date TEXT NOT NULL,
      duration_days INTEGER NOT NULL CHECK (duration_days >= 1 AND duration_days <= 3650),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'suspended')),
      notes TEXT NOT NULL DEFAULT '',
      integration_status TEXT NOT NULL DEFAULT 'not_configured' CHECK (integration_status IN ('not_configured', 'synced', 'pending_manual', 'error')),
      last_integration_sync TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscription_history (
      id TEXT PRIMARY KEY,
      account_ref_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      account_login TEXT NOT NULL,
      account_code TEXT NOT NULL,
      action TEXT NOT NULL,
      duration_days INTEGER,
      previous_end_date TEXT,
      new_end_date TEXT,
      performed_by TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      actor TEXT NOT NULL,
      account_ref_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      account_login TEXT,
      summary TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL CHECK (type IN ('warning', 'expired', 'info', 'integration')),
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      account_ref_id TEXT REFERENCES accounts(id) ON DELETE SET NULL,
      account_login TEXT,
      is_read INTEGER NOT NULL DEFAULT 0 CHECK (is_read IN (0, 1)),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS api_keys (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      scopes_json TEXT NOT NULL,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      expires_at TEXT,
      last_used_at TEXT,
      last_used_ip TEXT,
      request_count INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS integration_settings (
      id TEXT PRIMARY KEY CHECK (id = 'nuvio'),
      mode TEXT NOT NULL DEFAULT 'disabled' CHECK (mode IN ('disabled', 'supabase_admin', 'custom_http')),
      base_url TEXT NOT NULL DEFAULT '',
      api_key TEXT NOT NULL DEFAULT '',
      webhook_secret TEXT NOT NULL DEFAULT '',
      timeout_ms INTEGER NOT NULL DEFAULT 8000 CHECK (timeout_ms >= 1000 AND timeout_ms <= 30000),
      block_on_expire INTEGER NOT NULL DEFAULT 1 CHECK (block_on_expire IN (0, 1)),
      unblock_on_renew INTEGER NOT NULL DEFAULT 1 CHECK (unblock_on_renew IN (0, 1)),
      updated_by TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS addon_tokens (
      id TEXT PRIMARY KEY,
      account_ref_id TEXT NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
      token_prefix TEXT NOT NULL,
      token_hash TEXT NOT NULL UNIQUE,
      is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
      last_accessed_at TEXT,
      access_count INTEGER NOT NULL DEFAULT 0,
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE INDEX IF NOT EXISTS idx_accounts_status ON accounts(status);
    CREATE INDEX IF NOT EXISTS idx_accounts_end_date ON accounts(end_date);
    CREATE INDEX IF NOT EXISTS idx_sessions_expires_at ON sessions(expires_at);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_subscription_history_created_at ON subscription_history(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(is_read, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_api_keys_active ON api_keys(is_active, created_at DESC);
  `);

  return db;
}
