import type {
  CommentResult,
  GroupResult,
  GroupRole,
  PersonResult,
  PostResult,
  SearchResult
} from '@beacon/core';
import {focusRing, style} from '@react-spectrum/s2/style' with {type: 'macro'};
import type {ReactNode} from 'react';
import {Link} from 'react-aria-components';
import {PRIVACY_LABELS} from '../groups/privacy';
import {formatDateTime, formatRelativeTime, plural} from '../lib/format';
import {groupHref, personHref, postHref} from '../lib/links';
import {roleLine} from '../lib/people';
import {metadata} from '../posts/RelativeTime';
import {measure} from '../ui/layout' with {type: 'macro'};
import {HighlightedText} from './HighlightedText';

export const resultList = style({
  listStyleType: 'none',
  margin: 0,
  padding: 0,
  display: 'flex',
  flexDirection: 'column'
});

const item = style({
  display: 'flex',
  flexDirection: 'column',
  gap: 4,
  paddingY: 12,
  borderBottomWidth: 1,
  borderStyle: 'solid',
  borderColor: 'gray-200',
  borderTopWidth: 0,
  borderStartWidth: 0,
  borderEndWidth: 0
});

// The one link of each result: its name, or what it is and where.
const titleLink = style({
  ...focusRing(),
  borderRadius: 'sm',
  font: 'title',
  color: {default: 'neutral', forcedColors: 'LinkText'},
  textDecoration: {default: 'none', isHovered: 'underline', isFocusVisible: 'underline'},
  overflowWrap: 'anywhere',
  width: 'fit'
});

// Role lines, descriptions and excerpts, at a readable length however wide the results run.
const detail = style({
  font: 'body-sm',
  color: 'body',
  margin: 0,
  overflowWrap: 'anywhere',
  ...measure()
});

const metaRow = style({display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 4});

const ROLE_LABELS: Record<GroupRole, string> = {
  admin: 'You’re an admin',
  moderator: 'You’re a moderator',
  member: 'You’re a member'
};

/** One search result: a person, group, post or comment, linking to where it lives. */
export function SearchResultItem({result}: {result: SearchResult}) {
  switch (result.type) {
    case 'person':
      return <PersonItem result={result} />;
    case 'group':
      return <GroupItem result={result} />;
    case 'post':
      return <PostItem result={result} />;
    case 'comment':
      return <CommentItem result={result} />;
  }
}

function Item({children}: {children: ReactNode}) {
  return <li className={item}>{children}</li>;
}

/** Metadata pieces, in Geist Mono, separated by dots that screen readers skip. */
function Metadata({children}: {children: ReactNode[]}) {
  const pieces = children.filter(Boolean);
  if (pieces.length === 0) return null;
  return (
    <div className={metaRow}>
      {pieces.map((piece, index) => (
        <span key={index} className={metaRow}>
          {index > 0 && (
            <span aria-hidden="true" className={metadata}>
              ·
            </span>
          )}
          <span className={metadata}>{piece}</span>
        </span>
      ))}
    </div>
  );
}

/** When something was written: relative, with the date and time on hover. */
function WrittenAt({iso}: {iso: string}) {
  return (
    <time dateTime={iso} title={formatDateTime(iso)}>
      {formatRelativeTime(iso)}
    </time>
  );
}

export function PersonItem({result}: {result: PersonResult}) {
  const role = roleLine(result.person);
  return (
    <Item>
      <Link href={personHref(result.person.id)} className={renderProps => titleLink(renderProps)}>
        <HighlightedText value={result.name} />
      </Link>
      {role && <p className={detail}>{role}</p>}
    </Item>
  );
}

export function GroupItem({result}: {result: GroupResult}) {
  const {group} = result;
  return (
    <Item>
      <Link href={groupHref(group.id)} className={renderProps => titleLink(renderProps)}>
        <HighlightedText value={result.name} />
      </Link>
      <Metadata>
        {[
          `${PRIVACY_LABELS[group.privacy]} group`,
          plural(group.memberCount, 'member', 'members'),
          group.viewerRole ? ROLE_LABELS[group.viewerRole] : null,
          group.archivedAt ? 'Archived' : null
        ]}
      </Metadata>
      {result.description && (
        <p className={detail} dir="auto">
          <HighlightedText value={result.description} />
        </p>
      )}
    </Item>
  );
}

export function PostItem({result}: {result: PostResult}) {
  const {post} = result;
  return (
    <Item>
      <Link href={postHref(post.id)} className={renderProps => titleLink(renderProps)}>
        {`Post by ${post.author.displayName} in ${post.group.name}`}
      </Link>
      <p className={detail} dir="auto">
        <HighlightedText value={result.snippet} />
      </p>
      <Metadata>{[<WrittenAt key="at" iso={post.createdAt} />, post.editedAt ? 'Edited' : null]}</Metadata>
    </Item>
  );
}

/** A comment links to its post: the post page shows its comments. */
export function CommentItem({result}: {result: CommentResult}) {
  const {comment} = result;
  const what = comment.parentId ? 'Reply' : 'Comment';
  return (
    <Item>
      <Link href={postHref(comment.postId)} className={renderProps => titleLink(renderProps)}>
        {`${what} by ${comment.author.displayName} on a post in ${comment.group.name}`}
      </Link>
      <p className={detail} dir="auto">
        <HighlightedText value={result.snippet} />
      </p>
      <Metadata>
        {[<WrittenAt key="at" iso={comment.createdAt} />, comment.editedAt ? 'Edited' : null]}
      </Metadata>
    </Item>
  );
}
