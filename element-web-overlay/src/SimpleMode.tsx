import React, { type FormEvent, type JSX, useEffect, useRef, useState } from "react";
import { EventType, Preset, Visibility, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

import Modal from "../../Modal";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
import createRoom from "../../createRoom";
import { getCurrentLanguage } from "../../languageHandler";
import SettingsStore from "../../settings/SettingsStore";
import { SettingLevel } from "../../settings/SettingLevel";
import { TavernRoomInviteTabs } from "./InviteTabs";
import { isTavernClient } from "./RoomInvites";

const BUBBLE_DEFAULT_KEY = "tavern_bubble_default_v1";

function translated(zh: string, en: string): string {
    return /^zh(?:[-_]|$)/i.test(getCurrentLanguage()) ? zh : en;
}

/** 首次进入默认启用气泡布局；若用户已在账号或设备中选过其他布局，则尊重用户选择。 */
function ensureDefaultBubbleLayout(): void {
    try {
        if (window.localStorage.getItem(BUBBLE_DEFAULT_KEY) === "1") return;
        const accountLayout = SettingsStore.getValueAt(SettingLevel.ACCOUNT, "layout", null, true);
        const deviceLayout = SettingsStore.getValueAt(SettingLevel.DEVICE, "layout", null, true);
        if (!accountLayout && !deviceLayout) {
            void SettingsStore.setValue("layout", null, SettingLevel.DEVICE, "bubble");
        }
        window.localStorage.setItem(BUBBLE_DEFAULT_KEY, "1");
    } catch {
        // 布局偏好写入失败不影响正常聊天。
    }
}

/** 极简一键建群弹窗：只需填群名，默认私密加密，建好后直接衔接发链接与拉 AI 角色。 */
function QuickCreateGroupDialog({
    client,
    parentSpace,
    onFinished,
}: {
    client: MatrixClient;
    parentSpace?: Room | null;
    onFinished: () => void;
}): JSX.Element {
    const [name, setName] = useState("");
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [createdRoomId, setCreatedRoomId] = useState<string | null>(null);
    const requestIds = useRef(new Map<string, string>());

    const submit = async (event: FormEvent): Promise<void> => {
        event.preventDefault();
        const trimmed = name.trim();
        if (!trimmed || busy) return;
        setBusy(true);
        setError("");
        try {
            if (parentSpace) {
                // 从空间建群仍走原生关联流程；只简化表单并固定为私密加密群聊。
                const roomId = await createRoom(client, {
                    name: trimmed,
                    parentSpace,
                    guestAccess: false,
                    encryption: true,
                    spinner: false,
                    inlineErrors: true,
                });
                if (!roomId) throw new Error("No group room was created");
                setCreatedRoomId(roomId);
            } else {
                const created = await client.createRoom({
                    name: trimmed,
                    preset: Preset.PrivateChat,
                    visibility: Visibility.Private,
                    initial_state: [
                        {
                            type: EventType.RoomEncryption,
                            state_key: "",
                            content: { algorithm: "m.megolm.v1.aes-sha2" },
                        },
                    ],
                });
                setCreatedRoomId(created.room_id);
                dis.dispatch<ViewRoomPayload>({
                    action: Action.ViewRoom,
                    room_id: created.room_id,
                    metricsTrigger: undefined,
                });
            }
        } catch {
            setError(translated("建群失败，请稍后重试。", "Could not create the group. Please try again."));
        } finally {
            setBusy(false);
        }
    };

    if (createdRoomId) {
        return (
            <BaseDialog
                title={translated(`「${name.trim()}」已建好，现在拉人`, `“${name.trim()}” is ready`)}
                onFinished={onFinished}
            >
                <div className="mx_Dialog_content mx_TavernQuickCreate_done">
                    <TavernRoomInviteTabs
                        client={client}
                        roomId={createdRoomId}
                        eligible={true}
                        busy={busy}
                        requestIds={requestIds.current}
                        onBusyChange={setBusy}
                        onRoleFinished={() => onFinished()}
                    >
                        <p className="mx_TavernQuickCreate_hint">
                            {translated("如需按昵称搜站内好友，关闭后点右上角「邀请」即可。", "Close this dialog and click Invite in the room header to search friends.")}
                        </p>
                    </TavernRoomInviteTabs>
                    <div className="mx_TavernQuickCreate_footer">
                        <AccessibleButton kind="secondary" element="button" type="button" onClick={onFinished}>
                            {translated("稍后再拉，先进入群聊", "Start chatting")}
                        </AccessibleButton>
                    </div>
                </div>
            </BaseDialog>
        );
    }

    return (
        <BaseDialog title={translated("新建群聊", "New group chat")} onFinished={onFinished}>
            <form className="mx_Dialog_content mx_TavernQuickCreate" onSubmit={submit}>
                <label className="mx_TavernQuickCreate_label">
                    <span>{translated("群名称", "Group name")}</span>
                    <input
                        className="mx_TavernQuickCreate_input"
                        type="text"
                        autoFocus
                        maxLength={80}
                        disabled={busy}
                        placeholder={translated("例如：周末约饭群、摸鱼小分队", "e.g. Weekend hangout")}
                        value={name}
                        onChange={(event) => setName(event.target.value)}
                    />
                </label>
                <p className="mx_TavernQuickCreate_hint">
                    {translated(
                        "默认创建私密群聊，建好后可直接复制链接发给熟人，也可以拉 AI 角色一起聊。",
                        "Creates a private group ready for invite links and AI roles.",
                    )}
                </p>
                {error && <p className="mx_TavernInviteLinkPanel_error" role="alert">{error}</p>}
                <div className="mx_TavernQuickCreate_actions">
                    <AccessibleButton kind="secondary" element="button" type="button" disabled={busy} onClick={onFinished}>
                        {translated("取消", "Cancel")}
                    </AccessibleButton>
                    <AccessibleButton kind="primary" element="button" type="submit" disabled={busy || !name.trim()}>
                        {busy ? translated("正在建群…", "Creating…") : translated("一键建群", "Create group")}
                    </AccessibleButton>
                </div>
            </form>
        </BaseDialog>
    );
}

/** 从会话创建入口打开快捷表单；有父空间时保留群聊与该空间的关联。 */
export function openTavernQuickCreateGroup(client: MatrixClient, parentSpace?: Room | null): void {
    Modal.createDialog(QuickCreateGroupDialog, { client, parentSpace });
}

/** 仅本站会话使用直白的创建菜单文案；按钮仍按原有创建权限展示。 */
export function tavernConversationLabels(): { directMessage: string; groupChat: string } {
    return {
        directMessage: translated("发起私聊", "Start a direct message"),
        groupChat: translated("新建群聊", "New group chat"),
    };
}

/** 标记本站界面并沿用首次气泡布局偏好；实际入口由原生导航和会话列表承载。 */
export function TavernSimpleModeShell({ client }: { client: MatrixClient }): JSX.Element | null {
    const active = isTavernClient(client);

    useEffect(() => {
        if (!active) return;
        document.documentElement.dataset.tavernSimpleMode = "true";
        ensureDefaultBubbleLayout();
        return () => {
            delete document.documentElement.dataset.tavernSimpleMode;
        };
    }, [active]);

    return null;
}
