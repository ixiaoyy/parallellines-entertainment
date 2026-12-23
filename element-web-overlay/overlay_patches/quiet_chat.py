"""Keep chat controls simple and room disclosures out of the timeline."""
from .common import WEB, replace_once, source_file


def room_information(source):
    """说明跟随房间资料展示，不写入群聊或覆盖房主原来的介绍。"""
    relative = WEB + "components/views/right_panel/RoomSummaryCardView.tsx"
    data = source_file(source, relative)
    data = replace_once(
        data,
        'import { useRoomName } from "../../../hooks/useRoomName.ts";',
        'import { useRoomName } from "../../../hooks/useRoomName.ts";\n'
        'import { TavernRoomNotes } from "../../../utils/tavern-invite/TavernRoomNotes";\n'
        'import { TAVERN_ORIGIN } from "../../../utils/tavern-invite/pending";',
        relative,
    )
    # 仅隐藏本站资料面板的通用房间链接；邀请面板签发链接的操作不变。
    link = '<MenuItem Icon={LinkIcon} label={_t("action|copy_link")} onSelect={vm.onShareRoomClick} />'
    data = replace_once(data, link, '{globalThis.location?.origin !== TAVERN_ORIGIN && ' + link + '}', relative)
    data = replace_once(
        data,
        '            <RoomTopic room={room} />',
        '            <RoomTopic room={room} />\n            <TavernRoomNotes key={room.roomId} room={room} />',
        relative,
    )
    return relative, data


def simple_chat_copy(source):
    """只简化简体中文提示，保留原有标识、验证入口和加密规则。"""
    changes = {
        WEB + "i18n/strings/zh_Hans.json": (
            ('"placeholder": "发送未加密消息…"', '"placeholder": "输入消息…"'),
            ('"placeholder_encrypted": "发送加密消息…"', '"placeholder_encrypted": "输入消息…"'),
            ('"placeholder_reply": "发送回复…"', '"placeholder_reply": "输入回复…"'),
            ('"placeholder_reply_encrypted": "发送加密回复…"', '"placeholder_reply_encrypted": "输入回复…"'),
            ('"无法解密消息"', '"这条消息暂时看不到"'),
        ),
        "packages/shared-components/src/i18n/strings/zh_Hans.json": (
            ('"你需要验证此设备才能访问历史消息"', '"验证这台设备后，可以查看这条旧消息。"'),
            ('"由于你的设备未经验证，发件人已阻止你接收此消息。"', '"请先验证这台设备，才能接收这条消息。"'),
            ('"从不安全的设备发送。"', '"这条消息来自未验证的设备，暂时看不到。"'),
        ),
    }
    for relative, pairs in changes.items():
        data = source_file(source, relative)
        for before, after in pairs:
            data = replace_once(data, before, after, relative)
        yield relative, data


def quiet_session_prompt(source):
    """本站不发当前浏览器验证催促；原设备状态、主动验证和恢复流程仍由 Element 管理。"""
    target = WEB + "device-listener/DeviceListenerCurrentDevice.ts"
    data = replace_once(
        source_file(source, target),
        'import { isSecretStorageBeingAccessed } from "../SecurityManager";',
        'import { isSecretStorageBeingAccessed } from "../SecurityManager";\n'
        'import { TAVERN_ORIGIN } from "../utils/tavern-invite/pending";',
        target,
    )
    data = replace_once(
        data,
        '        if (this.deviceState === "verify_this_session") {\n            setTimeout(',
        '        if (globalThis.location?.origin !== TAVERN_ORIGIN && this.deviceState === "verify_this_session") {\n'
        '            setTimeout(',
        target,
    )
    yield target, replace_once(
        data,
        '        if (newState === "ok" || this.dismissedThisDeviceToast) {',
        '        // 不更改设备信任状态；只阻止本站例行验证提示进入 Toast 队列。\n'
        '        const quietSession = globalThis.location?.origin === TAVERN_ORIGIN && newState === "verify_this_session";\n'
        '        if (newState === "ok" || this.dismissedThisDeviceToast || quietSession) {',
        target,
    )

    # 所有房间共用这个入口。只丢弃验证催促，不清空共用同一键的密钥恢复提醒。
    target = WEB + "toasts/SetupEncryptionToast.tsx"
    entry = "export const showToast = (state: DeviceStateForToast): void => {"
    yield target, replace_once(
        source_file(source, target),
        entry,
        entry + '\n'
        '    if (state === "verify_this_session") return;\n'
        '    showEncryptionNotice(state);\n'
        '};\n\n'
        'const showEncryptionNotice = (state: DeviceStateForToast): void => {',
        target,
    )


def quiet_device_status(source):
    """只隐藏已可阅读消息的日常验证状态；真正无法显示或有安全异常时仍保持原提醒。"""
    relative = WEB + "viewmodels/room/timeline/event-tile/EventTileE2eState.ts"
    data = replace_once(
        source_file(source, relative),
        'import { _t } from "../../../../languageHandler";',
        'import { _t } from "../../../../languageHandler";\n'
        'import { TAVERN_ORIGIN } from "../../../../utils/tavern-invite/pending";',
        relative,
    )
    data = replace_once(
        data,
        '        case "shield":\n            return {',
        '        case "shield":\n'
        '            // 已经能读到的消息不逐条提醒设备验证，成员资料仍可主动核对。\n'
        '            if (globalThis.location?.origin === TAVERN_ORIGIN && input.verificationEvent.isEncrypted() &&\n'
        '                (state.shieldReason === EventShieldReason.UNSIGNED_DEVICE ||\n'
        '                    state.shieldReason === EventShieldReason.UNVERIFIED_IDENTITY)) {\n'
        '                return { kind: "none" };\n'
        '            }\n'
        '            return {',
        relative,
    )
    return relative, data


def bubble_tile_classes(source):
    """为 EventTileView 透传稳定语义类名，让气泡样式不依赖 CSS Module hash。"""
    relative = WEB + "viewmodels/room/timeline/event-tile/EventTileViewModel.ts"
    data = replace_once(
        source_file(source, relative),
        '            classNames: EVENT_TILE_VIEW_CLASS_NAMES,',
        '            classNames: {\n'
        '                ...EVENT_TILE_VIEW_CLASS_NAMES,\n'
        '                root: [\n'
        '                    EVENT_TILE_VIEW_CLASS_NAMES.root,\n'
        '                    snapshot.root.state.isOwnEvent && "tavern_tile_self",\n'
        '                    snapshot.root.state.continuation && "tavern_tile_continuation",\n'
        '                    snapshot.root.state.lastInSection && "tavern_tile_last",\n'
        '                    snapshot.root.state.info && "tavern_tile_info",\n'
        '                    snapshot.root.state.noBubble && "tavern_tile_noBubble",\n'
        '                    snapshot.root.state.bubbleContainer && "tavern_tile_bubbleContainer",\n'
        '                    snapshot.root.state.leftAlignedBubble && "tavern_tile_leftAligned",\n'
        '                    snapshot.root.state.alignedBetweenBubbles && "tavern_tile_between",\n'
        '                    snapshot.root.state.hasReply && "tavern_tile_hasReply",\n'
        '                    snapshot.root.state.noSender && "tavern_tile_noSender",\n'
        '                    snapshot.root.state.encryptionFailure && "tavern_tile_utd",\n'
        '                ].filter(Boolean).join(" "),\n'
        '                line: [\n'
        '                    EVENT_TILE_VIEW_CLASS_NAMES.line,\n'
        '                    snapshot.line.media && "tavern_line_media",\n'
        '                    snapshot.line.image && "tavern_line_image",\n'
        '                    snapshot.line.sticker && "tavern_line_sticker",\n'
        '                    snapshot.line.emote && "tavern_line_emote",\n'
        '                ].filter(Boolean).join(" "),\n'
        '            },',
        relative,
    )
    return relative, data
