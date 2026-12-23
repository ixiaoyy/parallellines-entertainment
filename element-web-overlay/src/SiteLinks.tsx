import React, { type JSX } from "react";
import classNames from "classnames";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { Text } from "@vector-im/compound-web";

import { SpaceButton } from "../../components/views/spaces/SpaceTreeLevel";
import { getCurrentLanguage } from "../../languageHandler";
import { isTavernClient } from "./RoomInvites";
import siteMark from "./SiteMark";

export const TAVERN_SITE_LINKS = [
    { id: "tools", href: "https://tools.pingxingxian.space/", zh: "工具", en: "Tools" },
    { id: "games", href: "https://games.pingxingxian.space/", zh: "游戏", en: "Games" },
    { id: "forum", href: "https://forum.pingxingxian.space/", zh: "圈子", en: "Community" },
    { id: "chat", href: "https://chat.pingxingxian.space/", zh: "AI 聊天", en: "AI Chat" },
    { id: "wallet", href: "https://api.pingxingxian.space/", zh: "额度钱包", en: "API Wallet" },
    // 只带固定站点标识，当前房间、邀请和加密消息均不传出。
    { id: "feedback", href: "https://pingxingxian.space/feedback.html#tavern", zh: "意见反馈", en: "Feedback" },
] as const;

const iconPaths = {
    tools: "M9 7V5h6v2 M3 8h18v12H3z M3 12q9 4 18 0 M12 12v3",
    games: "M8 7h8q3 0 4 4l1 6q0 4-3 2l-4-3h-4l-4 3q-3 2-3-2l1-6q1-4 4-4z M8 10v4m-2-2h4 M15 12h.1m2-2h.1",
    forum: "M15 13H9l-4 3v-3H3V4h13v9z M9 16v2h6l4 3v-3h2V9h-2",
    chat: "M20 11v5H9l-5 4V6h8 M17 2l1.4 3.6L22 7l-3.6 1.4L17 12l-1.4-3.6L12 7l3.6-1.4z",
    wallet: "M20 8H4V6l13-3v5 M4 8v12h16V8z M20 12h-5v4h5 M17 14h.1",
    feedback: "M6 4h12a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3h-7l-5 3v-3a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3ZM8 9h8m-8 4h5",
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

/** 在原新建空间的位置打开平行人生，新标签页保留当前会话。 */
export function TavernParallelLife({ isPanelCollapsed }: { isPanelCollapsed: boolean }): JSX.Element {
    return (
        <li className={classNames("mx_SpaceItem", "mx_TavernParallelLife", { collapsed: isPanelCollapsed })}
            role="treeitem" aria-selected={false}>
            <SpaceButton
                data-testid="tavern-parallel-life"
                isNarrow={isPanelCollapsed}
                size="32px"
                label={translated("平行人生", "Parallel Life")}
                onClick={() => window.open("https://pingxingxian.space/parallel-life", "_blank", "noopener,noreferrer")}
                icon={
                    <svg className="tavern-life-pack" viewBox="0 0 32 32" aria-hidden="true">
                        <rect x="6.5" y="2.25" width="19" height="27.5" rx="1" fill="#ef80ab" stroke="#a64270" strokeWidth=".65" />
                        <path d="M7 3h18v3H7zm0 23h18v3H7z" fill="#bdddfa" />
                        <path d="M9.5 3v3m3-3v3m4-3v3m3-3v3m3-3v3m-13 20v3m3-3v3m4-3v3m3-3v3m3-3v3"
                            fill="none" stroke="#f7f5ff" strokeWidth=".85" />
                        <ellipse cx="16" cy="16" rx="7.6" ry="8.1" fill="#ffc7d7" />
                        <path d="M10.7 16.1l.2-4.4a.75.75 0 0 1 1.2-.5l2.9 2.2a9 9 0 0 1 2 0l2.9-2.2a.75.75 0 0 1 1.2.5l.2 4.4c1.1 2.6-.8 5.1-5.3 5.1s-6.4-2.5-5.3-5.1z"
                            fill="#fff4e8" />
                        <path d="M13.5 17.3h.15m4.7 0h.15m-2.6 1.45h.35" stroke="#874455" strokeWidth="1.2" strokeLinecap="round" />
                        <path d="M16 8.5c-2.8-2.2-4.3-.4-3.6.8.6.9 2.2.4 3.6-.3 1.4.7 3 1.2 3.6.3.7-1.2-.8-3-3.6-.8z" fill="#4a93dd" />
                        <path d="M18.8 21.7c-.5-2 1.4-2.5 2.5-1.6 1.2-.6 2.2.5 1.7 1.8-.4 1.2-2.2 2-2.5 1.9-.5-.1-1.4-1.1-1.7-2.1z" fill="#db4976" />
                        <path d="m20 19.8 1.2.4.5-.9.3 1.3" fill="none" stroke="#5c8647" strokeWidth=".75" strokeLinecap="round" />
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
            <a href="https://pingxingxian.space/" className={classNames(linkClass, "mx_TavernMainLink")} style={linkStyle}
                aria-label={homeLabel} title={homeLabel} data-testid="tavern-site-link-main">
                <img src={siteMark} width="24" height="24" alt="" />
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
