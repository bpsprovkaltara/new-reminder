import type { WAMessage } from '@whiskeysockets/baileys';

type MessageLike = {
  body?: string;
  selectedButtonId?: string | null;
  selectedRowId?: string | null;
  raw?: unknown;
};

function parseNativeFlowId(
  nativeFlow: {
    name?: string | null;
    paramsJson?: string | null;
  } | null | undefined,
): string | null {
  if (!nativeFlow) return null;
  if (nativeFlow.paramsJson) {
    try {
      const parsed = JSON.parse(nativeFlow.paramsJson) as {
        id?: string;
        button_id?: string;
        response_json?: { id?: string };
      };
      return parsed.id ?? parsed.button_id ?? parsed.response_json?.id ?? nativeFlow.name ?? null;
    } catch {
      return nativeFlow.name ?? null;
    }
  }
  return nativeFlow.name ?? null;
}

export function getInteractivePayload(message: MessageLike): string | null {
  try {
    if (message.selectedButtonId) return String(message.selectedButtonId).trim();
    if (message.selectedRowId) return String(message.selectedRowId).trim();

    const raw = (
      message.raw as
        | {
            message?: {
              buttonsResponseMessage?: { selectedButtonId?: string };
              listResponseMessage?: { singleSelectReply?: { selectedRowId?: string } };
              templateButtonReplyMessage?: { selectedId?: string };
              interactiveResponseMessage?: {
                nativeFlowResponseMessage?: {
                  name?: string;
                  paramsJson?: string;
                };
              };
            };
          }
        | undefined
    )?.message;

    return (
      raw?.buttonsResponseMessage?.selectedButtonId
      ?? raw?.listResponseMessage?.singleSelectReply?.selectedRowId
      ?? raw?.templateButtonReplyMessage?.selectedId
      ?? parseNativeFlowId(raw?.interactiveResponseMessage?.nativeFlowResponseMessage)
      ?? null
    );
  } catch {
    return null;
  }
}

export function mapQuickReplyId(id: string | null): string | null {
  if (!id) return null;
  const m = /^qr_([1-4])$/.exec(id);
  if (m) return m[1];
  return id;
}

export function extractBody(message: MessageLike): string {
  const interactive = getInteractivePayload(message);
  if (interactive) return mapQuickReplyId(interactive) ?? interactive;
  return (message.body ?? '').trim();
}

