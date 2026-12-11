"""Shared upstream revision and exact-source patch guards."""
from pathlib import Path
import subprocess

REVISION = "7001d81efc9ff634e29494d714a986cd514aff74"
OVERLAY = Path(__file__).resolve().parent.parent
WEB = "apps/web/src/"
ROOM_LIST_ITEM = ("packages/shared-components/src/room-list/VirtualizedRoomListView/"
                  "RoomListItemWrapper/RoomListItemView/")


def git(root, *args):
    return subprocess.check_output(["git", "-C", str(root), *args], stderr=subprocess.PIPE, timeout=20)


def replace_once(text, old, new, target):
    if text.count(old) != 1:
        raise ValueError(f"upstream context changed: {target}")
    return text.replace(old, new, 1)


def source_file(root, target):
    """Only modify the expected Git blob; accept Windows checkout line endings, not other edits."""
    path = root / target
    if not path.is_file() or any(item.is_symlink() for item in (path, *path.parents)):
        raise ValueError(f"unsafe upstream file: {target}")
    data = path.read_bytes().replace(b"\r\n", b"\n")
    if data != git(root, "show", f"{REVISION}:{target}"):
        raise ValueError(f"upstream file is not pristine: {target}")
    return data.decode()
