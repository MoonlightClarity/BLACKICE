chrome.runtime.sendMessage({kind:'probe'}, result => {
 document.documentElement.dataset.worker = JSON.stringify(result);
 document.getElementById('result').textContent = result?.worker ? 'Ready' : 'Worker unavailable';
});
document.getElementById('toggle').addEventListener('click', async () => {
 const [tab] = await chrome.tabs.query({active:true,currentWindow:true});
 const result = await chrome.tabs.sendMessage(tab.id,{kind:'toggle'});
 document.getElementById('result').textContent = result?.changed ? 'Changed' : 'Failed';
});
