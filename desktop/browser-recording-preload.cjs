const { contextBridge, ipcRenderer } = require('electron');

const channel = process.argv.find(value => value.startsWith('--blackice-recording-channel='))?.slice('--blackice-recording-channel='.length);
let recorder, stream, startedAt, startedMono, sequence = 0, writes = Promise.resolve(), stopped, resolveStopped, stopPromise, stopping = false, writeError;
function notify(type, extra = {}) { return ipcRenderer.invoke(channel, { type, ...extra }); }
function stopTracks() { for (const track of stream?.getTracks() || []) track.stop(); }
async function start() {
  if (!channel || recorder) throw Error('The recorder is unavailable or already started.');
  const mimeType = 'video/webm;codecs=vp8';
  if (!MediaRecorder.isTypeSupported(mimeType)) throw Error('This Chromium runtime cannot encode VP8 WebM.');
  stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 15, max: 30 } }, audio: false });
  recorder = new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 2500000 });
  stopped = new Promise(resolve => { resolveStopped = resolve; });
  recorder.ondataavailable = event => {
    if (!event.data.size) return;
    const chunk = { sequence: sequence++, timecodeMs: event.timecode,
      rendererElapsedMs: performance.now() - startedMono, emittedAt: new Date().toISOString() };
    writes = writes.then(async () => notify('chunk', { ...chunk, data: await event.data.arrayBuffer() }));
    writes.catch(error => {
      if (!writeError) { writeError = error; void notify('error', { message: error.message }).catch(() => {}); }
    });
  };
  recorder.onstop = () => resolveStopped();
  recorder.onerror = event => {
    writeError ||= Error(event.error?.message || 'The media recorder stopped unexpectedly.');
    void notify('error', { message: writeError.message }).catch(() => {});
  };
  for (const track of stream.getVideoTracks()) track.addEventListener('ended', () => {
    if (!stopping) void notify('ended').catch(() => {});
  });
  const began = new Promise(resolve => {
    recorder.onstart = () => {
      startedAt = new Date().toISOString(); startedMono = performance.now();
      resolve({ startedAt, mimeType: recorder.mimeType, settings: stream.getVideoTracks()[0].getSettings() });
    };
  });
  recorder.start(1000);
  return began;
}
function stop() {
  if (stopPromise) return stopPromise;
  stopPromise = (async () => {
    stopping = true;
    try {
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      if (recorder) await stopped;
      await writes;
      if (writeError) throw writeError;
      return { stoppedAt: new Date().toISOString(), rendererElapsedMs: startedMono === undefined ? 0 : performance.now() - startedMono };
    } finally { stopTracks(); }
  })();
  return stopPromise;
}
function mediaEvent(video, type, action, accept = () => true) {
  return new Promise((resolve, reject) => {
    const clean = () => { video.removeEventListener(type, done); video.removeEventListener('error', failed); };
    const done = () => { if (accept()) { clean(); resolve(); } };
    const failed = () => { clean(); reject(Error('The saved WebM could not be decoded: ' + (video.error?.message || 'media error'))); };
    video.addEventListener(type, done); video.addEventListener('error', failed);
    try { action(); } catch (error) { clean(); reject(error); }
  });
}
async function frame({ fileUrl, atMs }) {
  const video = document.createElement('video'), canvas = document.createElement('canvas');
  video.muted = true; video.preload = 'auto';
  document.body.append(video);
  try {
    await mediaEvent(video, 'loadedmetadata', () => { video.src = fileUrl; video.load(); });
    // MediaRecorder WebM may omit duration/cues. Seeking beyond the end asks
    // Chromium's demuxer to resolve the duration before the requested seek.
    if (!Number.isFinite(video.duration)) {
      await mediaEvent(video, 'durationchange', () => { video.currentTime = 1e10; }, () => Number.isFinite(video.duration));
    }
    if (!video.videoWidth || !video.videoHeight || !(video.duration > 0)) throw Error('The saved file has no decodable video frames.');
    const target = Math.min(atMs / 1000, video.duration);
    if (Math.abs(video.currentTime - target) > 0.0001) await mediaEvent(video, 'seeked', () => { video.currentTime = target; });
    else if (video.seeking) await mediaEvent(video, 'seeked', () => {});
    else if (video.readyState < 2) await mediaEvent(video, 'loadeddata', () => {});
    video.pause();
    const scale = Math.min(1, 1600 / video.videoWidth);
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    canvas.getContext('2d').drawImage(video, 0, 0, canvas.width, canvas.height);
    return { imageUrl: canvas.toDataURL('image/png'), width: canvas.width, height: canvas.height,
      requestedTimeMs: atMs, actualTimeMs: Math.round(video.currentTime * 1000), durationMs: Math.round(video.duration * 1000),
      timeBasis: 'Playback position after seek; approximate decoded-frame correlation, not a frame capture timestamp.' };
  } finally { video.removeAttribute('src'); video.load(); video.remove(); }
}
contextBridge.exposeInMainWorld('blackiceTabRecorder', { start, stop, frame });
