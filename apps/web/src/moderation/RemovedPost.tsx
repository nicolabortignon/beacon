import {ButtonGroup, Content, IllustratedMessage, LinkButton} from '@react-spectrum/s2';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useEffect, useState} from 'react';
import {DocumentTitle} from '../app/DocumentTitle';
import {PAGE_HEADING_ID, PageHeading} from '../app/PageHeading';
import {problemOf} from '../lib/http';

/** Whether loading a post failed because a moderator removed it (`410 content_removed`). */
export function isRemovedByModerator(error: unknown): boolean {
  const problem = problemOf(error);
  return problem?.status === 410 && problem.code === 'content_removed';
}

/**
 * A post's page once a moderator has removed the post, for those who could read it (everyone
 * else is told it isn't available). Text only: no Adobe illustrations (playbook §2.5).
 */
export function RemovedPost() {
  // After navigating here, the loading page's heading had focus (AppRoot puts it there), and this
  // heading replaces it: focus follows, so screen readers hear what became of the post.
  const [headingHadFocus] = useState(() => document.activeElement?.id === PAGE_HEADING_ID);
  useEffect(() => {
    if (headingHadFocus) document.getElementById(PAGE_HEADING_ID)?.focus();
  }, [headingHadFocus]);
  return (
    <div className={style({display: 'flex', flexGrow: 1, justifyContent: 'center', padding: 32})}>
      <DocumentTitle page="Post removed" />
      <IllustratedMessage>
        <PageHeading>Removed by a moderator</PageHeading>
        <Content>A moderator removed this post, so it’s no longer available.</Content>
        <ButtonGroup>
          <LinkButton href="/" variant="secondary">
            Go to Home
          </LinkButton>
        </ButtonGroup>
      </IllustratedMessage>
    </div>
  );
}
