import { ClientEvent, type MatrixClient, type ReceivedToDeviceMessage } from "matrix-js-sdk/src/matrix";

export const SAKANA = "@bot_sakana:matrix.pingxingxian.space";
const REQUEST = "space.pingxingxian.tavern.sakana_memory.request";
const RESULT = "space.pingxingxian.tavern.sakana_memory.result";
const TIMEOUT_MS = 20_000;
export type MemoryAction = "view" | "forget" | "pause" | "resume" | "clear-room";

/** 使用 Matrix 已有设备加密收发，只等本次操作的回执；永不发送房间消息。 */
export function requestSakanaMemory(client: MatrixClient, room: string, action: MemoryAction, signal: AbortSignal): Promise<string> {
    const device = client.getDeviceId();
    const encryption = client.getCrypto();
    if (!device || !encryption || signal.aborted) return Promise.reject(new Error("memory-device-unavailable"));
    const id = globalThis.crypto.randomUUID();
    return new Promise((resolve, reject) => {
        let pending = true;
        const stop = (): void => {
            pending = false;
            clearTimeout(timer);
            signal.removeEventListener("abort", failed);
            client.off(ClientEvent.ReceivedToDeviceMessage, received);
        };
        const failed = (): void => {
            stop();
            reject(new Error("memory-result-unconfirmed"));
        };
        const received = ({ message, encryptionInfo }: ReceivedToDeviceMessage): void => {
            if (!encryptionInfo || message.type !== RESULT || message.sender !== SAKANA || encryptionInfo.sender !== SAKANA ||
                message.content?.id !== id || message.content.room !== room || typeof message.content.text !== "string") return;
            stop();
            resolve(message.content.text);
        };
        const timer = setTimeout(failed, TIMEOUT_MS);
        signal.addEventListener("abort", failed, { once: true });
        client.on(ClientEvent.ReceivedToDeviceMessage, received);
        void encryption.getUserDeviceInfo([SAKANA], true).then(async (users) => {
            if (!pending) return;
            const targets = [...(users.get(SAKANA)?.keys() ?? [])];
            if (targets.length < 1 || targets.length > 8) throw new Error("memory-bot-device-unavailable");
            // 操作只发给 Sakana 的设备；本人以外的房间成员不会收到请求或回执。
            await client.encryptAndSendToDevice(REQUEST, targets.map(deviceId => ({ userId: SAKANA, deviceId })),
                { id, room, device, action, sentAt: Date.now() });
        }).catch(() => { if (pending) failed(); });
    });
}
