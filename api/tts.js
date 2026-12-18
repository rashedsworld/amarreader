// api/tts.js
// GET /api/tts?t=<text>&v=<voice>&r=<rate> → audio/mpeg
// Tries Microsoft Edge TTS first, then Google Translate TTS as a fallback.

const { MsEdgeTTS, OUTPUT_FORMAT } = require('msedge-tts');

const VOICES = new Set([
  'bn-BD-NabanitaNeural',
  'bn-BD-PradeepNeural',
  'bn-IN-TanishaaNeural',
  'bn-IN-BashkarNeural',
  'en-US-AriaNeural',
  'en-US-GuyNeural',
  'en-IN-NeerjaNeural',
  'en-IN-PrabhatNeural',
  'ar-SA-ZariyahNeural',
  'ar-SA-HamedNeural',
  'ar-EG-SalmaNeural',
  'ar-EG-ShakirNeural',
]);

const message = error =>
  String((error && error.message) || error).slice(0, 200);

async function withTimeout(operation, ms, label) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);

  try {
    return await operation(controller.signal);
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`${label} timed out`);
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function edge(text, voice, rate) {
  async function synthesize() {
    const tts = new MsEdgeTTS();

    await tts.setMetadata(
      voice,
      OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3
    );

    const output = await tts.toStream(text, {
      rate: `${rate >= 0 ? '+' : ''}${rate}%`,
    });

    const stream = output.audioStream || output;
    const chunks = [];

    for await (const chunk of stream) {
      chunks.push(Buffer.from(chunk));
    }

    const audio = Buffer.concat(chunks);
    if (!audio.length) throw new Error('Microsoft returned empty audio');

    return audio;
  }

  try {
    return await withTimeout(synthesize, 12000, 'Microsoft voice');
  } catch {
    // The service occasionally drops a request; retry once.
    return withTimeout(synthesize, 12000, 'Microsoft voice');
  }
}

function splitIntoPieces(text, maxLength = 180) {
  const pieces = [];
  let remaining = text;

  while (remaining.length > maxLength) {
    let splitAt = Math.max(
      remaining.lastIndexOf('। ', maxLength),
      remaining.lastIndexOf('؟ ', maxLength),
      remaining.lastIndexOf('، ', maxLength),
      remaining.lastIndexOf(', ', maxLength),
      remaining.lastIndexOf('; ', maxLength),
      remaining.lastIndexOf(' ', maxLength)
    );

    if (splitAt < 40) splitAt = maxLength;

    pieces.push(remaining.slice(0, splitAt + 1).trim());
    remaining = remaining.slice(splitAt + 1).trim();
  }

  if (remaining) pieces.push(remaining);
  return pieces.filter(Boolean);
}

async function google(text, voice) {
  const language = voice.slice(0, 2);
  const audioChunks = [];

  for (const piece of splitIntoPieces(text)) {
    const url =
      'https://translate.google.com/translate_tts' +
      `?ie=UTF-8&client=tw-ob&tl=${language}&q=${encodeURIComponent(piece)}`;

    const response = await withTimeout(
      signal =>
        fetch(url, {
          signal,
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0 Safari/537.36',
            Referer: 'https://translate.google.com/',
          },
        }),
      10000,
      'Google voice'
    );

    if (!response.ok) {
      throw new Error(`Google voice answered ${response.status}`);
    }

    const contentType = response.headers.get('content-type') || '';
    const audio = Buffer.from(await response.arrayBuffer());

    // Reject successful HTML/text error pages instead of passing them to the audio player.
    if (!audio.length || !contentType.toLowerCase().includes('audio/')) {
      throw new Error(
        `Google returned a non-audio response (${contentType || 'unknown content type'})`
      );
    }

    audioChunks.push(audio);
  }

  const result = Buffer.concat(audioChunks);
  if (!result.length) throw new Error('Google returned empty audio');

  return result;
}

module.exports = async (req, res) => {
  try {
    const requiredKey = process.env.ACCESS_KEY;

    if (requiredKey && req.headers['x-access-key'] !== requiredKey) {
      return res.status(401).json({ error: 'Access key required' });
    }

    if (req.query.diag) {
      const sample = 'আমি বাংলায় গান গাই';
      const diagnostic = {
        node: process.version,
        edge: 'ok',
        google: 'ok',
      };

      try {
        diagnostic.edgeBytes = (
          await edge(sample, 'bn-BD-NabanitaNeural', 0)
        ).length;
      } catch (error) {
        diagnostic.edge = message(error);
      }

      try {
        diagnostic.edgeArabicBytes = (
          await edge('مرحبا بكم في القارئ', 'ar-SA-ZariyahNeural', 0)
        ).length;
      } catch (error) {
        diagnostic.edgeArabic = message(error);
      }

      try {
        diagnostic.googleBytes = (
          await google(sample, 'bn-BD-NabanitaNeural')
        ).length;
      } catch (error) {
        diagnostic.google = message(error);
      }

      return res
        .status(200)
        .setHeader('Cache-Control', 'no-store')
        .json(diagnostic);
    }

    let text = String(req.query.t || '')
      .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u200B\u200C\uFEFF\u00AD\u2060]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 700);

    const isBangla = (text.match(/[ঀ-৿]/g) || []).length > 2;
    const isArabic = !isBangla && (text.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/g) || []).length > 2;

    text = text
      .replace(/&/g, isBangla ? ' এবং ' : isArabic ? ' و ' : ' and ')
      .replace(/[<>"]/g, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();

    const voice = String(req.query.v || '');
    const requestedRate = Number(req.query.r);
    const rate = Math.max(
      -50,
      Math.min(100, Number.isFinite(requestedRate) ? Math.round(requestedRate) : 0)
    );

    if (!text || !/[\p{L}\p{N}]/u.test(text) || !VOICES.has(voice)) {
      return res.status(400).json({ error: 'Bad request' });
    }

    let audio;
    let engine = 'edge';
    let microsoftError = '';

    try {
      audio = await edge(text, voice, rate);
    } catch (error) {
      microsoftError = message(error);
      console.error('tts edge failed:', microsoftError);

      try {
        audio = await google(text, voice);
        engine = 'google';
      } catch (googleError) {
        console.error('tts google failed:', message(googleError));

        return res.status(502).json({
          error: 'Natural voice is unavailable right now',
          detail: `Microsoft: ${microsoftError} · Google: ${message(googleError)}`,
        });
      }
    }

    res.status(200);
    res.setHeader('Content-Type', 'audio/mpeg');
    res.setHeader('X-TTS-Engine', engine);
    res.setHeader(
      'Cache-Control',
      requiredKey
        ? 'private, max-age=86400'
        : 'public, max-age=86400, s-maxage=2592000, immutable'
    );

    return res.send(audio);
  } catch (error) {
    console.error('tts', message(error));
    return res.status(502).json({
      error: 'Natural voice is unavailable right now',
      detail: message(error),
    });
  }
};
