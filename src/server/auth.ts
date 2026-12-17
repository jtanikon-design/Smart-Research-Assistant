import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { AuthUser } from '../shared/types.ts';

const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
const TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function getSigningSecret(): string {
  const envSecret = process.env.SECRET_KEY?.trim();
  return envSecret && envSecret.length >= 16 ? envSecret : EPHEMERAL_FALLBACK_SECRET;
}

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 128;
const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_SALT_BYTES = 16;

function scryptAsync(password: string, salt: string, keylen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, (err, derivedKey) => {
      if (err) {
        reject(err);
        return;
      }
      resolve(derivedKey);
    });
  });
}

export function validatePassword(
  password: string,
  options: { requireMinLength?: boolean } = {}
): string | null {
  if (typeof password !== 'string') {
    return 'Password is required.';
  }
  if (options.requireMinLength && password.length < MIN_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `Password must be at most ${MAX_PASSWORD_LENGTH} characters long.`;
  }
  return null;
}

export async function hashPassword(password: string): Promise<string> {
  if (typeof password !== 'string' || password.length === 0) {
    throw new Error('Password is required.');
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    throw new Error(`Password must be at most ${MAX_PASSWORD_LENGTH} characters long.`);
  }
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const derived = (await scryptAsync(password, salt, SCRYPT_KEY_LENGTH)).toString('hex');
  return `${salt}:${derived}`;
}

export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (
    typeof password !== 'string' ||
    password.length === 0 ||
    password.length > MAX_PASSWORD_LENGTH ||
    typeof storedHash !== 'string'
  ) {
    return false;
  }

  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  if (!salt || expectedHex.length !== SCRYPT_KEY_LENGTH * 2 || !/^[0-9a-f]+$/i.test(expectedHex)) {
    return false;
  }

  const expected = Buffer.from(expectedHex, 'hex');
  if (expected.length !== SCRYPT_KEY_LENGTH) return false;

  const derived = await scryptAsync(password, salt, SCRYPT_KEY_LENGTH);
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  message: string;
  maxTrackedClients?: number;
  now?: () => number;
}

export const AUTH_RATE_LIMITS = {
  login: {
    windowMs: 15 * 60 * 1000,
    maxRequests: 10,
    message: 'Too many sign-in attempts. Please wait a few minutes and try again.',
  },
  register: {
    windowMs: 15 * 60 * 1000,
    maxRequests: 5,
    message: 'Too many registration attempts. Please wait a few minutes and try again.',
  },
  guest: {
    windowMs: 15 * 60 * 1000,
    maxRequests: 20,
    message: 'Too many guest session requests. Please wait a few minutes and try again.',
  },
} as const;

function getRateLimitClientIp(req: Request): string {
  // Rely exclusively on Express req.ip (governed by app.set('trust proxy', 1)) rather than
  // reading arbitrary client-supplied forwarding headers directly.
  const rawIp = req.ip || req.socket?.remoteAddress || 'unknown';
  return rawIp.startsWith('::ffff:') ? rawIp.slice(7) : rawIp;
}

export function createAuthRateLimiter(options: RateLimiterOptions) {
  const maxTrackedClients = options.maxTrackedClients ?? 10_000;
  const getNow = options.now ?? (() => Date.now());
  const buckets = new Map<string, { count: number; resetAt: number }>();

  const pruneBuckets = (now: number) => {
    for (const [key, entry] of buckets.entries()) {
      if (entry.resetAt <= now) {
        buckets.delete(key);
      }
    }
    while (buckets.size >= maxTrackedClients) {
      const oldestKey = buckets.keys().next().value;
      if (oldestKey === undefined) break;
      buckets.delete(oldestKey);
    }
  };

  return (req: Request, res: Response, next: NextFunction): void => {
    const now = getNow();
    const clientIp = getRateLimitClientIp(req);
    const existing = buckets.get(clientIp);

    let entry: { count: number; resetAt: number };
    if (!existing || existing.resetAt <= now) {
      if (buckets.size >= maxTrackedClients) {
        pruneBuckets(now);
      }
      entry = { count: 1, resetAt: now + options.windowMs };
      buckets.set(clientIp, entry);
    } else {
      entry = existing;
      entry.count += 1;
    }

    const remaining = Math.max(0, options.maxRequests - entry.count);
    const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));

    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > options.maxRequests) {
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.status(429).json({ error: options.message });
      return;
    }

    next();
  };
}

interface TokenPayload {
  sub: string;
  email: string;
  name: string;
  isGuest: boolean;
  exp: number;
}

export function signAuthToken(user: AuthUser): string {
  const payload: TokenPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    isGuest: user.isGuest,
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyAuthToken(token: string): AuthUser | null {
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, providedSig] = parts;

  const expectedSig = crypto
    .createHmac('sha256', getSigningSecret())
    .update(encoded)
    .digest('base64url');

  const a = Buffer.from(providedSig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  try {
    const payload = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as TokenPayload;
    if (!payload.sub || typeof payload.exp !== 'number' || payload.exp < Date.now()) {
      return null;
    }
    return {
      id: payload.sub,
      email: payload.email,
      name: payload.name,
      isGuest: Boolean(payload.isGuest),
    };
  } catch {
    return null;
  }
}

export const AUTH_COOKIE_NAME = 'sra_session';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

export interface AuthExtractionResult {
  user: AuthUser;
  source: 'bearer' | 'cookie';
}

function isSecureRequest(req: Request): boolean {
  if (req.secure) return true;
  const forwardedProto = req.headers['x-forwarded-proto'];
  if (typeof forwardedProto === 'string') {
    return forwardedProto.split(',')[0]?.trim().toLowerCase() === 'https';
  }
  return process.env.NODE_ENV === 'production';
}

function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) return {};
  const cookies: Record<string, string> = {};
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const value = pair.slice(idx + 1).trim();
    if (key && !(key in cookies)) {
      cookies[key] = value;
    }
  }
  return cookies;
}

export function hasAuthCookie(req: Request): boolean {
  const cookies = parseCookieHeader(req.headers.cookie);
  return typeof cookies[AUTH_COOKIE_NAME] === 'string' && cookies[AUTH_COOKIE_NAME].length > 0;
}

export function setAuthCookie(req: Request, res: Response, token: string): void {
  const secure = isSecureRequest(req);
  const maxAgeSeconds = Math.floor(TOKEN_TTL_MS / 1000);
  const attributes = [
    `${AUTH_COOKIE_NAME}=${token}`,
    'Path=/',
    `Max-Age=${maxAgeSeconds}`,
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Strict',
  ];
  if (secure) {
    attributes.push('Secure', 'Partitioned');
  }
  res.append('Set-Cookie', attributes.join('; '));
}

export function clearAuthCookie(req: Request, res: Response): void {
  const secure = isSecureRequest(req);
  const attributes = [
    `${AUTH_COOKIE_NAME}=`,
    'Path=/',
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    secure ? 'SameSite=None' : 'SameSite=Strict',
  ];
  if (secure) {
    attributes.push('Secure', 'Partitioned');
  }
  res.append('Set-Cookie', attributes.join('; '));
}

function normalizeHost(rawHost: string, protocol?: string): string {
  const trimmed = rawHost.trim().toLowerCase();
  if (protocol === 'https:' && trimmed.endsWith(':443')) {
    return trimmed.slice(0, -4);
  }
  if (protocol === 'http:' && trimmed.endsWith(':80')) {
    return trimmed.slice(0, -3);
  }
  return trimmed;
}

function getExpectedHost(req: Request): string | null {
  const forwarded = req.headers['x-forwarded-host'];
  const raw =
    typeof forwarded === 'string' && forwarded.trim()
      ? forwarded.split(',')[0].trim()
      : req.headers.host;
  return raw ? raw.trim().toLowerCase() : null;
}

export function isTrustedCsrfRequest(req: Request): boolean {
  const expectedHost = getExpectedHost(req);
  const origin = req.headers.origin;
  if (typeof origin === 'string' && origin.trim()) {
    try {
      const parsed = new URL(origin);
      if (!expectedHost) return false;
      return normalizeHost(parsed.host, parsed.protocol) === normalizeHost(expectedHost, parsed.protocol);
    } catch {
      return false;
    }
  }

  const xRequestedWith = req.headers['x-requested-with'];
  return typeof xRequestedWith === 'string' && xRequestedWith.trim().length > 0;
}

export function enforceCookieAuthCsrf(req: Request, res: Response): boolean {
  const hasOrigin = typeof req.headers.origin === 'string' && req.headers.origin.trim().length > 0;
  const usesCookieWithoutBearer = !req.headers.authorization && hasAuthCookie(req);

  if ((hasOrigin || usesCookieWithoutBearer) && !isTrustedCsrfRequest(req)) {
    res.status(403).json({ error: 'Cross-site request blocked.' });
    return false;
  }
  return true;
}

export function extractBearerUser(req: Request): AuthUser | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (!token) return null;
  return verifyAuthToken(token);
}

export function extractCookieUser(req: Request): AuthUser | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const token = cookies[AUTH_COOKIE_NAME];
  if (!token) return null;
  return verifyAuthToken(token);
}

export function extractAuthenticatedUser(req: Request): AuthExtractionResult | null {
  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const bearerUser = extractBearerUser(req);
    return bearerUser ? { user: bearerUser, source: 'bearer' } : null;
  }

  const cookieUser = extractCookieUser(req);
  return cookieUser ? { user: cookieUser, source: 'cookie' } : null;
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const auth = extractAuthenticatedUser(req);
  if (!auth) {
    if (!req.headers.authorization && hasAuthCookie(req)) {
      clearAuthCookie(req, res);
    }
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  if (auth.source === 'cookie' && !SAFE_HTTP_METHODS.has(req.method.toUpperCase())) {
    if (!isTrustedCsrfRequest(req)) {
      res.status(403).json({ error: 'Cross-site request blocked.' });
      return;
    }
  }

  req.user = auth.user;
  next();
}
