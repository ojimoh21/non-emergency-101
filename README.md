# Non-emergency 101 call assistant

A personal project, inspired by my previous work in policing: a live transcript
of a 101-style non-emergency call, and a summary for the call handler once the
call ends. It isn't affiliated with or used by any police force.

Built with Next.js (App Router), TypeScript,
Tailwind CSS and [AssemblyAI](https://www.assemblyai.com).

## What it does

- **Live transcript:** streams microphone audio to AssemblyAI's Real-time
  Speech-to-Text, with speaker labels.
- **Privacy:** names, phone numbers and email addresses are redacted.
- **Summary:** when the call ends, the transcript is summarised by AssemblyAI's
  LLM Gateway, using a prompt written for 101 calls.

## How it works

1. **Start call:** the browser asks `/api/get-streaming-token` for a short-lived
   token. The server creates it with the API key, so the key never reaches the
   browser.
2. **During the call:** the browser records the microphone at 16 kHz, converts
   each chunk to 16-bit PCM, and sends it to AssemblyAI using the token. Each
   turn of the conversation is shown as it arrives.
3. **End call:** the session is closed, and the transcript is sent to
   `/api/get-call-summary`, which asks the LLM Gateway for a summary.

| File | Runs on | Job |
|---|---|---|
| `components/SupportCallAssistant.tsx` | Browser | The page, call state and controls |
| `lib/microphone.ts`, `public/microphone-worklet.js` | Browser | Microphone capture and audio conversion |
| `lib/assemblyai.ts` | Browser | The live transcription session |
| `app/api/get-streaming-token/route.ts` | Server | Creates a temporary streaming token |
| `app/api/get-call-summary/route.ts` | Server | Creates the summary |
| `lib/rate-limit.ts` | Server | Request limits |

## Run it locally

Needs Node.js 20.9 or later and an AssemblyAI API key.

```bash
npm install
cp .env.example .env.local
```

Add your API key to `.env.local`, then:

```bash
npm run dev
```

Open http://localhost:3000 and allow microphone access. Restart the dev server
after changing `.env.local`.

## Limiting costs

Every call and summary is paid for by your API key, so the routes are limited:

- **Request limits:** each visitor can start 10 calls and request 10 summaries a
  minute.
- **Cost caps:** each call can last up to an hour, and transcripts over about an
  hour of speech aren't summarised.

The request limits are kept in memory, so they reset when the server restarts.
A production app would use a shared store, and would also need user accounts,
so only signed-in call handlers could use the routes.

Never commit `.env.local`, and never give a key a `NEXT_PUBLIC_` prefix.
