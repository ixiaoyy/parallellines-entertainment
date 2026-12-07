import React, { type JSX } from "react";
import classNames from "classnames";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { HomeSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import { Text } from "@vector-im/compound-web";

import { SpaceButton } from "../../components/views/spaces/SpaceTreeLevel";
import { getCurrentLanguage } from "../../languageHandler";
import { isTavernClient } from "./RoomInvites";

export const TAVERN_SITE_LINKS = [
    { id: "tools", href: "https://tools.pingxingxian.space/", zh: "工具", en: "Tools" },
    { id: "games", href: "https://games.pingxingxian.space/", zh: "游戏", en: "Games" },
    { id: "forum", href: "https://forum.pingxingxian.space/", zh: "圈子", en: "Community" },
    { id: "chat", href: "https://chat.pingxingxian.space/", zh: "AI 聊天", en: "AI Chat" },
    { id: "wallet", href: "https://api.pingxingxian.space/", zh: "额度钱包", en: "API Wallet" },
] as const;

const iconPaths = {
    tools: "M9 7V5h6v2 M3 8h18v12H3z M3 12q9 4 18 0 M12 12v3",
    games: "M8 7h8q3 0 4 4l1 6q0 4-3 2l-4-3h-4l-4 3q-3 2-3-2l1-6q1-4 4-4z M8 10v4m-2-2h4 M15 12h.1m2-2h.1",
    forum: "M15 13H9l-4 3v-3H3V4h13v9z M9 16v2h6l4 3v-3h2V9h-2",
    chat: "M20 11v5H9l-5 4V6h8 M17 2l1.4 3.6L22 7l-3.6 1.4L17 12l-1.4-3.6L12 7l3.6-1.4z",
    wallet: "M20 8H4V6l13-3v5 M4 8v12h16V8z M20 12h-5v4h5 M17 14h.1",
} as const;

function translated(zh: string, en: string): string {
    return /^zh(?:[-_]|$)/i.test(getCurrentLanguage()) ? zh : en;
}

/** 本站登录后显示；复用空间按钮的键盘导航和折叠提示，新标签页不打断当前房间。 */
export function TavernWishTree({ client, isPanelCollapsed }: { client: MatrixClient; isPanelCollapsed: boolean }): JSX.Element | null {
    if (!isTavernClient(client)) return null;
    return (
        <li className={classNames("mx_SpaceItem", { collapsed: isPanelCollapsed })} role="treeitem" aria-selected={false}>
            <SpaceButton
                data-testid="tavern-wish-tree"
                isNarrow={isPanelCollapsed}
                size="32px"
                label={translated("圣诞许愿树", "Christmas wish tree")}
                onClick={() => window.open("https://pingxingxian.space/christmas-tree/index.html", "_blank", "noopener,noreferrer")}
                icon={
                    <svg className="tavern-wish-tree" viewBox="0 0 32 32" aria-hidden="true">
                        <path fill="#935d3a" d="M14 23h4v7h-4z" />
                        <path fill="#286c52" d="m16 5 7 9h-3l6 7h-4l6 5c-7 2-17 2-24 0l6-5H6l6-7H9z" />
                        <path fill="#ffcf62" d="m16 1 1.3 2.5 2.8.4-2 2 .5 2.8L16 7.4l-2.6 1.3.5-2.8-2-2 2.8-.4z" />
                        <circle cx="15" cy="13" r="1.6" fill="#ffe18a" />
                        <circle cx="20" cy="19" r="1.7" fill="#ff9d8e" />
                        <circle cx="11" cy="23" r="1.7" fill="#b9edff" />
                    </svg>
                }
            />
        </li>
    );
}

/** 本站侧栏保留主站入口并直接展示友链；折叠时仅隐藏文字，不改变链接行为。 */
export function TavernSiteLinks({
    isPanelCollapsed = false,
    client,
}: {
    isPanelCollapsed: boolean;
    client: MatrixClient;
}): JSX.Element | null {
    if (!isTavernClient(client)) return null;

    const homeLabel = translated("返回主站", "Back to main site");
    const linkClass = classNames("mx_QuickSettingsButton", { expanded: !isPanelCollapsed });
    const linkStyle = { color: "inherit", textDecoration: "none" };

    return (
        <>
            <a href="https://pingxingxian.space/" className={linkClass} style={linkStyle}
                aria-label={homeLabel} title={homeLabel} data-testid="tavern-site-link-main">
                <HomeSolidIcon aria-hidden="true" />
                {!isPanelCollapsed && <Text className="mx_QuickSettingsButton_label" as="span" size="md">{homeLabel}</Text>}
            </a>
            {TAVERN_SITE_LINKS.map((item) => {
                const label = translated(item.zh, item.en);
                return (
                    <a key={item.id} href={item.href} target="_blank" rel="noopener noreferrer"
                        className={linkClass} style={linkStyle} aria-label={label} title={label}
                        data-testid={`tavern-site-link-${item.id}`}>
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                            <path d={iconPaths[item.id]} />
                        </svg>
                        {!isPanelCollapsed && <Text className="mx_QuickSettingsButton_label" as="span" size="md">{label}</Text>}
                    </a>
                );
            })}
        </>
    );
}
