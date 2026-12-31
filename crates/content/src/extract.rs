//! Walks pulldown-cmark's events for a prepared post and builds, for each paragraph or heading, a
//! small tree of the same shape as the TypeScript parser's: text nodes are merged, links with a
//! disallowed destination disappear into their text, and mentions take the `@` before them.
//! Hashtags are then found in text outside links, exactly as in `@beacon/core`.

use std::collections::HashSet;
use std::ops::Range;

use pulldown_cmark::{Event, LinkType, Parser, Tag, TagEnd};
use uuid::Uuid;

use crate::chars::trim_white_space;
use crate::hashtag::scan_hashtags;
use crate::prepare::{Prepared, normalise, options, prepare};

/// Formatting nested deeper than this adds no structure: its content joins the level above. It
/// bounds recursion; markdown-it stops nesting much earlier.
const MAX_GROUP_DEPTH: usize = 64;

/// Mentions, hashtags and plain text of a post body, as `extract` returns them.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Extracted {
    /// Unique mentioned users, in order of first appearance.
    pub mentions: Vec<Uuid>,
    /// Unique normalised tags (NFC, then lowercase), in order of first appearance.
    pub hashtags: Vec<String>,
    /// What a reader sees: blocks, list items and line breaks separated by `\n`, trimmed.
    pub plain_text: String,
}

/// Extracts the mentions, hashtags and plain text of a Beacon Markdown post body.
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
    let prepared = prepare(&normalise(source));
    let mut extractor = Extractor::new(&prepared);
    for (event, range) in Parser::new_ext(&prepared.source, options()).into_offset_iter() {
        extractor.event(event, range);
    }
    extractor.finish()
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
    /// A link with an allowed destination, or a bare URL: no hashtags inside.
    Link(Vec<Node>),
    Mention {
        user: Uuid,
        name: String,
    },
    Code(String),
    Break,
}

enum Frame {
    Group(Vec<Node>),
    Link(Vec<Node>),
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
}

impl Inline {
    fn children(&mut self) -> &mut Vec<Node> {
        match self.frames.last_mut() {
            Some(
                Frame::Group(children)
                | Frame::Link(children)
                | Frame::Mention(_, children)
                | Frame::Unwrap(children),
            ) => children,
            None => &mut self.root,
        }
    }

    fn inside_link(&self) -> bool {
        self.frames
            .iter()
            .any(|frame| matches!(frame, Frame::Link(_) | Frame::Mention(..)))
    }

    fn push(&mut self, node: Node) {
        append(self.children(), node);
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
            Frame::Link(children) => self.children().push(Node::Link(children)),
            Frame::Mention(user, children) => {
                let mut name = String::new();
                plain_name(&children, &mut name);
                let name = trim_white_space(&name);
                let parent = self.children();
                if name.is_empty() {
                    // Not a mention, and `user:` isn't an allowed scheme: the link renders as its text.
                    for child in children {
                        append(parent, child);
                    }
                    return;
                }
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
            Frame::Unwrap(children) => {
                let parent = self.children();
                for child in children {
                    append(parent, child);
                }
            }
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
            Node::Group(children) | Node::Link(children) => plain_name(children, name),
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

enum Destination {
    Mention(Uuid),
    Link,
    Unwrap,
}

/// Checks a link destination after CommonMark has decoded its escapes and character references.
/// ASCII-only case folding, as in the TypeScript parser's regular expressions.
fn classify(destination: &str) -> Destination {
    let bytes = destination.as_bytes();
    if bytes.len() == 41 && bytes[..5].eq_ignore_ascii_case(b"user:") {
        let uuid = &destination[5..];
        let shaped = uuid.bytes().enumerate().all(|(index, byte)| {
            if matches!(index, 8 | 13 | 18 | 23) {
                byte == b'-'
            } else {
                byte.is_ascii_hexdigit()
            }
        });
        if shaped && let Ok(user) = Uuid::parse_str(uuid) {
            return Destination::Mention(user);
        }
    }
    let allowed = ["http:", "https:", "mailto:"].iter().any(|scheme| {
        bytes.len() >= scheme.len() && bytes[..scheme.len()].eq_ignore_ascii_case(scheme.as_bytes())
    });
    if allowed {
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
    parts: Vec<String>,
    mentions: Vec<Uuid>,
    seen_mentions: HashSet<Uuid>,
    hashtags: Vec<String>,
    seen_hashtags: HashSet<String>,
}

impl<'a> Extractor<'a> {
    fn new(prepared: &'a Prepared) -> Self {
        Extractor {
            source: &prepared.source,
            urls: &prepared.urls,
            next_url: 0,
            added_url: None,
            inline: None,
            image: None,
            code: None,
            in_html_block: false,
            parts: Vec::new(),
            mentions: Vec::new(),
            seen_mentions: HashSet::new(),
            hashtags: Vec::new(),
            seen_hashtags: HashSet::new(),
        }
    }

    fn inline(&mut self) -> &mut Inline {
        self.inline.get_or_insert_with(Inline::default)
    }

    fn event(&mut self, event: Event<'_>, range: Range<usize>) {
        if self.image.is_some() {
            self.image_event(event, range);
            return;
        }
        match event {
            Event::Start(tag) => self.start(tag),
            Event::End(tag) => self.end(tag),
            Event::Text(text) => self.text(&text, range),
            Event::Code(code) => self
                .inline()
                .children()
                .push(Node::Code(code.into_string())),
            Event::InlineMath(text) | Event::DisplayMath(text) => self.push_text(&text, Vec::new()),
            Event::Html(html) | Event::InlineHtml(html) => self.raw_html(&html),
            Event::SoftBreak | Event::HardBreak => self.inline().children().push(Node::Break),
            Event::Rule => self.flush(),
            Event::FootnoteReference(_) | Event::TaskListMarker(_) => {}
        }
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
                    Frame::Link(Vec::new())
                } else {
                    match classify(&dest_url) {
                        Destination::Mention(user) => Frame::Mention(user, Vec::new()),
                        Destination::Link => Frame::Link(Vec::new()),
                        Destination::Unwrap => Frame::Unwrap(Vec::new()),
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
                        Some(Frame::Link(_) | Frame::Mention(..) | Frame::Unwrap(_))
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
                self.parts.push(code);
            }
            TagEnd::HtmlBlock => {
                self.flush();
                self.in_html_block = false;
            }
            _ => self.flush(),
        }
    }

    fn push_text(&mut self, text: &str, literal: Vec<usize>) {
        self.inline().push(Node::Text(Text {
            text: text.to_owned(),
            literal,
        }));
    }

    fn text(&mut self, text: &str, range: Range<usize>) {
        if let Some(code) = self.code.as_mut() {
            code.push_str(text);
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
                        let link = vec![Node::Text(Text {
                            text: url_text.clone(),
                            literal: Vec::new(),
                        })];
                        self.inline().children().push(Node::Link(link));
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

    /// HTML left after the escaping rounds (see `prepare`): shown as text.
    fn raw_html(&mut self, html: &str) {
        if self.in_html_block {
            let inline = self.inline();
            if !inline.root.is_empty() {
                inline.root.push(Node::Break);
            }
            inline.push(Node::Text(Text {
                text: html.trim_end_matches('\n').to_owned(),
                literal: Vec::new(),
            }));
        } else {
            self.push_text(html, Vec::new());
        }
    }

    fn image_event(&mut self, event: Event<'_>, range: Range<usize>) {
        let Some(image) = self.image.as_mut() else {
            return;
        };
        let alt = |image: &mut Image, text: &str, literal: Vec<usize>| {
            let offset = image.alt.text.len();
            image.alt.text.push_str(text);
            image
                .alt
                .literal
                .extend(literal.into_iter().map(|index| index + offset));
        };
        match event {
            Event::Start(Tag::Image { .. }) => image.depth += 1,
            Event::End(TagEnd::Image) => {
                image.depth -= 1;
                if image.depth == 0 {
                    self.finish_image();
                }
            }
            Event::Text(text) => {
                let literal = literal_offsets(self.source, &range, &text);
                alt(image, &text, literal);
            }
            Event::Code(text)
            | Event::Html(text)
            | Event::InlineHtml(text)
            | Event::InlineMath(text)
            | Event::DisplayMath(text) => {
                alt(image, &text, Vec::new());
            }
            Event::SoftBreak | Event::HardBreak => alt(image, " ", Vec::new()),
            _ => {}
        }
    }

    fn finish_image(&mut self) {
        let Some(image) = self.image.take() else {
            return;
        };
        let alt = Node::Text(image.alt);
        if !image.inside_link && matches!(classify(&image.destination), Destination::Link) {
            let mut children = Vec::new();
            append(&mut children, alt);
            self.inline().children().push(Node::Link(children));
        } else {
            self.inline().push(alt);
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
        let mut plain = String::new();
        self.walk(&inline.root, false, &mut plain);
        self.parts.push(plain);
    }

    fn walk(&mut self, nodes: &[Node], in_link: bool, plain: &mut String) {
        for node in nodes {
            match node {
                Node::Text(text) => {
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
                Node::Link(children) => self.walk(children, true, plain),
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
        self.flush();
        if let Some(code) = self.code.take() {
            self.parts.push(code);
        }
        let joined = self
            .parts
            .iter()
            .filter(|part| !part.is_empty())
            .map(String::as_str)
            .collect::<Vec<_>>()
            .join("\n");
        Extracted {
            mentions: self.mentions,
            hashtags: self.hashtags,
            plain_text: trim_white_space(&joined).to_owned(),
        }
    }
}
