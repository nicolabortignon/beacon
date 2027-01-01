import {ANNOUNCEMENT_LIMITS, type Post} from '@beacon/core';
import {
  Button,
  ButtonGroup,
  Content,
  Dialog,
  DialogContainer,
  Form,
  Heading,
  InlineAlert,
  MenuItem,
  Switch,
  Text,
  TextField
} from '@react-spectrum/s2';
import PublishIcon from '@react-spectrum/s2/icons/Publish';
import {style} from '@react-spectrum/s2/style' with {type: 'macro'};
import {useMutation, useQuery, useQueryClient} from '@tanstack/react-query';
import {useNavigate} from '@tanstack/react-router';
import {
  type FormEvent,
  type Key,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState
} from 'react';
import {focusFirstInvalid} from '../app/focusFirstInvalid';
import {
  announcementHref,
  announcementKeys,
  announcementsApi,
  pendingAnnouncementsQuery,
  storeAnnouncement,
  titleError
} from '../lib/announcements';
import {errorMessage} from '../lib/errors';
import {formatWait} from '../lib/format';
import {myGroupsQuery} from '../lib/groups';
import {problemOf} from '../lib/http';
import {useCurrentUser} from '../lib/session';
import {toast} from '../lib/toast';

const MAKE_ANNOUNCEMENT = 'make-announcement';

export interface AnnouncementMenu {
  /** Items for the post's menu: "Make an announcement…", when the reader may publish the post. */
  items: ReactElement[];
  /** Handles the menu's action if it's one of these items; false otherwise. */
  onAction: (key: Key) => boolean;
  /** The dialog, to render next to the menu. */
  dialog: ReactNode;
}

/**
 * Whether the reader may make `post` an announcement: it's their own, in the company group, and
 * the server says they may publish (`viewerCanPublish`, so the role rule stays on the server).
 * Nothing is asked of the server for anyone else's posts.
 */
function useMayPublish(post: Post): boolean {
  const user = useCurrentUser();
  const isOwn = user !== undefined && user.id === post.author.id;
  const isCompany =
    useQuery({
      ...myGroupsQuery,
      enabled: isOwn,
      select: groups => groups.items.some(group => group.id === post.group.id && group.isCompany)
    }).data ?? false;
  const canPublish =
    useQuery({
      ...pendingAnnouncementsQuery,
      enabled: isOwn && isCompany,
      // Home checks the pending list every minute; a post elsewhere needn't.
      refetchInterval: false,
      select: pending => pending.viewerCanPublish
    }).data ?? false;
  return isOwn && isCompany && canPublish;
}

/**
 * "Make an announcement" for a post's overflow menu (see PostCard.tsx): the reader's own posts in
 * the company group, for those who may publish. Its dialog asks for a title and whether everyone
 * should acknowledge it; once published, the announcement's report opens.
 */
export function useAnnouncementMenu(post: Post): AnnouncementMenu {
  const mayPublish = useMayPublish(post);
  const [isOpen, setOpen] = useState(false);
  return {
    items: mayPublish
      ? [
          <MenuItem key={MAKE_ANNOUNCEMENT} id={MAKE_ANNOUNCEMENT} textValue="Make an announcement">
            <PublishIcon />
            <Text slot="label">Make an announcement…</Text>
          </MenuItem>
        ]
      : [],
    onAction: key => {
      if (key !== MAKE_ANNOUNCEMENT) return false;
      setOpen(true);
      return true;
    },
    dialog: (
      <DialogContainer onDismiss={() => setOpen(false)}>
        {isOpen && <PublishDialog post={post} close={() => setOpen(false)} />}
      </DialogContainer>
    )
  };
}

const body = style({font: 'body', color: 'body', margin: 0});

// S2's Dialog renders its children several times, once per part of its layout, so the dialog's
// state lives here, in the component that renders the Dialog.
function PublishDialog({post, close}: {post: Post; close: () => void}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [requiresAcknowledgement, setRequiresAcknowledgement] = useState(true);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<{id: number; message: string} | null>(null);
  const fields = useRef<HTMLDivElement>(null);
  // Server errors on fields: focus the first one, so its message is read out.
  useEffect(() => {
    if (Object.keys(fieldErrors).length > 0) focusFirstInvalid(fields.current);
  }, [fieldErrors]);

  const publish = useMutation({
    mutationFn: () =>
      announcementsApi.publish({postId: post.id, title: title.trim(), requiresAcknowledgement}),
    onSuccess: announcement => {
      storeAnnouncement(queryClient, announcement);
      void queryClient.invalidateQueries({queryKey: announcementKeys.list()});
      void queryClient.invalidateQueries({queryKey: announcementKeys.pending()});
      close();
      toast('positive', 'Announcement published.');
      void navigate({href: announcementHref(announcement.id)});
    },
    onError: error => {
      const problem = problemOf(error);
      if (problem?.code === 'validation_failed') {
        const errors = problem.fieldErrorsIn(['title']);
        if (Object.keys(errors).length > 0) {
          setFieldErrors(errors);
          return;
        }
      }
      const {maxLive, publishesPerHour} = ANNOUNCEMENT_LIMITS;
      const wait = formatWait(problem?.retryAfterSeconds);
      const message = errorMessage(error, {
        announcement_exists:
          'This post is already an announcement. To publish it again, unpublish the current one first.',
        announcement_limit: `There are already ${maxLive} live announcements. End one before publishing another.`,
        rate_limited: `You can publish ${publishesPerHour} announcements an hour. Try again ${wait}.`,
        forbidden:
          'Only your organisation’s owners and admins can make announcements, from their own posts in the company group.',
        not_found: 'This post may have been deleted.'
      });
      setFailure(previous => ({id: (previous?.id ?? 0) + 1, message}));
    }
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFailure(null);
    publish.mutate();
  }

  return (
    <Dialog size="M">
      <Heading slot="title">Make an announcement</Heading>
      <Content>
        <div ref={fields} className={style({display: 'flex', flexDirection: 'column', gap: 16})}>
          <p className={body}>
            It will be pinned at the top of everyone’s home feed until they acknowledge it, or
            dismiss it if you don’t ask them to acknowledge.
          </p>
          {failure && (
            <InlineAlert key={failure.id} variant="negative" autoFocus>
              <Content>{failure.message}</Content>
            </InlineAlert>
          )}
          <Form onSubmit={submit} validationErrors={fieldErrors}>
            <TextField
              label="Title"
              name="title"
              isRequired
              autoFocus
              description="One line, up to 120 characters, shown on the banner."
              value={title}
              onChange={value => {
                setTitle(value);
                setFieldErrors({});
              }}
              validate={titleError}
            />
            <Switch isSelected={requiresAcknowledgement} onChange={setRequiresAcknowledgement}>
              Ask everyone to acknowledge
            </Switch>
          </Form>
          <p className={body}>
            {requiresAcknowledgement
              ? 'Everyone sees “Acknowledge”, and you can see who has and who hasn’t.'
              : 'Everyone sees “Dismiss” instead, and you can see who has dismissed it.'}
          </p>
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
          isPending={publish.isPending}
          onPress={() => fields.current?.querySelector('form')?.requestSubmit()}>
          Publish
        </Button>
      </ButtonGroup>
    </Dialog>
  );
}
