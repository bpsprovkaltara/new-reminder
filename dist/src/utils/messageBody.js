"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getInteractivePayload = getInteractivePayload;
exports.mapQuickReplyId = mapQuickReplyId;
exports.extractBody = extractBody;
function parseNativeFlowId(nativeFlow) {
    if (!nativeFlow)
        return null;
    if (nativeFlow.paramsJson) {
        try {
            const parsed = JSON.parse(nativeFlow.paramsJson);
            return parsed.id ?? parsed.button_id ?? parsed.response_json?.id ?? nativeFlow.name ?? null;
        }
        catch {
            return nativeFlow.name ?? null;
        }
    }
    return nativeFlow.name ?? null;
}
function getInteractivePayload(message) {
    try {
        if (message.selectedButtonId)
            return String(message.selectedButtonId).trim();
        if (message.selectedRowId)
            return String(message.selectedRowId).trim();
        const raw = message.raw?.message;
        return (raw?.buttonsResponseMessage?.selectedButtonId
            ?? raw?.listResponseMessage?.singleSelectReply?.selectedRowId
            ?? raw?.templateButtonReplyMessage?.selectedId
            ?? parseNativeFlowId(raw?.interactiveResponseMessage?.nativeFlowResponseMessage)
            ?? null);
    }
    catch {
        return null;
    }
}
function mapQuickReplyId(id) {
    if (!id)
        return null;
    const m = /^qr_([1-4])$/.exec(id);
    if (m)
        return m[1];
    return id;
}
function extractBody(message) {
    const interactive = getInteractivePayload(message);
    if (interactive)
        return mapQuickReplyId(interactive) ?? interactive;
    return (message.body ?? '').trim();
}
