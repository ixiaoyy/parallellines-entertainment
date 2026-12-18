import React, { type JSX, useEffect, useState } from "react";
import { KnownMembership, type Room } from "matrix-js-sdk/src/matrix";

import { getCurrentLanguage } from "../../languageHandler";
import { isTavernClient } from "./RoomInvites";
import { SakanaRoomNotes } from "./SakanaRoomContext";
import { readWechatRoomScope, wechatRoomScopeChanges } from "./WechatBinding";

/** 只在已加入房间的资料面板显示功能说明；原有房间介绍仍由原生组件负责。 */
export function TavernRoomNotes({ room }: { room: Room }): JSX.Element | null {
    if (!isTavernClient(room.client) || room.getMyMembership() !== KnownMembership.Join || room.isSpaceRoom()) return null;
    return <RoomNotes room={room} />;
}

function RoomNotes({ room }: { room: Room }): JSX.Element {
    const { client, roomId } = room;
    const [scope, setScope] = useState<"off" | "connected" | "room" | "unknown">();
    const [revision, refresh] = useState(0);
    const zh = /^zh(?:[-_]|$)/i.test(getCurrentLanguage());

    useEffect(() => {
        const changed = (): void => { refresh(n => n + 1); };
        wechatRoomScopeChanges.addEventListener(roomId, changed);
        return () => wechatRoomScopeChanges.removeEventListener(roomId, changed);
    }, [roomId]);

    useEffect(() => {
        const abort = new AbortController();
        void readWechatRoomScope(client, roomId, abort.signal).then((next) => {
            if (!abort.signal.aborted) setScope(next);
        }, () => {
            // 读不到转发设置时不假装已关闭，只在资料里保留一般说明。
            if (!abort.signal.aborted) setScope("unknown");
        });
        return () => abort.abort();
    }, [client, roomId, revision]);

    return <div className="mx_TavernRoomNotes">
        {scope === "unknown" && <p>{zh ? "如果房主开了微信转发，这里的新文字可能发到已连接成员的微信。" :
            "If the room owner has enabled WeChat forwarding, new text messages may be sent to connected members on WeChat."}</p>}
        {scope && scope !== "off" && scope !== "unknown" && <p>{zh
            ? (scope === "room" ? "这里的新文字可能发到已连接成员的微信，即使你没连接微信。" : "连接微信后，你在这里发的新文字可能发到其他已连接成员的微信。")
            : (scope === "room" ? "New text messages may be sent to connected members on WeChat, even if you have not connected WeChat." : "If you connect WeChat, your new text messages may be sent to other connected members on WeChat.")}</p>}
        <SakanaRoomNotes room={room} />
    </div>;
}
