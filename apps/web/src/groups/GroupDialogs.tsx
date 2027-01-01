import type {Group, GroupUpdate} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogContainer,
  Form,
  Heading,
  InlineAlert,
  Text
} from '@react-spectrum/s2';
import AddIcon from '@react-spectrum/s2/icons/Add';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {errorMessage} from '../lib/errors';
import {groupsApi, storeGroup} from '../lib/groups';
import {problemOf} from '../lib/http';
import {groupHref} from '../lib/links';
import {toast} from '../lib/toast';
import {GROUP_FIELDS, GroupFormFields, type GroupFormValues} from './GroupForm';

// S2's Dialog renders its children several times, once per part of its layout, so the state of a
// dialog lives in the component that renders the Dialog, never in components inside it.

const PRIVACY_WIDENING =
  'A group with posts can’t become less private: its posts were written for a smaller audience.';

const PRIVACY_RULE =
  'A group can always become more private. It can become less private only while it has no posts.';

/** The "Create group" button and its dialog. The new group opens once it's created. */
export function CreateGroupButton() {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button variant="accent" onPress={() => setOpen(true)}>
        <AddIcon />
        <Text>Create group</Text>
      </Button>
      <DialogContainer onDismiss={() => setOpen(false)}>
        {isOpen && <CreateGroupDialog close={() => setOpen(false)} />}
      </DialogContainer>
    </>
  );
}

function CreateGroupDialog({close}: {close: () => void}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const form = useGroupForm({name: '', description: '', privacy: 'open', posting: 'members'});
  const create = useMutation({
    mutationFn: (values: GroupFormValues) =>
      groupsApi.create({
        name: values.name.trim(),
        description: values.description.trim(),
        privacy: values.privacy,
        posting: values.posting
      }),
    onSuccess: group => {
      storeGroup(queryClient, group);
      close();
      toast('positive', `${group.name} created.`);
      void navigate({href: groupHref(group.id)});
    },
    onError: form.showError
  });
  return (
    <GroupFormDialog
      title="Create a group"
      form={form}
      submitLabel="Create group"
      isPending={create.isPending}
      onSubmit={() => create.mutate(form.values)}
      close={close}
    />
  );
}

/**
 * A group's settings (name, description, privacy, posting), for those who may edit them. Render
 * it inside a DialogContainer.
 */
export function GroupSettingsDialog({group, close}: {group: Group; close: () => void}) {
  const queryClient = useQueryClient();
  const form = useGroupForm({
    name: group.name,
    description: group.description,
    privacy: group.privacy,
    posting: group.posting
  });
  const save = useMutation({
    mutationFn: (update: GroupUpdate) => groupsApi.update(group.id, update),
    onSuccess: updated => {
      storeGroup(queryClient, updated);
      close();
      toast('positive', 'Group settings saved.');
    },
    onError: form.showError
  });
  function submit() {
    // Only what changed: the server checks (and audits) each field that's sent.
    const {values} = form;
    const update: GroupUpdate = {};
    if (values.name.trim() !== group.name) update.name = values.name.trim();
    if (values.description.trim() !== group.description) {
      update.description = values.description.trim();
    }
    if (values.privacy !== group.privacy) update.privacy = values.privacy;
    if (values.posting !== group.posting) update.posting = values.posting;
    if (Object.keys(update).length === 0) close();
    else save.mutate(update);
  }
  return (
    <GroupFormDialog
      title="Group settings"
      form={form}
      submitLabel="Save"
      isPending={save.isPending}
      onSubmit={submit}
      close={close}
      privacyNote={group.isCompany ? 'The company group is always open.' : undefined}
      privacyDescription={PRIVACY_RULE}
    />
  );
}

/** Form state shared by both dialogs, with the server's errors shown where they belong. */
function useGroupForm(initial: GroupFormValues) {
  const [values, setValues] = useState(initial);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  return {
    values,
    fieldErrors,
    failure,
    change(next: GroupFormValues) {
      setValues(next);
      setFieldErrors({});
    },
    clearFailure: () => setFailure(null),
    showError(error: Error) {
      const problem = problemOf(error);
      const errors =
        problem?.code === 'privacy_widening'
          ? {privacy: PRIVACY_WIDENING}
          : problem?.code === 'validation_failed'
            ? problem.fieldErrorsIn(GROUP_FIELDS)
            : {};
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
        return;
      }
      const message = errorMessage(error, {
        company_group: 'The company group’s privacy can’t change.',
        group_archived: 'This group is archived. Unarchive it to change its settings.',
        forbidden: 'You don’t have permission to change this group.'
      });
      setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
    }
  };
}

function GroupFormDialog({
  title,
  form,
  submitLabel,
  isPending,
  onSubmit,
  close,
  privacyNote,
  privacyDescription
}: {
  title: string;
  form: ReturnType<typeof useGroupForm>;
  submitLabel: string;
  isPending: boolean;
  onSubmit: () => void;
  close: () => void;
  privacyNote?: string;
  privacyDescription?: string;
}) {
  const fields = useRef<HTMLDivElement>(null);
  // Server errors on fields: focus the first one, so its message is read out.
  useEffect(() => {
    if (Object.keys(form.fieldErrors).length > 0) focusFirstInvalid(fields.current);
  }, [form.fieldErrors]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    form.clearFailure();
    onSubmit();
  }

  return (
    <Dialog size="L">
      <Heading slot="title">{title}</Heading>
      <Content>
        <div
          ref={fields}
          className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
          {form.failure && (
            <InlineAlert key={form.failure.id} variant="negative" autoFocus>
              <Content>{form.failure.message}</Content>
            </InlineAlert>
          )}
          <Form onSubmit={submit} validationErrors={form.fieldErrors}>
            <GroupFormFields
              values={form.values}
              onChange={form.change}
              privacyNote={privacyNote}
              privacyDescription={privacyDescription}
            />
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
          isPending={isPending}
          onPress={() => fields.current?.querySelector('form')?.requestSubmit()}>
          {submitLabel}
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}
