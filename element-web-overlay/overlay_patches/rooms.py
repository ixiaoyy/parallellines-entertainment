"""Room UI, invites, WeChat binding and character patches."""
from .common import ROOM_LIST_ITEM, WEB, replace_once, source_file

def invite_dialog(source):
    relative = WEB + "components/views/dialogs/InviteDialog.tsx"
    data = source_file(source, relative)
    data = replace_once(
        data,
        'import { EventType, RoomMember } from "matrix-js-sdk/src/matrix";',
        'import { EventType, JoinRule, RoomMember } from "matrix-js-sdk/src/matrix";',
        relative,
    )
    data = replace_once(
        data,
        'import CopyableText from "../elements/CopyableText";',
        'import CopyableText from "../elements/CopyableText";\n'
        'import { isTavernClient, tavernInviteHelp } from "../../../utils/tavern-invite/RoomInvites";\n'
        'import { TavernRoomInviteTabs } from "../../../utils/tavern-invite/InviteTabs";\n'
        'import { inviteOtherTavernMembersLabel, isPaidTavernRole, matchesPaidTavernRoleSearch,\n'
        '    TAVERN_PAID_ROLES, TavernPaidRoleFunding } from "../../../utils/tavern-invite/FluxFunding";',
        relative,
    )
    data = replace_once(
        data,
        "    private inviteUsers = async (): Promise<void> => {",
        '''    // 同一弹窗内，角色、模型和金额都一致的邀请重试沿用原请求 ID。
    private readonly paidRoleRequestIds = new Map<string, string>();

    private get selectedPaidRoles() {
        if (!isRoomInvite(this.props)) return [];
        return TAVERN_PAID_ROLES.filter((role) =>
            role.mxid === this.state.filterText.trim() || this.state.targets.some((member) => member.userId.trim() === role.mxid)
        );
    }

    private get tavernPrivateRoomId(): string | undefined {
        if (!isRoomInvite(this.props)) return undefined;
        const client = MatrixClientPeg.safeGet();
        const room = client.getRoom(this.props.roomId);
        const userId = client.getSafeUserId();
        if (
            isTavernClient(client) &&
            room &&
            !room.isSpaceRoom() &&
            room.getJoinRule() === JoinRule.Invite &&
            room.getMyMembership() === KnownMembership.Join &&
            room.canInvite(userId)
        ) {
            return this.props.roomId;
        }
        return undefined;
    }

    private onPaidRoleInviteComplete = (mxid: string): void => {
        // 一个角色启用只清除自身；同一次选择的其他角色、普通目标继续保留。
        const targets = this.state.targets.filter((member) => member.userId.trim() !== mxid);
        const filterText = this.state.filterText.trim() === mxid ? "" : this.state.filterText;
        if (targets.length || filterText) {
            this.setState({ targets, filterText, errorText: undefined });
        } else {
            this.props.onFinished(true);
        }
    };

    private onPaidRoleInviteBusyChange = (busy: boolean): void => this.setBusy(busy);

    private inviteUsers = async (): Promise<void> => {''',
        relative,
    )
    data = replace_once(
        data,
        '''        try {
            const inviter = new MultiInviter(cli, this.props.roomId, {''',
        '''        // 固定付费角色只走专用邀请路线，任何客户端条件失败都不回退原生邀请。
        const hasPaidRole = targetIds.some(isPaidTavernRole);
        const nativeTargets = hasPaidRole ? targetIds.filter((id) => !isPaidTavernRole(id)) : targetIds;
        if (hasPaidRole && !nativeTargets.length) {
            this.setBusy(false);
            return;
        }

        try {
            const inviter = new MultiInviter(cli, this.props.roomId, {''',
        relative,
    )
    data = replace_once(
        data,
        '''            const states = await inviter.invite(targetIds);
            this.setState({ busy: false });
            const userMap = new Map<string, Member>(this.state.targets.map((member) => [member.userId, member]));
            this.props.onFinished(true);''',
        '''            const states = await inviter.invite(nativeTargets);
            this.setState({ busy: false });
            const userMap = new Map<string, Member>(this.state.targets.map((member) => [member.userId, member]));
            if (hasPaidRole) {
                // 普通成功目标不重发；保留待付费角色和未成功的原生目标。
                this.setState({
                    targets: targets.filter((member) => isPaidTavernRole(member.userId) || states[member.userId] !== "invited"),
                });
            } else {
                this.props.onFinished(true);
            }''',
        relative,
    )
    data = replace_once(
        data,
        '''        const targets = this.convertFilter();
        const unknownIdentityUsers: Member[] = [];''',
        '''        const targets = this.convertFilter();
        // 额度区自己发邀请；只给非付费目标走原有的未知身份提醒。
        const nativeTargets = isRoomInvite(this.props) ? targets.filter((m) => !isPaidTavernRole(m.userId)) : targets;
        if (targets.length && !nativeTargets.length) {
            this.setBusy(false);
            return;
        }
        const unknownIdentityUsers: Member[] = [];''',
        relative,
    )
    data = replace_once(
        data,
        '''            for (const t of targets) {
                const addressType = getAddressType(t.userId);''',
        '''            for (const t of nativeTargets) {
                const addressType = getAddressType(t.userId);''',
        relative,
    )
    data = replace_once(
        data,
        "        const hasMixins = this.state.serverResultsMixin || this.state.threepidResultsMixin;",
        "        const paidRoleSuggestions: Result[] = [];\n"
        "        const hasMixins = this.state.serverResultsMixin || this.state.threepidResultsMixin;",
        relative,
    )
    data = replace_once(
        data,
        '''            priorityAdditionalMembers = this.state.threepidResultsMixin.filter(notAlreadyExists);
        }
        const hasAdditionalMembers''',
        '''            priorityAdditionalMembers = this.state.threepidResultsMixin.filter(notAlreadyExists);
            if (isRoomInvite(this.props)) {
                const client = MatrixClientPeg.safeGet();
                const room = client.getRoom(this.props.roomId);
                if (room && !room.isSpaceRoom() && isTavernClient(client)) {
                    // 目录没返回时仅补命中的固定角色；已在房或已选的同一角色不重复补。
                    for (const role of TAVERN_PAID_ROLES) {
                        const membership = room.getMember(role.mxid)?.membership;
                        if (!matchesPaidTavernRoleSearch(this.state.filterText, role) ||
                                membership === KnownMembership.Join || membership === KnownMembership.Invite ||
                                this.state.targets.some((member) => member.userId === role.mxid) ||
                                !notAlreadyExists({ userId: role.mxid })) continue;
                        paidRoleSuggestions.push({
                            userId: role.mxid,
                            user: new DirectoryMember({ user_id: role.mxid, display_name: role.name }),
                        });
                    }
                }
            }
        }
        const hasAdditionalMembers''',
        relative,
    )
    data = replace_once(
        data,
        "        const hasAdditionalMembers = priorityAdditionalMembers.length > 0 || otherAdditionalMembers.length > 0;",
        "        const hasAdditionalMembers = paidRoleSuggestions.length > 0 || priorityAdditionalMembers.length > 0 || otherAdditionalMembers.length > 0;",
        relative,
    )
    data = replace_once(
        data,
        "        sourceMembers = [...priorityAdditionalMembers, ...sourceMembers, ...otherAdditionalMembers];",
        "        sourceMembers = [...paidRoleSuggestions, ...priorityAdditionalMembers, ...sourceMembers, ...otherAdditionalMembers];",
        relative,
    )
    data = replace_once(
        data,
        "    private renderMainTab(): JSX.Element {\n        let helpText;\n        let buttonText;",
        "    private renderMainTab(): JSX.Element {\n        let helpText;\n        let buttonText;\n"
        "        let tavernInviteRoom: string | undefined;",
        relative,
    )
    data = replace_once(
        data,
        '''            helpText = _t(
                helpTextUntranslated,
                {},
                {
                    userId: () => (
                        <a
                            className="mx_InviteDialog_helpText_userId"
                            href={makeUserPermalink(userId)}
                            rel="noreferrer noopener"
                            target="_blank"
                        >
                            {userId}
                        </a>
                    ),
                    a: (sub) => (
                        <a href={makeRoomPermalink(cli, roomId)} rel="noreferrer noopener" target="_blank">
                            {sub}
                        </a>
                    ),
                },
            );''',
        '''            const renderUserId = (): JSX.Element => (
                <a
                    className="mx_InviteDialog_helpText_userId"
                    href={makeUserPermalink(userId)}
                    rel="noreferrer noopener"
                    target="_blank"
                >
                    {userId}
                </a>
            );
            // 只替换合格私密房间的邀请窗分享入口；真正的邀请权限仍由服务端复核。
            if (
                isTavernClient(cli) &&
                room &&
                !isSpace &&
                room.getJoinRule() === JoinRule.Invite &&
                room.getMyMembership() === KnownMembership.Join &&
                room.canInvite(userId)
            ) {
                tavernInviteRoom = roomId;
                helpText = tavernInviteHelp(identityServersEnabled, renderUserId());
            } else {
                helpText = _t(
                    helpTextUntranslated,
                    {},
                    {
                        userId: renderUserId,
                        a: (sub) => (
                            <a href={makeRoomPermalink(cli, roomId)} rel="noreferrer noopener" target="_blank">
                                {sub}
                            </a>
                        ),
                    },
                );
            }''',
        relative,
    )
    data = replace_once(
        data,
        "        const onGoButtonPressed = (): void => {\n",
        '''        // 每个付费角色有独立的确认动作；普通成员仍用原生邀请按钮。
        const paidRoomId = isRoomInvite(this.props) ? this.props.roomId : undefined;
        const paidFilter = isPaidTavernRole(this.state.filterText);
        const paidRoles = this.selectedPaidRoles;
        const paidSelected = paidRoles.length > 0;
        const nativeSelected = (this.state.filterText.includes("@") && !paidFilter) || this.state.targets.some((m) => !isPaidTavernRole(m.userId));
        const onGoButtonPressed = (): void => {
''',
        relative,
    )
    data = replace_once(
        data,
        '''                    <AccessibleButton
                        kind="primary"
                        onClick={onGoButtonPressed}
                        className="mx_InviteDialog_goButton"
                        disabled={this.state.busy || !this.hasSelection()}
                    >
                        {buttonText}
                    </AccessibleButton>
                </div>
                {this.state.busy ? <InviteProgressBody /> : this.renderSuggestions()}''',
        '''                    {(!paidSelected || nativeSelected) && (
                        <AccessibleButton
                            kind="primary"
                            onClick={onGoButtonPressed}
                            className="mx_InviteDialog_goButton"
                            disabled={this.state.busy || !this.hasSelection()}
                        >
                            {paidSelected ? inviteOtherTavernMembersLabel() : buttonText}
                        </AccessibleButton>
                    )}
                </div>
                {paidRoomId && paidRoles.map((role) => (
                    <TavernPaidRoleFunding
                        key={role.id}
                        role={role}
                        client={cli}
                        roomId={paidRoomId}
                        eligible={!!tavernInviteRoom && !!cli.getRoom(paidRoomId)?.hasEncryptionStateEvent()}
                        disabled={this.state.busy}
                        requestIds={this.paidRoleRequestIds}
                        onBusyChange={this.onPaidRoleInviteBusyChange}
                        onFinished={this.onPaidRoleInviteComplete}
                    />
                ))}
                {this.state.busy ? <InviteProgressBody /> : this.renderSuggestions()}''',
        relative,
    )
    data = replace_once(
        data,
        '                <div className="mx_InviteDialog_content">{this.renderMainTab()}</div>',
        '''                {/* 合格私密房改为 3 标签分流：发链接拉人 / 搜站内好友 / 拉 AI 角色。 */}
                {this.tavernPrivateRoomId ? (
                    <div className="mx_InviteDialog_content mx_TavernInviteDialog_content">
                        <TavernRoomInviteTabs
                            client={MatrixClientPeg.safeGet()}
                            roomId={this.tavernPrivateRoomId}
                            eligible={!!MatrixClientPeg.safeGet().getRoom(this.tavernPrivateRoomId)?.hasEncryptionStateEvent()}
                            busy={this.state.busy}
                            requestIds={this.paidRoleRequestIds}
                            onBusyChange={this.onPaidRoleInviteBusyChange}
                            onRoleFinished={this.onPaidRoleInviteComplete}
                        >
                            {this.renderMainTab()}
                        </TavernRoomInviteTabs>
                    </div>
                ) : (
                    <div className="mx_InviteDialog_content" style={this.selectedPaidRoles.length > 1 ? { overflowY: "auto" } : undefined}>
                        {this.renderMainTab()}
                    </div>
                )}''',
        relative,
    )
    return relative, data


def room_list_wechat(source):
    """房间列表菜单复用已有 ViewModel 动作，不让通用组件依赖 Tavern 或 Matrix 客户端。"""
    vm = WEB + "viewmodels/room-list/RoomListItemViewModel.ts"
    folder = ROOM_LIST_ITEM
    view = folder + "RoomListItemView.tsx"
    menu = folder + "RoomListItemMoreOptionsMenu.tsx"
    model = replace_once(
        source_file(source, vm),
        'import { fetchUserStatus } from "../../utils/userStatus";',
        'import { fetchUserStatus } from "../../utils/userStatus";\n'
        'import { isTavernClient } from "../../utils/tavern-invite/RoomInvites";\n'
        'import { openTavernWechatBinding } from "../../utils/tavern-invite/WechatBinding";',
        vm,
    )
    model = replace_once(
        model,
        '    public onCopyRoomLink = (): void => {',
        '    // 菜单指向该列表项的房间，邀请或已离开的房间不展示。\n'
        '    public get onWechatBinding(): (() => void) | undefined {\n'
        '        const { client, room } = this.props;\n'
        '        if (!isTavernClient(client) || room.getMyMembership() !== KnownMembership.Join || room.isSpaceRoom()) {\n'
        '            return undefined;\n'
        '        }\n'
        '        return () => openTavernWechatBinding(client, room.roomId);\n'
        '    }\n\n'
        '    // 只在已加入的群聊打开本行设置，房间管理权限仍由原生设置页判断。\n'
        '    public get onTavernRoomSettings(): (() => void) | undefined {\n'
        '        const { room, client } = this.props;\n'
        '        if (!isTavernClient(client) || room.isSpaceRoom() || room.getMyMembership() !== KnownMembership.Join ||\n'
        '            DMRoomMap.shared().getUserIdForRoomId(room.roomId)) return undefined;\n'
        '        return () => dispatcher.dispatch({ action: "open_room_settings", room_id: room.roomId });\n'
        '    }\n\n'
        '    public onCopyRoomLink = (): void => {',
        vm,
    )
    model = replace_once(model, '        const canCopyRoomLink = !isDm;',
                         '        const canCopyRoomLink = !isDm && !isTavernClient(client);', vm)
    view_data = replace_once(source_file(source, view), '    onCopyRoomLink: () => void;',
                             '    onCopyRoomLink: () => void;\n    onTavernRoomSettings?: () => void;\n'
                             '    onWechatBinding?: () => void;', view)
    menu_source = replace_once(source_file(source, menu), '    LinkIcon,',
                               '    LinkIcon,\n    SettingsIcon,', menu)
    menu_data = replace_once(
        menu_source,
        '            {snapshot.canCopyRoomLink && (',
        '            {vm.onWechatBinding && (\n'
        '                <MenuItem Icon={LinkIcon} label="在微信收发消息" onSelect={vm.onWechatBinding}\n'
        '                    onClick={(evt) => evt.stopPropagation()} hideChevron={true} />\n'
        '            )}\n'
        '            {vm.onTavernRoomSettings && (\n'
        '                <MenuItem Icon={SettingsIcon} label="房间设置" onSelect={vm.onTavernRoomSettings}\n'
        '                    onClick={(evt) => evt.stopPropagation()} hideChevron={true} />\n'
        '            )}\n'
        '            {snapshot.canCopyRoomLink && (',
        menu,
    )
    return [(vm, model), (view, view_data), (menu, menu_data)]


def room_list_characters(source, replacements):
    """沿用房间行的 ViewModel，仅传渲染槽；共享组件不认识 Matrix 客户端。"""
    vm = WEB + "viewmodels/room-list/RoomListItemViewModel.ts"
    view = ROOM_LIST_ITEM + "RoomListItemView.tsx"
    content = ROOM_LIST_ITEM + "RoomListItemContent.tsx"
    model = replace_once(
        replacements[vm],
        'import { fetchUserStatus } from "../../utils/userStatus";',
        'import { fetchUserStatus } from "../../utils/userStatus";\n'
        'import { createTavernRoomCharacters } from "../../utils/tavern-invite/TavernCharacters";',
        vm,
    )
    replacements[vm] = replace_once(
        model,
        '    public onOpenRoom = (): void => {',
        '    // 私聊在头像槽展示小人，房间才有成员预览。\n'
        '    public renderTavernRoomCharacters = (): ReturnType<typeof createTavernRoomCharacters> => {\n'
        '        const { client, room } = this.props;\n'
        '        if (this.snapshot.current.isDm) return null;\n'
        '        return createTavernRoomCharacters(client, room);\n'
        '    };\n\n'
        '    public onOpenRoom = (): void => {',
        vm,
    )
    replacements[view] = replace_once(
        replacements[view],
        '    onWechatBinding?: () => void;',
        '    onWechatBinding?: () => void;\n    renderTavernRoomCharacters?: () => ReactNode;',
        view,
    )
    content_data = replace_once(
        source_file(source, content),
        '    const item = useViewModel(vm);',
        '    const item = useViewModel(vm);\n'
        '    const characters = !isDragging && vm.renderTavernRoomCharacters?.();',
        content,
    )
    replacements[content] = replace_once(
        content_data,
        '                        {item.name}',
        '''                        {characters ? (
                            <span className="mx_TavernRoomLabel">
                                <span className="mx_TavernRoomLabel_name">{item.name}</span>
                                {characters}
                            </span>
                        ) : item.name}''',
        content,
    )

    sidebar = WEB + "components/views/rooms/RoomListPanel/RoomListView.tsx"
    sidebar_data = replace_once(
        source_file(source, sidebar),
        'import { SDKContext } from "../../../../contexts/SDKContext.ts";',
        'import { SDKContext } from "../../../../contexts/SDKContext.ts";\n'
        'import DMRoomMap from "../../../../utils/DMRoomMap";\n'
        'import { tavernDirectCharacter } from "../../../../utils/tavern-invite/TavernCharacters";',
        sidebar,
    )
    sidebar_data = replace_once(
        sidebar_data,
        '        if (room instanceof Room) return <DecoratedRoomAvatarView room={room} />;',
        '''        if (room instanceof Room) {
            const client = sdkContext.client;
            const userId = DMRoomMap.shared().getUserIdForRoomId(room.roomId);
            const character = client ? tavernDirectCharacter(client, room, userId ?? undefined) : undefined;
            return <DecoratedRoomAvatarView room={room} character={character} />;
        }''',
        sidebar,
    )
    replacements[sidebar] = replace_once(sidebar_data, "        return null;\n    }, []);",
                                          "        return null;\n    }, [sdkContext.client]);", sidebar)
    avatar = WEB + "components/views/avatars/DecoratedRoomAvatarView.tsx"
    avatar_data = replace_once(source_file(source, avatar), '    room: Room;', '    room: Room;\n    character?: JSX.Element;', avatar)
    avatar_data = replace_once(avatar_data, '    room,\n}: DecoratedRoomAvatarViewProps)',
                               '    room,\n    character,\n}: DecoratedRoomAvatarViewProps)', avatar)
    avatar_data = replace_once(
        avatar_data,
        '    if (!vm.badgeDecoration) return <RoomAvatar size="32px" room={room} />;',
        '    const idle = character && <span className="mx_TavernPersonAvatar">{character}</span>;\n'
        '    if (!vm.badgeDecoration) return idle ?? <RoomAvatar size="32px" room={room} />;',
        avatar,
    )
    replacements[avatar] = replace_once(
        avatar_data,
        '            <RoomAvatar className={classNames("mx_RoomAvatarView_RoomAvatar", maskClass)} size="32px" room={room} />',
        '            {idle ?? <RoomAvatar className={classNames("mx_RoomAvatarView_RoomAvatar", maskClass)} size="32px" room={room} />}',
        avatar,
    )


def timeline_characters(source):
    """接原生实时追加和消息组昵称槽；不从渲染或历史分页判断是否刚发言。"""
    timeline = WEB + "components/structures/TimelinePanel.tsx"
    timeline_data = replace_once(
        source_file(source, timeline),
        'import MessagePanel from "./MessagePanel";',
        'import MessagePanel from "./MessagePanel";\n'
        'import { markLiveTavernCharacter } from "../../utils/tavern-invite/TavernCharacters";',
        timeline,
    )
    timeline_data = replace_once(
        timeline_data,
        "            const lastLiveEvent = liveEvents[liveEvents.length - 1];",
        '''            const lastLiveEvent = liveEvents[liveEvents.length - 1];
            const client = MatrixClientPeg.safeGet();
            // 仅对已打开房间底部收到的最后一条实时消息登记，离线补齐和线程不触发。
            if (this.context.timelineRenderingType === TimelineRenderingType.Room &&
                client.getSyncState() === SyncState.Syncing && lastLiveEvent === ev) {
                markLiveTavernCharacter(client, room, ev);
            }''',
        timeline,
    )
    tile = WEB + "components/views/rooms/EventTile.tsx"
    tile_data = replace_once(
        source_file(source, tile),
        'import { EventTileSenderAdapter } from "./EventTile/EventTileSenderAdapter";',
        'import { EventTileSenderAdapter } from "./EventTile/EventTileSenderAdapter";\n'
        'import { withTavernMessageCharacter } from "../../../utils/tavern-invite/TavernCharacters";',
        tile,
    )
    tile_data = replace_once(
        tile_data,
        "        const sender =\n            eventTileSnapshot.sender.profileMode",
        "        const baseSender =\n            eventTileSnapshot.sender.profileMode",
        tile,
    )
    tile_data = replace_once(
        tile_data,
        "        // Interaction slots.",
        '''        const sender = baseSender &&
            !eventTileSnapshot.sender.isEmote &&
            this.context.timelineRenderingType === TimelineRenderingType.Room &&
            eventTileRenderState.root.shape === "Room" && this.props.layout !== Layout.IRC
            ? withTavernMessageCharacter(MatrixClientPeg.safeGet(), this.props.mxEvent, baseSender)
            : baseSender;

        // Interaction slots.''',
        tile,
    )
    return [(timeline, timeline_data), (tile, tile_data)]


def character_settings(source):
    """角色选择放在原生个人设置里，不复用头像字段。"""
    relative = WEB + "components/views/settings/UserProfileSettings.tsx"
    data = replace_once(
        source_file(source, relative),
        'import { useMatrixClientContext } from "../../../contexts/MatrixClientContext";',
        'import { useMatrixClientContext } from "../../../contexts/MatrixClientContext";\n'
        'import { TavernCharacterSettings } from "../../../utils/tavern-invite/TavernCharacters";',
        relative,
    )
    data = replace_once(
        data,
        '                <UsernameBox username={client.getSafeUserId()} />',
        '                <TavernCharacterSettings client={client} />\n'
        '                <UsernameBox username={client.getSafeUserId()} />',
        relative,
    )
    return relative, data


def role_profile_header(source):
    """仅在精确匹配多人聊天室的两个角色身份时，在普通资料页名称下显示简介。"""
    relative = WEB + "components/views/right_panel/user_info/UserInfoHeaderView.tsx"
    data = source_file(source, relative)
    data = replace_once(
        data,
        'import { useUserStatus } from "../../../../hooks/useUserStatus";',
        'import { useUserStatus } from "../../../../hooks/useUserStatus";\n'
        'import { useMatrixClientContext } from "../../../../contexts/MatrixClientContext";\n'
        'import { TAVERN_PAID_ROLES } from "../../../../utils/tavern-invite/PaidRoles";\n'
        'import { TavernPaidRoleProfileControls } from "../../../../utils/tavern-invite/FluxFunding";\n'
        'import { isTavernClient } from "../../../../utils/tavern-invite/RoomInvites";',
        relative,
    )
    data = replace_once(
        data,
        '    const userStatus = useUserStatus(member.userId);',
        '''    const userStatus = useUserStatus(member.userId);
    const client = useMatrixClientContext();
    // 精确匹配本站角色的 Matrix ID；不凭显示名判断，也不改设备验证面板。
    const role = TAVERN_PAID_ROLES.find((candidate) => candidate.mxid === member.userId);
    const roleDescription = role && !hideVerificationSection && isTavernClient(client)
        ? role.profileDescription
        : undefined;''',
        relative,
    )
    data = replace_once(
        data,
        '                    {userStatus && <StatusTextView status={userStatus} />}',
        '''                    {roleDescription && (
                        <Text as="p" size="sm" weight="regular" lang="zh-CN" style={{ margin: 0, textAlign: "center" }}>
                            {roleDescription}
                        </Text>
                    )}
                    {role && roleDescription && roomId && client && (
                        <TavernPaidRoleProfileControls key={roomId + role.id} client={client} roomId={roomId} role={role} />
                    )}
                    {userStatus && <StatusTextView status={userStatus} />}''',
        relative,
    )
    return relative, data


def space_panel(source):
    """保留导航顺序及收起逻辑，仅将本站的创建空间位置换为平行人生。"""
    relative = WEB + "components/views/spaces/SpacePanel.tsx"
    data = source_file(source, relative)
    data = replace_once(
        data,
        'import QuickSettingsButton from "./QuickSettingsButton";',
        'import QuickSettingsButton from "./QuickSettingsButton";\n'
        'import { TavernParallelLife, TavernSiteLinks, TavernWishTree } from "../../../utils/tavern-invite/SiteLinks";\n'
        'import { isTavernClient } from "../../../utils/tavern-invite/RoomInvites";',
        relative,
    )
    data = replace_once(
        data,
        '                        <QuickSettingsButton isPanelCollapsed={isPanelCollapsed} />',
        '                        <TavernSiteLinks isPanelCollapsed={isPanelCollapsed} client={client} />\n'
        '                        <QuickSettingsButton isPanelCollapsed={isPanelCollapsed} />',
        relative,
    )
    # 只跟随主页项，不挤进可排序空间，也不依赖创建空间权限。
    data = replace_once(
        data,
        '                return <Component key={key} selected={activeSpace === key} isPanelCollapsed={isPanelCollapsed} />;',
        '                return <React.Fragment key={key}>\n'
        '                    <Component selected={activeSpace === key} isPanelCollapsed={isPanelCollapsed} />\n'
        '                    {key === MetaSpace.Home && <TavernWishTree client={sdkContext.client!} isPanelCollapsed={isPanelCollapsed} />}\n'
        '                </React.Fragment>;',
        relative,
    )
    data = replace_once(
        data,
        '''                {shouldShowComponent(UIComponent.CreateSpaces) && (
                    <CreateSpaceButton isPanelCollapsed={isPanelCollapsed} setPanelCollapsed={setPanelCollapsed} />
                )}''',
        '''                {sdkContext.client && isTavernClient(sdkContext.client) ? (
                    <TavernParallelLife isPanelCollapsed={isPanelCollapsed} />
                ) : shouldShowComponent(UIComponent.CreateSpaces) && (
                    <CreateSpaceButton isPanelCollapsed={isPanelCollapsed} setPanelCollapsed={setPanelCollapsed} />
                )}''',
        relative,
    )
    return relative, data
