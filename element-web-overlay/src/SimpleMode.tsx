import React, { type FormEvent, type JSX, useEffect, useState } from "react";
import { EventType, GuestAccess, HistoryVisibility, Preset, Visibility, type MatrixClient, type Room } from "matrix-js-sdk/src/matrix";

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
import { isTavernClient, TavernInviteControls } from "./RoomInvites";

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

/** 创建仅限成员的普通群；不修改旧群或私聊的加密设置。 */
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

    const submit = async (event: FormEvent): Promise<void> => {
        event.preventDefault();
        const trimmed = name.trim();
        if (!trimmed || busy) return;
        setBusy(true);
        setError("");
        try {
            // 服务端若强制加密，停止这次创建，不把加密群误当成免设备验证的普通群。
            if (await client.doesServerForceEncryptionForPreset(Preset.PrivateChat)) {
                setError(translated("站点当前要求新群启用加密，暂时不能创建普通群。", "This server requires encryption, so a regular group cannot be created."));
                return;
            }
            // 私密预设的访客规则随服务器而定；普通群明确只接受有账号的受邀成员。
            const noGuests = {
                type: EventType.RoomGuestAccess,
                state_key: "",
                content: { guest_access: GuestAccess.Forbidden },
            };
            if (parentSpace) {
                // 保留原生空间关联；受邀者加入后才能读到从加入时起的记录。
                const roomId = await createRoom(client, {
                    name: trimmed,
                    parentSpace,
                    guestAccess: false,
                    createOpts: { initial_state: [noGuests] },
                    encryption: false,
                    historyVisibility: HistoryVisibility.Joined,
                    spinner: false,
                    inlineErrors: true,
                });
                if (!roomId) throw new Error("No group room was created");
                setCreatedRoomId(roomId);
            } else {
                const created = await client.createRoom({
                    name: trimmed,
                    // 原生私密预设仍限制为邀请加入；不启用端到端加密。
                    preset: Preset.PrivateChat,
                    visibility: Visibility.Private,
                    initial_state: [
                        noGuests,
                        {
                            type: EventType.RoomHistoryVisibility,
                            state_key: "",
                            content: { history_visibility: HistoryVisibility.Joined },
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
                    {/* 普通群不满足现有 AI 角色的加密房间条件，这里只提供站内邀请。 */}
                    <TavernInviteControls client={client} roomId={createdRoomId} />
                    <p className="mx_TavernQuickCreate_hint">
                        {translated("按昵称搜好友，可进入群聊后点右上角「邀请」。普通群暂不支持邀请 AI 角色。", "Use Invite in the room header to find friends by name. AI roles are not available in regular groups.")}
                    </p>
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
                        "群聊仅限成员。换浏览器用同一账号登录就能看记录；普通群不启用端到端加密，服务器可以读取消息。",
                        "Only members can read this chat. Sign in with the same account to see your history in another browser. Messages are not end-to-end encrypted and can be read by the server.",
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
