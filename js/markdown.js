// A deliberately small Markdown renderer. Raw HTML is text; URLs are allowlisted.
// No scripts, styles, iframes, event attributes or data: URLs are passed through.
import { esc } from './util.js';

export function safeMarkdownUrl(value, { image = false } = {}) {
  const s = String(value || '').trim();
  if (!s || /[\u0000-\u001f\u007f]/.test(s)) return null;
  if (/^tasks-file:[A-Za-z0-9_-]+$/.test(s)) return s;
  try {
    const u = new URL(s);
    if (image ? u.protocol !== 'https:' : !['https:', 'http:', 'mailto:'].includes(u.protocol)) return null;
    return u.href;
  } catch { return null; }
}

function inline(text, depth = 0) {
  if (depth > 3) return esc(text);
  // Consume recognized tokens once. Escaping ordinary text first cannot turn it
  // into markup, and generated markup is never parsed by another replacement.
  const pattern = /(`[^`\n]+`|!?\[[^\]\n]*\]\([^\s)]+\)|\*\*[^*\n]+\*\*|__[^_\n]+__|\*[^*\n]+\*)/g;
  let result = '', last = 0, match;
  while ((match = pattern.exec(text))) {
    result += esc(text.slice(last, match.index));
    const token = match[0];
    if (token[0] === '`') result += `<code>${esc(token.slice(1, -1))}</code>`;
    else if (token.startsWith('**') || token.startsWith('__')) result += `<strong>${inline(token.slice(2, -2), depth + 1)}</strong>`;
    else if (token[0] === '*') result += `<em>${inline(token.slice(1, -1), depth + 1)}</em>`;
    else {
      const link = token.match(/^(!?)\[([^\]]*)\]\(([^)]+)\)$/);
      const image = !!link[1], label = link[2], url = safeMarkdownUrl(link[3], { image });
      if (!url) result += esc(label || link[3]);
      else if (url.startsWith('tasks-file:')) result += `<button type="button" class="note-file-link" data-note-file="${esc(url.slice(11))}">${esc(label || (image ? 'View image' : 'Open file'))}</button>`;
      else if (image) result += `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer"><img src="${esc(url)}" alt="${esc(label)}" loading="lazy" referrerpolicy="no-referrer"></a>`;
      else result += `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${inline(label || url, depth + 1)}</a>`;
    }
    last = pattern.lastIndex;
  }
  return result + esc(text.slice(last));
}

export function renderMarkdown(value) {
  const lines = String(value || '').replace(/\r\n?/g, '\n').split('\n');
  const out = []; let paragraph = [], list = null, fenced = false, code = [];
  const flushParagraph = () => { if (paragraph.length) out.push(`<p>${inline(paragraph.join('\n')).replace(/\n/g, '<br>')}</p>`); paragraph = []; };
  const closeList = () => { if (list) out.push(`</${list}>`); list = null; };
  for (const line of lines) {
    if (/^\s*```/.test(line)) { flushParagraph(); closeList(); if (fenced) { out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`); code = []; } fenced = !fenced; continue; }
    if (fenced) { code.push(line); continue; }
    if (/^<!-- tasks-links:(?:start|end) -->$/.test(line)) continue;
    if (!line.trim()) { flushParagraph(); closeList(); continue; }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) { flushParagraph(); closeList(); const level = Math.min(heading[1].length + 1, 6); out.push(`<h${level}>${inline(heading[2])}</h${level}>`); continue; }
    const item = line.match(/^\s*(?:([-*+])|\d+\.)\s+(.+)$/);
    if (item) {
      flushParagraph(); const tag = item[1] ? 'ul' : 'ol';
      if (list !== tag) { closeList(); out.push(`<${tag}>`); list = tag; }
      const check = item[2].match(/^\[([ xX])\]\s*(.*)$/);
      out.push(check ? `<li class="note-check"><span aria-label="${check[1] === ' ' ? 'Unchecked' : 'Checked'}">${check[1] === ' ' ? '☐' : '☑'}</span> ${inline(check[2])}</li>` : `<li>${inline(item[2])}</li>`); continue;
    }
    closeList();
    if (/^>\s?/.test(line)) { flushParagraph(); out.push(`<blockquote>${inline(line.replace(/^>\s?/, ''))}</blockquote>`); }
    else if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) { flushParagraph(); out.push('<hr>'); }
    else paragraph.push(line);
  }
  flushParagraph(); closeList(); if (code.length) out.push(`<pre><code>${esc(code.join('\n'))}</code></pre>`);
  return out.join('') || '<p class="note-placeholder">No note yet. Add instructions, links, or files when you need them.</p>';
}

export function stripManagedLinks(value) {
  return String(value || '').replace(/\n*<!-- tasks-links:start -->[\s\S]*?<!-- tasks-links:end -->\n*/g, '\n').trimEnd();
}
// An edit made directly in Drive is user content. Remove only our markers, not
// their contents, so even changes inside the generated links section survive.
export function preserveRemoteMarkdown(value) {
  return String(value || '').replace(/^<!-- tasks-links:(?:start|end) -->\s*$/gm, '').replace(/\n{3,}/g, '\n\n').trimEnd();
}

export function composeNoteMarkdown(note, sources = [], attachments = []) {
  const body = stripManagedLinks(note), links = [];
  const label = s => String(s || '').replace(/[\[\]\\\r\n]/g, ' ').trim();
  for (const source of sources) {
    const url = safeMarkdownUrl(source.url);
    if (url && !body.includes(url.replace(/\)/g, '%29'))) links.push(`- [${label(source.title || source.url)}](${url.replace(/\)/g, '%29')})`);
    else if (!url && source.title && !body.includes(label(source.title))) links.push(`- ${label(source.title)}`);
    if (source.text && !body.includes(source.text)) links.push(`\n### ${label(source.title || 'Source details')}\n\n${source.text}`);
  }
  for (const file of attachments) {
    const url = safeMarkdownUrl(file.url) || `tasks-file:${file.id}`;
    if (!body.includes(url.replace(/\)/g, '%29'))) links.push(`- [${label(file.name || 'Attachment')}](${url.replace(/\)/g, '%29')})${file.fileId ? '' : ' — waiting to upload'}`);
  }
  return body + (links.length ? `${body ? '\n\n' : ''}<!-- tasks-links:start -->\n## Links & files\n\n${links.join('\n')}\n<!-- tasks-links:end -->` : '');
}
