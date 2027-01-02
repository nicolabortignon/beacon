import type {SetupRequest, SetupStatus} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Form,
  InlineAlert,
  LinkButton,
  TextField
} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQueryClient} from '@tanstack/react-query';
import {useRouter} from '@tanstack/react-router';
import {type FormEvent, useEffect, useId, useRef, useState} from 'react';
import {AuthLayout} from '../app/AuthLayout';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {accountsApi} from '../lib/accounts';
import {errorMessage} from '../lib/errors';
import {problemOf} from '../lib/http';
import {clearAccountData, setupQueryKey} from '../lib/session';
import {toast} from '../lib/toast';
import {
  emailError,
  newPasswordError,
  PASSWORD_RULES,
  required,
  weakPasswordMessage
} from '../lib/validation';
import {metaFont} from '../ui/meta' with {type: 'macro'};

type Field = 'setupToken' | 'orgName' | 'displayName' | 'email' | 'password';

interface Step {
  heading: string;
  description: string;
  fields: Field[];
}

const STEPS: Step[] = [
  {
    heading: 'Enter your setup token',
    description:
      'The setup token proves this is your server. Find it in the Beacon server log, or print it ' +
      'by running “beacon-server setup-token” on the server.',
    fields: ['setupToken']
  },
  {
    heading: 'Name your organisation',
    description: 'Everyone sees this name when they sign in to Beacon.',
    fields: ['orgName']
  },
  {
    heading: 'Create your account',
    description:
      'You’ll be the owner, with full control of the organisation, its people and its settings.',
    fields: ['displayName', 'email', 'password']
  }
];

/** Where the server's field names (`owner.email` and so on) appear in the wizard. */
function fieldOf(serverField: string): Field | undefined {
  const name = serverField.replace(/^owner\./, '');
  return STEPS.flatMap(step => step.fields).find(field => field === name);
}

function stepOf(field: Field): number {
  return STEPS.findIndex(step => step.fields.includes(field));
}

const stepCounter = style({
  ...metaFont(),
  color: 'gray-700',
  margin: 0
});

const stepHeading = style({font: 'title-lg', color: 'heading', margin: 0, outlineStyle: 'none'});

const stepDescription = style({font: 'body', color: 'body', margin: 0, marginTop: 8});

/**
 * First-run setup: the person installing Beacon proves it's their server with the setup token
 * from the server log, names the organisation and becomes its owner. One step at a time; focus
 * moves to each step's heading so screen readers announce it.
 */
export function SetupPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [values, setValues] = useState<Record<Field, string>>({
    setupToken: '',
    orgName: '',
    displayName: '',
    email: '',
    password: ''
  });
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<Field, string>>>({});
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  const [alreadySetUp, setAlreadySetUp] = useState(false);

  // After each step change or server error: focus the first field with a problem, or else the
  // step's heading, so screen readers announce where the person is.
  const headingRef = useRef<HTMLHeadingElement>(null);
  const counterId = useId();
  const titleId = useId();
  const fields = useRef<HTMLDivElement>(null);
  const [focusRequest, setFocusRequest] = useState(0);
  useEffect(() => {
    if (focusRequest > 0 && !focusFirstInvalid(fields.current)) headingRef.current?.focus();
  }, [focusRequest]);

  function goTo(nextStep: number) {
    setStep(nextStep);
    setFocusRequest(request => request + 1);
  }

  const complete = useMutation({
    mutationFn: (request: SetupRequest) => accountsApi.completeSetup(request),
    onSuccess: async (_response, request) => {
      queryClient.setQueryData<SetupStatus>(setupQueryKey, {
        needsSetup: false,
        orgName: request.orgName,
        orgLogo: null
      });
      clearAccountData(queryClient);
      await router.navigate({to: '/', replace: true});
      toast('positive', `${request.orgName} is ready. Invite your colleagues from Admin.`);
    },
    onError: error => {
      const problem = problemOf(error);
      const errors: Partial<Record<Field, string>> = {};
      switch (problem?.code) {
        case 'setup_completed':
          queryClient.setQueryData<SetupStatus>(setupQueryKey, {
            needsSetup: false,
            orgName: null,
            orgLogo: null
          });
          setAlreadySetUp(true);
          return;
        case 'invalid_setup_token':
          errors.setupToken =
            'This setup token isn’t right. Copy it again from the server log, or print a new ' +
            'one.';
          break;
        case 'weak_password':
          errors.password = weakPasswordMessage(problem);
          break;
        case 'validation_failed':
          for (const [serverField, message] of Object.entries(problem.fieldErrors)) {
            const field = fieldOf(serverField);
            if (field) errors[field] = message;
          }
          break;
      }
      const fields = Object.keys(errors) as Field[];
      setFieldErrors(errors);
      if (fields.length > 0) {
        // Back to the first step with a problem; its fields say what to fix.
        goTo(Math.min(...fields.map(stepOf)));
      } else {
        setFailure(previous => ({id: (previous?.id ?? 0) + 1, message: errorMessage(error)}));
      }
    }
  });

  function update(field: Field) {
    return (value: string) => {
      setValues(previous => ({...previous, [field]: value}));
      setFieldErrors(({[field]: _cleared, ...rest}) => rest);
    };
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    if (step < STEPS.length - 1) {
      goTo(step + 1);
      return;
    }
    complete.mutate({
      setupToken: values.setupToken.trim(),
      orgName: values.orgName.trim(),
      owner: {
        displayName: values.displayName.trim(),
        email: values.email.trim(),
        password: values.password
      },
      client: 'web'
    });
  }

  if (alreadySetUp) {
    return (
      <AuthLayout
        title="Set up Beacon"
        heading="Beacon is already set up"
        intro={
          'Someone finished setting up this server a moment ago. Sign in with your account, or ' +
          'ask the owner for an invite.'
        }>
        <ButtonGroup>
          <LinkButton href="/sign-in" variant="accent">
            Go to sign in
          </LinkButton>
        </ButtonGroup>
      </AuthLayout>
    );
  }

  const current = STEPS[step] ?? STEPS[0]!;
  const isLastStep = step === STEPS.length - 1;
  return (
    <AuthLayout title="Set up Beacon" heading="Set up Beacon" isWide>
      <div>
        {/* The heading's name includes the counter, so it's hidden here to be read only once. */}
        <p id={counterId} aria-hidden="true" className={stepCounter}>
          {`Step ${step + 1} of ${STEPS.length}`}
        </p>
        <h2
          ref={headingRef}
          tabIndex={-1}
          aria-labelledby={`${counterId} ${titleId}`}
          className={stepHeading}>
          <span id={titleId}>{current.heading}</span>
        </h2>
        <p className={stepDescription}>{current.description}</p>
      </div>
      {failure && (
        <InlineAlert key={failure.id} variant="negative" autoFocus>
          <Content>{failure.message}</Content>
        </InlineAlert>
      )}
      <div ref={fields}>
        <Form key={step} onSubmit={submit} validationErrors={fieldErrors}>
          {step === 0 && (
            <TextField
              label="Setup token"
              name="setupToken"
              autoComplete="off"
              isRequired
              value={values.setupToken}
              onChange={update('setupToken')}
              validate={required('Enter the setup token from the server log.')}
            />
          )}
          {step === 1 && (
            <TextField
              label="Organisation name"
              name="orgName"
              autoComplete="organization"
              isRequired
              value={values.orgName}
              onChange={update('orgName')}
              validate={required('Enter your organisation’s name.')}
            />
          )}
          {step === 2 && (
            <>
              <TextField
                label="Full name"
                name="displayName"
                autoComplete="name"
                isRequired
                value={values.displayName}
                onChange={update('displayName')}
                validate={required('Enter your name.')}
              />
              <TextField
                label="Work email"
                name="email"
                type="email"
                autoComplete="username"
                isRequired
                value={values.email}
                onChange={update('email')}
                validate={emailError}
              />
              <TextField
                label="Password"
                name="password"
                type="password"
                autoComplete="new-password"
                isRequired
                description={PASSWORD_RULES}
                value={values.password}
                onChange={update('password')}
                validate={password => newPasswordError(password, values.email)}
              />
            </>
          )}
          <ButtonGroup>
            {step > 0 && (
              <Button variant="secondary" onPress={() => goTo(step - 1)}>
                Back
              </Button>
            )}
            <Button type="submit" variant="accent" isPending={complete.isPending}>
              {isLastStep ? 'Create organisation' : 'Continue'}
            </Button>
          </ButtonGroup>
        </Form>
      </div>
    </AuthLayout>
  );
}
