type ErrorResponseLike = {
  clone?: () => ErrorResponseLike;
  status?: unknown;
  text?: () => Promise<string>;
};

function isErrorResponseLike(value: unknown): value is ErrorResponseLike {
  return typeof value === 'object' && value !== null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function messageFromBody(body: unknown): string | null {
  if (!isRecord(body)) return null;
  for (const key of ['error', 'message', 'details', 'hint']) {
    if (key in body && typeof body[key] === 'string') {
      const value = body[key].trim();
      if (!value) continue;
      try {
        const nested = JSON.parse(value) as unknown;
        const nestedMessage = messageFromBody(nested);
        if (nestedMessage) return nestedMessage;
      } catch {
        return value;
      }
      return value;
    }
  }
  return null;
}

export async function functionErrorMessage(error: unknown, functionName: string): Promise<string> {
  const originalMessage = error instanceof Error ? error.message : String(error);
  const context = typeof error === 'object' && error !== null && 'context' in error
    ? error.context
    : null;
  if (!isErrorResponseLike(context)) {
    return `${originalMessage}. Check Supabase Edge Function logs for ${functionName}.`;
  }

  const response = typeof context.clone === 'function' ? context.clone() : context;
  const status = typeof context.status === 'number' ? `HTTP ${context.status}: ` : '';
  if (typeof response.text !== 'function') {
    return `${status}${originalMessage}. Check Supabase Edge Function logs for ${functionName}.`;
  }

  let text: string;
  try {
    text = await response.text();
  } catch (readError) {
    const detail = readError instanceof Error ? readError.message : String(readError);
    return `${status}${originalMessage}. Could not read the error response: ${detail}`;
  }

  if (!text.trim()) return `${status}${originalMessage}. Check Supabase Edge Function logs for ${functionName}.`;
  try {
    const message = messageFromBody(JSON.parse(text) as unknown);
    if (message) return `${status}${message}`;
  } catch {
    return `${status}${text.slice(0, 1000)}`;
  }
  return `${status}${text.slice(0, 1000)}`;
}
