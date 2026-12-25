import { randomUUID } from "node:crypto";
import { apiUrl, causeOf, headersFor, readFailure } from "./http.ts";
import { ModelError, type ModelEndpoint } from "./types.ts";

/** The most sound that is taken from a speech program. */
export const mostSpeechBytes = 20 * 1024 * 1024;
/** How long a speech program may take for one piece. */
const patienceMs = 60_000;

type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();

function joined(pieces: Uint8Array[]): Bytes {
  const all = new Uint8Array(pieces.reduce((sum, piece) => sum + piece.byteLength, 0));
  let at = 0;
  for (const piece of pieces) { all.set(piece, at); at += piece.byteLength; }
  return all;
}

/** A form with one file. The boundary is made anew each time, so nothing in a field can end a part. */
function formOf(fields: Record<string, string>, file: { type: string; bytes: Uint8Array }): { type: string; body: Bytes } {
  const boundary = `----newharness${randomUUID().replaceAll("-", "")}`;
  const pieces: Uint8Array[] = [];
  for (const [name, value] of Object.entries(fields)) {
    pieces.push(encoder.encode(`--${boundary}\r\ncontent-disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  pieces.push(encoder.encode(`--${boundary}\r\ncontent-disposition: form-data; name="file"; filename="speech.wav"\r\ncontent-type: ${file.type}\r\n\r\n`));
  pieces.push(file.bytes, encoder.encode(`\r\n--${boundary}--\r\n`));
  return { type: `multipart/form-data; boundary=${boundary}`, body: joined(pieces) };
}

async function post(endpoint: ModelEndpoint, path: string, headers: Record<string, string>, body: string | Bytes, signal: AbortSignal): Promise<Response> {
  let response: Response;
  try {
    response = await endpoint.fetch(apiUrl(endpoint, path), { method: "POST", headers, body, signal: AbortSignal.any([signal, AbortSignal.timeout(patienceMs)]) });
  } catch (error) {
    if (signal.aborted) throw new ModelError("interrupted", "Stopped.");
    throw new ModelError("unreachable", `The speech program could not be reached: ${causeOf(error)}`);
  }
  if (!response.ok) throw await readFailure(response);
  return response;
}

/** The body, as far as `most` bytes. A longer one is given up, not kept. */
async function bytesOf(response: Response, most: number, signal: AbortSignal): Promise<Bytes> {
  const tooMuch = () => new ModelError("refused", `The speech program sent more than ${Math.round(most / (1024 * 1024))} MB of sound, which is more than is taken. Try a shorter text.`);
  if (Number(response.headers.get("content-length")) > most) {
    await response.body?.cancel().catch(() => { /* it is given up either way */ });
    throw tooMuch();
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const pieces: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    let piece: Uint8Array | undefined;
    try {
      piece = (await reader.read()).value;
    } catch (error) {
      if (signal.aborted) throw new ModelError("interrupted", "Stopped.");
      throw new ModelError("unreachable", `The speech program stopped mid-answer: ${causeOf(error)}`);
    }
    if (piece === undefined) break;
    length += piece.byteLength;
    if (length > most) {
      await reader.cancel().catch(() => { /* it is given up either way */ });
      throw tooMuch();
    }
    pieces.push(piece);
  }
  return joined(pieces);
}

const letters = (bytes: Uint8Array, from: number): string => String.fromCharCode(...bytes.subarray(from, from + 4));
/** Whether this begins as a WAV file does. What is in it is not looked at here. */
export const looksLikeWav = (bytes: Uint8Array): boolean => bytes.byteLength >= 12 && letters(bytes, 0) === "RIFF" && letters(bytes, 8) === "WAVE";

/**
 * Sound to text. `endpoint.model` is the speech model. The sound is sent as a form, as these programs expect it.
 * Headers a person set for the connection are sent too, but the form's own content type always stays.
 */
export async function transcribe(endpoint: ModelEndpoint, wav: Uint8Array, options: { language?: string; signal: AbortSignal }): Promise<string> {
  const form = formOf(
    { model: endpoint.model, response_format: "json", ...(options.language ? { language: options.language } : {}) },
    { type: "audio/wav", bytes: wav },
  );
  const response = await post(endpoint, "/audio/transcriptions", { ...headersFor(endpoint), "content-type": form.type }, form.body, options.signal);
  let answer: unknown;
  try {
    answer = await response.json();
  } catch {
    if (options.signal.aborted) throw new ModelError("interrupted", "Stopped.");
    throw new ModelError("refused", "The speech program did not answer with text, so this may not be a model that turns speech into text.");
  }
  const text = typeof answer === "object" && answer !== null ? (answer as { text?: unknown }).text : undefined;
  if (typeof text !== "string") throw new ModelError("refused", "The speech program did not answer with text, so this may not be a model that turns speech into text.");
  return text.trim();
}

/** Text to sound, as a WAV file of at most 20 MB. `endpoint.model` is the speech model. */
export async function speak(endpoint: ModelEndpoint, input: { text: string; voice: string; speed: number; signal: AbortSignal }): Promise<Uint8Array> {
  const body = JSON.stringify({ model: endpoint.model, input: input.text, voice: input.voice, speed: input.speed, response_format: "wav" });
  const response = await post(endpoint, "/audio/speech", headersFor(endpoint), body, input.signal);
  const sound = await bytesOf(response, mostSpeechBytes, input.signal);
  if (!looksLikeWav(sound)) throw new ModelError("refused", "The speech program did not answer with WAV sound, so this may not be a model that reads text aloud.");
  return sound;
}

const listOf = (answer: unknown): unknown[] => {
  if (Array.isArray(answer)) return answer as unknown[];
  if (typeof answer !== "object" || answer === null) return [];
  const { voices, data } = answer as { voices?: unknown; data?: unknown };
  if (Array.isArray(voices)) return voices as unknown[];
  return Array.isArray(data) ? (data as unknown[]) : [];
};

const voiceName = (entry: unknown): string | undefined => {
  if (typeof entry === "string") return entry;
  if (typeof entry !== "object" || entry === null) return undefined;
  const { id, voice_id: voiceId, name } = entry as { id?: unknown; voice_id?: unknown; name?: unknown };
  return [id, voiceId, name].find((each): each is string => typeof each === "string");
};

/**
 * The voices a speech program names. Not every program has such an address, and those that have do not agree on the answer,
 * so a refusal or an answer that is no list is an empty list. Only a program that cannot be reached is an error.
 */
export async function listVoices(endpoint: ModelEndpoint): Promise<string[]> {
  let response: Response;
  try {
    response = await endpoint.fetch(apiUrl(endpoint, "/audio/voices"), { headers: headersFor(endpoint), signal: AbortSignal.timeout(20_000) });
  } catch (error) {
    throw new ModelError("unreachable", `The speech program could not be reached: ${causeOf(error)}`);
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => { /* nothing of it is wanted */ });
    return [];
  }
  let answer: unknown;
  try { answer = await response.json(); } catch { return []; }
  const names = listOf(answer).map(voiceName).filter((name): name is string => name !== undefined && name !== "" && name.length <= 200);
  return [...new Set(names)].slice(0, 1000);
}
