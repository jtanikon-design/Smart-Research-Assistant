import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { describe, it } from 'node:test';
import express, { type Request, type Response } from 'express';
import {
  AUTH_RATE_LIMITS,
  MAX_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  clearAuthCookie,
  createAuthRateLimiter,
  enforceCookieAuthCsrf,
  hashPassword,
  requireAuth,
  setAuthCookie,
  signAuthToken,
  validatePassword,
  verifyPassword,
  type AuthenticatedRequest,
} from './auth.ts';
import type { AuthUser } from '../shared/types.ts';

async function withTestServer(
  configure: (app: express.Express) => void,
  run: (baseUrl: string) => Promise<void>
): Promise<void> {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json());
  configure(app);

  const server = await new Promise<ReturnType<express.Express['listen']>>((resolve) => {
    const srv = app.listen(0, '127.0.0.1', () => resolve(srv));
  });

  try {
    const { port } = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeIdleConnections?.();
    });
  }
}

describe('Async scrypt password hashing and validation', () => {
  it('verifies existing legacy scryptSync password hashes without migration', async () => {
    const password = 'LegacyResearcherPassword!2026';
    const salt = crypto.randomBytes(16).toString('hex');
    const legacyHash = `${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;

    assert.equal(await verifyPassword(password, legacyHash), true);
    assert.equal(await verifyPassword('WrongPassword!2026', legacyHash), false);
  });

  it('hashes and verifies new passwords asynchronously while preserving salt:hex format', async () => {
    const password = 'NewScholarlyPassphrase#42';
    const hashPromise = hashPassword(password);
    assert.ok(hashPromise instanceof Promise, 'hashPassword must return a Promise');

    const storedHash = await hashPromise;
    const parts = storedHash.split(':');
    assert.equal(parts.length, 2);
    assert.equal(parts[0].length, 32);
    assert.equal(parts[1].length, 128);

    const verifyPromise = verifyPassword(password, storedHash);
    assert.ok(verifyPromise instanceof Promise, 'verifyPassword must return a Promise');
    assert.equal(await verifyPromise, true);
  });

  it('rejects invalid passwords and malformed hashes', async () => {
    const storedHash = await hashPassword('ValidPassword123!');

    assert.equal(await verifyPassword('IncorrectPassword123!', storedHash), false);
    assert.equal(await verifyPassword('', storedHash), false);
    assert.equal(await verifyPassword('ValidPassword123!', 'malformed-hash'), false);
    assert.equal(await verifyPassword('ValidPassword123!', 'abcd:not-valid-hex'), false);
  });

  it('rejects oversized passwords before hashing on both validation and hashing/verification helpers', async () => {
    const maxLenPassword = 'a'.repeat(MAX_PASSWORD_LENGTH);
    const oversizedPassword = 'a'.repeat(MAX_PASSWORD_LENGTH + 1);
    const shortPassword = 'a'.repeat(MIN_PASSWORD_LENGTH - 1);

    assert.equal(validatePassword(maxLenPassword, { requireMinLength: true }), null);
    assert.match(
      validatePassword(shortPassword, { requireMinLength: true }) ?? '',
      /at least 8 characters/i
    );
    assert.match(
      validatePassword(oversizedPassword, { requireMinLength: true }) ?? '',
      /at most 128 characters/i
    );
    assert.match(
      validatePassword(oversizedPassword, { requireMinLength: false }) ?? '',
      /at most 128 characters/i
    );

    const storedHash = await hashPassword('ValidPassword123!');
    const originalScrypt = crypto.scrypt;
    let scryptCalled = false;
    (crypto as unknown as { scrypt: typeof crypto.scrypt }).scrypt = ((...args: unknown[]) => {
      scryptCalled = true;
      return (originalScrypt as unknown as (...a: unknown[]) => unknown)(...args);
    }) as typeof crypto.scrypt;

    try {
      await assert.rejects(() => hashPassword(oversizedPassword), /at most 128 characters/i);
      assert.equal(await verifyPassword(oversizedPassword, storedHash), false);
      assert.equal(scryptCalled, false, 'scrypt must not be invoked for oversized passwords');
    } finally {
      (crypto as unknown as { scrypt: typeof crypto.scrypt }).scrypt = originalScrypt;
    }
  });
});

describe('Authentication rate limiting, proxy trust, and cookie/Bearer compatibility', () => {
  it('returns HTTP 429 when login, registration, and guest limits are exceeded without blocking unrelated API routes', async () => {
    let now = 1_700_000_000_000;

    await withTestServer(
      (app) => {
        app.post(
          '/api/auth/login',
          createAuthRateLimiter({ ...AUTH_RATE_LIMITS.login, maxRequests: 3, now: () => now }),
          (_req: Request, res: Response) => {
            res.status(401).json({ error: 'Invalid email or password.' });
          }
        );
        app.post(
          '/api/auth/register',
          createAuthRateLimiter({ ...AUTH_RATE_LIMITS.register, maxRequests: 2, now: () => now }),
          (_req: Request, res: Response) => {
            res.status(201).json({ ok: true });
          }
        );
        app.post(
          '/api/auth/guest',
          createAuthRateLimiter({ ...AUTH_RATE_LIMITS.guest, maxRequests: 2, now: () => now }),
          (_req: Request, res: Response) => {
            res.status(200).json({ ok: true });
          }
        );
        app.get('/api/health', (_req: Request, res: Response) => {
          res.status(200).json({ status: 'success' });
        });
        app.get('/api/documents', (_req: Request, res: Response) => {
          res.status(200).json({ documents: [] });
        });
      },
      async (baseUrl) => {
        // Exhaust login rate limit (3 allowed, 4th -> 429)
        for (let i = 0; i < 3; i++) {
          const res = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST' });
          assert.equal(res.status, 401);
        }
        const loginBlocked = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST' });
        assert.equal(loginBlocked.status, 429);
        assert.ok(Number(loginBlocked.headers.get('retry-after')) >= 1);
        assert.equal(loginBlocked.headers.get('x-ratelimit-remaining'), '0');

        // Exhaust registration rate limit (2 allowed, 3rd -> 429)
        for (let i = 0; i < 2; i++) {
          const res = await fetch(`${baseUrl}/api/auth/register`, { method: 'POST' });
          assert.equal(res.status, 201);
        }
        const registerBlocked = await fetch(`${baseUrl}/api/auth/register`, { method: 'POST' });
        assert.equal(registerBlocked.status, 429);

        // Exhaust guest rate limit (2 allowed, 3rd -> 429)
        for (let i = 0; i < 2; i++) {
          const res = await fetch(`${baseUrl}/api/auth/guest`, { method: 'POST' });
          assert.equal(res.status, 200);
        }
        const guestBlocked = await fetch(`${baseUrl}/api/auth/guest`, { method: 'POST' });
        assert.equal(guestBlocked.status, 429);

        // Unrelated API routes remain completely accessible
        const healthRes = await fetch(`${baseUrl}/api/health`);
        assert.equal(healthRes.status, 200);
        const docsRes = await fetch(`${baseUrl}/api/documents`);
        assert.equal(docsRes.status, 200);

        // Window expiration resets rate limit
        now += AUTH_RATE_LIMITS.login.windowMs + 1;
        const loginAfterReset = await fetch(`${baseUrl}/api/auth/login`, { method: 'POST' });
        assert.equal(loginAfterReset.status, 401);
      }
    );
  });

  it('ignores client-spoofed forwarding headers and honors trusted proxy hop', async () => {
    await withTestServer(
      (app) => {
        app.post(
          '/api/auth/login',
          createAuthRateLimiter({
            windowMs: 60_000,
            maxRequests: 2,
            message: 'Rate limited',
          }),
          (_req: Request, res: Response) => {
            res.status(401).json({ error: 'Invalid credentials' });
          }
        );
      },
      async (baseUrl) => {
        // Behind 1 trusted proxy, client-prepended IPs on the left of X-Forwarded-For and
        // arbitrary X-Real-IP / Client-IP headers must not bypass the real proxied client IP.
        const r1 = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'X-Forwarded-For': '198.51.100.1, 203.0.113.55',
            'X-Real-IP': '10.0.0.1',
          },
        });
        assert.equal(r1.status, 401);

        const r2 = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'X-Forwarded-For': '198.51.100.2, 203.0.113.55',
            'X-Real-IP': '10.0.0.2',
          },
        });
        assert.equal(r2.status, 401);

        const r3 = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'X-Forwarded-For': '198.51.100.3, 203.0.113.55',
            'X-Real-IP': '10.0.0.3',
          },
        });
        assert.equal(r3.status, 429);

        // A genuinely different client IP behind the proxy is still allowed.
        const differentClient = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: {
            'X-Forwarded-For': '203.0.113.99',
          },
        });
        assert.equal(differentClient.status, 401);
      }
    );
  });

  it('preserves HttpOnly cookie auth, Bearer compatibility, and CSRF protection', async () => {
    const user: AuthUser = {
      id: 'usr_cookie_test',
      email: 'researcher@example.edu',
      name: 'Dr. Researcher',
      isGuest: false,
    };

    await withTestServer(
      (app) => {
        app.post('/api/auth/issue', (req: Request, res: Response) => {
          const token = signAuthToken(user);
          setAuthCookie(req, res, token);
          res.status(200).json({ token, user });
        });
        app.post('/api/auth/logout', (req: Request, res: Response) => {
          if (!enforceCookieAuthCsrf(req, res)) return;
          clearAuthCookie(req, res);
          res.status(200).json({ ok: true });
        });
        app.get('/api/auth/me', requireAuth, (req: AuthenticatedRequest, res: Response) => {
          res.status(200).json({ user: req.user });
        });
      },
      async (baseUrl) => {
        const issued = await fetch(`${baseUrl}/api/auth/issue`, { method: 'POST' });
        const setCookie = issued.headers.get('set-cookie') ?? '';
        const cookiePair = setCookie.split(';')[0];
        const { token } = (await issued.json()) as { token: string };

        assert.ok(setCookie.includes('HttpOnly'));

        // Cookie auth succeeds on /api/auth/me
        const meCookie = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Cookie: cookiePair },
        });
        assert.equal(meCookie.status, 200);
        const meCookieData = (await meCookie.json()) as { user: AuthUser };
        assert.equal(meCookieData.user.id, user.id);

        // Bearer auth succeeds on /api/auth/me without cookie
        const meBearer = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        assert.equal(meBearer.status, 200);

        // Invalid Bearer does not fall back to cookie
        const badBearer = await fetch(`${baseUrl}/api/auth/me`, {
          headers: { Authorization: 'Bearer invalid.token', Cookie: cookiePair },
        });
        assert.equal(badBearer.status, 401);

        // Cross-site Origin on cookie mutation blocked with 403
        const csrfBlocked = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { Origin: 'https://evil.example', Cookie: cookiePair },
        });
        assert.equal(csrfBlocked.status, 403);

        // Valid same-origin logout clears cookie
        const logoutOk = await fetch(`${baseUrl}/api/auth/logout`, {
          method: 'POST',
          headers: { 'X-Requested-With': 'XMLHttpRequest', Cookie: cookiePair },
        });
        assert.equal(logoutOk.status, 200);
        assert.ok((logoutOk.headers.get('set-cookie') ?? '').includes('Max-Age=0'));
      }
    );
  });
});
