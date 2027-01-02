//! Walks pulldown-cmark's events for a prepared post and builds, for each paragraph or heading, a
//! small tree of the same shape as the TypeScript parser's: text nodes are merged, links with a
//! disallowed destination disappear into their text, and mentions take the `@` before them.
//! Attachment images alone on a line of a paragraph become image blocks, splitting it.
//! Hashtags are then found in text outside links, exactly as in `@beacon/core`.

use std::borrow::Cow;
use std::collections::HashSet;
use std::ops::Range;

use pulldown_cmark::{Event, LinkType, Parser, Tag, TagEnd};
use uuid::Uuid;

use crate::chars::trim_white_space;
use crate::hashtag::scan_hashtags;
use crate::href::{is_misleading, web_href};
use crate::indent::{column_of, label_alone_end, nests_under_label, read_continuation_line};
use crate::prepare::{MARKER, Prepared, normalise, options, prepare};

/// Formatting nested deeper than this adds no structure: its content joins the level above. It
/// bounds recursion over the tree. markdown-it sets no limit for emphasis and strikethrough, so
/// `@beacon/core` applies the same one.
const MAX_GROUP_DEPTH: usize = 64;

/// markdown-it's `commonmark` preset nests block quotes, lists and list items at most this deep.
/// It hides what's inside the deepest ones and, after a list item there, the rest of the quote or
/// post around the list.
const MAX_BLOCK_DEPTH: usize = 20;

/// Mentions, hashtags, links and plain text of a post body, as `extract` returns them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Extracted {
    /// Unique mentioned users, in order of first appearance.
    pub mentions: Vec<Uuid>,
    /// Unique normalised tags (NFC, then lowercase), in order of first appearance.
    pub hashtags: Vec<String>,
    /// Unique `http(s)` link destinations outside code, in order of first appearance: explicit
    /// links, autolinks, bare URLs and images, which render as links. Mentions and `mailto:`
    /// links are left out. A post's link preview is for the first one.
    ///
    /// Each is exactly the `href` that `extractBeaconMarkdown` reports: percent-encoded, with a
    /// lowercase scheme and a host mapped as URL parsers map it (NFKC, lowercase) and converted to
    /// punycode (see `href.rs`).
    pub links: Vec<String>,
    /// What a reader sees: blocks, list items and line breaks separated by `\n`, trimmed. It's
    /// the text of [`blocks`](Self::blocks) joined by `\n`, then trimmed. Image blocks add nothing.
    pub plain_text: String,
    /// What a reader sees, block by block, in order: each paragraph, heading, tight list item and
    /// code block, wherever it is (block quotes and lists have no text of their own). For
    /// excerpts, which separate blocks and may treat headings differently. Image blocks aren't
    /// among them.
    pub blocks: Vec<Block>,
    /// Every image block, in order, repeats kept: an image whose destination is `attachment:`
    /// and a UUID, alone on a line of a paragraph (see `contracts/beacon-markdown/README.md`). The
    /// server checks that each places one of the post's own images, once.
    pub images: Vec<PlacedImage>,
    /// Whether block quotes, lists and list items nest 20 levels deep, counting each of them.
    /// The clients' markdown-it hides content in such a post, so the server rejects it. The other
    /// fields then describe the post as written, including what markdown-it would hide.
    pub too_deep: bool,
    /// The 1-based number of the first line, inside a block quote or list item, of a paragraph or
    /// heading (or a later line of a link definition, or a line after a label alone, `[label]:`
    /// with nothing after it, up to the one after the label) whose text, after its quote markers
    /// and 4 or more columns of whitespace, starts like a list item, block quote, fence, ATX
    /// heading or thematic break. A paragraph's first line counts only when nothing but quote markers and
    /// whitespace comes before its text, as after a link definition. Without a list item around,
    /// the line must miss at least two of the quotes. CommonMark, and this crate, read the line as
    /// text of the paragraph; markdown-it, in the clients, can end the paragraph there and show
    /// the line as code, then hide what follows or nest it differently. Either way the writer most
    /// likely meant a new block, so the server rejects such a post. `extractBeaconMarkdown` reports
    /// the same line as `ambiguousIndentLine`.
    pub ambiguous_indent_line: Option<u32>,
}

/// One block of what a reader sees (see [`Extracted::blocks`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Block {
    pub kind: BlockKind,
    /// Its text as in [`Extracted::plain_text`], line breaks as `\n`. Never empty, though it can
    /// be only whitespace.
    pub text: String,
}

/// An image block: one of the post's attachments, placed in its text.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PlacedImage {
    /// The attachment, from the destination `attachment:<uuid>`.
    pub attachment: Uuid,
    /// Its description as plain text, as the alt text of any image: formatting removed, code
    /// spans as their text, line breaks as spaces; then trimmed.
    pub alt: String,
}

/// What kind of block a [`Block`] is.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlockKind {
    /// An ATX (`# Title`) or setext heading.
    Heading,
    /// A paragraph, the text of a tight list item, or raw HTML shown as text.
    Paragraph,
    /// A fenced or indented code block: its lines as written.
    Code,
}

/// Extracts the mentions, hashtags and plain text of a Beacon Markdown post body, and whether its
/// blocks nest too deep to accept.
///
/// It follows `contracts/beacon-markdown/fixtures.json`, like `extractBeaconMarkdown` in
/// `@beacon/core`. It never panics, whatever the input.
///
/// ```
/// let post = "Thanks @[Ana](user:0190A1B2-C3D4-7E5F-8A9B-0C1D2E3F4A5B) for #Beacon!";
/// let extracted = beacon_content::extract(post);
/// assert_eq!(extracted.mentions[0].to_string(), "0190a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b");
/// assert_eq!(extracted.hashtags, ["beacon"]);
/// assert_eq!(extracted.plain_text, "Thanks @Ana for #Beacon!");
/// ```
pub fn extract(source: &str) -> Extracted {
    let normalised = normalise(source);
    let prepared = prepare(&normalised);
    // The ambiguous-indent check reads lines of `normalised` by their number in `prepared`.
    debug_assert_eq!(
        prepared.source.matches('\n').count(),
        normalised.matches('\n').count(),
        "preparing keeps every line"
    );
    let parser = Parser::new_ext(&prepared.source, options());
    // pulldown-cmark keeps the first definition of each label. It drops later ones, so every
    // label alone, `[label]:` with nothing after it, counts as a definition up to the next line.
    let mut definitions: Vec<Definition> = parser
        .reference_definitions()
        .iter()
        .map(|(_, definition)| Definition {
            span: definition.span.clone(),
            label: None,
        })
        .collect();
    definitions.extend(label_alone_spans(&prepared.source, &normalised));
    definitions.sort_unstable_by_key(|definition| definition.span.start);
    let mut extractor = Extractor::new(&prepared, &normalised, definitions);
    for (event, range) in parser.into_offset_iter() {
        extractor.event(event, range);
    }
    extractor.finish()
}

/// The bytes of the prepared source that a link definition spans, as the ambiguous-indent check
/// reads them.
struct Definition {
    span: Range<usize>,
    /// For a label alone (see [`label_alone_spans`]) that starts a list item or a paragraph after
    /// a blank line, the column of its `[` and the quote markers of its line: a block nested under
    /// it doesn't count (see [`nests_under_label`]). One that continues a paragraph, as a later
    /// definition can, may be lazy, less indented than its list item, where markdown-it measures
    /// the next line wrongly.
    label: Option<(usize, usize)>,
}

/// For each line of `normalised` that starts a label alone (see [`label_alone_end`]), the bytes of
/// `prepared` from its `[` to the end of the line after the label. Preparing keeps every line and
/// the block prefix before the `[`.
fn label_alone_spans(prepared: &str, normalised: &str) -> Vec<Definition> {
    let lines: Vec<&str> = normalised.split('\n').collect();
    let mut starts = vec![0];
    starts.extend(prepared.match_indices('\n').map(|(newline, _)| newline + 1));
    let line_end = |line: usize| starts.get(line + 1).map_or(prepared.len(), |next| next - 1);
    let mut spans = Vec::new();
    for open in 0..lines.len().min(starts.len()) {
        if let Some(label) = label_alone_end(&lines, open) {
            let last = (label.close + 1).min(starts.len() - 1);
            let first = lines[open].as_bytes();
            let starts_a_block = label.item
                || open == 0
                || lines[open - 1]
                    .bytes()
                    .all(|byte| matches!(byte, b' ' | b'\t' | b'>'));
            spans.push(Definition {
                span: (starts[open] + label.bracket).min(line_end(open))..line_end(last),
                label: starts_a_block.then(|| {
                    (
                        column_of(first, label.bracket),
                        read_continuation_line(first).quote_markers,
                    )
                }),
            });
        }
    }
    spans
}

struct Text {
    text: String,
    /// Sorted byte offsets of `#` and `@` characters written as escapes or character references.
    literal: Vec<usize>,
}

enum Node {
    Text(Text),
    /// Strong, emphasis or strikethrough: only the structure matters here.
    Group(Vec<Node>),
    /// A link with an allowed destination, or a bare URL: no hashtags inside. It holds its
    /// destination as `links` reports it when it's a web link, and `None` for `mailto:`.
    Link(Option<String>, Vec<Node>),
    Mention {
        user: Uuid,
        name: String,
    },
    Code(String),
    Break,
    /// An image with an `attachment:` destination at a paragraph's top level: an image block if
    /// it's alone on its line, or else its alt text (see [`place_images`]).
    Attachment {
        id: Uuid,
        alt: Text,
    },
}

enum Frame {
    Group(Vec<Node>),
    Link(Option<String>, Vec<Node>),
    Mention(Uuid, Vec<Node>),
    /// A link with a disallowed destination: its content takes its place.
    Unwrap(Vec<Node>),
}

/// Inline content of one paragraph, heading or tight list item.
#[derive(Default)]
struct Inline {
    root: Vec<Node>,
    frames: Vec<Frame>,
    /// Group frames on the stack, and group starts ignored past MAX_GROUP_DEPTH.
    groups: usize,
    ignored: usize,
    /// Whether the current line of `root`, after its last break, holds a link shown as its text,
    /// a mention with no name or an image other than an attachment image kept there. Each can
    /// leave nothing on the line, or only whitespace, yet no attachment image on it is alone (see
    /// [`Inline::append_sharing_line`]).
    line_shared: bool,
}

impl Inline {
    fn children(&mut self) -> &mut Vec<Node> {
        match self.frames.last_mut() {
            Some(
                Frame::Group(children)
                | Frame::Link(_, children)
                | Frame::Mention(_, children)
                | Frame::Unwrap(children),
            ) => children,
            None => &mut self.root,
        }
    }

    fn inside_link(&self) -> bool {
        self.frames
            .iter()
            .any(|frame| matches!(frame, Frame::Link(..) | Frame::Mention(..)))
    }

    fn push(&mut self, node: Node) {
        append(self.children(), node);
    }

    fn push_break(&mut self) {
        if self.frames.is_empty() {
            self.line_shared = false;
        }
        self.children().push(Node::Break);
    }

    /// Appends what a link shown as its text, a mention with no name or an image leaves: its text,
    /// or a link. markdown-it reads each of them as tokens of their own, so at the top level they
    /// share their lines with any attachment image, even when they show nothing or only
    /// whitespace: an attachment image on the line where they start, or later on the line where
    /// they end, is alt text.
    fn append_sharing_line(&mut self, nodes: impl IntoIterator<Item = Node>) {
        let top = self.frames.is_empty();
        if top && !self.line_shared {
            expand_line_attachments(&mut self.root);
        }
        let parent = self.children();
        for node in nodes {
            append(parent, node);
        }
        if top {
            self.line_shared = true;
        }
    }

    fn open_group(&mut self) {
        if self.groups >= MAX_GROUP_DEPTH {
            self.ignored += 1;
        } else {
            self.groups += 1;
            self.frames.push(Frame::Group(Vec::new()));
        }
    }

    fn close_group(&mut self) {
        if self.ignored > 0 {
            self.ignored -= 1;
        } else if matches!(self.frames.last(), Some(Frame::Group(_))) {
            self.close();
        }
    }

    fn close(&mut self) {
        let Some(frame) = self.frames.pop() else {
            return;
        };
        match frame {
            Frame::Group(children) => {
                self.groups = self.groups.saturating_sub(1);
                self.children().push(Node::Group(children));
            }
            Frame::Link(href, children) => self.children().push(Node::Link(href, children)),
            Frame::Mention(user, children) => {
                let mut name = String::new();
                plain_name(&children, &mut name);
                let name = trim_white_space(&name);
                if name.is_empty() {
                    // Not a mention, and `user:` isn't an allowed scheme: the link renders as its text.
                    self.append_sharing_line(children);
                    return;
                }
                let parent = self.children();
                // An attachment image right before a mention shares its line, so it's its alt
                // text, whose `@` can belong to the mention.
                expand_last_attachment(parent);
                // One unescaped `@` right before the link belongs to the mention.
                if let Some(Node::Text(last)) = parent.last_mut()
                    && last.text.ends_with('@')
                    && last.literal.last() != Some(&(last.text.len() - 1))
                {
                    last.text.pop();
                    if last.text.is_empty() {
                        parent.pop();
                    }
                }
                parent.push(Node::Mention {
                    user,
                    name: name.to_owned(),
                });
            }
            Frame::Unwrap(children) => self.append_sharing_line(children),
        }
    }
}

/// Appends a node, merging adjacent text nodes and dropping empty ones.
fn append(children: &mut Vec<Node>, node: Node) {
    match node {
        Node::Text(text) if text.text.is_empty() => {}
        Node::Text(text) => {
            if let Some(Node::Text(last)) = children.last_mut() {
                let offset = last.text.len();
                last.text.push_str(&text.text);
                last.literal
                    .extend(text.literal.iter().map(|index| index + offset));
            } else {
                children.push(Node::Text(text));
            }
        }
        node => children.push(node),
    }
}

/// Turns an attachment image at the end of `children` into its alt text, merged with the text
/// before it.
fn expand_last_attachment(children: &mut Vec<Node>) {
    if matches!(children.last(), Some(Node::Attachment { .. }))
        && let Some(Node::Attachment { alt, .. }) = children.pop()
    {
        append(children, Node::Text(alt));
    }
}

/// Turns every attachment image on the last line of `children`, after its last break, into its
/// alt text, merged with the text around it.
fn expand_line_attachments(children: &mut Vec<Node>) {
    let start = children
        .iter()
        .rposition(|node| matches!(node, Node::Break))
        .map_or(0, |index| index + 1);
    if !children[start..]
        .iter()
        .any(|node| matches!(node, Node::Attachment { .. }))
    {
        return;
    }
    let line: Vec<Node> = children.drain(start..).collect();
    for node in line {
        match node {
            Node::Attachment { alt, .. } => append(children, Node::Text(alt)),
            node => append(children, node),
        }
    }
}

/// A part of a paragraph once its image blocks are taken out (see [`place_images`]).
enum Part {
    Text(Vec<Node>),
    Image(PlacedImage),
}

/// Whether `node` is text of nothing but whitespace.
fn is_blank(node: &Node) -> bool {
    matches!(node, Node::Text(text) if trim_white_space(&text.text).is_empty())
}

/// The image block a line of a paragraph's top-level nodes is, if it's one attachment image and
/// nothing else but whitespace.
fn image_line(line: &[Node]) -> Option<PlacedImage> {
    let mut image = None;
    for node in line {
        match node {
            Node::Attachment { id, alt } if image.is_none() => {
                image = Some(PlacedImage {
                    attachment: *id,
                    alt: trim_white_space(&alt.text).to_owned(),
                });
            }
            node if is_blank(node) => {}
            _ => return None,
        }
    }
    image
}

/// Splits a paragraph's top-level nodes at its image blocks: attachment images alone on their
/// line, with nothing else between the line breaks around them but whitespace. The lines between
/// them become parts of their own, joined by their line breaks, and a part with only whitespace
/// goes. An attachment image that shares its line becomes its alt text again, merged with the text
/// around it. Without attachment images the nodes stay one part, as they are.
fn place_images(root: Vec<Node>) -> Vec<Part> {
    if !root
        .iter()
        .any(|node| matches!(node, Node::Attachment { .. }))
    {
        return vec![Part::Text(root)];
    }
    let mut parts = Vec::new();
    let mut part: Vec<Node> = Vec::new();
    let mut lines_in_part = 0;
    let mut line: Vec<Node> = Vec::new();
    let end_part = |part: &mut Vec<Node>, parts: &mut Vec<Part>| {
        let nodes = std::mem::take(part);
        if nodes
            .iter()
            .any(|node| !is_blank(node) && !matches!(node, Node::Break))
        {
            parts.push(Part::Text(nodes));
        }
    };
    let mut nodes = root.into_iter();
    loop {
        let next = nodes.next();
        match next {
            Some(Node::Break) | None => {}
            Some(node) => {
                line.push(node);
                continue;
            }
        }
        if let Some(image) = image_line(&line) {
            end_part(&mut part, &mut parts);
            parts.push(Part::Image(image));
            lines_in_part = 0;
            line.clear();
        } else {
            if lines_in_part > 0 {
                part.push(Node::Break);
            }
            for node in line.drain(..) {
                match node {
                    Node::Attachment { alt, .. } => append(&mut part, Node::Text(alt)),
                    node => append(&mut part, node),
                }
            }
            lines_in_part += 1;
        }
        if next.is_none() {
            break;
        }
    }
    end_part(&mut part, &mut parts);
    parts
}

/// A mention's name: plain text, with line breaks as spaces.
fn plain_name(nodes: &[Node], name: &mut String) {
    for node in nodes {
        match node {
            Node::Text(text) => name.push_str(&text.text),
            Node::Code(code) => name.push_str(code),
            Node::Break => name.push(' '),
            Node::Mention { name: inner, .. } => {
                name.push('@');
                name.push_str(inner);
            }
            Node::Group(children) | Node::Link(_, children) => plain_name(children, name),
            Node::Attachment { alt, .. } => name.push_str(&alt.text),
        }
    }
}

/// Offsets of the `#` and `@` characters in `text` that are literal: all of them for a character
/// reference, or the first character when it was backslash-escaped. pulldown-cmark starts a new
/// text event at each escaped character and gives each character reference its own event.
fn literal_offsets(source: &str, range: &Range<usize>, text: &str) -> Vec<usize> {
    let raw = source.get(range.clone()).unwrap_or_default();
    if raw != text {
        if !raw.starts_with('&') {
            return Vec::new();
        }
        return text
            .char_indices()
            .filter(|&(_, c)| c == '#' || c == '@')
            .map(|(index, _)| index)
            .collect();
    }
    let escaped = range.start > 0 && source.as_bytes()[range.start - 1] == b'\\';
    if escaped && (text.starts_with('#') || text.starts_with('@')) {
        vec![0]
    } else {
        Vec::new()
    }
}

/// Removes the markers `prepare` puts after neutralised `<` characters, moving literal offsets
/// to match.
fn without_markers(text: &str, literal: Vec<usize>) -> (String, Vec<usize>) {
    if !text.contains(MARKER) {
        return (text.to_owned(), literal);
    }
    let removed: Vec<usize> = text.match_indices(MARKER).map(|(index, _)| index).collect();
    let literal = literal
        .into_iter()
        .map(|index| index - removed.partition_point(|&at| at < index) * MARKER.len_utf8())
        .collect();
    (text.replace(MARKER, ""), literal)
}

enum Destination {
    Mention(Uuid),
    /// One of the post's attachments: an image there can be an image block, and a link to it
    /// renders as its text.
    Attachment(Uuid),
    Link,
    Unwrap,
}

/// `text` as a UUID when it's exactly in the 8-4-4-4-12 hexadecimal form, in any case.
fn shaped_uuid(text: &str) -> Option<Uuid> {
    let shaped = text.len() == 36
        && text.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        });
    if shaped {
        Uuid::parse_str(text).ok()
    } else {
        None
    }
}

/// Checks a link destination after CommonMark has decoded its escapes and character references.
/// ASCII-only case folding, as in the TypeScript parser's regular expressions. A web link whose
/// host URL parsers read differently renders as its text (see [`is_misleading`]).
fn classify(destination: &str) -> Destination {
    let bytes = destination.as_bytes();
    if bytes.len() == 41
        && bytes[..5].eq_ignore_ascii_case(b"user:")
        && let Some(user) = shaped_uuid(&destination[5..])
    {
        return Destination::Mention(user);
    }
    if bytes.len() == 47
        && bytes[..11].eq_ignore_ascii_case(b"attachment:")
        && let Some(attachment) = shaped_uuid(&destination[11..])
    {
        return Destination::Attachment(attachment);
    }
    let allowed = ["http:", "https:", "mailto:"].iter().any(|scheme| {
        bytes.len() >= scheme.len() && bytes[..scheme.len()].eq_ignore_ascii_case(scheme.as_bytes())
    });
    if allowed && !is_misleading(destination) {
        Destination::Link
    } else {
        Destination::Unwrap
    }
}

/// An image being read: everything inside it is its alt text.
struct Image {
    depth: usize,
    alt: Text,
    destination: String,
    inside_link: bool,
}

struct Extractor<'a> {
    source: &'a str,
    urls: &'a [(Range<usize>, String)],
    /// The first URL that may still be ahead, and the last one already added as a link.
    next_url: usize,
    added_url: Option<usize>,
    inline: Option<Inline>,
    image: Option<Image>,
    code: Option<String>,
    in_html_block: bool,
    in_heading: bool,
    /// Block quotes, lists and list items open around the current event.
    depth: usize,
    too_deep: bool,
    /// Block quotes and list items open around the current event.
    quotes: usize,
    items: usize,
    /// The normalised post's lines, which the prepared source has too.
    lines: Vec<&'a str>,
    /// A byte offset of the prepared source and how many newlines come before it.
    newlines_before: (usize, usize),
    /// The bytes of the prepared source spanned by inline events since the last block event.
    inline_span: Option<Range<usize>>,
    /// The link definitions, sorted by where they start, and the first not checked yet.
    definitions: Vec<Definition>,
    next_definition: usize,
    ambiguous_indent_line: Option<u32>,
    /// Every block so far, empty ones included.
    blocks: Vec<Block>,
    images: Vec<PlacedImage>,
    mentions: Vec<Uuid>,
    seen_mentions: HashSet<Uuid>,
    hashtags: Vec<String>,
    seen_hashtags: HashSet<String>,
    links: Vec<String>,
    seen_links: HashSet<String>,
}

impl<'a> Extractor<'a> {
    fn new(prepared: &'a Prepared, normalised: &'a str, definitions: Vec<Definition>) -> Self {
        Extractor {
            source: &prepared.source,
            urls: &prepared.urls,
            next_url: 0,
            added_url: None,
            inline: None,
            image: None,
            code: None,
            in_html_block: false,
            in_heading: false,
            depth: 0,
            too_deep: false,
            quotes: 0,
            items: 0,
            lines: normalised.split('\n').collect(),
            newlines_before: (0, 0),
            inline_span: None,
            definitions,
            next_definition: 0,
            ambiguous_indent_line: None,
            blocks: Vec::new(),
            images: Vec::new(),
            mentions: Vec::new(),
            seen_mentions: HashSet::new(),
            hashtags: Vec::new(),
            seen_hashtags: HashSet::new(),
            links: Vec::new(),
            seen_links: HashSet::new(),
        }
    }

    fn inline(&mut self) -> &mut Inline {
        self.inline.get_or_insert_with(Inline::default)
    }

    fn event(&mut self, event: Event<'_>, range: Range<usize>) {
        if self.is_inline(&event) {
            self.inline_span = Some(match self.inline_span.take() {
                Some(span) => span.start.min(range.start)..span.end.max(range.end),
                None => range.clone(),
            });
        } else {
            self.check_inline_span();
        }
        // Link definitions come before the event, or inside the block it ends, so the blocks
        // around them are the ones open now.
        self.check_definitions(if matches!(event, Event::End(_)) {
            range.end
        } else {
            range.start
        });
        match event {
            Event::Start(Tag::BlockQuote(_) | Tag::List(_) | Tag::Item) => {
                self.depth += 1;
                self.too_deep |= self.depth >= MAX_BLOCK_DEPTH;
            }
            Event::End(TagEnd::BlockQuote(_) | TagEnd::List(_) | TagEnd::Item) => {
                self.depth = self.depth.saturating_sub(1);
            }
            _ => {}
        }
        match event {
            Event::Start(Tag::BlockQuote(_)) => self.quotes += 1,
            Event::End(TagEnd::BlockQuote(_)) => self.quotes = self.quotes.saturating_sub(1),
            Event::Start(Tag::Item) => self.items += 1,
            Event::End(TagEnd::Item) => self.items = self.items.saturating_sub(1),
            _ => {}
        }
        if self.image.is_some() {
            self.image_event(event, range);
            return;
        }
        match event {
            Event::Start(tag) => self.start(tag),
            Event::End(tag) => self.end(tag),
            Event::Text(text) => self.text(&text, range),
            Event::Code(code) => {
                let (code, _) = without_markers(&self.restore_code(&code, &range), Vec::new());
                self.inline().children().push(Node::Code(code));
            }
            Event::InlineMath(text) | Event::DisplayMath(text) => self.push_text(&text, Vec::new()),
            Event::Html(html) | Event::InlineHtml(html) => self.raw_html(&html, &range),
            Event::SoftBreak | Event::HardBreak => self.inline().push_break(),
            Event::Rule => self.flush(),
            Event::FootnoteReference(_) | Event::TaskListMarker(_) => {}
        }
    }

    /// Whether `event` belongs to the inline content of a paragraph or heading.
    fn is_inline(&self, event: &Event<'_>) -> bool {
        match event {
            Event::Text(_) => self.code.is_none() && !self.in_html_block,
            Event::Code(_)
            | Event::InlineHtml(_)
            | Event::InlineMath(_)
            | Event::SoftBreak
            | Event::HardBreak
            | Event::FootnoteReference(_) => true,
            Event::Start(tag) => matches!(
                tag,
                Tag::Emphasis
                    | Tag::Strong
                    | Tag::Strikethrough
                    | Tag::Superscript
                    | Tag::Subscript
                    | Tag::Link { .. }
                    | Tag::Image { .. }
            ),
            Event::End(tag) => matches!(
                tag,
                TagEnd::Emphasis
                    | TagEnd::Strong
                    | TagEnd::Strikethrough
                    | TagEnd::Superscript
                    | TagEnd::Subscript
                    | TagEnd::Link
                    | TagEnd::Image
            ),
            _ => false,
        }
    }

    /// Checks the lines of the paragraph or heading whose inline content just ended: every line
    /// that starts inside its span (see [`Extracted::ambiguous_indent_line`]), and its first line
    /// when its text, not a marker, is what starts like a block. That happens after a link
    /// definition, which CommonMark reads as part of the paragraph.
    fn check_inline_span(&mut self) {
        let Some(span) = self.inline_span.take() else {
            return;
        };
        if self.quotes + self.items == 0 {
            return;
        }
        let bytes = self.source.as_bytes();
        let end = span.end.min(bytes.len());
        let first_start = bytes[..span.start]
            .iter()
            .rposition(|&byte| byte == b'\n')
            .map_or(0, |newline| newline + 1);
        let mut line_start = first_start;
        let mut line = self.line_of(first_start);
        loop {
            let Some(text) = self.lines.get(line).filter(|_| self.comes_first(line)) else {
                return;
            };
            let read = read_continuation_line(text.as_bytes());
            let counts = line_start > first_start || line_start + read.text_start == span.start;
            if counts && read.is_ambiguous(self.quotes, self.items) {
                self.flag(line);
                return;
            }
            let Some(newline) = (line_start..end.saturating_sub(1)).find(|&at| bytes[at] == b'\n')
            else {
                return;
            };
            line += 1;
            line_start = newline + 1;
        }
    }

    /// Checks the lines after the first of each link definition that starts before `before`, in
    /// the blocks open now (see [`Extracted::ambiguous_indent_line`]). CommonMark reads a
    /// definition as part of a paragraph while it parses blocks, so a destination or title on a
    /// later line continues that paragraph, and markdown-it can refuse it and show it as code.
    /// A label alone, `[label]:` with nothing after it, counts as a definition outside code
    /// blocks, whether it defines a label or not.
    fn check_definitions(&mut self, before: usize) {
        while let Some(definition) = self.definitions.get(self.next_definition)
            && definition.span.start < before
        {
            let (span, label) = (definition.span.clone(), definition.label);
            self.next_definition += 1;
            if self.quotes + self.items == 0 || self.code.is_some() {
                continue;
            }
            let mut line = self.line_of(span.start);
            let end = span.end.min(self.source.len());
            for offset in span.start..end {
                if self.source.as_bytes()[offset] != b'\n' || offset + 1 >= end {
                    continue;
                }
                line += 1;
                let Some(text) = self.lines.get(line).filter(|_| self.comes_first(line)) else {
                    break;
                };
                let text = text.as_bytes();
                let read = read_continuation_line(text);
                let nested = label.is_some_and(|(column, quote_markers)| {
                    nests_under_label(text, &read, column, quote_markers)
                });
                if read.is_ambiguous(self.quotes, self.items) && !nested {
                    self.flag(line);
                    break;
                }
            }
        }
    }

    /// Whether the 0-based `line` comes before every ambiguous line found so far. The checks run
    /// as the events come, not in the order of lines, and the first line is the one reported.
    fn comes_first(&self, line: usize) -> bool {
        self.ambiguous_indent_line
            .is_none_or(|found| u32::try_from(line + 1).is_ok_and(|line| line < found))
    }

    /// Records the 0-based `line` as ambiguous (see [`Self::comes_first`]).
    fn flag(&mut self, line: usize) {
        if self.comes_first(line) {
            self.ambiguous_indent_line = Some(u32::try_from(line + 1).unwrap_or(u32::MAX));
        }
    }

    /// The 0-based number of the line that holds `offset` of the prepared source. Offsets mostly
    /// grow from one call to the next, so the count goes on from the last one.
    fn line_of(&mut self, offset: usize) -> usize {
        let (mut from, mut newlines) = self.newlines_before;
        if offset < from {
            (from, newlines) = (0, 0);
        }
        newlines += self.source.as_bytes()[from..offset]
            .iter()
            .filter(|&&byte| byte == b'\n')
            .count();
        self.newlines_before = (offset, newlines);
        newlines
    }

    fn start(&mut self, tag: Tag<'_>) {
        match tag {
            Tag::Emphasis | Tag::Strong | Tag::Strikethrough | Tag::Superscript => {
                self.inline().open_group()
            }
            // markdown-it only strikes through `~~text~~`; a single tilde pair is literal text.
            Tag::Subscript => self.push_text("~", Vec::new()),
            Tag::Link {
                link_type,
                dest_url,
                ..
            } => {
                let inline = self.inline();
                let frame = if inline.inside_link() {
                    Frame::Unwrap(Vec::new())
                } else if link_type == LinkType::Email {
                    Frame::Link(None, Vec::new())
                } else {
                    match classify(&dest_url) {
                        Destination::Mention(user) => Frame::Mention(user, Vec::new()),
                        Destination::Link => Frame::Link(web_href(&dest_url), Vec::new()),
                        Destination::Attachment(_) | Destination::Unwrap => {
                            Frame::Unwrap(Vec::new())
                        }
                    }
                };
                inline.frames.push(frame);
            }
            Tag::Image { dest_url, .. } => {
                let inside_link = self.inline().inside_link();
                self.image = Some(Image {
                    depth: 1,
                    alt: Text {
                        text: String::new(),
                        literal: Vec::new(),
                    },
                    destination: dest_url.into_string(),
                    inside_link,
                });
            }
            Tag::CodeBlock(_) => {
                self.flush();
                self.code = Some(String::new());
            }
            Tag::HtmlBlock => {
                self.flush();
                self.in_html_block = true;
            }
            Tag::Heading { .. } => {
                self.flush();
                self.in_heading = true;
            }
            _ => self.flush(),
        }
    }

    fn end(&mut self, tag: TagEnd) {
        match tag {
            TagEnd::Emphasis | TagEnd::Strong | TagEnd::Strikethrough | TagEnd::Superscript => {
                self.inline().close_group();
            }
            TagEnd::Subscript => self.push_text("~", Vec::new()),
            TagEnd::Link => {
                if let Some(inline) = self.inline.as_mut()
                    && matches!(
                        inline.frames.last(),
                        Some(Frame::Link(..) | Frame::Mention(..) | Frame::Unwrap(_))
                    )
                {
                    inline.close();
                }
            }
            TagEnd::CodeBlock => {
                let mut code = self.code.take().unwrap_or_default();
                if code.ends_with('\n') {
                    code.pop();
                }
                self.push_block(BlockKind::Code, code);
            }
            TagEnd::HtmlBlock => {
                self.flush();
                self.in_html_block = false;
            }
            TagEnd::Heading(_) => {
                self.flush();
                self.in_heading = false;
            }
            _ => self.flush(),
        }
    }

    fn push_text(&mut self, text: &str, literal: Vec<usize>) {
        let (text, literal) = without_markers(text, literal);
        self.inline().push(Node::Text(Text { text, literal }));
    }

    fn text(&mut self, text: &str, range: Range<usize>) {
        if self.code.is_some() {
            let restored = without_markers(&self.restore_text(text, &range), Vec::new()).0;
            if let Some(code) = self.code.as_mut() {
                code.push_str(&restored);
            }
            return;
        }
        if self.in_html_block {
            // pulldown-cmark reports an HTML block's indentation as text; markdown-it drops it.
            return;
        }
        let literal = literal_offsets(self.source, &range, text);
        let verbatim = self.source.get(range.clone()) == Some(text);
        if !verbatim {
            self.push_text(text, literal);
            return;
        }
        // Split the text where bare URLs start and end; each URL becomes one link node.
        let mut offset = 0;
        while offset < text.len() {
            let position = range.start + offset;
            while self
                .urls
                .get(self.next_url)
                .is_some_and(|(url, _)| url.end <= position)
            {
                self.next_url += 1;
            }
            match self.urls.get(self.next_url) {
                Some((url, url_text)) if url.start <= position => {
                    if self.added_url != Some(self.next_url) {
                        self.added_url = Some(self.next_url);
                        if is_misleading(url_text) {
                            self.push_text(url_text, Vec::new());
                        } else {
                            let link = vec![Node::Text(Text {
                                text: url_text.clone(),
                                literal: Vec::new(),
                            })];
                            let href = web_href(url_text);
                            self.inline().children().push(Node::Link(href, link));
                        }
                    }
                    offset = url.end.min(range.end) - range.start;
                }
                Some((url, _)) if url.start < range.end => {
                    let end = url.start - range.start;
                    let part = literal
                        .iter()
                        .copied()
                        .filter(|&index| index >= offset && index < end)
                        .map(|index| index - offset);
                    self.push_text(&text[offset..end], part.collect());
                    offset = end;
                }
                _ => {
                    let part = literal
                        .iter()
                        .copied()
                        .filter(|&index| index >= offset)
                        .map(|index| index - offset);
                    self.push_text(&text[offset..], part.collect());
                    offset = text.len();
                }
            }
        }
    }

    /// HTML left after the neutralisation rounds (see `prepare`): shown as text.
    fn raw_html(&mut self, html: &str, range: &Range<usize>) {
        let html = self.restore_text(html, range).into_owned();
        if self.in_html_block {
            let inline = self.inline();
            if !inline.root.is_empty() {
                inline.root.push(Node::Break);
            }
            let (text, literal) = without_markers(html.trim_end_matches('\n'), Vec::new());
            inline.push(Node::Text(Text { text, literal }));
        } else {
            self.push_text(&html, Vec::new());
        }
    }

    /// `content` as written. pulldown-cmark reads the prepared source, where ASCII punctuation
    /// in bare URLs is `%`; a later round can leave a URL inside code, an image or raw HTML. `at`
    /// is where `content` starts in the source, which it matches byte for byte.
    fn restore<'c>(&self, content: &'c str, at: usize) -> Cow<'c, str> {
        let end = at + content.len();
        let first = self.urls.partition_point(|(url, _)| url.end <= at);
        let mut restored: Option<String> = None;
        for (url, written) in self.urls.get(first..).unwrap_or_default() {
            if url.start >= end {
                break;
            }
            let (from, to) = (url.start.max(at), url.end.min(end));
            let output = restored.get_or_insert_with(|| content.to_owned());
            // `%` stands for one ASCII punctuation character, so the lengths match.
            if let Some(part) = written.get(from - url.start..to - url.start)
                && output.is_char_boundary(from - at)
                && output.is_char_boundary(to - at)
                && part.len() == to - from
            {
                output.replace_range(from - at..to - at, part);
            }
        }
        restored.map_or(Cow::Borrowed(content), Cow::Owned)
    }

    /// Text that pulldown-cmark took straight from the source, as written.
    fn restore_text<'c>(&self, content: &'c str, range: &Range<usize>) -> Cow<'c, str> {
        if self.lines_up(content, range.start) {
            self.restore(content, range.start)
        } else {
            Cow::Borrowed(content)
        }
    }

    /// A code span's content, as written. pulldown-cmark takes it from between the backtick runs,
    /// turns line endings into spaces and may strip one space at each end, so it still lines up
    /// with the source.
    fn restore_code<'c>(&self, content: &'c str, range: &Range<usize>) -> Cow<'c, str> {
        let Some(span) = self.source.get(range.clone()) else {
            return Cow::Borrowed(content);
        };
        let ticks = span.len() - span.trim_start_matches('`').len();
        let inner = range.start + ticks..range.end.saturating_sub(ticks);
        let at = if content.len() + 2 == inner.len() {
            inner.start + 1
        } else {
            inner.start
        };
        if self.lines_up(content, at) {
            self.restore(content, at)
        } else {
            Cow::Borrowed(content)
        }
    }

    /// Whether `content` is the source from `at`, up to line endings read as spaces.
    fn lines_up(&self, content: &str, at: usize) -> bool {
        !self.urls.is_empty()
            && self
                .source
                .as_bytes()
                .get(at..at + content.len())
                .is_some_and(|source| {
                    source
                        .iter()
                        .zip(content.as_bytes())
                        .all(|(&s, &c)| s == c || (s == b'\n' && c == b' '))
                })
    }

    fn image_event(&mut self, event: Event<'_>, range: Range<usize>) {
        let (text, literal) = match event {
            Event::Start(Tag::Image { .. }) => {
                if let Some(image) = self.image.as_mut() {
                    image.depth += 1;
                }
                return;
            }
            Event::End(TagEnd::Image) => {
                if let Some(image) = self.image.as_mut() {
                    image.depth -= 1;
                    if image.depth == 0 {
                        self.finish_image();
                    }
                }
                return;
            }
            Event::Text(text) => {
                let literal = literal_offsets(self.source, &range, &text);
                (self.restore_text(&text, &range).into_owned(), literal)
            }
            Event::Code(text) => (self.restore_code(&text, &range).into_owned(), Vec::new()),
            Event::Html(text) | Event::InlineHtml(text) => {
                (self.restore_text(&text, &range).into_owned(), Vec::new())
            }
            Event::InlineMath(text) | Event::DisplayMath(text) => (text.into_string(), Vec::new()),
            Event::SoftBreak | Event::HardBreak => (" ".to_owned(), Vec::new()),
            // Single tildes, which markdown-it keeps as text.
            Event::Start(Tag::Subscript) | Event::End(TagEnd::Subscript) => {
                ("~".to_owned(), Vec::new())
            }
            _ => return,
        };
        let (text, literal) = without_markers(&text, literal);
        if let Some(image) = self.image.as_mut() {
            let offset = image.alt.text.len();
            image.alt.text.push_str(&text);
            image
                .alt
                .literal
                .extend(literal.into_iter().map(|index| index + offset));
        }
    }

    fn finish_image(&mut self) {
        let Some(image) = self.image.take() else {
            return;
        };
        let destination = classify(&image.destination);
        // At a paragraph's top level it may be alone on its line: that's decided once the
        // paragraph ends (see `place_images`).
        let in_heading = self.in_heading;
        if let Destination::Attachment(id) = destination
            && !image.inside_link
            && !in_heading
            && self.inline().frames.is_empty()
        {
            let inline = self.inline();
            if inline.line_shared {
                append(&mut inline.root, Node::Text(image.alt));
            } else {
                inline.root.push(Node::Attachment { id, alt: image.alt });
            }
            return;
        }
        let alt = Node::Text(image.alt);
        if !image.inside_link && matches!(destination, Destination::Link) {
            let mut children = Vec::new();
            append(&mut children, alt);
            let href = web_href(&image.destination);
            self.inline()
                .append_sharing_line([Node::Link(href, children)]);
        } else {
            self.inline().append_sharing_line([alt]);
        }
    }

    /// Ends the current paragraph, heading or tight list item.
    fn flush(&mut self) {
        let Some(mut inline) = self.inline.take() else {
            return;
        };
        while !inline.frames.is_empty() {
            inline.close();
        }
        let kind = if self.in_heading {
            BlockKind::Heading
        } else {
            BlockKind::Paragraph
        };
        for part in place_images(inline.root) {
            match part {
                Part::Text(nodes) => {
                    let mut plain = String::new();
                    self.walk(&nodes, false, &mut plain);
                    self.push_block(kind, plain);
                }
                Part::Image(image) => self.images.push(image),
            }
        }
    }

    fn push_block(&mut self, kind: BlockKind, text: String) {
        self.blocks.push(Block { kind, text });
    }

    fn walk(&mut self, nodes: &[Node], in_link: bool, plain: &mut String) {
        for node in nodes {
            match node {
                // `place_images` leaves none in a part; as text, in case.
                Node::Text(text) | Node::Attachment { alt: text, .. } => {
                    plain.push_str(&text.text);
                    if !in_link {
                        scan_hashtags(&text.text, &text.literal, |tag| {
                            if self.seen_hashtags.insert(tag.clone()) {
                                self.hashtags.push(tag);
                            }
                        });
                    }
                }
                Node::Group(children) => self.walk(children, in_link, plain),
                Node::Link(href, children) => {
                    // A link inside another shows as its text, as in `@beacon/core`.
                    if !in_link
                        && let Some(href) = href
                        && self.seen_links.insert(href.clone())
                    {
                        self.links.push(href.clone());
                    }
                    self.walk(children, true, plain);
                }
                Node::Mention { user, name } => {
                    plain.push('@');
                    plain.push_str(name);
                    if self.seen_mentions.insert(*user) {
                        self.mentions.push(*user);
                    }
                }
                Node::Code(code) => plain.push_str(code),
                Node::Break => plain.push('\n'),
            }
        }
    }

    fn finish(mut self) -> Extracted {
        self.check_inline_span();
        self.check_definitions(usize::MAX);
        self.flush();
        if let Some(code) = self.code.take() {
            self.push_block(BlockKind::Code, code);
        }
        self.blocks.retain(|block| !block.text.is_empty());
        let joined = self
            .blocks
            .iter()
            .map(|block| block.text.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        Extracted {
            mentions: self.mentions,
            hashtags: self.hashtags,
            links: self.links,
            plain_text: trim_white_space(&joined).to_owned(),
            blocks: self.blocks,
            images: self.images,
            too_deep: self.too_deep,
            ambiguous_indent_line: self.ambiguous_indent_line,
        }
    }
}
