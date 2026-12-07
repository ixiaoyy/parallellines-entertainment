import React, { type JSX } from "react";
import classNames from "classnames";
import { type MatrixClient } from "matrix-js-sdk/src/matrix";
import { HomeSolidIcon } from "@vector-im/compound-design-tokens/assets/web/icons";
import { IconButton, Text, Tooltip } from "@vector-im/compound-web";

import ContextMenu, { alwaysAboveRightOf, ChevronFace, useContextMenu } from "../../components/structures/ContextMenu";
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

/** 仅在本站登录视图的左侧栏底部增加轻量跨站导航，保留 Element 原生布局，不传递凭据。 */
export function TavernSiteLinks({
    isPanelCollapsed = false,
    client,
}: {
    isPanelCollapsed: boolean;
    client: MatrixClient;
}): JSX.Element | null {
    const [menuDisplayed, handle, openMenu, closeMenu] = useContextMenu<HTMLButtonElement>();

    if (!isTavernClient(client)) return null;

    const homeLabel = translated("返回主站", "Back to main site");
    const title = translated("项目友链", "Project links");
    const menuLabel = title;

    let contextMenu: JSX.Element | undefined;
    if (menuDisplayed && handle.current) {
        contextMenu = (
            <ContextMenu
                {...alwaysAboveRightOf(handle.current.getBoundingClientRect(), ChevronFace.None, 16)}
                wrapperClassName="mx_QuickSettingsButton_ContextMenuWrapper"
                data-testid="tavern-site-links-menu"
                onFinished={closeMenu}
                managed={false}
                focusLock={true}
                role="region"
                aria-label={menuLabel}
            >
                <h2>{title}</h2>
                {TAVERN_SITE_LINKS.map((item) => (
                    <a
                        key={item.id}
                        href={item.href}
                        target="_blank"
                        rel="noopener noreferrer"
                        data-testid={`tavern-site-link-${item.id}`}
                        className="mx_AccessibleButton mx_AccessibleButton_hasKind mx_AccessibleButton_kind_primary_outline"
                        style={{ textAlign: "center", textDecoration: "none" }}
                        onClick={closeMenu}
                    >
                        {translated(item.zh, item.en)}
                    </a>
                ))}
            </ContextMenu>
        );
    }

    let button: JSX.Element = (
        <IconButton
            aria-label={menuLabel}
            className={classNames("mx_QuickSettingsButton", { expanded: !isPanelCollapsed })}
            onClick={openMenu}
            ref={handle}
            aria-expanded={menuDisplayed}
            data-testid="tavern-site-links-button"
        >
            <>
                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
                    <path strokeLinecap="round" d="M10 13a4 4 0 0 0 5.66 0l3-3A4 4 0 0 0 13 4.34l-1.7 1.7m2.7 4.96a4 4 0 0 0-5.66 0l-3 3A4 4 0 1 0 11 19.66l1.7-1.7" />
                </svg>
                {!isPanelCollapsed && (
                    <Text className="mx_QuickSettingsButton_label" as="span" size="md" title={title}>
                        {title}
                    </Text>
                )}
            </>
        </IconButton>
    );

    if (isPanelCollapsed) {
        button = (
            <Tooltip label={title} placement="right">
                {button}
            </Tooltip>
        );
    }

    return (
        <>
            <a
                href="https://pingxingxian.space/"
                className={classNames("mx_QuickSettingsButton", { expanded: !isPanelCollapsed })}
                aria-label={homeLabel}
                title={homeLabel}
                data-testid="tavern-site-link-main"
                style={{ color: "inherit", textDecoration: "none" }}
            >
                <HomeSolidIcon aria-hidden="true" />
                {!isPanelCollapsed && (
                    <Text className="mx_QuickSettingsButton_label" as="span" size="md">
                        {homeLabel}
                    </Text>
                )}
            </a>
            {button}
            {contextMenu}
        </>
    );
}
