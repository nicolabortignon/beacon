import {MAX_ORG_NAME_LENGTH, type SetupStatus} from '@beacon/core';
import {Button, Content, Form, InlineAlert, TextField} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {type FormEvent, useEffect, useRef, useState} from 'react';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {organisationAdminApi, withOrganisation} from '../lib/organisationAdmin';
import {setupQueryKey} from '../lib/session';
import {toast} from '../lib/toast';
import {required} from '../lib/validation';

// As wide as the page's form column (Admin › Organisation is a form page).
const form = style({display: 'flex', flexDirection: 'column', gap: 16});

/**
 * The organisation's name: an S2 form with one field, checked by the server as setup checks it.
 * A saved name goes straight into `GET /setup`'s data, which the header, the sign-in screen and
 * the composer read.
 */
export function NameForm({name}: {name: string}) {
  const queryClient = useQueryClient();
  const [value, setValue] = useState(name);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  const container = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (Object.keys(fieldErrors).length > 0) focusFirstInvalid(container.current);
  }, [fieldErrors]);

  const save = useMutation({
    mutationFn: (next: string) => organisationAdminApi.rename(next),
    onSuccess: organisation => {
      queryClient.setQueryData<SetupStatus>(setupQueryKey, status =>
        withOrganisation(status, organisation)
      );
      setValue(organisation.name);
      toast('positive', 'Organisation name saved');
    },
    onError: error => {
      const problem = problemOf(error);
      const errors = problem?.code === 'validation_failed' ? problem.fieldErrorsIn(['name']) : {};
      if (Object.keys(errors).length > 0) {
        setFieldErrors(errors);
      } else {
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message: errorMessage(error)}));
      }
    }
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    save.mutate(value.trim());
  }

  return (
    <div ref={container} className={form}>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{`The name wasn’t saved. ${failure.message}`}</Content>
        </InlineAlert>
      )}
      <Form onSubmit={submit} validationErrors={fieldErrors}>
        <TextField
          label="Organisation name"
          name="name"
          autoComplete="organization"
          description="Shown on the sign-in screen, in the header and in each page’s title."
          isRequired
          maxLength={MAX_ORG_NAME_LENGTH}
          value={value}
          onChange={next => {
            setValue(next);
            setFieldErrors({});
          }}
          validate={required('Enter the organisation’s name.')}
        />
        <Button type="submit" variant="accent" isPending={save.isPending}>
          Save
        </Button>
      </Form>
    </div>
  );
}
