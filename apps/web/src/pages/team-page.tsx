import {
  type Invitation as InvitationDto,
  ROLE_CODES,
  type RoleCodeDto,
  Team,
  TeamMember,
  Invitation,
  dataEnvelope,
} from '@billing/validation';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { MailPlus } from 'lucide-react';
import { type SubmitEvent, useState } from 'react';
import type { z } from 'zod';
import { useReauth } from '../app/reauth.js';
import { ROLE_LABELS } from '../app/screens.js';
import { useSession } from '../app/session.js';
import { Button } from '../components/ui/button.js';
import { Card, CardTitle } from '../components/ui/card.js';
import { Dialog } from '../components/ui/dialog.js';
import { EmptyState } from '../components/ui/empty-state.js';
import { FormField } from '../components/ui/form-field.js';
import { InlineAlert } from '../components/ui/inline-alert.js';
import { PageHeader } from '../components/ui/page-header.js';
import { SelectField } from '../components/ui/select-field.js';
import { Skeleton } from '../components/ui/skeleton.js';
import { StatusChip } from '../components/ui/status-chip.js';
import { describeError, requestIdOf } from '../lib/errors.js';
import { formatDateTime, useApi } from '../lib/use-api.js';

type Member = z.infer<typeof TeamMember>;
type Pending = z.infer<typeof InvitationDto>;

const ROLE_OPTIONS = ROLE_CODES.map((code) => ({ value: code, label: ROLE_LABELS[code] }));

type Action =
  | { kind: 'invite' }
  | { kind: 'role'; member: Member }
  | { kind: 'deactivate'; member: Member }
  | { kind: 'reactivate'; member: Member }
  | { kind: 'mfa'; member: Member }
  | { kind: 'resend'; invitation: Pending }
  | { kind: 'revoke'; invitation: Pending };

/** S-15 Team (IMP-07; SR-01; D03 #6/#7): admins manage members and invitations. */
export function TeamPage() {
  const call = useApi();
  const withReauth = useReauth();
  const queryClient = useQueryClient();
  const { session } = useSession();
  const [action, setAction] = useState<Action | null>(null);
  const [notice, setNotice] = useState<{
    tone: 'success' | 'error';
    text: string;
    requestId?: string | undefined;
  } | null>(null);

  const team = useQuery({
    queryKey: ['team'],
    queryFn: async () => (await call('/team', { schema: dataEnvelope(Team) })).data,
  });

  const mutation = useMutation({
    mutationFn: (run: () => Promise<string>) => withReauth(run),
    onSuccess: (text) => {
      setNotice({ tone: 'success', text });
      setAction(null);
      void queryClient.invalidateQueries({ queryKey: ['team'] });
    },
    onError: (error) => {
      setNotice({ tone: 'error', text: describeError(error), requestId: requestIdOf(error) });
      setAction(null);
    },
  });

  const run = (fn: () => Promise<string>) => {
    setNotice(null);
    mutation.mutate(fn);
  };

  return (
    <>
      <PageHeader
        title="Team"
        meta={
          <span className="flex flex-wrap gap-x-2">
            <span>S-15</span>
            <span>Invite people, change roles and deactivate access. Administrators only.</span>
          </span>
        }
        action={
          <Button
            onClick={() => {
              setAction({ kind: 'invite' });
            }}
          >
            <MailPlus aria-hidden="true" />
            Invite person
          </Button>
        }
      />
      <div role="status" aria-live="polite">
        {notice !== null && notice.tone === 'success' && (
          <InlineAlert tone="success" title={notice.text} className="mb-4" />
        )}
      </div>
      {notice !== null && notice.tone === 'error' && (
        <InlineAlert tone="error" title={notice.text} className="mb-4">
          {notice.requestId !== undefined && (
            <span className="text-caption">Reference: {notice.requestId}</span>
          )}
        </InlineAlert>
      )}

      {team.isPending && <Skeleton className="h-40 w-full" />}
      {team.isError && (
        <InlineAlert tone="error" title="The team could not be loaded">
          {describeError(team.error)}
        </InlineAlert>
      )}
      {team.data !== undefined && (
        <div className="grid gap-6">
          <Card>
            <CardTitle>Members ({team.data.members.length})</CardTitle>
            <div
              role="region"
              aria-label="Members table"
              tabIndex={0}
              className="relative mt-3 overflow-x-auto"
            >
              <table className="w-full min-w-[640px] text-left">
                <thead className="text-caption text-muted-foreground">
                  <tr>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Name
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Role
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Status
                    </th>
                    <th scope="col" className="py-2 pr-3 font-medium">
                      Last seen
                    </th>
                    <th scope="col" className="py-2 font-medium">
                      <span className="sr-only">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {team.data.members.map((m) => {
                    const self = m.id === session?.user.id;
                    return (
                      <tr key={m.id} className="border-t border-border align-top">
                        <td className="py-3 pr-3">
                          <p className="font-medium">
                            {m.displayName}{' '}
                            {self && <span className="text-muted-foreground">(you)</span>}
                          </p>
                          <p className="text-caption text-muted-foreground break-all">{m.email}</p>
                        </td>
                        <td className="py-3 pr-3">{ROLE_LABELS[m.role]}</td>
                        <td className="py-3 pr-3">
                          <StatusChip tone={m.status === 'ACTIVE' ? 'success' : 'neutral'}>
                            {m.status === 'ACTIVE' ? 'Active' : 'Deactivated'}
                          </StatusChip>
                        </td>
                        <td className="py-3 pr-3 text-caption">{formatDateTime(m.lastSeenAt)}</td>
                        <td className="py-3">
                          <div className="flex flex-wrap justify-end gap-2">
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => {
                                setAction({ kind: 'role', member: m });
                              }}
                            >
                              Change role
                            </Button>
                            {!self && m.status === 'ACTIVE' && (
                              <>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => {
                                    setAction({ kind: 'mfa', member: m });
                                  }}
                                >
                                  Reset two-step
                                </Button>
                                <Button
                                  size="sm"
                                  variant="secondary"
                                  onClick={() => {
                                    setAction({ kind: 'deactivate', member: m });
                                  }}
                                >
                                  Deactivate
                                </Button>
                              </>
                            )}
                            {m.status === 'DISABLED' && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() => {
                                  setAction({ kind: 'reactivate', member: m });
                                }}
                              >
                                Reactivate
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <CardTitle>Pending invitations ({team.data.invitations.length})</CardTitle>
            {team.data.invitations.length === 0 ? (
              <div className="mt-3">
                <EmptyState title="No pending invitations" />
              </div>
            ) : (
              <ul className="mt-3 divide-y divide-border">
                {team.data.invitations.map((inv) => (
                  <li
                    key={inv.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div className="min-w-0">
                      <p className="font-medium break-all">{inv.email}</p>
                      <p className="text-caption text-muted-foreground">
                        {ROLE_LABELS[inv.role]} · expires {formatDateTime(inv.expiresAt)}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusChip tone={inv.sent ? 'info' : 'attention'}>
                        {inv.sent ? 'Email sent' : 'Email not sent'}
                      </StatusChip>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setAction({ kind: 'resend', invitation: inv });
                        }}
                      >
                        Resend
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setAction({ kind: 'revoke', invitation: inv });
                        }}
                      >
                        Revoke
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      )}

      <TeamDialogs
        action={action}
        pending={mutation.isPending}
        onClose={() => {
          setAction(null);
        }}
        onRun={run}
        call={call}
      />
    </>
  );
}

function TeamDialogs(props: {
  action: Action | null;
  pending: boolean;
  onClose: () => void;
  onRun: (fn: () => Promise<string>) => void;
  call: ReturnType<typeof useApi>;
}) {
  const { action, call } = props;
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<RoleCodeDto>('STAFF');
  const [reason, setReason] = useState('');
  const open = action !== null;
  const onOpenChange = (next: boolean) => {
    if (!next) props.onClose();
  };
  const memberPath = (m: Member, suffix: string) => `/team/members/${m.id}/${suffix}`;

  if (action === null) return null;

  const submit = (event: SubmitEvent, fn: () => Promise<string>) => {
    event.preventDefault();
    props.onRun(fn);
  };

  if (action.kind === 'invite') {
    return (
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title="Invite a person"
        description="They receive an email link, valid for 72 hours, to set a password and join."
      >
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            submit(e, async () => {
              const res = await call('/team/invitations', {
                method: 'POST',
                body: {
                  email: email.trim(),
                  roleCode: role,
                  ...(name.trim() === '' ? {} : { displayName: name.trim() }),
                },
                schema: dataEnvelope(Invitation),
              });
              setEmail('');
              setName('');
              return res.data.sent
                ? `Invitation sent to ${res.data.email}.`
                : `Invitation saved for ${res.data.email}, but the email could not be sent. Use “Resend”.`;
            });
          }}
        >
          <FormField
            label="Work email"
            type="email"
            autoComplete="off"
            required
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
          />
          <FormField
            label="Name (optional)"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
          <SelectField
            label="Role"
            options={ROLE_OPTIONS}
            value={role}
            onChange={(e) => {
              setRole(e.target.value as RoleCodeDto);
            }}
          />
          {(role === 'ADMIN' || role === 'FINANCE') && (
            <p className="text-caption text-muted-foreground">
              This role must set up two-step verification after joining.
            </p>
          )}
          <Button type="submit" pending={props.pending} disabled={email.trim() === ''}>
            Send invitation
          </Button>
        </form>
      </Dialog>
    );
  }

  if (action.kind === 'role') {
    const m = action.member;
    return (
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={`Change role for ${m.displayName}`}
        description={`Currently ${ROLE_LABELS[m.role]}. The change applies to their next request.`}
      >
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            submit(e, async () => {
              const res = await call(memberPath(m, 'role'), {
                method: 'PATCH',
                body: { roleCode: role, expectedAuthzVersion: m.authzVersion },
                schema: dataEnvelope(TeamMember),
              });
              return `${res.data.displayName} is now ${ROLE_LABELS[res.data.role]}.`;
            });
          }}
        >
          <SelectField
            label="New role"
            options={ROLE_OPTIONS}
            value={role}
            onChange={(e) => {
              setRole(e.target.value as RoleCodeDto);
            }}
          />
          <Button type="submit" pending={props.pending} disabled={role === m.role}>
            Change role
          </Button>
        </form>
      </Dialog>
    );
  }

  if (action.kind === 'deactivate') {
    const m = action.member;
    return (
      <Dialog
        open={open}
        onOpenChange={onOpenChange}
        title={`Deactivate ${m.displayName}?`}
        description="Their access ends immediately, including any open sessions. Their history stays in the activity log. You can reactivate them later."
      >
        <form
          className="grid gap-4"
          noValidate
          onSubmit={(e) => {
            submit(e, async () => {
              await call(memberPath(m, 'deactivate'), {
                method: 'POST',
                body: { reason: reason.trim() },
                schema: dataEnvelope(TeamMember),
              });
              setReason('');
              return `${m.displayName} has been deactivated.`;
            });
          }}
        >
          <FormField
            label="Reason"
            hint="Recorded in the activity log."
            required
            value={reason}
            onChange={(e) => {
              setReason(e.target.value);
            }}
          />
          <Button
            type="submit"
            variant="destructive"
            pending={props.pending}
            disabled={reason.trim().length < 3}
          >
            Deactivate {m.displayName}
          </Button>
        </form>
      </Dialog>
    );
  }

  const spec = confirmSpec(action, call, memberPath);
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={spec.title} description={spec.body}>
      <div className="flex flex-wrap justify-end gap-2">
        <Button variant="secondary" onClick={props.onClose}>
          Cancel
        </Button>
        <Button
          variant={spec.destructive === true ? 'destructive' : 'primary'}
          pending={props.pending}
          onClick={() => {
            props.onRun(spec.run);
          }}
        >
          {spec.button}
        </Button>
      </div>
    </Dialog>
  );
}

interface ConfirmSpec {
  title: string;
  body: string;
  button: string;
  destructive?: boolean;
  run: () => Promise<string>;
}

/** Confirmation copy states the consequence and the person affected (UXD §13). */
function confirmSpec(
  action: Extract<Action, { kind: 'reactivate' | 'mfa' | 'resend' | 'revoke' }>,
  call: ReturnType<typeof useApi>,
  memberPath: (m: Member, suffix: string) => string,
): ConfirmSpec {
  switch (action.kind) {
    case 'reactivate':
      return {
        title: `Reactivate ${action.member.displayName}?`,
        body: 'They can sign in again with their existing password.',
        button: 'Reactivate',
        run: async () => {
          await call(memberPath(action.member, 'reactivate'), {
            method: 'POST',
            schema: dataEnvelope(TeamMember),
          });
          return `${action.member.displayName} has been reactivated.`;
        },
      };
    case 'mfa':
      return {
        title: `Reset two-step verification for ${action.member.displayName}?`,
        body: 'Their authenticator app stops working for this account and they are signed out. They set up a new one at their next sign-in. Only do this after confirming their identity.',
        button: 'Reset two-step verification',
        destructive: true,
        run: async () => {
          await call(memberPath(action.member, 'mfa-reset'), {
            method: 'POST',
            schema: dataEnvelope(TeamMember),
          });
          return `Two-step verification reset for ${action.member.displayName}.`;
        },
      };
    case 'resend':
      return {
        title: `Resend the invitation to ${action.invitation.email}?`,
        body: 'A new email is sent and the invitation is valid for another 72 hours.',
        button: 'Resend invitation',
        run: async () => {
          const res = await call(`/team/invitations/${action.invitation.id}/resend`, {
            method: 'POST',
            schema: dataEnvelope(Invitation),
          });
          return res.data.sent
            ? `Invitation sent again to ${res.data.email}.`
            : 'The email could not be sent. Try again later.';
        },
      };
    case 'revoke':
      return {
        title: `Revoke the invitation to ${action.invitation.email}?`,
        body: 'The link stops working. You can invite them again later.',
        button: 'Revoke invitation',
        destructive: true,
        run: async () => {
          await call(`/team/invitations/${action.invitation.id}/revoke`, {
            method: 'POST',
            schema: dataEnvelope(Invitation),
          });
          return `Invitation to ${action.invitation.email} revoked.`;
        },
      };
  }
}
