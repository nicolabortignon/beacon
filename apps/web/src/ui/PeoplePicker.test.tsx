import type {UserSummary} from '@beacon/core';
import {act, screen, waitFor, within} from '@testing-library/react';
import {useState} from 'react';
import {describe, expect, it, vi} from 'vitest';
import {directorySearch} from '../lib/people';
import {lastAnnouncement} from '../test/announcements';
import {admin, colleagues, member, owner, summaryOf} from '../test/fixtures';
import {json, type MockRoutes, problem} from '../test/mockApi';
import {renderComponent} from '../test/renderComponent';
import {PeoplePicker, type PeoplePickerProps} from './PeoplePicker';

const DIRECTORY = 'GET /api/v1/users';

/** The directory: everyone whose name contains what's typed. */
const directory: MockRoutes = {
  [DIRECTORY]: ({url}) => {
    const q = (url.searchParams.get('q') ?? '').toLowerCase();
    const everyone = [summaryOf(owner), summaryOf(admin), summaryOf(member), ...colleagues(2)];
    return json({
      items: everyone.filter(person => person.displayName.toLowerCase().includes(q)),
      nextCursor: null
    });
  }
};

type Props = Partial<PeoplePickerProps> & {initial?: UserSummary[]};

/** A picker whose caller keeps who's chosen, as the dialogs do, starting with `initial`. */
function Picker({initial = [], ...props}: Props) {
  const [selected, setSelected] = useState<UserSummary[]>(initial);
  return (
    <PeoplePicker
      label="Find people"
      selectedLabel="People chosen"
      selected={selected}
      onSelectedChange={setSelected}
      search={directorySearch}
      {...props}
    />
  );
}

function renderPicker(props: Props = {}, routes = directory) {
  return renderComponent(<Picker {...props} />, {routes});
}

const field = () => screen.getByRole('searchbox', {name: 'Find people'});
const matches = () => screen.getByRole('grid', {name: 'Matching people'});
const chosen = (count: number) => screen.getByRole('grid', {name: `People chosen (${count})`});
const offered = () => within(matches()).queryAllByRole('row').map(row => row.textContent);

describe('PeoplePicker', () => {
  it('offers the people matching what’s typed, with their role, and says how many', async () => {
    const {user, api} = renderPicker();

    expect(within(matches()).getByText('Matches appear here as you type.')).toBeDefined();
    await user.type(field(), 'ri');

    const row = await within(matches()).findByRole('row', {name: /Priya Raman/});
    expect(within(row).getByText('People Partner · People')).toBeDefined();
    await waitFor(() => expect(lastAnnouncement()).toBe('1 person found.'));
    const search = api.calls(DIRECTORY).at(-1)?.url.searchParams;
    expect(search?.get('q')).toBe('ri');
    expect(search?.get('limit')).toBe('10');
  });

  it('chooses with a click, empties the field and says who was added', async () => {
    const {user} = renderPicker();

    await user.type(field(), 'theo');
    await user.click(await within(matches()).findByText('Theo Mensah'));

    expect(within(chosen(1)).getByRole('row', {name: 'Theo Mensah'})).toBeDefined();
    expect((field() as HTMLInputElement).value).toBe('');
    await waitFor(() => expect(lastAnnouncement()).toBe('Added Theo Mensah.'));
  });

  it('chooses the first match with Enter', async () => {
    const {user} = renderPicker();

    await user.type(field(), 'colleague');
    await within(matches()).findByRole('row', {name: /Colleague 100/});
    await user.keyboard('{Enter}');

    expect(within(chosen(1)).getByRole('row', {name: 'Colleague 100'})).toBeDefined();
  });

  it('moves from the field to the matches with Tab, and back with Shift+Tab', async () => {
    const {user} = renderPicker();

    await user.type(field(), 'theo');
    const row = await within(matches()).findByRole('row', {name: /Theo Mensah/});
    await user.tab();
    expect(row.contains(document.activeElement)).toBe(true);
    await user.keyboard('{Enter}');
    expect(within(chosen(1)).getByRole('row', {name: 'Theo Mensah'})).toBeDefined();

    await user.tab({shift: true});
    expect(document.activeElement).toBe(field());
  });

  it('leaves out the people excluded and anyone chosen already', async () => {
    const {user} = renderPicker({exclude: [owner.id], initial: [summaryOf(admin)]});

    await user.type(field(), 'a');

    await waitFor(() => expect(offered()).toContainEqual(expect.stringContaining('Theo Mensah')));
    expect(offered()).not.toContainEqual(expect.stringContaining('Maya Lindqvist'));
    expect(offered()).not.toContainEqual(expect.stringContaining('Priya Raman'));
  });

  it('removes a chosen person with Delete and says so', async () => {
    const onSelectedChange = vi.fn();
    const {user} = renderPicker({
      selected: [summaryOf(admin), summaryOf(member)],
      onSelectedChange
    });

    const tag = within(chosen(2)).getByRole('row', {name: 'Priya Raman'});
    act(() => tag.focus());
    await user.keyboard('{Delete}');

    expect(onSelectedChange).toHaveBeenCalledWith([summaryOf(member)]);
    await waitFor(() => expect(lastAnnouncement()).toBe('Removed Priya Raman.'));
  });

  it('stops offering people once the most are chosen', async () => {
    const {user} = renderPicker({maxSelected: 1});

    await user.type(field(), 'theo');
    await user.click(await within(matches()).findByText('Theo Mensah'));

    expect(within(chosen(1)).getByRole('row', {name: 'Theo Mensah'})).toBeDefined();
    expect((field() as HTMLInputElement).disabled).toBe(true);
  });

  it('lets nothing be typed, chosen or removed while disabled', async () => {
    const onSelectedChange = vi.fn();
    /** The picker, disabled once "Send" is pressed, as a dialog does while it sends. */
    function Sending() {
      const [isSending, setSending] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setSending(true)}>
            Send
          </button>
          <Picker
            selected={[summaryOf(admin)]}
            onSelectedChange={onSelectedChange}
            isDisabled={isSending}
          />
        </>
      );
    }
    const {user} = renderComponent(<Sending />, {routes: directory});
    await user.type(field(), 'theo');
    await within(matches()).findByRole('row', {name: /Theo Mensah/});

    await user.click(screen.getByRole('button', {name: 'Send'}));

    expect((field() as HTMLInputElement).disabled).toBe(true);
    const match = within(matches()).getByRole('row', {name: /Theo Mensah/});
    expect(match.getAttribute('aria-disabled')).toBe('true');
    await user.click(within(match).getByText('Theo Mensah'));
    const tag = within(chosen(1)).getByRole('row', {name: 'Priya Raman'});
    expect(tag.getAttribute('aria-disabled')).toBe('true');
    await user.click(within(tag).getByRole('button'));
    expect(onSelectedChange).not.toHaveBeenCalled();
  });

  it('shows S2’s spinner while it searches', async () => {
    let answer: ((response: Response) => void) | undefined;
    const {user} = renderPicker({}, {
      [DIRECTORY]: () => new Promise<Response>(resolve => (answer = resolve))
    });

    await user.type(field(), 'theo');
    await waitFor(() => expect(answer).toBeDefined());

    expect(within(matches()).getByRole('progressbar', {name: 'Loading…'})).toBeDefined();
    answer?.(json({items: [summaryOf(member)], nextCursor: null}));
    expect(await within(matches()).findByRole('row', {name: /Theo Mensah/})).toBeDefined();
    expect(within(matches()).queryByRole('progressbar')).toBeNull();
  });

  it('says when no one matches', async () => {
    const {user} = renderPicker();

    await user.type(field(), 'zoe');

    expect(await within(matches()).findByText('No one else matches “zoe”.')).toBeDefined();
    await waitFor(() => expect(lastAnnouncement()).toBe('No one else matches “zoe”.'));
  });

  it('says when people couldn’t be searched', async () => {
    const {user} = renderPicker({}, {[DIRECTORY]: () => problem(503, 'busy')});

    await user.type(field(), 'theo');

    const failure = 'Beacon ran into a problem. Try again in a moment.';
    expect(await within(matches()).findByText(failure)).toBeDefined();
    await waitFor(() => expect(lastAnnouncement()).toBe(failure));
  });

  it('searches through the caller’s own search', async () => {
    const search = vi.fn((q: string) => ({
      queryKey: ['test', 'people', q],
      queryFn: async () => [summaryOf(member)]
    }));
    const {user, api} = renderPicker({search});

    await user.type(field(), 'eng');

    expect(await within(matches()).findByRole('row', {name: /Theo Mensah/})).toBeDefined();
    expect(search).toHaveBeenCalledWith('eng');
    expect(api.calls(DIRECTORY)).toHaveLength(0);
  });

  it('shows the caller’s help text and error', () => {
    renderPicker({
      description: 'You can add up to 50 people at a time.',
      errorMessage: 'Some of these people can’t be added.'
    });

    expect(screen.getByText('You can add up to 50 people at a time.')).toBeDefined();
    expect(screen.getByText('Some of these people can’t be added.')).toBeDefined();
  });
});
