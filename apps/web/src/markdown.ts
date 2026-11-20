import MarkdownIt from 'markdown-it';

// Raw HTML stays text, and markdown-it already refuses javascript:, vbscript: and data: links.
const md = new MarkdownIt({ html: false, linkify: true });

const defaultLinkOpen =
  md.renderer.rules.link_open ??
  ((tokens, idx, options, _env, self) => self.renderToken(tokens, idx, options));

md.renderer.rules.link_open = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  if (token) {
    token.attrSet('target', '_blank');
    token.attrSet('rel', 'noopener noreferrer');
  }
  return defaultLinkOpen(tokens, idx, options, env, self);
};

// An image would load on its own when the page opens: a silent request to any host. Show it as a
// link with its alt text instead, which loads only when tapped.
md.renderer.rules.image = (tokens, idx) => {
  const token = tokens[idx];
  const src = String(token?.attrGet('src') ?? '');
  const alt = md.utils.escapeHtml(token?.content || src);
  if (!src || !md.validateLink(src)) return alt;
  const href = md.utils.escapeHtml(md.normalizeLink(src));
  return `<a href="${href}" target="_blank" rel="noopener noreferrer">${alt}</a>`;
};

/** Agent text as safe HTML: no raw HTML, links open in a new tab. */
export function renderMarkdown(text: string): string {
  return md.render(text);
}
