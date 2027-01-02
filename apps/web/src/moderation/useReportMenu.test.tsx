import type {ReportTarget} from '@beacon/core';
import {ActionMenu} from '@react-spectrum/s2';
import {screen, waitFor, within} from '@testing-library/react';
import type {UserEvent} from '@testing-library/user-event';
import {describe, expect, it} from 'vitest';
import {member, postId} from '../test/fixtures';
import {json, problem} from '../test/mockApi';
import {reportFixture} from '../test/reportFixtures';
import {renderComponent} from '../test/renderComponent';
import {useReportMenu} from './useReportMenu';

const REPORT_POST = 'POST /api/v1/posts/:id/report';
const post: ReportTarget = {kind: 'post', id: postId(1)};

/** Someone else's post with its actions menu, as PostCard has it. */
function Reportable() {
  const report = useReportMenu({target: post, authorId: member.id, contentLabel: 'post'});
  return (
    <>
      <ActionMenu aria-label="Actions for the post" onAction={key => void report.onAction(key)}>
        {report.items}
      </ActionMenu>
      {report.dialog}
    </>
  );
}

/** Resolves when `release` is called: a request still on its way. */
function held() {
  let release: () => void = () => {};
  const until = new Promise<void>(resolve => {
    release = resolve;
  });
  return {until, release};
}

async function openReport(user: UserEvent) {
  await user.click(screen.getByRole('button', {name: 'Actions for the post'}));
  await user.click(await screen.findByRole('menuitem', {name: 'Report…'}));
  return screen.findByRole('dialog', {name: 'Report this post?'});
}

/** Sends a report about the post, then closes its dialog with Escape before the answer. */
async function sendThenClose(user: UserEvent) {
  const dialog = await openReport(user);
  await user.click(within(dialog).getByRole('radio', {name: 'Spam'}));
  await user.click(within(dialog).getByRole('button', {name: 'Report'}));
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}

describe('useReportMenu', () => {
  it('shows a report still on its way in a dialog opened again, then says it was sent', async () => {
    const answer = held();
    const {user, api} = renderComponent(<Reportable />, {
      routes: {
        [REPORT_POST]: async () => {
          await answer.until;
          return json(reportFixture(1), {status: 201});
        }
      }
    });
    await sendThenClose(user);

    const again = await openReport(user);
    const send = within(again).getByRole('button', {name: 'Report'});
    await waitFor(() => expect(send.hasAttribute('data-pending')).toBe(true));
    answer.release();

    expect(await screen.findByText('Report sent')).toBeDefined();
    // Sent: the dialog opened again has nothing left to do.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls(REPORT_POST)).toHaveLength(1);
  });

  it('says a report wasn’t sent, and lets the dialog opened again send it', async () => {
    const answer = held();
    let failing = true;
    const {user, api} = renderComponent(<Reportable />, {
      routes: {
        [REPORT_POST]: async () => {
          if (!failing) return json(reportFixture(1), {status: 201});
          await answer.until;
          return problem(503, 'busy');
        }
      }
    });
    await sendThenClose(user);
    const again = await openReport(user);
    failing = false;
    answer.release();

    expect(
      await screen.findByText(
        'The report wasn’t sent. Beacon ran into a problem. Try again in a moment.'
      )
    ).toBeDefined();
    expect(screen.getByRole('dialog', {name: 'Report this post?'})).toBe(again);
    const send = within(again).getByRole('button', {name: 'Report'});
    await waitFor(() => expect(send.hasAttribute('data-pending')).toBe(false));
    await user.click(within(again).getByRole('radio', {name: 'Spam'}));
    await user.click(send);

    expect(await screen.findByText('Report sent')).toBeDefined();
    expect(api.calls(REPORT_POST)).toHaveLength(2);
  });
});
