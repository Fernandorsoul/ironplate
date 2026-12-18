import type { VercelRequest, VercelResponse } from '@vercel/node';
import { applyCors } from '../middleware/cors';
import { getSql } from '../middleware/db';
import { deleteAccountSchema, validationError } from '../middleware/validation';
import { requireUserAccess, type AuthenticatedRequest } from '../middleware/auth';
import { rateLimit } from '../middleware/rateLimit';
import { verifyPassword } from '../security/password';

const confirmDeletionRateLimit = rateLimit({
  namespace: 'account-deletion',
  maxRequests: 5,
  windowMs: 5 * 60_000,
  identity: req => (req as AuthenticatedRequest).auth?.userId ?? null,
});

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applyCors(req, res, ['DELETE'])) return;
  if (req.method !== 'DELETE') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const sql = getSql();
  if (!sql) return res.status(500).json({ error: 'Database not configured' });

  try {
    const parsed = deleteAccountSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed.error.issues);
    const { userId, password } = parsed.data;
    const identity = await requireUserAccess(req, res, userId);
    if (!identity) return;

    return await confirmDeletionRateLimit(req, res, async () => {
      const [user] = await sql`SELECT password_hash FROM users WHERE id = ${userId}`;
      const forbidden = () => res.status(403).json({ error: 'Password confirmation failed' });
      if (!user || !(await verifyPassword(password, user.password_hash)).valid) {
        return forbidden();
      }

      // Lock the verified account before scrubbing its audit records. The
      // remaining account data follows the foreign keys in the same statement.
      const deleted = await sql`
        WITH account AS MATERIALIZED (
          SELECT id, email FROM users
          WHERE id = ${userId} AND password_hash = ${user.password_hash}
            AND session_version = ${identity.sessionVersion}
            AND NOT EXISTS (
              SELECT 1 FROM revoked_sessions
              WHERE id = ${identity.sessionId} AND expires_at > NOW()
            )
          FOR UPDATE
        ), scrubbed AS (
          UPDATE audit_logs
          SET metadata_json = NULL, actor_user_id = NULL, subject_user_id = NULL
          WHERE actor_user_id IN (SELECT id FROM account)
             OR subject_user_id IN (SELECT id FROM account)
          RETURNING id
        ), removed_registration_codes AS (
          DELETE FROM registration_codes
          WHERE email IN (SELECT email FROM account)
          RETURNING code_hash
        )
        DELETE FROM users
        USING account,
              (SELECT count(*) FROM scrubbed) AS audit_cleanup,
              (SELECT count(*) FROM removed_registration_codes) AS registration_cleanup
        WHERE users.id = account.id
        RETURNING users.id
      `;
      if (deleted.length === 0) return forbidden();
      return res.status(200).json({ success: true, message: 'Account deleted successfully' });
    });
  } catch (error) {
    console.error('Delete user error:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
