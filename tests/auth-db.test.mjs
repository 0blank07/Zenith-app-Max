import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  serializeUser,
  serializeOAuthAccount,
  serializeSession,
  findUserById,
  findUserByEmail,
  findOAuthAccount,
  createOAuthUserWithAccount,
  linkOAuthAccount,
  getLinkedAccounts,
  unlinkOAuthAccount,
  createSession,
  findSession,
  deleteSession,
  deleteUserSessions,
  purgeExpiredSessions
} from '../src/lib/server/auth/db.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

/**
 * Creates a mock query client that records queries and returns scripted results.
 */
function createMockClient(handlers = []) {
  const queries = [];

  const client = {
    queries,
    query: async (text, values = []) => {
      queries.push({ text: text.trim(), values });
      const normalizedText = text.replace(/\s+/g, ' ').trim();
      for (const handler of handlers) {
        const match = handler.match ? (handler.match(normalizedText, values) || handler.match(text, values)) : true;
        if (match) {
          if (handler.error) throw handler.error;
          return {
            rows: handler.rows || [],
            rowCount: handler.rowCount !== undefined ? handler.rowCount : (handler.rows ? handler.rows.length : 0)
          };
        }
      }
      return { rows: [], rowCount: 0 };
    }
  };

  return client;
}

describe('Auth DB Repository & Schema Contract Suite', () => {
  describe('1. Model Serializers', () => {
    it('serializeUser normalizes user rows with camelCase and snake_case properties', () => {
      const now = new Date();
      const row = {
        id: '11111111-1111-1111-1111-111111111111',
        name: 'Zenith Player',
        display_name: 'ProGamer',
        email: 'pro@zenith.gg',
        password_hash: null,
        role: 'user',
        is_active: true,
        session_version: 2,
        avatar_url: 'https://cdn.example.com/avatar.png',
        created_at: now,
        updated_at: now
      };

      const user = serializeUser(row);
      assert.ok(user, 'User must not be null');
      assert.equal(user.id, row.id);
      assert.equal(user.name, 'Zenith Player');
      assert.equal(user.displayName, 'ProGamer');
      assert.equal(user.display_name, 'ProGamer');
      assert.equal(user.email, 'pro@zenith.gg');
      assert.equal(user.passwordHash, null);
      assert.equal(user.role, 'user');
      assert.equal(user.isActive, true);
      assert.equal(user.sessionVersion, 2);
      assert.equal(user.avatarUrl, 'https://cdn.example.com/avatar.png');
      assert.equal(user.createdAt, now.toISOString());
    });

    it('serializeUser returns null for falsy row', () => {
      assert.equal(serializeUser(null), null);
      assert.equal(serializeUser(undefined), null);
    });

    it('serializeOAuthAccount normalizes oauth account rows', () => {
      const now = new Date();
      const row = {
        id: '22222222-2222-2222-2222-222222222222',
        user_id: '11111111-1111-1111-1111-111111111111',
        provider: 'google',
        provider_user_id: 'google-sub-999',
        email: 'user@google.com',
        display_name: 'Google User',
        avatar_url: 'https://lh3.googleusercontent.com/photo.jpg',
        created_at: now,
        updated_at: now
      };

      const account = serializeOAuthAccount(row);
      assert.ok(account);
      assert.equal(account.id, row.id);
      assert.equal(account.userId, row.user_id);
      assert.equal(account.user_id, row.user_id);
      assert.equal(account.provider, 'google');
      assert.equal(account.providerUserId, 'google-sub-999');
      assert.equal(account.email, 'user@google.com');
      assert.equal(account.displayName, 'Google User');
      assert.equal(account.avatarUrl, 'https://lh3.googleusercontent.com/photo.jpg');
    });

    it('serializeSession normalizes session rows', () => {
      const expires = new Date(Date.now() + 86400000);
      const row = {
        id: '33333333-3333-3333-3333-333333333333',
        user_id: '11111111-1111-1111-1111-111111111111',
        session_token: 'token-abc-123',
        user_agent: 'Mozilla/5.0',
        ip_address: '127.0.0.1',
        expires_at: expires,
        created_at: new Date(),
        updated_at: new Date()
      };

      const session = serializeSession(row);
      assert.ok(session);
      assert.equal(session.id, row.id);
      assert.equal(session.userId, row.user_id);
      assert.equal(session.sessionToken, 'token-abc-123');
      assert.equal(session.userAgent, 'Mozilla/5.0');
      assert.equal(session.ipAddress, '127.0.0.1');
      assert.equal(session.expiresAt, expires.toISOString());
    });
  });

  describe('2. User & OAuth Account Queries', () => {
    it('findUserById returns user when found and null when missing', async () => {
      const mockClient = createMockClient([
        {
          match: (text, vals) => text.includes('FROM users') && vals[0] === 'user-1',
          rows: [{ id: 'user-1', name: 'Player One', email: 'one@test.com', role: 'user' }]
        }
      ]);

      const found = await findUserById('user-1', { client: mockClient });
      assert.ok(found);
      assert.equal(found.id, 'user-1');
      assert.equal(found.email, 'one@test.com');

      const missing = await findUserById('missing-user', { client: mockClient });
      assert.equal(missing, null);

      assert.equal(await findUserById(null, { client: mockClient }), null);
    });

    it('findUserByEmail lowercases query email and returns user', async () => {
      const mockClient = createMockClient([
        {
          match: (text, vals) => text.includes('LOWER(email) = $1') && vals[0] === 'test@zenith.gg',
          rows: [{ id: 'user-2', name: 'Tester', email: 'test@zenith.gg', role: 'user' }]
        }
      ]);

      const found = await findUserByEmail('  TEST@Zenith.GG  ', { client: mockClient });
      assert.ok(found);
      assert.equal(found.id, 'user-2');
      assert.equal(mockClient.queries[0].values[0], 'test@zenith.gg');

      assert.equal(await findUserByEmail('', { client: mockClient }), null);
      assert.equal(await findUserByEmail(null, { client: mockClient }), null);
    });

    it('findOAuthAccount finds account by provider and providerUserId', async () => {
      const mockClient = createMockClient([
        {
          match: (text, vals) => text.includes('FROM oauth_accounts') && vals[0] === 'discord' && vals[1] === 'disc-123',
          rows: [{ id: 'acc-1', user_id: 'user-3', provider: 'discord', provider_user_id: 'disc-123' }]
        }
      ]);

      const found = await findOAuthAccount('discord', 'disc-123', { client: mockClient });
      assert.ok(found);
      assert.equal(found.userId, 'user-3');
      assert.equal(found.provider, 'discord');

      assert.equal(await findOAuthAccount('discord', null, { client: mockClient }), null);
    });
  });

  describe('3. Account Registration & Multi-Provider Linking', () => {
    it('createOAuthUserWithAccount creates user and oauth account in atomic transaction', async () => {
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('INSERT INTO users'),
          rows: [{
            id: 'new-user-uuid',
            name: 'New Player',
            display_name: 'New Player',
            email: 'new@zenith.gg',
            role: 'user',
            avatar_url: 'https://avatar.png'
          }]
        },
        {
          match: (text) => text.includes('INSERT INTO oauth_accounts'),
          rows: [{
            id: 'new-acc-uuid',
            user_id: 'new-user-uuid',
            provider: 'google',
            provider_user_id: 'goog-sub-1'
          }]
        }
      ]);

      const user = await createOAuthUserWithAccount(
        {
          email: 'new@zenith.gg',
          name: 'New Player',
          avatarUrl: 'https://avatar.png',
          provider: 'google',
          providerUserId: 'goog-sub-1'
        },
        { client: mockClient }
      );

      assert.ok(user);
      assert.equal(user.id, 'new-user-uuid');
      assert.equal(mockClient.queries.length, 2, 'Must execute both user and oauth_account inserts');
      assert.equal(mockClient.queries[0].values[0], 'New Player');
      assert.equal(mockClient.queries[1].values[0], 'new-user-uuid');
      assert.equal(mockClient.queries[1].values[1], 'google');
    });

    it('createOAuthUserWithAccount supports null email for providers that omit email (e.g. Facebook)', async () => {
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('INSERT INTO users'),
          rows: [{
            id: 'fb-user-uuid',
            name: 'FB Gamer',
            display_name: 'FB Gamer',
            email: null,
            role: 'user',
            avatar_url: 'https://graph.facebook.com/avatar.jpg'
          }]
        },
        {
          match: (text) => text.includes('INSERT INTO oauth_accounts'),
          rows: [{
            id: 'fb-acc-uuid',
            user_id: 'fb-user-uuid',
            provider: 'facebook',
            provider_user_id: 'fb-uid-100',
            email: null,
            display_name: 'FB Gamer',
            avatar_url: 'https://graph.facebook.com/avatar.jpg'
          }]
        }
      ]);

      const user = await createOAuthUserWithAccount(
        {
          email: null,
          name: 'FB Gamer',
          avatarUrl: 'https://graph.facebook.com/avatar.jpg',
          provider: 'facebook',
          providerUserId: 'fb-uid-100'
        },
        { client: mockClient }
      );

      assert.ok(user);
      assert.equal(user.id, 'fb-user-uuid');
      assert.equal(user.email, null);
      assert.equal(mockClient.queries.length, 2, 'Must execute both user and oauth_account inserts');
      assert.equal(mockClient.queries[0].values[2], null, 'users.email must be passed as null');
      assert.equal(mockClient.queries[1].values[3], null, 'oauth_accounts.email must be passed as null');
    });

    it('createOAuthUserWithAccount requires provider and providerUserId', async () => {
      await assert.rejects(
        () => createOAuthUserWithAccount({ email: 'test@a.com' }),
        /provider and providerUserId are required/
      );
    });

    it('linkOAuthAccount throws conflict error if provider account belongs to another user', async () => {
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('SELECT id, user_id, provider'),
          rows: [{ id: 'acc-9', user_id: 'user-OTHER', provider: 'facebook', provider_user_id: 'fb-888' }]
        }
      ]);

      await assert.rejects(
        () => linkOAuthAccount(
          'user-ME',
          { provider: 'facebook', providerUserId: 'fb-888' },
          { client: mockClient }
        ),
        (err) => {
          assert.equal(err.code, 'ACCOUNT_ALREADY_LINKED');
          assert.match(err.message, /already linked to another Zenith account/);
          return true;
        }
      );
    });

    it('linkOAuthAccount links new provider to user when no conflict exists', async () => {
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('SELECT id, user_id, provider'),
          rows: []
        },
        {
          match: (text) => text.includes('INSERT INTO oauth_accounts'),
          rows: [{
            id: 'acc-new',
            user_id: 'user-ME',
            provider: 'discord',
            provider_user_id: 'disc-999',
            display_name: 'DiscordName'
          }]
        },
        {
          match: (text) => text.includes('UPDATE users SET avatar_url'),
          rows: []
        }
      ]);

      const linked = await linkOAuthAccount(
        'user-ME',
        {
          provider: 'discord',
          providerUserId: 'disc-999',
          displayName: 'DiscordName',
          avatarUrl: 'https://cdn.discordapp.com/avatar.png'
        },
        { client: mockClient }
      );

      assert.ok(linked);
      assert.equal(linked.userId, 'user-ME');
      assert.equal(linked.provider, 'discord');
      assert.equal(linked.displayName, 'DiscordName');
    });

    it('getLinkedAccounts returns all connected providers for user', async () => {
      const date1 = new Date('2026-01-01T00:00:00Z');
      const date2 = new Date('2026-02-01T00:00:00Z');
      const mockClient = createMockClient([
        {
          match: (text, vals) => text.includes('FROM oauth_accounts WHERE user_id = $1') && vals[0] === 'user-123',
          rows: [
            { provider: 'google', provider_user_id: 'g-1', display_name: 'Google Me', avatar_url: null, created_at: date1 },
            { provider: 'discord', provider_user_id: 'd-2', display_name: 'Discord Me', avatar_url: 'https://d.png', created_at: date2 }
          ]
        }
      ]);

      const accounts = await getLinkedAccounts('user-123', { client: mockClient });
      assert.equal(accounts.length, 2);
      assert.equal(accounts[0].provider, 'google');
      assert.equal(accounts[0].providerUserId, 'g-1');
      assert.equal(accounts[1].provider, 'discord');
      assert.equal(accounts[1].avatarUrl, 'https://d.png');
    });

    it('unlinkOAuthAccount prevents unlinking if user has no password and 0 remaining distinct providers', async () => {
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('SELECT id, password_hash FROM users'),
          rows: [{ id: 'user-1', password_hash: null }]
        },
        {
          match: (text) => text.includes('COUNT(DISTINCT provider)'),
          rows: [{ remaining_providers: 0 }]
        }
      ]);

      await assert.rejects(
        () => unlinkOAuthAccount('user-1', 'google', { client: mockClient }),
        (err) => {
          assert.equal(err.code, 'CANNOT_UNLINK_SOLE_IDENTITY');
          assert.match(err.message, /Cannot disconnect your only authentication method/);
          return true;
        }
      );

      // Verify the query checks remaining providers excluding the target provider
      const countQuery = mockClient.queries.find(q => q.text.includes('COUNT(DISTINCT provider)'));
      assert.ok(countQuery, 'Must query remaining distinct providers');
      assert.equal(countQuery.values[0], 'user-1');
      assert.equal(countQuery.values[1], 'google');
    });

    it('unlinkOAuthAccount prevents unlinking when user has duplicate accounts of same provider and no password (adversarial guard)', async () => {
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('SELECT id, password_hash FROM users'),
          rows: [{ id: 'user-dup', password_hash: null }]
        },
        {
          // Provider query excludes 'google', so remaining_providers is 0 even if 2 google accounts exist
          match: (text, vals) => text.includes('COUNT(DISTINCT provider)') && vals[1] === 'google',
          rows: [{ remaining_providers: 0 }]
        }
      ]);

      await assert.rejects(
        () => unlinkOAuthAccount('user-dup', 'google', { client: mockClient }),
        (err) => {
          assert.equal(err.code, 'CANNOT_UNLINK_SOLE_IDENTITY');
          return true;
        }
      );
    });

    it('unlinkOAuthAccount allows unlinking when user has other distinct providers remaining', async () => {
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('SELECT id, password_hash FROM users'),
          rows: [{ id: 'user-1', password_hash: null }]
        },
        {
          match: (text) => text.includes('COUNT(DISTINCT provider)'),
          rows: [{ remaining_providers: 1 }]
        },
        {
          match: (text) => text.includes('DELETE FROM oauth_accounts'),
          rowCount: 1
        }
      ]);

      const result = await unlinkOAuthAccount('user-1', 'discord', { client: mockClient });
      assert.equal(result, true);
    });

    it('unlinkOAuthAccount allows unlinking sole provider if user has a password set', async () => {
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('SELECT id, password_hash FROM users'),
          rows: [{ id: 'user-admin', password_hash: 'scrypt:salt:hash' }]
        },
        {
          match: (text) => text.includes('COUNT(DISTINCT provider)'),
          rows: [{ remaining_providers: 0 }]
        },
        {
          match: (text) => text.includes('DELETE FROM oauth_accounts'),
          rowCount: 1
        }
      ]);

      const result = await unlinkOAuthAccount('user-admin', 'google', { client: mockClient });
      assert.equal(result, true);
    });
  });

  describe('4. Session Management Queries', () => {
    it('createSession inserts session and returns serialized session', async () => {
      const expiresAt = new Date(Date.now() + 3600000);
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('INSERT INTO sessions'),
          rows: [{
            id: 'sess-uuid',
            user_id: 'user-1',
            session_token: 'token-xyz',
            user_agent: 'Chrome',
            ip_address: '1.2.3.4',
            expires_at: expiresAt
          }]
        }
      ]);

      const session = await createSession('user-1', 'token-xyz', expiresAt, {
        client: mockClient,
        userAgent: 'Chrome',
        ipAddress: '1.2.3.4'
      });

      assert.ok(session);
      assert.equal(session.id, 'sess-uuid');
      assert.equal(session.sessionToken, 'token-xyz');
      assert.equal(session.userAgent, 'Chrome');
    });

    it('findSession returns active session and user', async () => {
      const expires = new Date(Date.now() + 3600000);
      const mockClient = createMockClient([
        {
          match: (text, vals) => text.includes('FROM sessions s') && vals[0] === 'active-token',
          rows: [{
            session_id: 'sess-1',
            session_user_id: 'user-1',
            session_token: 'active-token',
            user_agent: 'TestAgent',
            ip_address: '127.0.0.1',
            expires_at: expires,
            user_id: 'user-1',
            name: 'Active User',
            display_name: 'Active User',
            email: 'user@active.com',
            role: 'user',
            is_active: true,
            session_version: 1
          }]
        }
      ]);

      const result = await findSession('active-token', { client: mockClient });
      assert.ok(result);
      assert.ok(result.session);
      assert.ok(result.user);
      assert.equal(result.session.sessionToken, 'active-token');
      assert.equal(result.user.name, 'Active User');
    });

    it('findSession returns null if user is inactive', async () => {
      const expires = new Date(Date.now() + 3600000);
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('FROM sessions s'),
          rows: [{
            session_id: 'sess-1',
            session_user_id: 'user-inactive',
            session_token: 'tok-inactive',
            expires_at: expires,
            user_id: 'user-inactive',
            is_active: false
          }]
        }
      ]);

      const result = await findSession('tok-inactive', { client: mockClient });
      assert.equal(result, null);
    });

    it('deleteSession deletes session by token and returns boolean', async () => {
      const mockClient = createMockClient([
        {
          match: (text, vals) => text.includes('DELETE FROM sessions WHERE session_token = $1') && vals[0] === 'tok-del',
          rowCount: 1
        }
      ]);

      const deleted = await deleteSession('tok-del', { client: mockClient });
      assert.equal(deleted, true);

      const notFound = await deleteSession('tok-missing', { client: mockClient });
      assert.equal(notFound, false);
    });

    it('deleteUserSessions and purgeExpiredSessions execute expected queries', async () => {
      const mockClient = createMockClient([
        {
          match: (text) => text.includes('DELETE FROM sessions WHERE user_id = $1'),
          rowCount: 3
        },
        {
          match: (text) => text.includes('DELETE FROM sessions WHERE expires_at < NOW()'),
          rowCount: 5
        }
      ]);

      const revoked = await deleteUserSessions('user-x', { client: mockClient });
      assert.equal(revoked, 3);

      const purged = await purgeExpiredSessions({ client: mockClient });
      assert.equal(purged, 5);
    });
  });

  describe('5. Database Migration 017 DDL Verification', () => {
    it('scripts/db/017_oauth_auth_schema.sql exists and is completely idempotent', () => {
      const migrationPath = path.join(ROOT_DIR, 'scripts/db/017_oauth_auth_schema.sql');
      assert.ok(fs.existsSync(migrationPath), 'Migration 017 file must exist');

      const sql = fs.readFileSync(migrationPath, 'utf8');

      // Check users table adaptation
      assert.match(sql, /ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;/i);
      assert.match(sql, /ALTER TABLE users ALTER COLUMN email DROP NOT NULL;/i);
      assert.match(sql, /ALTER TABLE users ADD COLUMN IF NOT EXISTS display_name/i);
      assert.match(sql, /ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar_url/i);
      assert.match(sql, /CHECK \(\s*role IN \('admin',\s*'editor',\s*'user'\)\s*\)/i);

      // Check oauth_accounts table
      assert.match(sql, /CREATE TABLE IF NOT EXISTS oauth_accounts/i);
      assert.match(sql, /provider text NOT NULL CHECK \(provider IN \('google',\s*'discord',\s*'facebook'\)\)/i);
      assert.match(sql, /user_id uuid NOT NULL REFERENCES users\(id\) ON DELETE CASCADE/i);
      assert.match(sql, /CONSTRAINT oauth_accounts_provider_uid_unique UNIQUE \(provider, provider_user_id\)/i);
      assert.match(sql, /CONSTRAINT oauth_accounts_user_provider_unique UNIQUE \(user_id, provider\)/i);
      assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_oauth_accounts_user_id/i);
      assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_oauth_accounts_provider_uid/i);

      // Check sessions table
      assert.match(sql, /CREATE TABLE IF NOT EXISTS sessions/i);
      assert.match(sql, /session_token text NOT NULL/i);
      assert.match(sql, /user_id uuid NOT NULL REFERENCES users\(id\) ON DELETE CASCADE/i);
      assert.match(sql, /CONSTRAINT sessions_token_unique UNIQUE \(session_token\)/i);
      assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_sessions_session_token/i);
      assert.match(sql, /CREATE INDEX IF NOT EXISTS idx_sessions_user_id/i);
    });

    it('scripts/db/rollbacks/rollback_017_oauth_auth_schema.sql exists and contains safe reversions', () => {
      const rollbackPath = path.join(ROOT_DIR, 'scripts/db/rollbacks/rollback_017_oauth_auth_schema.sql');
      assert.ok(fs.existsSync(rollbackPath), 'Rollback 017 file must exist in rollbacks subdirectory');

      const sql = fs.readFileSync(rollbackPath, 'utf8');

      assert.match(sql, /DROP TABLE IF EXISTS sessions CASCADE;/i);
      assert.match(sql, /DROP TABLE IF EXISTS oauth_accounts CASCADE;/i);
      assert.match(sql, /DELETE FROM users WHERE role = 'user';/i);
      assert.match(sql, /ALTER TABLE users DROP CONSTRAINT IF EXISTS users_role_check;/i);
      assert.match(sql, /CHECK \(role IN \('admin',\s*'editor'\)\)/i);
      assert.match(sql, /ALTER TABLE users DROP COLUMN IF EXISTS display_name;/i);
      assert.match(sql, /ALTER TABLE users DROP COLUMN IF EXISTS avatar_url;/i);
      assert.match(sql, /ALTER TABLE users ALTER COLUMN email SET NOT NULL;/i);
      assert.match(sql, /ALTER TABLE users ALTER COLUMN password_hash SET NOT NULL;/i);
    });
  });

  describe('6. Environment Configuration Verification', () => {
    it('.env.example documents all required OAuth and session environment variables', () => {
      const envExamplePath = path.join(ROOT_DIR, '.env.example');
      assert.ok(fs.existsSync(envExamplePath), '.env.example file must exist');

      const content = fs.readFileSync(envExamplePath, 'utf8');

      // Required variables from dispatch
      assert.match(content, /GOOGLE_CLIENT_ID=/);
      assert.match(content, /GOOGLE_CLIENT_SECRET=/);
      assert.match(content, /DISCORD_CLIENT_ID=/);
      assert.match(content, /DISCORD_CLIENT_SECRET=/);
      assert.match(content, /FACEBOOK_CLIENT_ID=/);
      assert.match(content, /FACEBOOK_CLIENT_SECRET=/);
      assert.match(content, /AUTH_SECRET=/);
      assert.match(content, /NEXT_PUBLIC_APP_URL=/);

      // Security warnings
      assert.match(content, /NEVER commit sensitive credentials/i);
      assert.match(content, /NEVER expose backend secrets to client-side bundles/i);
    });
  });
});
