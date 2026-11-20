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

/** Agent text as safe HTML: no raw HTML, links open in a new tab. */
export function renderMarkdown(text: string): string {
  return md.render(text);
}
