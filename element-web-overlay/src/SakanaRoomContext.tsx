import React, { type JSX, useEffect, useRef, useState } from "react";
import { Button } from "@vector-im/compound-web";
import { EventType, JoinRule, KnownMembership, RoomStateEvent, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import Modal from "../../Modal";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import { getCurrentLanguage } from "../../languageHandler";
import { isTavernClient } from "./RoomInvites";

const CONTEXT_EVENT = "space.pingxingxian.tavern.sakana_context";
const SAKANA = "@bot_sakana:matrix.pingxingxian.space";
type Settings = { enabled: boolean; max_messages: number; max_minutes: number; exclude_mentions_to_others: boolean };
const DEFAULT_SETTINGS: Settings = { enabled: false, max_messages: 8, max_minutes: 10, exclude_mentions_to_others: true };

declare module "matrix-js-sdk/src/types" {
    interface StateEvents {
        [CONTEXT_EVENT]: Settings;
    }
}

function copy(zh: string, en: string): string {
    return /^zh(?:[-_]|$)/i.test(getCurrentLanguage()) ? zh : en;
}

function canUse(room: Room): boolean {
    return !room.isSpaceRoom() && room.getMyMembership() === KnownMembership.Join &&
        room.getJoinRule() === JoinRule.Invite && room.hasEncryptionStateEvent() &&
        room.getMember(SAKANA)?.membership === KnownMembership.Join;
}

function canManage(client: MatrixClient, room: Room): boolean {
    return room.currentState.getStateEvents(EventType.RoomCreate, "")?.getSender() === client.getUserId();
}

/** 非法或未知房间状态始终按关闭处理；只读已同步的当前房间。 */
function readSettings(room: Room): Settings {
    const creator = room.currentState.getStateEvents(EventType.RoomCreate, "")?.getSender();
    const event = room.currentState.getStateEvents(CONTEXT_EVENT, "");
    const raw = event?.getContent();
    if (!creator || event?.getSender() !== creator || !raw || typeof raw.enabled !== "boolean" ||
        typeof raw.exclude_mentions_to_others !== "boolean" || !Number.isInteger(raw.max_messages) ||
        raw.max_messages < 1 || raw.max_messages > 20 || !Number.isInteger(raw.max_minutes) ||
        raw.max_minutes < 1 || raw.max_minutes > 30) return DEFAULT_SETTINGS;
    return { enabled: raw.enabled, max_messages: raw.max_messages, max_minutes: raw.max_minutes,
        exclude_mentions_to_others: raw.exclude_mentions_to_others };
}

/** 房主可配置；其他成员只看到本房间上下文已开，不出现无权限按钮。 */
export function SakanaRoomContextControls({ client, room }: { client: MatrixClient; room: Room }): JSX.Element | null {
    const [, refresh] = useState(0);
    useEffect(() => {
        const update = (): void => { refresh((value) => value + 1); };
        const state = room.currentState;
        state.on(RoomStateEvent.Events, update);
        return () => { state.off(RoomStateEvent.Events, update); };
    }, [room.currentState]);

    if (!isTavernClient(client) || !canUse(room)) return null;
    const settings = readSettings(room);
    if (!canManage(client, room)) {
        return settings.enabled ? <span>{copy("Sakana 上下文已开启", "Sakana context is on")}</span> : null;
    }
    return (
        <AccessibleButton
            kind="secondary"
            element="button"
            type="button"
            data-context-enabled={settings.enabled}
            onClick={() => {
                Modal.createDialog(SakanaContextDialog, { client, room });
            }}
        >
            {settings.enabled ? copy("Sakana 上下文 · 已开", "Sakana context · On") : copy("Sakana 上下文", "Sakana context")}
        </AccessibleButton>
    );
}

function SakanaContextDialog({ client, room, onFinished }: { client: MatrixClient; room: Room; onFinished: () => void }): JSX.Element {
    const [original] = useState(() => room.currentState.getStateEvents(CONTEXT_EVENT, "")?.getId());
    const [settings, setSettings] = useState(() => readSettings(room));
    const [status, setStatus] = useState("");
    const pending = useRef(false);
    const closed = useRef(false);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        closed.current = false;
        return () => { closed.current = true; };
    }, []);

    const valid = Number.isInteger(settings.max_messages) && settings.max_messages >= 1 && settings.max_messages <= 20 &&
        Number.isInteger(settings.max_minutes) && settings.max_minutes >= 1 && settings.max_minutes <= 30;
    const save = async (event: React.FormEvent): Promise<void> => {
        event.preventDefault();
        if (!valid || pending.current || !isTavernClient(client) || !canUse(room) || !canManage(client, room)) return;
        // 提交前检查已读到的状态，不用旧弹窗覆盖另一个窗口已经保存的选择。
        if (room.currentState.getStateEvents(CONTEXT_EVENT, "")?.getId() !== original) {
            setStatus(copy("设置已在别处更新。请关闭后重新打开。", "Settings changed elsewhere. Reopen this dialog."));
            return;
        }
        pending.current = true;
        setBusy(true);
        setStatus("");
        try {
            await client.sendStateEvent(room.roomId, CONTEXT_EVENT, settings, "");
            if (!closed.current) onFinished();
        } catch {
            if (!closed.current) setStatus(copy("未能保存设置。请核对房间权限后重试。", "Could not save. Check your room permissions and retry."));
        } finally {
            pending.current = false;
            if (!closed.current) setBusy(false);
        }
    };

    return (
        <BaseDialog title={copy("Sakana 群聊上下文", "Sakana conversation context")} onFinished={onFinished}>
            <form onSubmit={save}>
                <p>{copy("关闭时只发送点名 Sakana 的当前消息。开启后，Sakana 会在群里告知：被点名时会把设置范围内的同房文字以明文发给模型。",
                        "When off, only the triggering message is sent. When on, Sakana will notify the room that mentioning it sends the selected recent text to the model in plaintext.")}</p>
                <p><label>
                    <input type="checkbox" checked={settings.enabled} disabled={busy} onChange={(event) =>
                        setSettings({ ...settings, enabled: event.target.checked })} />
                    {copy("允许使用本房间近期消息", "Use recent messages from this room")}
                </label></p>
                <p><label>
                    {copy("最多消息条数（1–20）", "Maximum messages (1–20)")}{' '}
                    <input type="number" min={1} max={20} value={Number.isNaN(settings.max_messages) ? "" : settings.max_messages}
                        disabled={busy} required onChange={(event) => setSettings({ ...settings, max_messages: event.target.valueAsNumber })} />
                </label></p>
                <p><label>
                    {copy("最近分钟数（1–30）", "Look back (1–30 minutes)")}{' '}
                    <input type="number" min={1} max={30} value={Number.isNaN(settings.max_minutes) ? "" : settings.max_minutes}
                        disabled={busy} required onChange={(event) => setSettings({ ...settings, max_minutes: event.target.valueAsNumber })} />
                </label></p>
                <p><label>
                    <input type="checkbox" checked={settings.exclude_mentions_to_others} disabled={busy} onChange={(event) =>
                        setSettings({ ...settings, exclude_mentions_to_others: event.target.checked })} />
                    {copy("过滤 @ 其他成员的消息", "Exclude messages that mention other members")}
                </label></p>
                <p>{copy("打开后，背景会排除点名其他成员的整条消息，即使有正文；当前点名 Sakana 的消息仍会正常处理。",
                        "Exclude background messages that mention other members, even if they contain text. The current message mentioning Sakana is still processed.")}</p>
                <p>{copy("条数和时间同时生效。只算开启后的同房文字，不包含附件或其他房间。", "Both limits apply. Only text posted in this room after enabling is included; attachments and other rooms are excluded.")}</p>
                <Button kind="primary" type="submit" disabled={!valid || busy}>
                    {copy("保存", "Save")}
                </Button>
                {status && <p role="status">{status}</p>}
            </form>
        </BaseDialog>
    );
}

