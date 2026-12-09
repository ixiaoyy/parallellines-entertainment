import React, { type JSX, useEffect, useRef, useState } from "react";
import { Button } from "@vector-im/compound-web";
import { EventType, JoinRule, KnownMembership, MsgType, RoomStateEvent, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import Modal from "../../Modal";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import { getCurrentLanguage } from "../../languageHandler";
import { isTavernClient } from "./RoomInvites";

const CONTEXT_EVENT = "space.pingxingxian.tavern.sakana_context";
const MEMORY_EVENT = "space.pingxingxian.tavern.sakana_memory";
const SAKANA = "@bot_sakana:matrix.pingxingxian.space";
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
            {settings.enabled ? copy("Sakana 上下文 · 已开", "Sakana context · On") : copy("Sakana 上下文", "Sakana context")}
        </AccessibleButton> : settings.enabled ? <span>{copy("Sakana 上下文已开启", "Sakana context is on")}</span> : null}
        <AccessibleButton kind="secondary" element="button" type="button"
            onClick={() => Modal.createDialog(SakanaMemoryDialog, { client, room })}>
            {copy("长期记忆", "Long-term memory")}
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

type MemoryAction = "view" | "forget" | "pause" | "resume" | "clear-room";

function SakanaMemoryDialog({ client, room, onFinished }: { client: MatrixClient; room: Room; onFinished: () => void }): JSX.Element {
    const [enabled, setEnabled] = useState(() => memoryEnabled(room));
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState(false);
    const pending = useRef(false);
    const closed = useRef(false);
    useEffect(() => {
        closed.current = false;
        const refresh = (): void => setEnabled(memoryEnabled(room));
        room.currentState.on(RoomStateEvent.Events, refresh);
        return () => {
            closed.current = true;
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
                // 发送加密的房间通知，不走真实 @、模型生成或短期上下文入口。
                await client.sendMessage(room.roomId, { msgtype: MsgType.Notice, body: `!sakana-memory ${action}` });
                if (!closed.current) setStatus(copy("请求已发送。请在房间里查看 Sakana 的回执。", "Request sent. Check Sakana's reply in the room."));
            }
        } catch {
            if (!closed.current) setStatus(copy("操作未确认，请核对房间权限或稍后重试。", "Could not confirm the action. Check room permissions or try again."));
        } finally {
            pending.current = false;
            if (!closed.current) setBusy(false);
        }
    };
    const owner = canManage(client, room);
    return <BaseDialog title={copy("Sakana 长期记忆", "Sakana long-term memory")} onFinished={onFinished}>
        <p>{enabled ? copy("本房间的长期记忆已开启。Sakana 发出群内告知后才开始积累。", "Long-term memory is on. Sakana starts learning only after notifying this room.")
            : copy("本房间的长期记忆已关闭。", "Long-term memory is off for this room.")}</p>
        <p>{copy("Sakana 只保留本房的常见话题、提问习惯和明确偏好标签，最多 30 天，不保存原文。被 @ 时，相关标签会以明文发给模型。",
            "Sakana keeps only tags for recurring topics, questions, and stated preferences in this room for up to 30 days. It does not keep original messages. Relevant tags are sent to the model in plaintext when Sakana is mentioned.")}</p>
        <h3>{copy("我的记忆", "My memory")}</h3>
        <p>{copy("回执在本房间可见；暂停会清除你的记录和话题贡献，不影响其他成员。", "Replies are visible in this room. Pausing clears your memory and topic contributions without affecting other members.")}</p>
        <div className="mx_SakanaMemoryActions">
            <Button kind="secondary" type="button" disabled={busy || !enabled} onClick={() => void operate("view")}>{copy("在房间里查看", "View in room")}</Button>
            <Button kind="secondary" type="button" disabled={busy} onClick={() => void operate("forget")}>{copy("清除我的记录", "Clear mine")}</Button>
            <Button kind="secondary" type="button" disabled={busy} onClick={() => void operate("pause")}>{copy("暂停个人记忆", "Pause mine")}</Button>
            <Button kind="secondary" type="button" disabled={busy} onClick={() => void operate("resume")}>{copy("恢复个人记忆", "Resume mine")}</Button>
        </div>
        {owner && <>
            <h3>{copy("房间管理", "Room controls")}</h3>
            <p>{copy("关闭会清除本房长期记录。清空后可以继续积累，两种操作都保留成员的退出选择和短期上下文设置。",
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
        <BaseDialog title={copy("Sakana 群聊上下文", "Sakana conversation context")} onFinished={onFinished}>
            <form onSubmit={save}>
                <p>{copy("这里只控制近期消息，不改变长期记忆。开启后，Sakana 会先在群里告知；被点名时，会把设置范围内的同房文字以明文发给模型。",
                        "This controls recent messages only, not long-term memory. When enabled, Sakana notifies the room before including selected recent text in plaintext when mentioned.")}</p>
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

