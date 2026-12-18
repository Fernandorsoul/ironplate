import type { VercelRequest, VercelResponse } from '@vercel/node';
import { randomBytes, randomUUID } from 'crypto';
import { registerRateLimit, registrationCodeRateLimit } from '../middleware/rateLimit';
import { applyCors } from '../middleware/cors';
import { getSql } from '../middleware/db';
import { registrationCodeRequestSchema, verifiedRegistrationSchema, validationError } from '../middleware/validation';
import { hashPassword } from '../security/password';
import { hashResetToken } from '../security/resetToken';
import { issueAccessToken, SessionConfigurationError } from '../security/session';
import { sendRegistrationCode } from '../services/email';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (applyCors(req, res, ['POST', 'PUT'])) return;
  if (req.method !== 'POST' && req.method !== 'PUT') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const sql = getSql();
  if (!sql) return res.status(500).json({ error: 'Database not configured' });

  const limit = req.method === 'PUT' ? registrationCodeRateLimit : registerRateLimit;
  await limit(req, res, async () => {
    try {
      if (req.method === 'PUT') {
        const parsed = registrationCodeRequestSchema.safeParse(req.body);
        if (!parsed.success) return validationError(res, parsed.error.issues);
        const email = parsed.data.email.toLowerCase();
        const code = randomBytes(16).toString('hex');
        await sql.transaction(txn => [
          txn`DELETE FROM registration_codes WHERE expires_at <= NOW()`,
          txn`
            INSERT INTO registration_codes (code_hash, email, expires_at)
            VALUES (${hashResetToken(code)}, ${email}, NOW() + INTERVAL '15 minutes')
          `,
        ]);
        // This request never queries the users table. Delivery is the same for every address.
        await sendRegistrationCode(email, code);
        return res.status(202).json({ success: true });
      }

      const parsed = verifiedRegistrationSchema.safeParse(req.body);
      if (!parsed.success) return validationError(res, parsed.error.issues);
      const { name, email, password, code } = parsed.data;
      const normalizedEmail = email.toLowerCase();
      const id = randomUUID();
      const storedHash = await hashPassword(password);
      const accessToken = await issueAccessToken({ userId: id, email: normalizedEmail });
      const rows = await sql`
        WITH verified AS (
          DELETE FROM registration_codes
          WHERE code_hash = ${hashResetToken(code)} AND email = ${normalizedEmail} AND expires_at > NOW()
          RETURNING email
        ), created AS (
          INSERT INTO users (id, name, email, password_hash)
          SELECT ${id}, ${name}, email, ${storedHash} FROM verified
          ON CONFLICT (email) DO NOTHING
          RETURNING id
        )
        INSERT INTO user_roles (id, user_id, role, status)
        SELECT ${randomUUID()}, id, 'student', 'active' FROM created
        RETURNING user_id
      `;
      if (rows.length === 0) {
        return res.status(400).json({ error: 'Unable to complete registration' });
      }
      return res.status(201).json({ id, name, email: normalizedEmail, accessToken });
    } catch (error) {
      if (error instanceof SessionConfigurationError) {
        return res.status(500).json({ error: 'Authentication service not configured' });
      }
      console.error('Create user error:', error instanceof Error ? error.name : 'UnknownError');
      return res.status(500).json({ error: 'Internal server error' });
    }
  });
}
