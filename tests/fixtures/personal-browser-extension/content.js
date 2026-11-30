document.documentElement.dataset.blackiceAddon = 'active';
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if(message?.kind === 'toggle') {
    document.documentElement.dataset.blackiceAddon = 'toggled';
    respond({changed:true});
  }
});
