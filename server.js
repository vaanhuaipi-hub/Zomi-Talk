const express = require('express');
const multer = require('multer');
const path = require('path');
const { GoogleGenAI } = require('@google/genai');

const app = express();
const PORT = process.env.PORT || 3000;
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const MAX_CLIP_MS = 10000;      // Max clip length if someone talks nonstop (10s)
const PAUSE_SILENCE_MS = 1200; // Send clip after 1.2s of silence once speech starts
const VOLUME_THRESHOLD = 0.025; // Mic sensitivity (lower = more sensitive)

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 }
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
      color:
