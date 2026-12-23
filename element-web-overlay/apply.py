#!/usr/bin/env python3
"""Check/apply the narrowly scoped group chat overlay to a disposable official Element checkout."""

import argparse
import base64
from pathlib import Path
import re

from overlay_patches.common import OVERLAY, REVISION, WEB, git, source_file
from overlay_patches.browser_icons import browser_icons
from overlay_patches.quiet_chat import bubble_tile_classes, quiet_device_status, quiet_session_prompt, room_information, simple_chat_copy
from overlay_patches.rooms import (
    character_settings, invite_dialog, role_profile_header,
    room_list_characters, room_list_wechat, space_panel, timeline_characters,
)
from overlay_patches.simple_discovery import profile_shortcuts, public_directory
from overlay_patches.simple_lists import compose_menu, search_settings, section_creation
from overlay_patches.simple_settings import account_settings, appearance_settings, security_settings, user_settings_dialog
from overlay_patches.startup import deferred_right_panel, opening_frame, ready_view, startup, startup_ui


def plan(source):
    if git(source, "rev-parse", "HEAD").decode().strip() != REVISION:
        raise ValueError("Element checkout must match the locked revision")
    if git(source, "rev-parse", "--show-toplevel").decode().strip().replace("\\", "/") != source.as_posix():
        raise ValueError("pass the isolated upstream repository root")
    source_file(source, "pnpm-lock.yaml")
    directory = source / WEB / "utils/tavern-invite"
    if directory.exists() or directory.is_symlink():
        raise ValueError("Tavern overlay target already exists; use a fresh checkout")
    replacements = dict([startup(source), *startup_ui(source), opening_frame(source), *deferred_right_panel(source),
                         ready_view(source), invite_dialog(source), room_information(source), *simple_chat_copy(source),
                         quiet_device_status(source), *quiet_session_prompt(source), bubble_tile_classes(source),
                         role_profile_header(source), space_panel(source), *room_list_wechat(source),
                         *search_settings(source), *compose_menu(source), *public_directory(source), *profile_shortcuts(source),
                         user_settings_dialog(source), *appearance_settings(source), security_settings(source),
                         *timeline_characters(source), character_settings(source)])
    room_list_characters(source, replacements)
    section_creation(replacements)
    account_settings(source, replacements)
    additions = {directory.relative_to(source) / name: (OVERLAY / "src" / name).read_bytes()
                 for name in ("pending.ts", "FreshTavernSso.ts", "ChatUi.ts", "DeferredRightPanel.tsx",
                              "InviteTabs.tsx", "SimpleMode.tsx", "RoomInvites.tsx", "FluxFunding.tsx",
                              "PaidRoles.ts", "SiteLinks.tsx",
                              "SakanaRoomContext.tsx", "SakanaMemoryControl.ts", "TavernRoomNotes.tsx",
                              "WechatBinding.tsx", "TavernCharacters.tsx",
                              "TavernCharacterProfile.ts")}
    browser_icons(source, replacements, additions)
    # 主站原版小图随脚本一起交付，避免额外跨站请求或漏发独立图片目录。
    mark = (OVERLAY / "media/main-site-mark.png").read_bytes()
    additions[directory.relative_to(source) / "SiteMark.ts"] = (
        b'export default "data:image/png;base64,' + base64.b64encode(mark) + b'";\n'
    )
    # 原生构建会重新索引 _*.pcss，不能手改生成的 _components.pcss。
    for filename, name in (("tavern-room.pcss", "_TavernRoom.pcss"),
                           ("tavern-bubble.pcss", "_TavernBubble.pcss"),
                           ("tavern-characters.pcss", "_TavernCharacters.pcss"),
                           ("tavern-simple.pcss", "_TavernSimple.pcss")):
        style = Path("apps/web/res/css/views/rooms") / name
        additions[style] = (OVERLAY / "styles" / filename).read_bytes()
    # Element 原生构建会复制 res/media；版本目录让旧构建继续使用原来的图。
    assets = OVERLAY / "media" / "tavern-characters" / "v1"
    manifest = additions[directory.relative_to(source) / "TavernCharacterProfile.ts"].decode()
    ids = re.findall(r'id: "(\d{2}-[a-z]+)"', manifest)
    if len(ids) != 10 or len(set(ids)) != 10:
        raise ValueError("expected 10 distinct Tavern characters")
    for character_id in ids:
        for extension in (".png", ".webp"):
            name = character_id + extension
            additions[Path("apps/web/res/media/tavern-characters/v1") / name] = (assets / name).read_bytes()
    for relative in additions:
        target = source / relative
        if target.exists() or any(p.is_symlink() for p in (target, *target.parents)):
            raise ValueError(f"unsafe or existing Tavern overlay target: {relative}")
    return directory, replacements, additions


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path, help="isolated checkout at the pinned upstream commit")
    parser.add_argument("--apply", action="store_true", help="write the overlay to the disposable checkout")
    args = parser.parse_args()
    source = args.source.resolve()
    directory, replacements, additions = plan(source)
    if args.apply:
        for relative, data in replacements.items():
            (source / relative).write_bytes(data.encode())
        for relative, data in additions.items():
            target = source / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
    print(f"{'Applied' if args.apply else 'Checked'} {REVISION}: {len(replacements)} patched, {len(additions)} added")


if __name__ == "__main__":
    main()
