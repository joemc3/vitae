import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AppLayout } from '@/layouts/app-layout';
import { DraftsProvider, useDrafts } from '@/contexts/drafts-context';
import { ChatsProvider, useChats } from '@/contexts/chats-context';
import { setText } from '@/components/page-editor/draft';

const logout = vi.fn();
let formsUnsaved = false;
vi.mock('@/contexts/auth-context', () => ({ useAuth: () => ({ user: { email: 'a@example.com' }, logout }) }));
vi.mock('@/contexts/profile-forms-context', () => ({ useProfileForms: () => ({ hasUnsaved: formsUnsaved }) }));

let type: (text: string) => void = () => {};
let typeInSite: (text: string) => void = () => {};
function Typer() {
  const d = useDrafts();
  type = (text) =>
    d.edit('resume:r1', { content: { summary: 'Hello' }, revision: 1 }, (s) => setText(s, ['summary'], text, { time: 0 }));
  typeInSite = (text) =>
    d.edit('site:s1', { content: { basics: { name: 'Ines' } }, revision: 1 }, (s) => setText(s, ['basics.name'], text, { time: 0 }));
  return null;
}

function open(at = '/') {
  render(
    <DraftsProvider personId="p1">
      <ChatsProvider personId="p1">
        <MemoryRouter initialEntries={[at]}>
          <Typer />
          <AppLayout />
        </MemoryRouter>
      </ChatsProvider>
    </DraftsProvider>
  );
}
const logOut = () => fireEvent.click(screen.getAllByRole('button', { name: 'Log out' })[0]);

beforeEach(() => {
  logout.mockReset();
  formsUnsaved = false;
});

describe('the question at Log out', () => {
  it('logs out at once when nothing is unsaved, also a draft that is back to what is stored', () => {
    open();
    act(() => type('Hello'));
    logOut();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('says it is a resume when it is a resume, and goes on only when told to', () => {
    open();
    act(() => type('Hello there'));
    logOut();
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('You have changes to a resume that are not saved. Logging out throws them away.')).toBeInTheDocument();
    expect(logout).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Stay signed in' }));
    expect(logout).not.toHaveBeenCalled();
    logOut();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Log out and discard' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('says it is a site when it is a site, and names both when both have changes', () => {
    open();
    act(() => typeInSite('Ines Corrigan'));
    logOut();
    expect(screen.getByText('You have changes to a site that are not saved. Logging out throws them away.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Stay signed in' }));
    act(() => type('Hello there'));
    logOut();
    expect(screen.getByText('You have changes to a resume and a site that are not saved. Logging out throws them away.')).toBeInTheDocument();
  });

  it('says it is a Profile form when it is one', () => {
    formsUnsaved = true;
    open();
    logOut();
    expect(screen.getByText('You have text in a Profile form that is not saved. Logging out throws it away.')).toBeInTheDocument();
  });

  it('names both when both', () => {
    formsUnsaved = true;
    open();
    act(() => type('Hello there'));
    logOut();
    expect(
      screen.getByText('You have text in a Profile form and changes to a resume that are not saved. Logging out throws them away.')
    ).toBeInTheDocument();
  });
});

describe('the width of the column', () => {
  const column = () => document.querySelector('main > div') as HTMLElement;
  it('is wider on a resume\'s page only, where a panel stands beside the page', () => {
    open('/app/resumes/r1');
    expect(column().className).toContain('max-w-[1280px]');
  });
  it('is wider still on a site\'s page, where the page needs 768 px beside the panel', () => {
    open('/app/sites/s1');
    expect(column().className).toContain('max-w-[1536px]');
  });
  it('is the same on the other pages', () => {
    open('/app/resumes');
    expect(column().className).toContain('max-w-5xl');
  });
});

describe('a conversation', () => {
  let say: (box: string, asking?: string | null) => void = () => {};
  function Talker() {
    const c = useChats();
    say = (box, asking = null) => c.update('resume:r1', (x) => ({ ...x, box, asking }));
    return null;
  }
  const mount = () =>
    render(
      <DraftsProvider personId="p1">
        <ChatsProvider personId="p1">
          <MemoryRouter>
            <Talker />
            <AppLayout />
          </MemoryRouter>
        </ChatsProvider>
      </DraftsProvider>
    );

  it('with no message waiting is nothing unsaved: Log out does not ask', () => {
    mount();
    act(() => say(''));
    logOut();
    expect(logout).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('with a message that was not sent asks first, in words that fit', () => {
    mount();
    act(() => say('half a thought'));
    logOut();
    expect(logout).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog')).getByText(/You have a message you did not send\./)).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Log out and discard' }));
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('with a message on its way asks too', () => {
    mount();
    act(() => say('', 'Shorten it'));
    logOut();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });
});
