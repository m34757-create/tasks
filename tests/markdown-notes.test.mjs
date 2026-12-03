import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, safeMarkdownUrl, composeNoteMarkdown, stripManagedLinks, preserveRemoteMarkdown } from '../js/markdown.js';
import { merge3 } from '../js/merge.js';

test('raw HTML, event handlers and unsafe URL schemes cannot become active markup', () => {
  const html = renderMarkdown('<img src=x onerror=alert(1)>\n\n[bad](javascript:alert(1))\n\n![bad](data:image/svg+xml,evil)\n\n[good](https://example.test/x?a=1&b=2)');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(!html.includes('href="javascript:'));
  assert.ok(!html.includes('src="data:'));
  assert.ok(html.includes('https://example.test/x?a=1&amp;b=2'));
  assert.equal(safeMarkdownUrl('javascript&#58;alert(1)'), null);
  assert.equal(safeMarkdownUrl('https://example.test/\nmalicious'), null);
  assert.equal(safeMarkdownUrl('file:///etc/passwd'), null);
});

test('Markdown supports structured note details and treats task attachment IDs as internal actions', () => {
  const html = renderMarkdown('# Instructions\n\n- [x] Done\n- Next **step**\n\n[Scan](tasks-file:f123)\n\n```js\n<script>literal</script>\n```');
  assert.ok(html.includes('<h2>Instructions</h2>'));
  assert.ok(html.includes('<strong>step</strong>'));
  assert.ok(html.includes('data-note-file="f123"'));
  assert.ok(!html.includes('href="tasks-file:'));
  assert.ok(html.includes('&lt;script&gt;literal&lt;/script&gt;'));
});

test('links and attachments are appended once without replacing the user note', () => {
  const sources = [{ id: 's1', title: 'Email [follow-up]', url: 'https://mail.google.com/mail/u/0/#inbox/123', text: 'Details from the email.' }];
  const files = [{ id: 'f1', name: 'Scan.pdf' }];
  const note = '## My instructions\n\nRemember the original detail.';
  const first = composeNoteMarkdown(note, sources, files);
  assert.equal(composeNoteMarkdown(first, sources, files), first);
  assert.equal(stripManagedLinks(first), note);
  assert.ok(first.includes('Details from the email.'));
  assert.ok(first.includes('tasks-file:f1'));
  assert.ok(first.includes('waiting to upload'));
});

test('an unsafe source URL is retained as text instead of a clickable unsafe link', () => {
  const note = composeNoteMarkdown('Instructions', [{ title: 'Reference', url: 'javascript:evil' }]);
  assert.ok(note.includes('- Reference'));
  assert.ok(!note.includes('(javascript:'));
});

test('edits within a Drive links section become editable content without losing a link', () => {
  const remote = 'Instructions\n\n<!-- tasks-links:start -->\n## Links & files\n\n- [New link added in Drive](https://example.test/new)\n<!-- tasks-links:end -->';
  const adopted = preserveRemoteMarkdown(remote);
  assert.ok(adopted.includes('https://example.test/new'));
  assert.ok(!adopted.includes('<!-- tasks-links:'));
  const composed = composeNoteMarkdown(adopted, [{ title:'New link added in Drive',url:'https://example.test/new' }]);
  assert.equal((composed.match(/https:\/\/example.test\/new/g) || []).length, 1);
});

test('different devices can tick a subtask and edit its note without losing either change', () => {
  const base = { id:'p', checklist:[{id:'c',text:'Step',done:false,note:'Before'}] };
  const local = structuredClone(base), remote = structuredClone(base);
  local.checklist[0].note = 'Local note'; remote.checklist[0].done = true;
  const result = merge3(base, local, remote).merged;
  assert.equal(result.checklist[0].note, 'Local note');
  assert.equal(result.checklist[0].done, true);
});

test('independently added attachments merge by ID and preserve both files', () => {
  const result = merge3({attachments:[]}, {attachments:[{id:'a',name:'One.pdf'}]}, {attachments:[{id:'b',name:'Two.pdf'}]}).merged;
  assert.deepEqual(new Set(result.attachments.map(f => f.id)), new Set(['a', 'b']));
});

test('removing a subtask on another device does not erase a simultaneous note edit', () => {
  const base = { checklist: [{ id: 'step', text: 'Step', note: 'Before' }] };
  const local = { checklist: [{ id: 'step', text: 'Step', note: 'New instructions' }] };
  const remote = { checklist: [] };
  assert.equal(merge3(base, local, remote).merged.checklist[0].note, 'New instructions');
  assert.deepEqual(merge3(base, base, remote).merged.checklist, []);
});
