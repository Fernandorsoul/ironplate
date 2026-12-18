import type { VercelRequest, VercelResponse } from '@vercel/node';
import {
  authRateLimit,
  clearLoginFailures,
  enforceLoginLockout,
  recordLoginFailure,
} from '../middleware/rateLimit';
import { requireAuth } from '../middleware/auth';
import { applyCors } from '../middleware/cors';
import { getSql } from '../middleware/db';
import { loginSchema, validationError } from '../middleware/validation';
import { hashPassword, verifyPasswordTimingEqualized } from '../security/password';
import { issueAccessToken, SessionConfigurationError } from '../security/session';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applyCors(req, res, ['POST', 'DELETE'])) return;

  if (req.method === 'DELETE') {
    const sql = getSql();
    if (!sql) return res.status(500).json({ error: 'Database not configured' });
    try {
      const identity = await requireAuth(req, res);
      if (!identity) return;
      await sql.transaction(txn => [
        txn`DELETE FROM revoked_sessions WHERE expires_at <= NOW()`,
        txn`
          INSERT INTO revoked_sessions (id, expires_at)
          VALUES (${identity.sessionId}, ${new Date(identity.expiresAt * 1000).toISOString()})
          ON CONFLICT (id) DO NOTHING
        `,
      ]);
      return res.status(204).end();
    } catch (error) {
      console.error('Session revocation failed:', error);
      return res.status(503).json({ error: 'Unable to revoke session' });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const sql = getSql();
  if (!sql) {
    return res.status(500).json({ error: 'Database not configured' });
  }

  // Apply rate limiting
  await authRateLimit(req, res, async () => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        return validationError(res, parsed.error.issues);
      }

      const { email, password } = parsed.data;
      const normalizedEmail = email.toLowerCase().trim();
      if (await enforceLoginLockout(req, res, normalizedEmail)) return;

      const users = await sql`
        SELECT id, name, email, password_hash, session_version
        FROM users
        WHERE email = ${normalizedEmail}
      `;

      const user = users[0];
      const verification = await verifyPasswordTimingEqualized(
        password,
        user?.password_hash ?? null,
      );

      if (!user || !verification.valid) {
        await recordLoginFailure(req, normalizedEmail);
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      await clearLoginFailures(req, normalizedEmail);

      if (verification.needsRehash) {
        const upgradedHash = await hashPassword(password);
        const upgraded = await sql`
          UPDATE users
          SET password_hash = ${upgradedHash}, updated_at = NOW()
          WHERE id = ${user.id}
            AND password_hash = ${user.password_hash}
            AND session_version = ${user.session_version}
          RETURNING id
        `;
        if (upgraded.length === 0) {
          return res.status(401).json({ error: 'Invalid credentials' });
        }
      }

      // Record last login timestamp (LGPD export metadata). Best effort only:
      // a failure here must never break the login flow.
      try {
        await sql`UPDATE users SET last_login = NOW() WHERE id = ${user.id}`;
      } catch (error) {
        console.error('Update last login error:', error);
      }

      const accessToken = await issueAccessToken({
        userId: user.id,
        email: user.email,
        sessionVersion: Number(user.session_version ?? 1),
      });
      return res.status(200).json({ id: user.id, name: user.name, email: user.email, accessToken });
    } catch (error) {
      if (error instanceof SessionConfigurationError) {
        return res.status(500).json({ error: 'Authentication service not configured' });
      }
      console.error('Auth error:', error);
      return res.status(500).json({ error: 'Internal server error' });
    }
  });
}
