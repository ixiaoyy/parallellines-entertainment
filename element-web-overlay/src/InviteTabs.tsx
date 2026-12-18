import React, { type JSX, type ReactNode, useState } from "react";
import { KnownMembership, type MatrixClient } from "matrix-js-sdk/src/matrix";

import AccessibleButton from "../../components/views/elements/AccessibleButton";
import { getCurrentLanguage } from "../../languageHandler";
import { TavernPaidRoleFunding, useTavernPaidRoles } from "./FluxFunding";
import { TavernInviteControls } from "./RoomInvites";

type InviteTab = "link" | "people" | "ai";

function translated(zh: string, en: string): string {
    return /^zh(?:[-_]|$)/i.test(getCurrentLanguage()) ? zh : en;
}

function TavernPaidRoleCards({
    client,
    roomId,
    eligible,
    disabled,
    requestIds,
    onBusyChange,
    onFinished,
}: {
    client: MatrixClient;
    roomId: string;
    eligible: boolean;
    disabled: boolean;
    requestIds: Map<string, string>;
    onBusyChange: (busy: boolean) => void;
    onFinished: (mxid: string) => void;
}): JSX.Element {
    const roles = useTavernPaidRoles(client);
    const [selectedRoleId, setSelectedRoleId] = useState<string | null>(null);
    const room = client.getRoom(roomId);

    if (!eligible) {
        return (
            <p className="mx_TavernRoleCards_empty" role="status">
                {translated("当前群聊未开启加密，暂不支持邀请 AI 角色。", "AI roles can only join encrypted private rooms.")}
            </p>
        );
    }

    return (
        <div className="mx_TavernRoleCards">
            <p className="mx_TavernRoleCards_hint">
                {translated("选一个想聊天的 AI 角色，点「拉进群」即可加入当前群聊。", "Pick an AI role to add to this room.")}
            </p>
            {roles.map((role) => {
                const membership = room?.getMember(role.mxid)?.membership;
                const alreadyInRoom = membership === KnownMembership.Join || membership === KnownMembership.Invite;
                const expanded = !alreadyInRoom && selectedRoleId === role.id;
                return (
                    <div key={role.id} className="mx_TavernRoleCard" data-expanded={expanded || undefined}>
                        <div className="mx_TavernRoleCard_header">
                            <div className="mx_TavernRoleCard_info">
                                <strong className="mx_TavernRoleCard_name">{role.name}</strong>
                                <p className="mx_TavernRoleCard_desc">{role.profileDescription}</p>
                            </div>
                            {alreadyInRoom ? (
                                <span className="mx_TavernRoleCard_badge">
                                    {translated("已在群中", "In room")}
                                </span>
                            ) : (
                                <AccessibleButton
                                    kind={expanded ? "secondary" : "primary"}
                                    element="button"
                                    type="button"
                                    disabled={disabled}
                                    onClick={() => setSelectedRoleId(expanded ? null : role.id)}
                                >
                                    {expanded ? translated("收起", "Hide") : translated("拉进群", "Invite")}
                                </AccessibleButton>
                            )}
                        </div>
                        {expanded && (
                            <div className="mx_TavernRoleCard_body">
                                <TavernPaidRoleFunding
                                    client={client}
                                    role={role}
                                    roomId={roomId}
                                    eligible={eligible}
                                    disabled={disabled}
                                    requestIds={requestIds}
                                    onBusyChange={onBusyChange}
                                    onFinished={onFinished}
                                />
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}

/** 私密房邀请弹窗 3 标签入口：默认发链接拉人，分流站内搜人与 AI 角色卡片。 */
export function TavernRoomInviteTabs({
    client,
    roomId,
    eligible,
    busy,
    requestIds,
    onBusyChange,
    onRoleFinished,
    children,
}: {
    client: MatrixClient;
    roomId: string;
    eligible: boolean;
    busy: boolean;
    requestIds: Map<string, string>;
    onBusyChange: (busy: boolean) => void;
    onRoleFinished: (mxid: string) => void;
    children: ReactNode;
}): JSX.Element {
    const [tab, setTab] = useState<InviteTab>("link");
    const tabs: Array<{ id: InviteTab; label: string }> = [
        { id: "link", label: translated("发链接拉人", "Share link") },
        { id: "people", label: translated("搜站内好友", "Find friends") },
        { id: "ai", label: translated("拉 AI 角色", "AI roles") },
    ];

    return (
        <div className="mx_TavernInviteTabs">
            <div className="mx_TavernInviteTabs_bar" role="tablist" aria-label={translated("邀请方式", "Invite method")}>
                {tabs.map((item) => (
                    <button
                        key={item.id}
                        type="button"
                        role="tab"
                        aria-selected={tab === item.id}
                        className="mx_TavernInviteTabs_tab"
                        data-active={tab === item.id || undefined}
                        disabled={busy}
                        onClick={() => setTab(item.id)}
                    >
                        {item.label}
                    </button>
                ))}
            </div>
            <div className="mx_TavernInviteTabs_panel" role="tabpanel">
                {tab === "link" && <TavernInviteControls client={client} roomId={roomId} />}
                {tab === "people" && children}
                {tab === "ai" && (
                    <TavernPaidRoleCards
                        client={client}
                        roomId={roomId}
                        eligible={eligible}
                        disabled={busy}
                        requestIds={requestIds}
                        onBusyChange={onBusyChange}
                        onFinished={onRoleFinished}
                    />
                )}
            </div>
        </div>
    );
}
