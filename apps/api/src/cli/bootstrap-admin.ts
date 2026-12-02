/**
 * One-time administrator bootstrap (IMP-06; D03 "Initial administrators").
 *
 *   pnpm admin:bootstrap -- --email someone@example.com --name "Full Name"
 *
 * Records an ADMIN invitation (audited as SYSTEM) and asks Supabase to email the link.
 * Refuses once any administrator is ACTIVE: from then on, admins invite people from the
 * Team screen. Run it once per initial administrator; running it again for the same
 * person (e.g. after the email link expired) renews and resends their invitation.
 */
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { createRuntimePool } from '@billing/database';
import { InviteInput } from '@billing/validation';
import { loadApiConfig } from '../config.js';
import {
  IdentityProviderError,
  createSupabaseIdentityProvider,
} from '../identity/identity-provider.js';
import { createIdentityRepository } from '../identity/repository.js';

const say = (line: string) => process.stdout.write(`${line}\n`);

async function main(): Promise<void> {
  // `pnpm admin:bootstrap -- --email …` forwards the literal `--` separator; drop it.
  const args = process.argv.slice(2).filter((arg, index) => !(index === 0 && arg === '--'));
  const { values } = parseArgs({
    args,
    options: { email: { type: 'string' }, name: { type: 'string' } },
    allowPositionals: false,
  });
  const input = InviteInput.safeParse({
    email: values.email,
    roleCode: 'ADMIN',
    displayName: values.name,
  });
  if (!input.success) {
    const problems = input.error.issues
      .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
      .join('; ');
    throw new Error(
      `${problems}\nusage: pnpm admin:bootstrap -- --email <email> --name "<full name>"`,
    );
  }
  const config = loadApiConfig();
  if (config.databaseUrl === undefined)
    throw new Error('DATABASE_URL is not set (run `pnpm db:up` locally)');
  if (config.supabaseUrl === undefined || config.supabaseSecretKey === undefined) {
    throw new Error(
      'SUPABASE_URL and SUPABASE_SECRET_KEY are required (.local/supabase.env locally)',
    );
  }
  const pool = createRuntimePool({
    url: config.databaseUrl,
    applicationName: 'billing-admin-bootstrap',
    production: config.production,
    variableName: 'DATABASE_URL',
  });
  try {
    const repo = createIdentityRepository(pool);
    const idp = createSupabaseIdentityProvider({
      supabaseUrl: config.supabaseUrl,
      secretKey: config.supabaseSecretKey,
    });
    const requestId = randomUUID();
    if (await repo.hasActiveAdmin()) {
      throw new Error(
        'An administrator already exists. Invite further people from the Team screen.',
      );
    }
    // Re-running for the same person renews and resends their invitation (links expire).
    const open = await repo.openInvitationFor(input.data.email);
    const invitation =
      open !== undefined && open.role === 'ADMIN'
        ? await repo.renewInvitation(open.id, null, requestId)
        : await repo.createInvitation({
            email: input.data.email,
            roleCode: 'ADMIN',
            displayName: input.data.displayName,
            invitedBy: null,
            requestId,
            onlyIfNoActiveAdmin: true,
          });
    if (open !== undefined && open.role === 'ADMIN')
      say(`Existing invitation for ${invitation.email} renewed.`);
    let sent: { providerUserId: string };
    try {
      sent = await idp.inviteUser(invitation.email, {
        redirectTo: `${config.webAppUrl}/invite`,
        ...(invitation.display_name === null ? {} : { displayName: invitation.display_name }),
      });
    } catch (error) {
      const code = error instanceof IdentityProviderError ? error.code : 'unknown';
      const hint =
        code.includes('not_authorized') || code.includes('address')
          ? ' Supabase’s built-in mailer only sends to members of your Supabase organization. Add this address under Organization → Team in the Supabase dashboard, or configure custom SMTP, then run this command again.'
          : code.includes('rate') || code === 'over_email_send_rate_limit'
            ? ' Supabase’s built-in mailer allows only a few emails per hour. Wait and run this command again.'
            : ' Run this command again to retry; the invitation is kept.';
      throw new Error(
        `The invitation was saved but Supabase did not send the email (${code}).${hint}`,
        { cause: error },
      );
    }
    await repo.markInvitationSent(invitation.id, sent.providerUserId, null, requestId);
    say(`Invitation sent to ${invitation.email} (Administrator).`);
    say(
      `It expires ${invitation.expires_at.toISOString()} (72 hours). The link opens ${config.webAppUrl}/invite.`,
    );
    say('Administrators must set up an authenticator app (two-step sign-in) after accepting.');
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const fields =
    typeof error === 'object' && error !== null && 'fields' in error && Array.isArray(error.fields)
      ? ` ${JSON.stringify(error.fields)}`
      : '';
  process.stderr.write(
    `admin:bootstrap failed: ${error instanceof Error ? error.message : String(error)}${fields}\n`,
  );
  process.exitCode = 1;
});
