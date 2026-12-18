import React, { type FormEvent, type JSX, useEffect, useRef, useState } from "react";
import { EventType, Preset, Visibility, type MatrixClient } from "matrix-js-sdk/src/matrix";

import Modal from "../../Modal";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import AccessibleButton from "../../components/views/elements/AccessibleButton";
import dis from "../../dispatcher/dispatcher";
import { Action } from "../../dispatcher/actions";
import { type ViewRoomPayload } from "../../dispatcher/payloads/ViewRoomPayload";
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
    onFinished,
}: {
    client: MatrixClient;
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

/** 本站固定精简界面：两栏布局、气泡消息、去噪弹窗，并在左下角提供建群/设置/主站快捷入口。 */
export function TavernSimpleModeShell({ client }: { client: MatrixClient }): JSX.Element | null {
    const active = isTavernClient(client);

    useEffect(() => {
        if (!active) {
            delete document.documentElement.dataset.tavernSimpleMode;
            return;
        }
        document.documentElement.dataset.tavernSimpleMode = "true";
        ensureDefaultBubbleLayout();
    }, [active]);

    if (!active) return null;

    const openQuickCreate = (): void => {
        Modal.createDialog(QuickCreateGroupDialog, { client });
    };

    const openSettings = (): void => {
        dis.dispatch({ action: Action.ViewUserSettings });
    };

    return (
        <nav className="mx_TavernSimpleDock" aria-label={translated("快捷操作", "Quick actions")}>
            <button
                type="button"
                className="mx_TavernSimpleDock_btn mx_TavernSimpleDock_btn--primary"
                onClick={openQuickCreate}
            >
                {translated("+ 建群", "+ Group")}
            </button>
            <button type="button" className="mx_TavernSimpleDock_btn" onClick={openSettings}>
                {translated("设置", "Settings")}
            </button>
            <a
                className="mx_TavernSimpleDock_btn"
                href="https://pingxingxian.space/"
                rel="noopener noreferrer"
            >
                {translated("主站", "Home")}
            </a>
        </nav>
    );
}
