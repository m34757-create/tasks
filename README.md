# Kivsu recovery landing

The active application is [Kivsu](https://kivsu.achira-0332.chatgpt.site), an authenticated private workspace.

This retired Tasks origin serves only a link and a local recovery download. It does not contain task data, connect to a backend, or sync anything. A recovery archive is created in the visitor's own browser only after they press the download button.

The recovery code preserves saved records, revision ancestry, note conflict copies and local attachment bytes. It excludes browser connection settings and AI keys, and never deletes or marks local records as synced. The minimal service worker keeps recovery available offline while clearing only old Tasks shell cache entries. IndexedDB and localStorage are left in place.

Recovery ZIPs may contain personal information. Keep them in a private location. They are preservation copies, not automatic restores; merge pending edits with the current Kivsu records before importing.
