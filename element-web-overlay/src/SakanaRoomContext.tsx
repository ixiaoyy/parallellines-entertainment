import React, { type JSX, useEffect, useRef, useState } from "react";
import { Button } from "@vector-im/compound-web";
import { EventType, JoinRule, KnownMembership, RoomStateEvent, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import Modal from "../../Modal";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import { getCurrentLanguage } from "../../languageHandler";
import { isTavernClient } from "./RoomInvites";
import { requestSakanaMemory, SAKANA, type MemoryAction } from "./SakanaMemoryControl";

const CONTEXT_EVENT = "space.pingxingxian.tavern.sakana_context";
const MEMORY_EVENT = "space.pingxingxian.tavern.sakana_memory";
type Settings = { enabled: boolean; max_messages: number; max_minutes: number; exclude_mentions_to_others: boolean };
const DEFAULT_SETTINGS: Settings = { enabled: false, max_messages: 8, max_minutes: 10, exclude_mentions_to_others: true };

declare module "matrix-js-sdk/src/types" {
    interface StateEvents {
        [CONTEXT_EVENT]: Settings;
        [MEMORY_EVENT]: { enabled: boolean };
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

/** 房间说明复用正式设置；不发送消息，也不暴露成员的个人记录。 */
export function SakanaRoomNotes({ room }: { room: Room }): JSX.Element | null {
    const [, refresh] = useState(0);
    useEffect(() => {
        const redraw = (): void => { refresh(n => n + 1); };
        room.currentState.on(RoomStateEvent.Events, redraw);
        return () => { room.currentState.off(RoomStateEvent.Events, redraw); };
    }, [room.currentState]);
    if (!canUse(room)) return null;
    const { enabled, max_messages, max_minutes } = readSettings(room);
    const remembers = memoryEnabled(room);
    return <>
        <p>{copy("@ Sakana 时，你发给它的文字会交给 AI 生成回复。", "When you mention Sakana, your message is sent to an AI service for a reply.")}</p>
        {enabled && <p>{copy(`AI 也可能收到开启后最近 ${max_minutes} 分钟内的最多 ${max_messages} 条群聊文字。`,
            `The AI service may also receive up to ${max_messages} recent text messages from the last ${max_minutes} minutes, posted after this was enabled.`)}</p>}
        {remembers && <p>{copy("Sakana 最多记住 30 天的常聊话题和偏好，不保存原话。回复时可能把有关内容交给 AI。",
            "Sakana remembers recurring topics and preferences for up to 30 days, not the original messages. Relevant details may be sent to the AI service when it replies.")}</p>}
    </>;
}

/** 给房主显示设置入口；功能说明只在房间资料展示。 */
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
    const owner = canManage(client, room);
    return <>
        {owner ? <AccessibleButton
            kind="secondary"
            element="button"
            type="button"
            data-context-enabled={settings.enabled}
            onClick={() => {
                Modal.createDialog(SakanaContextDialog, { client, room });
            }}
        >
            {settings.enabled ? copy("参考最近聊天 · 已开", "Recent chat · On") : copy("参考最近聊天", "Recent chat")}
        </AccessibleButton> : null}
        <AccessibleButton kind="secondary" element="button" type="button"
            onClick={() => Modal.createDialog(SakanaMemoryDialog, { client, room })}>
            {copy("聊天记忆", "Chat memory")}
        </AccessibleButton>
    </>;
}

/** 房间开关只放布尔值，不把任何推断、成员资料或摘要写入 Matrix 房间状态。 */
function memoryEnabled(room: Room): boolean {
    const current = room.currentState.getStateEvents(MEMORY_EVENT, "");
    if (!current) return true;
    const creator = room.currentState.getStateEvents(EventType.RoomCreate, "")?.getSender();
    return Boolean(creator && current.getSender() === creator && current.getContent().enabled === true);
}

function SakanaMemoryDialog({ client, room, onFinished }: { client: MatrixClient; room: Room; onFinished: () => void }): JSX.Element {
    const [enabled, setEnabled] = useState(() => memoryEnabled(room));
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const closed = useRef(false);
    const request = useRef<AbortController | undefined>(undefined);
    useEffect(() => {
        closed.current = false;
        const refresh = (): void => setEnabled(memoryEnabled(room));
        room.currentState.on(RoomStateEvent.Events, refresh);
        return () => {
            closed.current = true;
            request.current?.abort();
            room.currentState.off(RoomStateEvent.Events, refresh);
        };
    }, [room.currentState]);

    const operate = async (action: MemoryAction | "toggle"): Promise<void> => {
        if (pending.current || !isTavernClient(client) || !canUse(room)) return;
        if ((action === "toggle" || action === "clear-room") && !canManage(client, room)) return;
        pending.current = true;
        setBusy(true);
        setStatus("");
        try {
            if (action === "toggle") {
                if (enabled !== memoryEnabled(room)) {
                    setEnabled(memoryEnabled(room));
                    setStatus(copy("设置已更新，请按当前状态重新选择。", "The setting changed. Review the current state and try again."));
                    return;
                }
                await client.sendStateEvent(room.roomId, MEMORY_EVENT, { enabled: !enabled }, "");
                if (!closed.current) setEnabled(!enabled);
            } else {
                // 只在发起操作的窗口显示结果，关闭窗口后不把回执转到群里。
                request.current = new AbortController();
                const result = await requestSakanaMemory(client, room.roomId, action, request.current.signal);
                if (!closed.current) setStatus(result);
            }
        } catch {
            if (!closed.current) setStatus(copy("没收到确认。请先查看当前设置，再决定是否重试。", "No confirmation received. Check the current state before trying again."));
        } finally {
            request.current = undefined;
            pending.current = false;
            if (!closed.current) setBusy(false);
        }
    };
    const owner = canManage(client, room);
    return <BaseDialog title={copy("Sakana 的聊天记忆", "Sakana chat memory")} onFinished={onFinished}>
        {owner && <p>{enabled ? copy("聊天记忆已开启，成员可在房间说明里查看用途。", "Chat memory is on. Members can read about it in room info.")
            : copy("聊天记忆已关闭。", "Chat memory is off.")}</p>}
        <h3>{copy("我的记忆", "My memory")}</h3>
        <p>{copy("暂停会清除你的记录，不影响其他成员。", "Pausing clears your records without affecting other members.")}</p>
        <div className="mx_SakanaMemoryActions">
            <Button kind="secondary" type="button" disabled={busy || !enabled} onClick={() => void operate("view")}>{copy("查看我的记录", "View my records")}</Button>
            <Button kind="secondary" type="button" disabled={busy} onClick={() => void operate("forget")}>{copy("清除我的记录", "Clear mine")}</Button>
            <Button kind="secondary" type="button" disabled={busy} onClick={() => void operate("pause")}>{copy("暂停个人记忆", "Pause mine")}</Button>
            <Button kind="secondary" type="button" disabled={busy} onClick={() => void operate("resume")}>{copy("恢复个人记忆", "Resume mine")}</Button>
        </div>
        {owner && <>
            <h3>{copy("房间管理", "Room controls")}</h3>
            <p>{copy("关闭会清除这个房间的记忆。只清空的话，之后还会重新记。两种操作都保留成员的暂停选择，也不影响参考最近聊天的设置。",
                "Turning memory off clears this room's long-term records. Clearing lets it learn again. Both preserve members' opt-outs and short-term context settings.")}</p>
            <div className="mx_SakanaMemoryActions">
                <Button kind="secondary" type="button" disabled={busy} onClick={() => void operate("toggle")}>
                    {enabled ? copy("关闭并清除", "Turn off and clear") : copy("开启长期记忆", "Turn on memory")}
                </Button>
                <Button kind="secondary" type="button" disabled={busy || !enabled} onClick={() => void operate("clear-room")}>
                    {copy("清空全房记录", "Clear room memory")}
                </Button>
            </div>
        </>}
        {status && <p role="status">{status}</p>}
    </BaseDialog>;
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
        <BaseDialog title={copy("让 Sakana 参考最近的聊天", "Let Sakana use recent chat")} onFinished={onFinished}>
            <form onSubmit={save}>
                <p>{copy("开启后，房间说明会告诉成员：有人 @ Sakana 时，最近的部分群聊文字也会交给 AI。聊天记忆不受影响。",
                        "The room info will explain that recent messages may be sent to the AI service when Sakana is mentioned. This does not change chat memory.")}</p>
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
                    {copy("不参考 @ 其他成员的消息", "Exclude messages that mention other members")}
                </label></p>
                <p>{copy("开启后，@ 其他成员的整条消息都不会拿来参考；发给 Sakana 的这一条仍会处理。",
                        "Exclude background messages that mention other members, even if they contain text. The current message mentioning Sakana is still processed.")}</p>
                <p>{copy("只参考开启后这个房间的新文字；条数和时间都要符合上面的设置。", "Both limits apply. Only text posted in this room after enabling is included; attachments and other rooms are excluded.")}</p>
                <Button kind="primary" type="submit" disabled={!valid || busy}>
                    {copy("保存", "Save")}
                </Button>
                {status && <p role="status">{status}</p>}
            </form>
        </BaseDialog>
    );
}

