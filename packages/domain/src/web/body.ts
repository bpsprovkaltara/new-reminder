import { BODY_LIMIT_BYTES, HttpError } from './http';

/** Reads the body but keeps at most one byte over the limit, so a caller can tell "too large" cheaply. */
export async function readBodyBytes(request: Request): Promise<Uint8Array<ArrayBuffer>> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = request.body?.getReader();
  while (reader && size <= BODY_LIMIT_BYTES) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.byteLength;
  }
  if (size > BODY_LIMIT_BYTES) await reader?.cancel();
  return new Uint8Array(Buffer.concat(chunks)).slice(0, BODY_LIMIT_BYTES + 1);
}

/** The JSON body. No body at all reads as `{}`, so the route can name the field that is missing. */
export async function readJsonBody(request: Request): Promise<unknown> {
  const contentType = request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
  if (contentType && contentType !== 'application/json') throw new HttpError(415, 'unsupported_media_type');
  const bytes = await readBodyBytes(request);
  if (bytes.byteLength > BODY_LIMIT_BYTES) throw new HttpError(413, 'payload_too_large');
  if (!contentType) {
    if (bytes.byteLength === 0) return {};
    throw new HttpError(415, 'unsupported_media_type');
  }
  try {
    return JSON.parse(new TextDecoder().decode(bytes), (key, value: unknown) => {
      if (key === '__proto__') throw new SyntaxError('prototype pollution');
      return value;
    });
  } catch {
    throw new HttpError(400, 'bad_request');
  }
}
