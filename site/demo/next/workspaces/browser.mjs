/** Static GitHub Pages demo placeholder for the Browser workspace. */
export function createBrowserWorkspace({ mount }) {
  mount.innerHTML =
    '<div class="next-panel next-empty" style="max-width:560px;margin:48px auto;text-align:center;">' +
    '<h2>Browser</h2>' +
    '<p>This is not available in the demo.</p>' +
    '<p class="next-help">BLACKICE’s contained background Chromium browser runs locally in BLACKICE Desktop.</p>' +
    '</div>';
  return {
    enter() {},
    leave() {},
    updateStatus() {},
    openTabId() {},
  };
}
