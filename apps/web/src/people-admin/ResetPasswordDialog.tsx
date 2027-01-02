import type {AdminPerson, PasswordResetLink} from '@beacon/core';
import {
  ActionButton,
  Button,
  ButtonGroup,
  Content,
  Dialog,
  Heading,
  InlineAlert,
  Text,
  TextField,
  type TextFieldRef
} from '@react-spectrum/s2';
import CopyIcon from '@react-spectrum/s2/icons/Copy';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation} from '@tanstack/react-query';
import {useRef, useState} from 'react';
import {errorMessage} from '../lib/errors';
import {formatDateTime} from '../lib/format';
import {peopleAdminApi, personName} from '../lib/peopleAdmin';
import {toast} from '../lib/toast';

const body = style({font: 'body', color: 'body', margin: 0});
const stack = style({display: 'flex', flexDirection: 'column', gap: 16});

/**
 * "Create password reset link…" (Hadar): confirm, since any earlier link stops working, then the
 * link, shown once, to copy and send by hand. Its state lives here, above the S2 `Dialog`, which
 * renders its children more than once to lay them out.
 */
export function CreateResetLink({person, onDone}: {person: AdminPerson; onDone: () => void}) {
  const name = personName(person);
  const [created, setCreated] = useState<PasswordResetLink | null>(null);
  const [failure, setFailure] = useState<{
    id: number;
    message: string;
  } | null>(null);
  const create = useMutation({
    mutationFn: () => peopleAdminApi.createResetLink(person.id),
    onSuccess: setCreated,
    onError: error =>
      setFailure(previous => ({
        id: (previous?.id ?? 0) + 1,
        message: errorMessage(error)
      }))
  });
  if (created) {
    return (
      <Dialog>
        <Heading slot="title">Reset link ready</Heading>
        <Content>
          <ResetLink link={created} name={name} />
        </Content>
        <ButtonGroup>
          <Button variant="accent" onPress={onDone}>
            Done
          </Button>
        </ButtonGroup>
      </Dialog>
    );
  }
  return (
    <Dialog>
      <Heading slot="title">{`Create a password reset link for ${name}?`}</Heading>
      <Content>
        <div className={stack}>
          {failure && (
            <InlineAlert key={failure.id} variant="negative" autoFocus>
              <Content>{failure.message}</Content>
            </InlineAlert>
          )}
          <p className={body}>
            The link works once, for 24 hours, and any earlier link stops working.
          </p>
          <p className={body}>
            Their current password keeps working until they use it. Using it signs them out
            everywhere.
          </p>
        </div>
      </Content>
      <ButtonGroup>
        <Button variant="secondary" onPress={onDone}>
          Cancel
        </Button>
        <Button variant="accent" isPending={create.isPending} onPress={() => create.mutate()}>
          Create link
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}

/** A new reset link, with Copy link, and when it stops working. */
function ResetLink({link: {resetUrl, expiresAt}, name}: {link: PasswordResetLink; name: string}) {
  const field = useRef<TextFieldRef>(null);

  async function copy() {
    try {
      // Missing outside secure contexts, such as a server reached over plain HTTP.
      if (!navigator.clipboard) throw new Error('No clipboard access');
      await navigator.clipboard.writeText(resetUrl);
      toast('positive', 'Link copied');
    } catch {
      field.current?.select();
      toast('neutral', 'The link is selected: press Ctrl+C, or ⌘C on a Mac, to copy it.');
    }
  }

  return (
    <div className={stack}>
      {/* Takes focus: the button that had it is gone. */}
      <InlineAlert variant="positive" autoFocus>
        <Content>
          {`Send this link to ${name}. Expires ${formatDateTime(expiresAt)}. ` +
            'It’s shown only now.'}
        </Content>
      </InlineAlert>
      <div className={style({display: 'flex', flexWrap: 'wrap', alignItems: 'end', gap: 8})}>
        <TextField
          ref={field}
          label="Reset link"
          value={resetUrl}
          isReadOnly
          styles={style({flexGrow: 1, minWidth: 0})}
        />
        <ActionButton onPress={() => void copy()}>
          <CopyIcon />
          <Text>Copy link</Text>
        </ActionButton>
      </div>
    </div>
  );
}
