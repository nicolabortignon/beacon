import {Provider} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode} from 'react';
import {DocumentTitle} from './DocumentTitle';
import {PageHeading} from './PageHeading';
import {VersionFooter} from './VersionFooter';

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

const card = style<{isWide: boolean}>({
  display: 'flex',
  flexDirection: 'column',
  gap: 24,
  width: 'full',
  maxWidth: {
    default: 400,
    isWide: 480
  },
  padding: 32,
  boxSizing: 'border-box',
  borderRadius: 'lg'
});

const wordmark = style({font: 'title-lg', color: 'heading'});

const heading = style({font: 'heading', color: 'heading', margin: 0});

const intro = style({font: 'body', color: 'body', margin: 0});

interface AuthLayoutProps {
  /** Page name for the document title. */
  title: string;
  heading: ReactNode;
  /** A sentence under the heading. */
  intro?: ReactNode;
  /** A wider card, for longer forms. */
  isWide?: boolean;
  children?: ReactNode;
}

/**
 * Pages outside the app frame (sign-in, setup, invites): one card in the main landmark with the
 * wordmark and the page heading, and the server version underneath.
 */
export function AuthLayout({
  title,
  heading: headingText,
  intro: introText,
  isWide = false,
  children
}: AuthLayoutProps) {
  return (
    <div className={page}>
      <DocumentTitle page={title} />
      <Provider background="layer-2" elementType="main" styles={card({isWide})}>
        <span className={wordmark}>Beacon</span>
        <PageHeading styles={heading}>{headingText}</PageHeading>
        {introText && <p className={intro}>{introText}</p>}
        {children}
      </Provider>
      <VersionFooter />
    </div>
  );
}
