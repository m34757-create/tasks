import { readLocalSnapshot, createRecoveryArchive, RecoveryError } from './recovery.js';

const button = document.getElementById('download-recovery');
const status = document.getElementById('recovery-status');
let busy = false;

function show(message, error = false) {
  status.textContent = message;
  status.dataset.error = String(error);
}

button.addEventListener('click', async () => {
  if (busy) return;
  busy = true; button.disabled = true;
  show('Preparing a recovery copy on this device…');
  try {
    const snapshot = await readLocalSnapshot();
    if (!snapshot.exists || (!snapshot.records.length && !snapshot.metaEntries.length)) {
      show('No saved Tasks data was found in this browser. Your private workspace is available in Kivsu.');
      return;
    }
    const result = await createRecoveryArchive(snapshot);
    const url = URL.createObjectURL(new Blob([result.bytes], { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = url; link.download = result.filename; link.hidden = true;
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    show('Your recovery ZIP is ready and the download has started. Check your Downloads folder. Your browser data is unchanged.');
  } catch (error) {
    // Never put record contents, filenames, storage values or raw browser errors in the page.
    show(error instanceof RecoveryError ? error.message : 'The recovery ZIP could not be prepared. Your browser data is unchanged. Keep this browser profile and try again.', true);
  } finally {
    busy = false; button.disabled = false;
  }
});

// Only static recovery assets are fetched by this worker. It never accesses the
// data database or starts a sync, and it does not navigate existing open tabs.
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' })
    .then(registration => registration.update())
    .catch(() => { /* Local recovery still works in this open page. */ });
}
