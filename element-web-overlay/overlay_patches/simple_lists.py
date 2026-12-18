"""Keep the Tavern conversation list focused on searching and starting chats."""
from .common import ROOM_LIST_ITEM, WEB, replace_once, source_file

SHARED_LIST = "packages/shared-components/src/room-list/"
ROOM_LIST_PANEL = WEB + "components/views/rooms/RoomListPanel/"
ROOM_LIST_MODELS = WEB + "viewmodels/room-list/"


def search_settings(source):
    """只替换本站搜索框旁的操作，保留原生搜索和其他站点默认按钮。"""
    target = ROOM_LIST_PANEL + "RoomListSearch.tsx"
    data = replace_once(
        source_file(source, target),
        'import React, { useEffect, type JSX, useContext } from "react";',
        'import React, { useEffect, type JSX, useContext } from "react";\n'
        'import { Button } from "@vector-im/compound-web";\n'
        'import { SettingsIcon } from "@vector-im/compound-design-tokens/assets/web/icons";',
        target,
    )
    data = replace_once(
        data,
        'import { SDKContext } from "../../../../contexts/SDKContext.ts";',
        'import { SDKContext } from "../../../../contexts/SDKContext.ts";\n'
        'import { useMatrixClientContext } from "../../../../contexts/MatrixClientContext";\n'
        'import { _t } from "../../../../languageHandler";\n'
        'import { Action } from "../../../../dispatcher/actions";\n'
        'import dispatcher from "../../../../dispatcher/dispatcher";\n'
        'import { isTavernClient } from "../../../../utils/tavern-invite/RoomInvites";',
        target,
    )
    data = replace_once(data, '    const sdkContext = useContext(SDKContext);',
                        '    const sdkContext = useContext(SDKContext);\n'
                        '    const client = useMatrixClientContext();', target)
    yield target, replace_once(
        data,
        '    return <RoomListSearchView vm={vm} />;',
        '''    // 本站用一个明确的设置按钮替换指南针和拨号盘；搜索及其快捷键不变。
    const endAction = client && isTavernClient(client) ? (
        <Button
            kind="secondary"
            size="md"
            Icon={SettingsIcon}
            iconOnly
            aria-label={_t("common|settings")}
            title={_t("common|settings")}
            onClick={() => dispatcher.fire(Action.ViewUserSettings)}
        />
    ) : undefined;
    return <RoomListSearchView vm={vm} endAction={endAction} />;''',
        target,
    )

    target = SHARED_LIST + "RoomListSearchView/RoomListSearchView.tsx"
    data = replace_once(source_file(source, target), '    vm: RoomListSearchViewModel;',
                        '    vm: RoomListSearchViewModel;\n'
                        '    /** Replaces the default actions after search when provided. */\n'
                        '    endAction?: JSX.Element;', target)
    data = replace_once(data, 'function RoomListSearchView({ vm }: Readonly<RoomListSearchViewProps>)',
                        'function RoomListSearchView({ vm, endAction }: Readonly<RoomListSearchViewProps>)', target)
    start = data.index('            {displayDialButton && (')
    end = data.index('\n        </Flex>', start)
    actions = data[start:end]
    indented = '\n'.join('        ' + line for line in actions.splitlines())
    yield target, replace_once(data, actions, '            {endAction ?? (\n                <>\n'
                               + indented + '\n                </>\n            )}', target)


def compose_menu(source):
    """精简新建菜单但不关闭既有分组，也不绕过原生的建群权限。"""
    target = ROOM_LIST_PANEL + "RoomListPanel.tsx"
    data = replace_once(
        source_file(source, target),
        'import { SDKContext } from "../../../../contexts/SDKContext.ts";',
        'import { SDKContext } from "../../../../contexts/SDKContext.ts";\n'
        'import { isTavernClient } from "../../../../utils/tavern-invite/RoomInvites";\n'
        'import { tavernConversationLabels } from "../../../../utils/tavern-invite/SimpleMode";',
        target,
    )
    yield target, replace_once(
        data,
        '            <RoomListHeaderView vm={vm} />',
        '''            <RoomListHeaderView
                vm={vm}
                conversationLabels={matrixClient && isTavernClient(matrixClient) ? tavernConversationLabels() : undefined}
            />''',
        target,
    )

    folder = SHARED_LIST + "RoomListHeaderView/"
    target = folder + "RoomListHeaderView.tsx"
    data = replace_once(source_file(source, target), '    vm: RoomListHeaderViewModel;',
                        '    vm: RoomListHeaderViewModel;\n'
                        '    /** When supplied, only chat and group creation appear in the compose menu. */\n'
                        '    conversationLabels?: { directMessage: string; groupChat: string };', target)
    data = replace_once(data, 'function RoomListHeaderView({ vm }: Readonly<RoomListHeaderViewProps>)',
                        'function RoomListHeaderView({ vm, conversationLabels }: Readonly<RoomListHeaderViewProps>)', target)
    data = replace_once(data,
                        '    const canOnlyStartChat = !areSectionsEnabled && !canCreateRoom && !canCreateVideoRoom;',
                        '    const canOnlyStartChat = !canCreateRoom &&\n'
                        '        (Boolean(conversationLabels) || (!areSectionsEnabled && !canCreateVideoRoom));', target)
    data = replace_once(data, 'tooltip={_t("action|start_chat")}',
                        'tooltip={conversationLabels?.directMessage ?? _t("action|start_chat")}', target)
    yield target, replace_once(data, '<ComposeMenuView vm={vm} />',
                               '<ComposeMenuView vm={vm} conversationLabels={conversationLabels} />', target)

    target = folder + "menu/ComposeMenuView.tsx"
    # 示例保持默认用法；仅实际函数签名接收简洁菜单文案。
    data = replace_once(source_file(source, target), '    vm: RoomListHeaderViewModel;',
                        '    vm: RoomListHeaderViewModel;\n'
                        '    conversationLabels?: { directMessage: string; groupChat: string };', target)
    for old, new in (
        ('function ComposeMenuView({ vm }: ComposeMenuViewProps)',
         'function ComposeMenuView({ vm, conversationLabels }: ComposeMenuViewProps)'),
        ('if (displaySectionReleaseAnnouncement) {', 'if (displaySectionReleaseAnnouncement && !conversationLabels) {'),
        ('label={_t("action|start_chat")}', 'label={conversationLabels?.directMessage ?? _t("action|start_chat")}'),
        ('label={_t("action|new_room")}', 'label={conversationLabels?.groupChat ?? _t("action|new_room")}'),
        ('{canCreateVideoRoom && (', '{!conversationLabels && canCreateVideoRoom && ('),
        ('{areSectionsEnabled && (', '{!conversationLabels && areSectionsEnabled && ('),
    ):
        data = replace_once(data, old, new, target)
    yield target, data

    for filename, anchor, old, new in (
        ('RoomListHeaderViewModel.ts', 'import defaultDispatcher from "../../dispatcher/dispatcher";',
         '        void createRoom(this.activeSpace);',
         '''        if (isTavernClient(this.props.matrixClient)) {
            openTavernQuickCreateGroup(this.props.matrixClient, this.activeSpace);
        } else {
            void createRoom(this.activeSpace);
        }'''),
        ('RoomListViewModel.ts', 'import dispatcher from "../../dispatcher/dispatcher";',
         '    public createRoom = (): void => {\n        const activeSpace = this.props.spaceStore.activeSpaceRoom;\n',
         '''    public createRoom = (): void => {
        const activeSpace = this.props.spaceStore.activeSpaceRoom;
        // 本站空会话列表的建群入口与顶部加号用同一表单。
        if (isTavernClient(this.props.client)) {
            openTavernQuickCreateGroup(this.props.client, activeSpace);
            return;
        }
'''),
    ):
        target = ROOM_LIST_MODELS + filename
        data = replace_once(source_file(source, target), anchor,
                            anchor + '\nimport { isTavernClient } from "../../utils/tavern-invite/RoomInvites";\n'
                            'import { openTavernQuickCreateGroup } from "../../utils/tavern-invite/SimpleMode";', target)
        yield target, replace_once(data, old, new, target)


def section_creation(replacements):
    """会话的右键与更多菜单也不创建分组；已有分组仍可移动和移出。"""
    target = ROOM_LIST_ITEM + "RoomListItemView.tsx"
    replacements[target] = replace_once(replacements[target], '    canChangeSection: boolean;',
                                        '    canChangeSection: boolean;\n'
                                        '    /** Whether the move menu can offer creating a new section. Defaults to true. */\n'
                                        '    canCreateSection?: boolean;', target)

    target = ROOM_LIST_MODELS + "RoomListItemViewModel.ts"
    replacements[target] = replace_once(replacements[target], '            canChangeSection,',
                                        '            canChangeSection,\n            canCreateSection: !isTavernClient(client),', target)

    target = ROOM_LIST_ITEM + "RoomListItemMoreOptionsMenu.tsx"
    data = replace_once(replacements[target], '    const hasSections = snapshot.sections.length > 0;',
                        '    const hasSections = snapshot.sections.length > 0;\n'
                        '    const canCreateSection = snapshot.canCreateSection !== false;', target)
    data = replace_once(data, '{snapshot.areSectionsEnabled && snapshot.canChangeSection && (',
                        '{snapshot.areSectionsEnabled && snapshot.canChangeSection && (hasSections || canCreateSection) && (', target)
    replacements[target] = replace_once(
        data,
        '''                        {hasSections && <Separator />}
                        <MenuItem label={_t("action|new_section")} onSelect={vm.onCreateSection} hideChevron={true} />''',
        '''                        {canCreateSection && (
                            <>
                                {hasSections && <Separator />}
                                <MenuItem label={_t("action|new_section")} onSelect={vm.onCreateSection} hideChevron />
                            </>
                        )}''',
        target,
    )
