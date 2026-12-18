"""Hide Matrix administration details on everyday Tavern screens."""
from .common import WEB, replace_once, source_file

SPOTLIGHT = WEB + "components/views/dialogs/spotlight/"


def public_directory(source):
    """普通搜索保留人、会话和消息；明确打开的公开目录只查当前服务器。"""
    target = SPOTLIGHT + "SpotlightDialog.tsx"
    data = source_file(source, target)
    for old, new in (
        ('import { PublicRoomResultDetails } from "./PublicRoomResultDetails";',
         'import { PublicRoomResultDetails } from "./PublicRoomResultDetails";\n'
         'import { isTavernClient } from "../../../../utils/tavern-invite/RoomInvites";'),
        ('    const cli = MatrixClientPeg.safeGet();',
         '    const cli = MatrixClientPeg.safeGet();\n    const tavern = isTavernClient(cli);'),
        ('    } = usePublicRoomDirectory();', '    } = usePublicRoomDirectory(tavern);'),
        ('{filter !== Filter.PublicSpaces && supportsSpaceFiltering && (',
         '{!tavern && filter !== Filter.PublicSpaces && supportsSpaceFiltering && ('),
        ('{filter !== Filter.PublicRooms && (\n                        <Option',
         '{!tavern && filter !== Filter.PublicRooms && (\n                        <Option'),
        ('                        aria-describedby={`mx_SpotlightDialog_button_result_${result.publicRoom.room_id}_alias`}',
         '                        aria-describedby={tavern ? undefined : `mx_SpotlightDialog_button_result_${result.publicRoom.room_id}_alias`}'),
        ('                            room={result.publicRoom}\n                            labelId=',
         '                            room={result.publicRoom}\n                            showAddress={!tavern}\n                            labelId='),
        ('''                        <div className="mx_SpotlightDialog_options">
                            <NetworkDropdown protocols={protocols} config={config ?? null} setConfig={setConfig} />
                        </div>''',
         '''                        {!tavern && (
                            <div className="mx_SpotlightDialog_options">
                                <NetworkDropdown protocols={protocols} config={config ?? null} setConfig={setConfig} />
                            </div>
                        )}'''),
    ):
        data = replace_once(data, old, new, target)
    yield target, data

    target = SPOTLIGHT + "PublicRoomResultDetails.tsx"
    data = source_file(source, target)
    for old, new in (
        ('    detailsId: string;', '    detailsId: string;\n    showAddress?: boolean;'),
        ('function PublicRoomResultDetails({ room, labelId, descriptionId, detailsId }: Props)',
         'function PublicRoomResultDetails({ room, labelId, descriptionId, detailsId, showAddress = true }: Props)'),
        ('        getDisplayAliasForAliasSet(room.canonical_alias ?? "", room.aliases ?? []) ||',
         '        (showAddress ? getDisplayAliasForAliasSet(room.canonical_alias ?? "", room.aliases ?? []) : "") ||'),
        ('''                <span id={descriptionId} className="mx_SpotlightDialog_result_publicRoomAlias">
                    {room.canonical_alias ?? room.room_id}
                </span>''',
         '''                {showAddress && (
                    <span id={descriptionId} className="mx_SpotlightDialog_result_publicRoomAlias">
                        {room.canonical_alias ?? room.room_id}
                    </span>
                )}'''),
    ):
        data = replace_once(data, old, new, target)
    yield target, data

    target = WEB + "hooks/usePublicRoomDirectory.ts"
    data = source_file(source, target)
    for old, new in (
        ('export const usePublicRoomDirectory = (): {',
         'export const usePublicRoomDirectory = (homeserverOnly = false): {'),
        ('''            if (config?.roomServer != MatrixClientPeg.safeGet().getDomain()) {
                opts.server = config?.roomServer;
            }

            if (config?.instanceId === ALL_ROOMS) {
                opts.include_all_networks = true;
            } else if (config?.instanceId) {
                opts.third_party_instance_id = config.instanceId;
            }''',
         '''            // 本站目录不读取以前选过的服务器或桥接网络；未受限的客户端仍沿用原设置。
            if (!homeserverOnly) {
                if (config?.roomServer != MatrixClientPeg.safeGet().getDomain()) {
                    opts.server = config?.roomServer;
                }
                if (config?.instanceId === ALL_ROOMS) {
                    opts.include_all_networks = true;
                } else if (config?.instanceId) {
                    opts.third_party_instance_id = config.instanceId;
                }
            }'''),
        ('        [config, updateQuery, updateResult, showNsfwPublicRooms],',
         '        [config, homeserverOnly, updateQuery, updateResult, showNsfwPublicRooms],'),
        ('        void initProtocols();\n    }, []);',
         '        if (!homeserverOnly) void initProtocols();\n    }, [homeserverOnly]);'),
        ('        if (protocols === null) {', '        if (homeserverOnly || protocols === null) {'),
        ('    }, [protocols]);', '    }, [homeserverOnly, protocols]);'),
        ('        if (!config) return;', '        if (homeserverOnly || !config) return;'),
        ('    }, [config]);', '    }, [homeserverOnly, config]);'),
        ('        ready,\n        loading,', '        ready: homeserverOnly || ready,\n        loading,'),
    ):
        data = replace_once(data, old, new, target)
    yield target, data


def profile_shortcuts(source):
    """只收掉头像弹层的技术信息和快捷项，设置里的实际功能不变。"""
    target = WEB + "viewmodels/menus/UserMenuViewModel.ts"
    data = source_file(source, target)
    for old, new in (
        ('import SettingsStore from "../../settings/SettingsStore";',
         'import SettingsStore from "../../settings/SettingsStore";\n'
         'import { isTavernClient } from "../../utils/tavern-invite/RoomInvites";'),
        ('        const displayName = ownProfileStore.displayName || userId;',
         '''        // 本站头像弹层不展示服务器地址；没设昵称时也只显示账号名。
        const tavern = isTavernClient(client);
        const displayName = ownProfileStore.displayName || (tavern ? client.getUserIdLocalpart() || userId : userId);'''),
        ('            userId,\n            displayName,', '            userId,\n            showUserId: !tavern,\n            displayName,'),
        ('                linkNewDevice: isAuthenticated,\n                openSecurity: isAuthenticated,',
         '                linkNewDevice: isAuthenticated && !tavern,\n                openSecurity: isAuthenticated && !tavern,'),
        ('                openSettings: true,', '                openSettings: !tavern,'),
        ('        const displayName = this.props.ownProfileStore.displayName || this.snapshot.current.userId;',
         '''        const { userId, showUserId } = this.snapshot.current;
        const displayName = this.props.ownProfileStore.displayName ||
            (showUserId === false ? this.client.getUserIdLocalpart() || userId : userId);'''),
    ):
        data = replace_once(data, old, new, target)
    yield target, data

    target = "packages/shared-components/src/menus/UserMenu/UserMenu.tsx"
    data = replace_once(source_file(source, target), '    userId: string;',
                        '    userId: string;\n    /** Whether to show the address in the profile card. Defaults to true. */\n'
                        '    showUserId?: boolean;', target)
    data = replace_once(data, '        userId,\n        displayName,',
                        '        userId,\n        showUserId = true,\n        displayName,', target)
    data = replace_once(data, '    const trigger = (',
                        '    const showActions = showUserId || actions.openHomePage || actions.linkNewDevice ||\n'
                        '        actions.openSecurity || actions.openFeedback || actions.openSettings;\n'
                        '    const trigger = (', target)
    addr_start = data.index('                    <Text\n                        data-testid="userId"')
    addr_end = data.index('\n                    {actions.createAccount', addr_start)
    address = data[addr_start:addr_end]
    data = replace_once(data, address, '                    {showUserId && (\n'
                        + '\n'.join('    ' + line for line in address.splitlines())
                        + '\n                    )}', target)
    secondary = data[data.index('                <section className={classNames(styles.profile, styles.profileSecondary)}>'):
                     data.index('                <Separator />')].rstrip('\n')
    data = replace_once(data, secondary, '                {(showUserId || actions.createAccount || actions.signIn) && (\n'
                        + '\n'.join('    ' + line for line in secondary.splitlines()) + '\n                )}', target)
    actions = data[data.index('                <Separator />'):data.index('\n            </Menu>')]
    yield target, replace_once(data, actions, '                {showActions && (\n                    <>\n'
                               + '\n'.join('        ' + line for line in actions.splitlines())
                               + '\n                    </>\n                )}', target)
