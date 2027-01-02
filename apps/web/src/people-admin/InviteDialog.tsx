import type {CreateInviteRequest, CreateInviteResponse, InviteRole} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogTrigger,
  Form,
  Heading,
  InlineAlert,
  Picker,
  PickerItem,
  Text,
  TextField,
  type TextFieldRef
} from '@react-spectrum/s2';
import CopyIcon from '@react-spectrum/s2/icons/Copy';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {accountsApi} from '../lib/accounts';
import {errorMessage} from '../lib/errors';
import {formatDateTime} from '../lib/format';
import {problemOf} from '../lib/http';
import {ADMIN_PEOPLE_KEY} from '../lib/peopleAdmin';
import {toast} from '../lib/toast';
import {emailError} from '../lib/validation';

const ROLE_NAMES: Record<InviteRole, string> = {
  member: 'member',
  admin: 'admin'
};

const stack = style({display: 'flex', flexDirection: 'column', gap: 16});

/** "Invite people": the page's one accent button, opening the invite form in a dialog. */
export function InviteButton({canInviteAdmins}: {canInviteAdmins: boolean}) {
  return (
    <DialogTrigger>
      <Button variant="accent">Invite people</Button>
      <InviteDialog canInviteAdmins={canInviteAdmins} />
    </DialogTrigger>
  );
}

/**
 * The invite form: an email address, a name to suggest, and for owners the role. Once the invite
 * is made, the dialog shows its link to copy, and can invite someone else. Its state lives here,
 * above the S2 `Dialog`, which renders its children more than once to lay them out.
 */
function InviteDialog({canInviteAdmins}: {canInviteAdmins: boolean}) {
  const queryClient = useQueryClient();
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<InviteRole>('member');
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{
    id: number;
    message: string;
  } | null>(null);
  const [created, setCreated] = useState<CreateInviteResponse | null>(null);

  // Server errors on fields: focus the first one, so its message is read out.
  const fields = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Object.keys(fieldErrors).length > 0) focusFirstInvalid(fields.current);
  }, [fieldErrors]);

  const create = useMutation({
    mutationFn: (request: CreateInviteRequest) => accountsApi.createInvite(request),
    onSuccess: response => {
      setCreated(response);
      void queryClient.invalidateQueries({queryKey: ADMIN_PEOPLE_KEY});
    },
    onError: error => {
      const problem = problemOf(error);
      const errors =
        problem?.code === 'email_taken'
          ? {
              email: problem.problem?.detail ?? 'This person already has an account or an invite.'
            }
          : problem?.code === 'validation_failed'
            ? problem.fieldErrorsIn(['email', 'displayName', 'orgRole'])
            : {};
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
      } else {
        const message = errorMessage(error, {
          forbidden: 'You don’t have permission to send this invite. Only owners can invite admins.'
        });
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
      }
    }
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    create.mutate({
      email: email.trim(),
      ...(name.trim() ? {displayName: name.trim()} : {}),
      ...(canInviteAdmins ? {orgRole: role} : {})
    });
  }

  function inviteAnother() {
    setCreated(null);
    setEmail('');
    setName('');
    setRole('member');
  }

  if (created) {
    return (
      <Dialog>
        {({close}) => (
          <>
            <Heading slot="title">Invite link ready</Heading>
            <Content>
              <InviteLink {...created} />
            </Content>
            <ButtonGroup>
              <Button variant="secondary" onPress={inviteAnother}>
                Invite someone else
              </Button>
              <Button variant="accent" onPress={close}>
                Done
              </Button>
            </ButtonGroup>
          </>
        )}
      </Dialog>
    );
  }

  return (
    <Dialog>
      {({close}) => (
        <>
          <Heading slot="title">Invite someone</Heading>
          <Content>
            <div ref={fields} className={stack}>
              <p className={style({font: 'body', color: 'body', margin: 0})}>
                Beacon doesn’t send emails yet, so you’ll get a link to send them yourself.
              </p>
              {failure && (
                <InlineAlert key={failure.id} variant="negative" autoFocus>
                  <Content>{failure.message}</Content>
                </InlineAlert>
              )}
              <Form onSubmit={submit} validationErrors={fieldErrors}>
                <TextField
                  label="Email address"
                  name="email"
                  type="email"
                  isRequired
                  autoFocus
                  value={email}
                  onChange={value => {
                    setEmail(value);
                    setFieldErrors({});
                  }}
                  validate={emailError}
                />
                <TextField
                  label="Name"
                  name="displayName"
                  description="Optional. They can change it when they accept."
                  value={name}
                  maxLength={100}
                  onChange={value => {
                    setName(value);
                    setFieldErrors({});
                  }}
                />
                {canInviteAdmins ? (
                  <Picker
                    label="Role"
                    name="orgRole"
                    description="Admins manage people, groups and announcements."
                    selectedKey={role}
                    onSelectionChange={key => setRole(key === 'admin' ? 'admin' : 'member')}>
                    <PickerItem id="member">Member</PickerItem>
                    <PickerItem id="admin">Admin</PickerItem>
                  </Picker>
                ) : (
                  <p className={style({font: 'body', color: 'body', margin: 0})}>
                    They’ll join as a member. Only owners can invite admins.
                  </p>
                )}
              </Form>
            </div>
          </Content>
          <ButtonGroup>
            <Button variant="secondary" onPress={close}>
              Cancel
            </Button>
            {/* Outside the form, so it submits it through the browser (which runs the fields'
            checks first): a `form` attribute can't name it, as React Aria sets the form's id. */}
            <Button
              variant="accent"
              isPending={create.isPending}
              onPress={() => fields.current?.querySelector('form')?.requestSubmit()}>
              Create invite link
            </Button>
          </ButtonGroup>
        </>
      )}
    </Dialog>
  );
}

/** A new invite link, with Copy link, and when it stops working. */
export function InviteLink({invite, inviteUrl}: CreateInviteResponse) {
  const field = useRef<TextFieldRef>(null);

  async function copy() {
    try {
      // Missing outside secure contexts, such as a server reached over plain HTTP.
      if (!navigator.clipboard) throw new Error('No clipboard access');
      await navigator.clipboard.writeText(inviteUrl);
      toast('positive', 'Invite link copied');
    } catch {
      field.current?.select();
      toast('neutral', 'The link is selected: press Ctrl+C, or ⌘C on a Mac, to copy it.');
    }
  }

  return (
    <div className={stack}>
      <InlineAlert variant="positive" autoFocus>
        <Content>
          {`Send this link to ${invite.email}. They’ll join as ${
            invite.orgRole === 'admin' ? 'an' : 'a'
          } ${ROLE_NAMES[invite.orgRole]}. It works once and expires on ${formatDateTime(
            invite.expiresAt
          )}. Beacon can’t show it again.`}
        </Content>
      </InlineAlert>
      <div
        className={style({
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'end',
          gap: 8
        })}>
        <TextField
          ref={field}
          label="Invite link"
          value={inviteUrl}
          isReadOnly
          styles={style({flexGrow: 1, minWidth: 0})}
        />
        <Button variant="secondary" onPress={() => void copy()}>
          <CopyIcon />
          <Text>Copy link</Text>
        </Button>
      </div>
    </div>
  );
}
