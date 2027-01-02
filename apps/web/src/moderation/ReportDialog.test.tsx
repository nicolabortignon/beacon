import {REPORT_REASON_OPTIONS, type ReportTarget} from '@beacon/core';
import {DialogContainer} from '@react-spectrum/s2';
import {screen, waitFor, within} from '@testing-library/react';
import {useState} from 'react';
import {describe, expect, it} from 'vitest';
import {commentId} from '../test/engagementFixtures';
import {postId} from '../test/fixtures';
import {json, type MockRoutes, problem, reportRoutes} from '../test/mockApi';
import {reportFixture} from '../test/reportFixtures';
import {renderComponent} from '../test/renderComponent';
import {type ReportContentLabel, ReportDialog} from './ReportDialog';

const REPORT_POST = 'POST /api/v1/posts/:id/report';
const post: ReportTarget = {kind: 'post', id: postId(1)};

/** The dialog as a menu opens it: in a DialogContainer, gone once it's closed. */
function Opened({target, contentLabel}: {target: ReportTarget; contentLabel: ReportContentLabel}) {
  const [isOpen, setOpen] = useState(true);
  return (
    <DialogContainer onDismiss={() => setOpen(false)}>
      {isOpen && (
        <ReportDialog target={target} contentLabel={contentLabel} onClose={() => setOpen(false)} />
      )}
    </DialogContainer>
  );
}

function renderDialog(
  {
    target = post,
    contentLabel = 'post',
    routes = reportRoutes()
  }: {target?: ReportTarget; contentLabel?: ReportContentLabel; routes?: MockRoutes} = {}
) {
  const rendered = renderComponent(<Opened target={target} contentLabel={contentLabel} />, {
    routes
  });
  const dialog = screen.getByRole('dialog');
  return {
    ...rendered,
    dialog,
    reasons: () => within(dialog).getByRole('radiogroup', {name: 'Why are you reporting this?'}),
    note: () => within(dialog).getByRole('textbox', {name: 'Add details (optional)'}),
    send: () => within(dialog).getByRole('button', {name: 'Report'})
  };
}

/** Resolves when `release` is called: a request still on its way. */
function held() {
  let release: () => void = () => {};
  const until = new Promise<void>(resolve => {
    release = resolve;
  });
  return {until, release};
}

describe('ReportDialog', () => {
  it('asks why, listing every reason with its line, and for optional details', () => {
    const {dialog, reasons, note} = renderDialog();

    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(screen.getByRole('dialog', {name: 'Report this post?'})).toBe(dialog);
    expect(within(reasons()).getAllByRole('radio').map(radio => radio.getAttribute('value'))).toEqual(
      REPORT_REASON_OPTIONS.map(option => option.value)
    );
    for (const {label, description} of REPORT_REASON_OPTIONS) {
      expect(within(reasons()).getByRole('radio', {name: label, description})).toBeDefined();
    }
    expect(note()).toBeDefined();
    expect(within(dialog).getByRole('button', {name: 'Cancel'})).toBeDefined();
  });

  it('names what is being reported', () => {
    renderDialog({target: {kind: 'comment', id: commentId(1)}, contentLabel: 'comment'});

    expect(screen.getByRole('dialog', {name: 'Report this comment?'})).toBeDefined();
  });

  it('asks for a reason before sending, and takes focus to the reasons', async () => {
    const {api, user, dialog, reasons, send} = renderDialog();

    await user.click(send());

    expect(await within(dialog).findByText('Choose a reason.')).toBeDefined();
    expect(document.activeElement).toBe(within(reasons()).getByRole('radio', {name: 'Spam'}));
    expect(reasons().getAttribute('aria-invalid')).toBe('true');
    expect(api.calls(REPORT_POST)).toHaveLength(0);

    await user.keyboard(' ');

    await waitFor(() => expect(within(dialog).queryByText('Choose a reason.')).toBeNull());
    expect(reasons().hasAttribute('aria-invalid')).toBe(false);
  });

  it('refuses a note the server would, in its words', async () => {
    const {api, user, dialog, reasons, note, send} = renderDialog();
    await user.click(within(reasons()).getByRole('radio', {name: 'Something else'}));

    await user.click(note());
    await user.paste('a'.repeat(501));
    await user.click(send());

    expect(await within(dialog).findByText('Use at most 500 characters.')).toBeDefined();
    expect(document.activeElement).toBe(note());

    await user.clear(note());
    await user.paste('Read this \u202Ebackwards');
    await user.click(send());

    expect(
      await within(dialog).findByText('Remove characters that change the direction of text.')
    ).toBeDefined();
    expect(api.calls(REPORT_POST)).toHaveLength(0);
  });

  it('sends the reason and the note as the server keeps it, then says it was sent', async () => {
    const {api, user, reasons, note, send} = renderDialog();

    await user.click(within(reasons()).getByRole('radio', {name: 'Harassment or bullying'}));
    await user.type(note(), '  Keeps happening in this thread  ');
    await user.click(send());

    expect(await screen.findByText('Report sent')).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(api.calls(REPORT_POST).map(call => [call.params.id, call.body])).toEqual([
      [postId(1), {reason: 'harassment', note: 'Keeps happening in this thread'}]
    ]);
  });

  it('leaves a blank note out', async () => {
    const {api, user, reasons, note, send} = renderDialog();

    await user.click(within(reasons()).getByRole('radio', {name: 'Spam'}));
    await user.type(note(), '   ');
    await user.click(send());

    await screen.findByText('Report sent');
    expect(api.calls(REPORT_POST)[0]?.body).toEqual({reason: 'spam'});
  });

  it('says so when the reader had already reported it', async () => {
    const {user, reasons, send} = renderDialog({
      routes: {[REPORT_POST]: () => json(reportFixture(1))}
    });

    await user.click(within(reasons()).getByRole('radio', {name: 'Spam'}));
    await user.click(send());

    expect(await screen.findByText('You’ve already reported this')).toBeDefined();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('Report sent')).toBeNull();
  });

  it('shows the report as on its way while it’s sent', async () => {
    const answer = held();
    const {user, reasons, send} = renderDialog({
      routes: {
        [REPORT_POST]: async () => {
          await answer.until;
          return json(reportFixture(1), {status: 201});
        }
      }
    });

    await user.click(within(reasons()).getByRole('radio', {name: 'Spam'}));
    await user.click(send());

    await waitFor(() => expect(send().hasAttribute('data-pending')).toBe(true));
    answer.release();
    await screen.findByText('Report sent');
  });

  it.each([
    {
      status: 404,
      answer: () => problem(404, 'not_found'),
      message: 'This is no longer available.'
    },
    {
      status: 429,
      answer: () => problem(429, 'rate_limited', {}, {'Retry-After': '1200'}),
      message: 'You can send 20 reports an hour. Try again in 20 minutes.'
    },
    {
      status: 503,
      answer: () => problem(503, 'busy'),
      message: 'Beacon ran into a problem. Try again in a moment.'
    }
  ])('explains a $status in an alert that takes focus, keeping the choice', async ({
    answer,
    message
  }) => {
    const {user, dialog, reasons, note, send} = renderDialog({routes: {[REPORT_POST]: answer}});

    await user.click(within(reasons()).getByRole('radio', {name: 'Hate'}));
    await user.type(note(), 'See the second line');
    await user.click(send());

    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toBe(message);
    await waitFor(() => expect(document.activeElement).toBe(alert));
    expect(
      (within(reasons()).getByRole('radio', {name: 'Hate'}) as HTMLInputElement).checked
    ).toBe(true);
    expect((note() as HTMLTextAreaElement).value).toBe('See the second line');
    expect(screen.queryByText('Report sent')).toBeNull();
  });

  it('says in a toast what became of a report the reader closed the dialog on', async () => {
    const answer = held();
    const {user, reasons, send} = renderDialog({
      routes: {
        [REPORT_POST]: async () => {
          await answer.until;
          return problem(404, 'not_found');
        }
      }
    });

    await user.click(within(reasons()).getByRole('radio', {name: 'Spam'}));
    await user.click(send());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    answer.release();

    expect(
      await screen.findByText('The report wasn’t sent. This is no longer available.')
    ).toBeDefined();
  });

  it('closes without sending, from Cancel or Escape', async () => {
    const first = renderDialog();
    await first.user.click(within(first.reasons()).getByRole('radio', {name: 'Spam'}));
    await first.user.click(within(first.dialog).getByRole('button', {name: 'Cancel'}));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(first.api.calls(REPORT_POST)).toHaveLength(0);
    first.unmount();

    const second = renderDialog();
    await second.user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(second.api.calls(REPORT_POST)).toHaveLength(0);
  });

  it('works from the keyboard alone', async () => {
    const {api, user, reasons, note, send} = renderDialog();

    await user.tab();
    expect(document.activeElement).toBe(within(reasons()).getByRole('radio', {name: 'Spam'}));
    await user.keyboard('{ArrowDown}');
    expect(
      (within(reasons()).getByRole('radio', {name: 'Harassment or bullying'}) as HTMLInputElement)
        .checked
    ).toBe(true);
    await user.tab();
    expect(document.activeElement).toBe(note());
    await user.keyboard('Every day');
    await user.tab();
    await user.tab();
    expect(document.activeElement).toBe(send());
    await user.keyboard('{Enter}');

    await screen.findByText('Report sent');
    expect(api.calls(REPORT_POST)[0]?.body).toEqual({reason: 'harassment', note: 'Every day'});
  });
});
