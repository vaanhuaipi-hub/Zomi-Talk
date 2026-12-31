const express = require('express');
const multer = require('multer');
const path = require('path');
const { GoogleGenAI } = require('@google/genai');

const app = express();
const PORT = process.env.PORT || 3000;
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const MAX_CLIP_MS = 10000;      // Max clip length if someone talks nonstop (10s)
const PAUSE_SILENCE_MS = 1200; // Send clip after 1.2s of silence once speech starts
const VOLUME_THRESHOLD = 0.01;  // Mic sensitivity (lower = more sensitive)

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 14 * 1024 * 1024 }
});

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY
});

app.use('/logo.png', express.static(path.join(__dirname, 'logo.png')));

app.get('/health', (_req, res) => {
  res.json({ ok: true, model: MODEL, maxClipMs: MAX_CLIP_MS, pauseMs: PAUSE_SILENCE_MS });
});

app.post('/api/translate', upload.single('audio'), async (req, res) => {
  try {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({ error: 'GEMINI_API_KEY is not set on Render.' });
    }
    if (!req.file || !req.file.buffer || req.file.buffer.length === 0) {
      return res.status(400).json({ error: 'No audio clip received.' });
    }

    const mimeType = req.file.mimetype || 'audio/webm';
    const base64Audio = req.file.buffer.toString('base64');

    const response = await ai.models.generateContent({
      model: MODEL,
      contents: [
        {
          inlineData: {
            mimeType,
            data: base64Audio
          }
        },
        {
          text:
            'Transcribe and translate the spoken Tedim (Zomi) audio into English. Follow these exact rules:\n' +
            '1. Return ONLY a valid JSON object with two keys: "tedim" (the exact Tedim transcription) and "english" (the English translation). No Markdown, no extra text.\n' +
            '2. Preserve borrowed English words verbatim (e.g., "highway", "ID", "address", "okay", "Facebook", "live", "phone").\n' +
            '3. Keep all Zomi/Tedim personal names, nicknames, and titles intact without translating them (e.g., Pa Lian, Nu Lian, Siama, Siapa, Kau Khai).\n' +
            '4. Balance natural English flow with literal accuracy—capture the speaker\'s conversational tone, expressions, rhetorical questions, and reactions like [Laughter].\n' +
            '5. Put any distinct background conversation in [Background: ...] brackets. If the clip is silent, music only, singing with no clear speech, or unintelligible noise, return {"tedim":"","english":""}.'
        }
      ],
      config: {
        temperature: 0.2,
        responseMimeType: 'application/json'
      }
    });

    const raw = (response.text || '').trim();
    let tedim = '';
    let english = '';

    try {
      const parsed = JSON.parse(raw);
      tedim = (parsed.tedim || '').trim();
      english = (parsed.english || '').trim();
    } catch {
      english = raw;
    }

    res.json({
      tedim,
      english,
      timestamp: new Date().toISOString()
    });
  } catch (err) {
    console.error('Translation error:', err);
    const status = err?.status || err?.statusCode || 500;
    const message =
      status === 429
        ? 'Rate limit reached (429). Check your AI Studio Tier 1 billing/quota.'
        : err?.message || 'Translation failed.';
    res.status(status >= 400 && status < 600 ? status : 500).json({ error: message });
  }
});

// Full-recording translation
const FINAL_MODELS = [process.env.FINAL_MODEL || 'gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const FINAL_PROMPT = [
  'Transcribe and translate the attached Tedim (Zomi) audio/video into English. Please follow these exact rules:',
  '1. Side-by-Side Table & Scene Grouping: Group the transcript into logical conversational scenes with small, bold section headers (e.g., 1. Topic Summary (00:00 – 00:30)) and a brief one-line italic context note underneath. Display each scene in a two-column table: Tedim (Zomi) Transcription on the left and English Translation on the right.',
  '2. Stacked Speaker Labels & Text Styling: Inside each table cell, place the timestamp, speaker number, and a 1–2 word vocal description (e.g., [00:00] Speaker 1 (Deep male)) in a smaller font on the top line, directly above what they are saying. Format the Tedim transcription in italics and the English translation in bold.',
  '3. Background & Kids\' Chatter: Separate background conversations using [Background: ...] brackets, and place children\'s background play/chatter in its own blockquote row (>) at the bottom of the relevant scene.',
  '4. Preserve Specific Words: Keep any borrowed English words (such as "highway," "ID," "address," "okay," "Facebook," "live," "etc.") verbatim as spoken, and keep all Zomi/Tedim personal names, nicknames, and titles (such as Pa Lian, Nu Lian, Siama, Siapa, Kau Khai) intact without translating them.',
  '5. Translation Style: Balance natural English flow with literal accuracy, capturing the speaker\'s conversational tone, expressions, rhetorical questions, and reactions (such as [Laughter]).',
  '',
  'Formatting: reply in Markdown only. In each table cell, write the label line as <small>...</small><br> before the speech. If there is no clear speech, say so and do not invent any.'
].join('\n');

app.post('/api/final', upload.single('audio'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No recording received.' });
  const contents = [
    { inlineData: { mimeType: req.file.mimetype || 'audio/webm', data: req.file.buffer.toString('base64') } },
    { text: FINAL_PROMPT }
  ];
  let lastError;
  for (const model of FINAL_MODELS) {
    try {
      const response = await ai.models.generateContent({ model, contents });
      if (response.text) return res.json({ text: response.text, model });
      lastError = new Error('The model returned no text.');
    } catch (err) {
      console.error('Final translation error (' + model + '):', err);
      lastError = err;
    }
  }
  res.status(502).json({ error: lastError?.message || 'Translation failed.' });
});

app.get('/', (_req, res) => {
  res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
  <title>Zomi Talk — Tedim to English Live Captions</title>
  <link rel="icon" type="image/png" href="/logo.png" />
  <link rel="apple-touch-icon" href="/logo.png" />
  <style>
    :root {
      color-scheme: dark;
      --bg: #070709;
      --card: #000000;
      --text: #ffffff;
      --muted: #c9c9d1;
      --red: #d92626;
      --yellow: #f7d51d;
      --green: #16a34a;
      --blue: #2563eb;
      --flag-border: repeating-linear-gradient(
        90deg,
        #d92626 0px 18px,
        #f7d51d 18px 26px,
        #16a34a 26px 40px,
        #f7d51d 40px 48px,
        #2563eb 48px 58px,
        #ffffff 58px 62px
      );
    }

    * { box-sizing: border-box; }

    html, body {
      margin: 0;
      padding: 0;
      min-height: 100%;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
    }

    .app {
      max-width: 780px;
      margin: 0 auto;
      min-height: 100dvh;
      display: flex;
      flex-direction: column;
      padding: 12px;
      gap: 12px;
    }

    .topbar {
      position: sticky;
      top: 0;
      z-index: 10;
      background: #0c0c10;
      border: 2px solid var(--red);
      border-radius: 16px;
      padding: 12px 14px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      box-shadow: 0 8px 24px rgba(0, 0, 0, 0.65);
    }

    .brand {
      display: flex;
      align-items: center;
      gap: 10px;
    }

    .brand-logo {
      width: 42px;
      height: 42px;
      border-radius: 10px;
      object-fit: cover;
      border: 1.5px solid var(--yellow);
      flex-shrink: 0;
    }

    .brand-title {
      font-size: 1.15rem;
      font-weight: 700;
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .dot {
      width: 10px;
      height: 10px;
      border-radius: 999px;
      background: #6b7280;
      display: inline-block;
    }

    .dot.live { background: #22c55e; box-shadow: 0 0 10px #22c55e; }
    .dot.busy { background: var(--yellow); }
    .dot.err { background: #ef4444; }

    .status {
      font-size: 0.85rem;
      color: var(--muted);
    }

    .controls {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }

    button {
      border: 1px solid rgba(255, 255, 255, 0.18);
      border-radius: 12px;
      padding: 10px 14px;
      font-size: 0.95rem;
      font-weight: 600;
      color: #ffffff;
      background: #17171d;
      cursor: pointer;
    }

    button:active { transform: scale(0.98); }
    button:disabled { opacity: 0.45; cursor: not-allowed; }

    #startBtn { background: #15803d; border-color: #22c55e; }
    #stopBtn { background: #991b1b; border-color: #ef4444; }
    #copyBtn { background: #1d4ed8; border-color: #60a5fa; }

    .transcript-frame {
      flex: 1;
      padding: 6px;
      border-radius: 20px;
      background: var(--flag-border);
      display: flex;
      flex-direction: column;
    }

    .transcript-inner {
      flex: 1;
      background: #050507;
      border-radius: 15px;
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
      overflow-y: auto;
    }

    .empty {
      margin: auto;
      text-align: center;
      color: var(--muted);
      max-width: 340px;
      line-height: 1.5;
      font-size: 1rem;
    }

    .caption-card {
      background: var(--card);
      color: var(--text);
      border: 1px solid #26262e;
      border-left: 4px solid var(--blue);
      border-radius: 14px;
      padding: 14px 16px;
    }

    .caption-card:last-child {
      border-color: var(--yellow);
      border-left-width: 5px;
    }

    .meta {
      font-size: 0.78rem;
      color: var(--muted);
      margin-bottom: 6px;
    }

    .tedim-text {
      font-size: 1.05rem;
      line-height: 1.4;
      font-style: italic;
      color: #d4d4d8;
      margin-bottom: 6px;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .english-text {
      font-size: 1.4rem;
      line-height: 1.45;
      font-weight: 700;
      color: #ffffff;
      white-space: pre-wrap;
      word-break: break-word;
    }

    .error-banner {
      display: none;
      background: #450a0a;
      border: 1px solid #ef4444;
      color: #fecaca;
      border-radius: 12px;
      padding: 10px 14px;
      font-size: 0.92rem;
    }
    #final { display: none; background: #0c0c10; border: 2px solid var(--blue); border-radius: 16px; padding: 12px; overflow-x: auto; }
    #final table { border-collapse: collapse; width: 100%; }
    #final th, #final td { border: 1px solid #333; padding: 8px; vertical-align: top; width: 50%; }
    #final small { color: var(--muted); }
    #finalActions a { color: #93c5fd; margin-right: 12px; }
  </style>
  <script src="https://cdn.jsdelivr.net/npm/marked@12.0.2/marked.min.js"></script>
  <script src="https://cdn.jsdelivr.net/npm/dompurify@3.1.6/dist/purify.min.js"></script>
</head>
<body>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <img class="brand-logo" src="/logo.png" alt="Zomi Talk logo" />
        <div>
          <div class="brand-title">
            <span id="dot" class="dot"></span>
            <span>Zomi Talk</span>
          </div>
          <div id="status" class="status">Ready · Smart pause detection · Tedim → English</div>
        </div>
      </div>
      <div class="controls">
        <button id="startBtn" type="button">Start</button>
        <button id="stopBtn" type="button" disabled>Stop</button>
        <button id="copyBtn" type="button">Copy Transcript</button>
        <button id="clearBtn" type="button">Clear</button>
        <button id="uploadBtn" type="button">Upload Recording</button>
        <input id="fileInput" type="file" accept="audio/*,video/*" hidden />
      </div>
    </header>

    <div id="errorBanner" class="error-banner"></div>

    <section id="final">
      <div id="finalActions">
        <a id="saveLink">Save Recording</a>
        <button id="retryBtn" type="button">Translate again</button>
        <button id="copyFinalBtn" type="button">Copy Result</button>
      </div>
      <div id="finalText"></div>
    </section>

    <main class="transcript-frame">
      <div id="captions" class="transcript-inner">
        <div class="empty">
          Tap <strong>Start</strong> and allow microphone access. Zomi Talk listens for speech and translates automatically whenever there is a pause (or every 10s max).
        </div>
      </div>
    </main>
  </div>

  <script>
    const MAX_CLIP_MS = ${MAX_CLIP_MS};
    const PAUSE_SILENCE_MS = ${PAUSE_SILENCE_MS};
    const VOLUME_THRESHOLD = ${VOLUME_THRESHOLD};

    const startBtn = document.getElementById('startBtn');
    const stopBtn = document.getElementById('stopBtn');
    const copyBtn = document.getElementById('copyBtn');
    const clearBtn = document.getElementById('clearBtn');
    const captionsEl = document.getElementById('captions');
    const statusEl = document.getElementById('status');
    const dotEl = document.getElementById('dot');
    const errorBanner = document.getElementById('errorBanner');

    let stream = null;
    let audioCtx = null;
    let analyser = null;
    let running = false;
    let maxTimer = null;
    let vadTimer = null;
    let activeRecorder = null;
    const lines = [];

    let fullRecorder = null;
    let fullBlob = null;
    let finalMarkdown = '';
    let clipQueue = Promise.resolve();
    const finalEl = document.getElementById('final');
    const finalText = document.getElementById('finalText');
    const saveLink = document.getElementById('saveLink');
    const retryBtn = document.getElementById('retryBtn');

    async function translateFull() {
      if (!fullBlob || !fullBlob.size) return;
      finalEl.style.display = 'block';
      retryBtn.disabled = startBtn.disabled = true;
      finalText.textContent = 'Translating the whole recording. Keep this page open…';
      try {
        if (fullBlob.size > 14 * 1024 * 1024) throw new Error('Recording is too long to send. Save it, and record shorter parts.');
        const ext = fullBlob.type.includes('mp4') ? 'm4a' : 'webm';
        const form = new FormData();
        form.append('audio', fullBlob, 'full.' + ext);
        const res = await fetch('/api/final', { method: 'POST', body: form });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error || ('Request failed (' + res.status + ')'));
        finalMarkdown = data.text;
        finalText.innerHTML = DOMPurify.sanitize(marked.parse(data.text));
        const note = document.createElement('small');
        note.textContent = 'Translated by ' + data.model;
        finalText.appendChild(note);
      } catch (err) {
        finalText.textContent = err.message;
      }
      retryBtn.disabled = startBtn.disabled = false;
    }

    function startFullRecording() {
      const type = pickMimeType();
      const options = { audioBitsPerSecond: 64000 };
      if (type) options.mimeType = type;
      const chunks = [];
      fullRecorder = new MediaRecorder(stream, options);
      fullRecorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      fullRecorder.onstop = () => {
        fullBlob = new Blob(chunks, { type: fullRecorder.mimeType || 'audio/webm' });
        saveLink.href = URL.createObjectURL(fullBlob);
        saveLink.download = 'recording.' + (fullBlob.type.includes('mp4') ? 'm4a' : 'webm');
        translateFull();
      };
      fullRecorder.start(1000);
    }

    retryBtn.addEventListener('click', translateFull);
    const fileInput = document.getElementById('fileInput');
    document.getElementById('uploadBtn').addEventListener('click', () => {
      if (running || startBtn.disabled) return showError('Stop recording or wait for the current translation first.');
      fileInput.click();
    });
    fileInput.addEventListener('change', () => {
      const file = fileInput.files[0];
      if (!file) return;
      showError('');
      fullBlob = file;
      finalMarkdown = '';
      saveLink.href = URL.createObjectURL(file);
      saveLink.download = file.name;
      fileInput.value = '';
      translateFull();
    });
    document.getElementById('copyFinalBtn').addEventListener('click', () => {
      navigator.clipboard.writeText(finalMarkdown).catch(() => showError('Could not copy.'));
    });

    function setStatus(text, state) {
      statusEl.textContent = text;
      dotEl.className = 'dot' + (state ? ' ' + state : '');
    }

    function showError(msg) {
      if (!msg) {
        errorBanner.style.display = 'none';
        errorBanner.textContent = '';
        return;
      }
      errorBanner.style.display = 'block';
      errorBanner.textContent = msg;
    }

    function pickMimeType() {
      const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4'];
      for (const type of candidates) {
        if (window.MediaRecorder && MediaRecorder.isTypeSupported(type)) return type;
      }
      return '';
    }

    function getVolume() {
      if (!analyser) return 0;
      const data = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let i = 0; i < data.length; i++) {
        const v = (data[i] - 128) / 128;
        sum += v * v;
      }
      return Math.sqrt(sum / data.length);
    }

    function appendCaption(tedim, english, isoTime) {
      if (!tedim && !english) return;
      const empty = captionsEl.querySelector('.empty');
      if (empty) empty.remove();

      const timeLabel = new Date(isoTime || Date.now()).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
      });

      const logLine = tedim
        ? '[' + timeLabel + '] ' + tedim + ' -> ' + english
        : '[' + timeLabel + '] ' + english;
      lines.push(logLine);

      const card = document.createElement('article');
      card.className = 'caption-card';

      const meta = document.createElement('div');
      meta.className = 'meta';
      meta.textContent = timeLabel;
      card.appendChild(meta);

      if (tedim) {
        const tedimEl = document.createElement('div');
        tedimEl.className = 'tedim-text';
        tedimEl.textContent = tedim;
        card.appendChild(tedimEl);
      }

      if (english) {
        const engEl = document.createElement('div');
        engEl.className = 'english-text';
        engEl.textContent = english;
        card.appendChild(engEl);
      }

      captionsEl.appendChild(card);
      captionsEl.scrollTop = captionsEl.scrollHeight;
    }

    async function sendClip(blob) {
      if (!blob || blob.size === 0) return;
      setStatus('Translating phrase…', 'busy');
      const form = new FormData();
      const ext = blob.type.includes('mp4') ? 'm4a' : 'webm';
      form.append('audio', blob, 'clip.' + ext);

      const res = await fetch('/api/translate', { method: 'POST', body: form });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.error || ('Request failed (' + res.status + ')'));
      }
      if (data.tedim || data.english) {
        appendCaption(data.tedim, data.english, data.timestamp);
      }
    }

    function recordSegment() {
      if (!running || !stream) return;
      const mimeType = pickMimeType();
      const chunks = [];
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
      activeRecorder = recorder;

      let heardSpeech = false;
      let lastSpeechTime = Date.now();
      const segmentStart = Date.now();

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) chunks.push(e.data);
      };

      recorder.onstop = async () => {
        clearInterval(vadTimer);
        clearTimeout(maxTimer);
        activeRecorder = null;

        const spoke = heardSpeech;
        if (running) recordSegment();

        if (spoke) {
          const blob = new Blob(chunks, { type: recorder.mimeType || 'audio/webm' });
          clipQueue = clipQueue.then(async () => {
            try {
              await sendClip(blob);
              showError('');
              if (running) setStatus('Listening for speech…', 'live');
            } catch (err) {
              showError(err.message);
            }
          });
        }
      };

      recorder.start();

      vadTimer = setInterval(() => {
        if (!running || recorder.state !== 'recording') return;
        const vol = getVolume();
        const now = Date.now();

        if (vol >= VOLUME_THRESHOLD) {
          if (!heardSpeech) {
            heardSpeech = true;
            setStatus('Hearing speech…', 'live');
          }
          lastSpeechTime = now;
        } else if (heardSpeech && (now - lastSpeechTime >= PAUSE_SILENCE_MS)) {
          recorder.stop();
        } else if (!heardSpeech && (now - segmentStart >= 6000)) {
          recorder.stop();
        }
      }, 75);

      maxTimer = setTimeout(() => {
        if (recorder.state === 'recording') recorder.stop();
      }, MAX_CLIP_MS);
    }

    startBtn.addEventListener('click', async () => {
      showError('');
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true } });
        audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        const source = audioCtx.createMediaStreamSource(stream);
        analyser = audioCtx.createAnalyser();
        analyser.fftSize = 512;
        source.connect(analyser);

        running = true;
        finalEl.style.display = 'none';
        finalMarkdown = '';
        startFullRecording();
        startBtn.disabled = true;
        stopBtn.disabled = false;
        setStatus('Listening for speech…', 'live');
        recordSegment();
      } catch (err) {
        showError('Microphone access failed: ' + (err.message || err));
        setStatus('Mic blocked', 'err');
      }
    });

    stopBtn.addEventListener('click', () => {
      running = false;
      if (fullRecorder && fullRecorder.state === 'recording') fullRecorder.stop();
      clearInterval(vadTimer);
      clearTimeout(maxTimer);
      if (activeRecorder && activeRecorder.state === 'recording') {
        activeRecorder.stop();
      }
      if (audioCtx) {
        audioCtx.close().catch(() => {});
        audioCtx = null;
        analyser = null;
      }
      if (stream) {
        stream.getTracks().forEach((t) => t.stop());
        stream = null;
      }
      startBtn.disabled = false;
      stopBtn.disabled = true;
      setStatus('Stopped', '');
    });

    copyBtn.addEventListener('click', async () => {
      if (!lines.length) return;
      try {
        await navigator.clipboard.writeText(lines.join('\\n'));
        const prev = copyBtn.textContent;
        copyBtn.textContent = 'Copied!';
        setTimeout(() => { copyBtn.textContent = prev; }, 1500);
      } catch {
        showError('Could not copy automatically on this browser.');
      }
    });

    clearBtn.addEventListener('click', () => {
      lines.length = 0;
      captionsEl.innerHTML = '<div class="empty">Transcript cleared. Tap <strong>Start</strong> to resume.</div>';
    });
  </script>
</body>
</html>`);
});

app.listen(PORT, () => {
  console.log('Zomi Talk running on port ' + PORT + ' with model ' + MODEL);
});
