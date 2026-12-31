import {Button, Form, Provider, TextField} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {FormEvent} from 'react';
import {PageHeading} from '../app/PageHeading';
import {VersionFooter} from '../app/VersionFooter';

const page = style({
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 24,
  minHeight: 'screen',
  padding: 16,
  boxSizing: 'border-box'
});

const card = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 24,
  width: 'full',
  maxWidth: 400,
  padding: 32,
  boxSizing: 'border-box',
  borderRadius: 'lg'
});

const wordmark = style({font: 'title-lg', color: 'heading'});

const heading = style({font: 'heading', color: 'heading', margin: 0});

/**
 * Sign-in isn't connected to the server yet. Submission is always cancelled so the browser never
 * sends the form itself, which would put the password in the URL.
 */
function cancelSubmission(event: FormEvent<HTMLFormElement>) {
  event.preventDefault();
}

export function SignInPage() {
  return (
    <div className={page}>
      <title>Sign in · Beacon</title>
      <Provider background="layer-2" elementType="main" styles={card}>
        <span className={wordmark}>Beacon</span>
        <PageHeading styles={heading}>Sign in</PageHeading>
        <Form onSubmit={cancelSubmission}>
          <TextField label="Email" name="email" type="email" autoComplete="username" />
          <TextField
            label="Password"
            name="password"
            type="password"
            autoComplete="current-password"
          />
          <Button type="submit" variant="accent">
            Sign in
          </Button>
        </Form>
      </Provider>
      <VersionFooter />
    </div>
  );
}
