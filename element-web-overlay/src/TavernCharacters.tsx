import React, { useCallback, useEffect, useRef, useState, useSyncExternalStore, type JSX } from "react";
import {
    EventType, KnownMembership, RelationType, RoomEvent, RoomMemberEvent, RoomStateEvent,
    type MatrixClient, type MatrixEvent, type Room,
} from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { getCurrentLanguage } from "../../languageHandler";
import { MatrixClientPeg } from "../../MatrixClientPeg";
import { isTavernClient } from "./RoomInvites";
import {
    defaultTavernCharacter, getCharacterProfile, hasTavernCharacter, refreshCharacterProfile,
    retryCharacterProfile, saveCharacterProfile, tavernCharacters, watchCharacterProfile, type TavernCharacter,
} from "./TavernCharacterProfile";

const media = "media/tavern-characters/v1";
const reduceMotion = "(prefers-reduced-motion: reduce)";
const playTime = 2180;
const liveEvents = new WeakMap<MatrixClient, { id: string; until: number }>();
const animations = new Map<TavernCharacter["id"], Promise<Blob>>();
let stopActive: (() => void) | undefined;

function words(zh: string, en: string): string {
    return /^zh(?:[-_]|$)/i.test(getCurrentLanguage()) ? zh : en;
}

function animation(character: TavernCharacter): Promise<Blob> {
    const cached = animations.get(character.id);
    if (cached) return cached;
    // 只在触发时下载动图，同款共用字节；下次播放用新的对象地址从首帧开始。
    const request = fetch(`${media}/${character.id}.webp`, { signal: AbortSignal.timeout(8_000) })
        .then((response) => {
            if (!response.ok) throw new Error("character_motion_unavailable");
            return response.blob();
        })
        .catch((error: unknown) => {
            animations.delete(character.id);
            throw error;
        });
    animations.set(character.id, request);
    return request;
}

function useCharacterProfile(client: MatrixClient, userId: string, enabled: boolean) {
    const subscribe = useCallback((notify: () => void) => {
        if (!enabled) return () => {};
        const refresh = (): void => refreshCharacterProfile(client, userId);
        const unsubscribe = watchCharacterProfile(client, userId, notify);
        window.addEventListener("focus", refresh);
        return () => {
            window.removeEventListener("focus", refresh);
            unsubscribe();
        };
    }, [client, userId, enabled]);
    return useSyncExternalStore(subscribe, () => getCharacterProfile(client, userId));
}

interface SpriteProps {
    character: TavernCharacter;
    name: string;
    size: number;
    sidebar?: boolean;
    autoUntil?: number;
    imageRef?: React.Ref<HTMLImageElement>;
}

/** 站姿始终占同一个显示框；悬停、键盘或轻点只播放一次，不因指针持续停留而重播。 */
function Sprite({ character, name, size, sidebar, autoUntil, imageRef }: SpriteProps): JSX.Element {
    const [src, setSrc] = useState<string>();
    const [ready, setReady] = useState(false);
    const active = useRef<() => void>(undefined);
    const onLoaded = useRef<() => void>(undefined);
    const touch = useRef<{ x: number; y: number; moved: boolean }>(undefined);
    const play = useCallback((until?: number): void => {
        if (window.matchMedia(reduceMotion).matches || active.current || (until && Date.now() > until)) return;
        stopActive?.();
        let url: string | undefined;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let stopped = false;
        const preference = window.matchMedia(reduceMotion);
        const stop = (): void => {
            stopped = true;
            clearTimeout(timer);
            if (url) URL.revokeObjectURL(url);
            preference.removeEventListener("change", stop);
            if (stopActive === stop) stopActive = undefined;
            if (active.current === stop) active.current = undefined;
            onLoaded.current = undefined;
            setReady(false);
            setSrc(undefined);
        };
        active.current = stopActive = stop;
        preference.addEventListener("change", stop);
        void animation(character).then((blob) => {
            if (stopped) return;
            if (until && Date.now() > until) {
                stop();
                return;
            }
            url = URL.createObjectURL(blob);
            // 定时从图片加载完成开始；慢网不会截短动作。
            onLoaded.current = () => {
                if (stopped) return;
                setReady(true);
                clearTimeout(timer);
                timer = setTimeout(stop, playTime);
            };
            setSrc(url);
            timer = setTimeout(stop, 5_000);
        }).catch(() => {
            if (stopped) return;
            logger.warn("Tavern character motion could not be loaded");
            stop();
        });
    }, [character]);
    const last = useRef<number | undefined>(undefined);
    useEffect(() => {
        if (autoUntil && character.auto && last.current !== autoUntil) {
            last.current = autoUntil;
            play(autoUntil);
        }
    }, [autoUntil, character, play]);
    useEffect(() => () => active.current?.(), [character]);

    const common = {
        className: "mx_TavernSprite",
        style: { width: size, height: size },
        title: name,
        onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
            if (e.pointerType === "mouse") play();
        },
        onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
            touch.current = e.pointerType === "mouse" ? undefined : { x: e.clientX, y: e.clientY, moved: false };
        },
        onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
            const start = touch.current;
            if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 8) start.moved = true;
        },
        onPointerCancel: () => {
            if (touch.current) touch.current.moved = true;
        },
        onClick: (e: React.MouseEvent<HTMLElement>) => {
            // 侧栏小人嵌在原生房间按钮中；点中它只播放，点名字和行仍打开房间。
            e.stopPropagation();
            if (!touch.current?.moved) play();
            touch.current = undefined;
        },
    };
    const image = (
        <>
            <img ref={imageRef} width={size} height={size} className="mx_TavernSprite_still" alt="" draggable={false}
                style={ready ? { visibility: "hidden" } : undefined}
                src={`${media}/${character.id}.png`} />
            {src && <img key={src} width={size} height={size} className="mx_TavernSprite_motion" alt=""
                draggable={false} src={src}
                onError={() => active.current?.()}
                onLoad={() => onLoaded.current?.()} />}
        </>
    );
    return sidebar
        ? <span {...common}>{image}</span>
        : <button {...common} type="button" aria-label={words(`播放：${name}`, `Play: ${name}`)}>{image}</button>;
}

function PersonSprite({ client, userId, name, size, sidebar, autoUntil }: {
    client: MatrixClient; userId: string; name: string; size: number; sidebar?: boolean; autoUntil?: number;
}): JSX.Element {
    const imageRef = useRef<HTMLImageElement>(null);
    const [visible, setVisible] = useState(false);
    useEffect(() => {
        if (!imageRef.current) return;
        const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
        observer.observe(imageRef.current);
        return () => observer.disconnect();
    }, []);
    const profile = useCharacterProfile(client, userId, visible);
    return <Sprite character={profile?.character ?? defaultTavernCharacter(userId)}
        name={name} size={size} sidebar={sidebar} imageRef={imageRef}
        autoUntil={visible && profile && !profile.error ? autoUntil : undefined} />;
}

/** 从当前房间的实时消息入口登记，翻历史、恢复同步和编辑事件不登记。 */
export function markLiveTavernCharacter(client: MatrixClient, room: Room | undefined, event: MatrixEvent): void {
    const id = event.getId();
    const sender = event.getSender();
    const type = event.getType();
    if (MatrixClientPeg.get() !== client || !id || !sender ||
        !hasTavernCharacter(client, sender) || room?.getMyMembership() !== KnownMembership.Join ||
        document.visibilityState !== "visible" || Date.now() - event.getTs() > 10_000 ||
        (type !== EventType.RoomMessage && type !== EventType.RoomMessageEncrypted) ||
        event.isRelation(RelationType.Replace) || event.isRedacted()) return;
    if (liveEvents.get(client)?.id === id) return;
    liveEvents.set(client, { id, until: Date.now() + 2200 });
    refreshCharacterProfile(client, sender);
}

/** 只扩展原生消息组已经展示的昵称，普通标签和机器人维持原样。 */
export function withTavernMessageCharacter(
    client: MatrixClient, event: MatrixEvent, sender: JSX.Element,
): JSX.Element {
    const userId = event.getSender();
    const room = client.getRoom(event.getRoomId());
    if (!userId || !hasTavernCharacter(client, userId) || room?.getMyMembership() !== KnownMembership.Join ||
        event.getType() !== EventType.RoomMessage || event.isRedacted() || event.isRelation(RelationType.Replace)) return sender;
    const live = liveEvents.get(client);
    return (
        <div className="mx_TavernSenderWithCharacter">
            {sender}
            <PersonSprite client={client} userId={userId} name={event.sender?.name ?? userId} size={20}
                autoUntil={live && live.id === event.getId() ? live.until : undefined} />
        </div>
    );
}

/** 「人员」复用私聊对方的头像槽，在线状态由 Element 原样绘制。 */
export function tavernDirectCharacter(client: MatrixClient, room: Room, userId?: string): JSX.Element | undefined {
    if (!userId || !hasTavernCharacter(client, userId) || room.getMyMembership() !== KnownMembership.Join) return;
    return <PersonSprite client={client} userId={userId} name={room.getMember(userId)?.name ?? room.name} size={28} sidebar />;
}

export function createTavernRoomCharacters(client: MatrixClient, room: Room): JSX.Element | null {
    if (!isTavernClient(client) || room.getMyMembership() !== KnownMembership.Join || room.isSpaceRoom()) return null;
    return <TavernRoomCharacters client={client} room={room} />;
}

/** 房间名后只取 SDK 已同步的加入成员，不为列表补拉全量成员。 */
function TavernRoomCharacters({ client, room }: { client: MatrixClient; room: Room }): JSX.Element | null {
    const [, update] = useState(0);
    useEffect(() => {
        const redraw = (): void => update((prev) => prev + 1);
        const onMembers = (_event: MatrixEvent, state: Room["currentState"]): void => {
            if (state === room.currentState) redraw();
        };
        const onName = (_event: MatrixEvent, member: { roomId: string }): void => {
            if (member.roomId === room.roomId) redraw();
        };
        room.on(RoomEvent.MyMembership, redraw);
        room.on(RoomEvent.CurrentStateUpdated, redraw);
        client.on(RoomStateEvent.Members, onMembers);
        client.on(RoomMemberEvent.Name, onName);
        return () => {
            room.off(RoomEvent.MyMembership, redraw);
            room.off(RoomEvent.CurrentStateUpdated, redraw);
            client.off(RoomStateEvent.Members, onMembers);
            client.off(RoomMemberEvent.Name, onName);
        };
    }, [client, room]);
    if (!isTavernClient(client) || room.getMyMembership() !== KnownMembership.Join || room.isSpaceRoom()) return null;
    const members = room.getJoinedMembers().filter((member) => hasTavernCharacter(client, member.userId))
        .sort((a, b) => a.userId.localeCompare(b.userId));
    if (!members.length) return null;
    return (
        <span className="mx_TavernRoomCharacters" title={words("房间成员（不表示在线）", "Room members (not online status)")}>
            {members.slice(0, 3).map(({ userId, name }) =>
                <PersonSprite key={userId} client={client} userId={userId} name={name} size={20} sidebar />)}
            {members.length > 3 && <span className="mx_TavernRoomCharacters_count">+{members.length - 3}</span>}
        </span>
    );
}

/** 预览不保存；选中并按保存后才更新自己的 Matrix 资料。 */
export function TavernCharacterSettings({ client }: { client: MatrixClient }): JSX.Element | null {
    const userId = client.getUserId();
    if (!userId || !hasTavernCharacter(client, userId)) return null;
    return <CharacterPicker key={userId} client={client} userId={userId} />;
}

function CharacterPicker({ client, userId }: { client: MatrixClient; userId: string }): JSX.Element {
    const profile = useCharacterProfile(client, userId, true);
    const current = profile?.character ?? defaultTavernCharacter(userId);
    const [draft, setDraft] = useState<TavernCharacter>();
    const [saving, setSaving] = useState(false);
    const [notice, setNotice] = useState<"success" | "failed">();
    const selected = draft ?? current;

    const save = async (): Promise<void> => {
        if (saving || !profile || profile.error || selected === current) return;
        setNotice(undefined);
        setSaving(true);
        try {
            await saveCharacterProfile(client, userId, selected);
            setDraft(undefined);
            setNotice("success");
        } catch {
            setNotice("failed");
        } finally {
            setSaving(false);
        }
    };

    return (
        <fieldset className="mx_TavernCharacterPicker">
            <legend>{words("聊天小人", "Chat character")}</legend>
            <p>{words("平时站立。点小人预览动作，选好后保存。", "Characters stand at rest. Play a preview, then select and save a character.")}</p>
            <div className="mx_TavernCharacterPicker_grid">
                {tavernCharacters.map((character) => {
                    const name = words(character.zh, character.en);
                    return (
                        <div key={character.id} className="mx_TavernCharacterPicker_item" data-selected={selected === character}>
                            <Sprite character={character} name={name} size={72} />
                            <label>
                                <input type="radio" name="tavern-character" checked={selected === character} disabled={saving}
                                    onChange={() => { setDraft(character); setNotice(undefined); }} />
                                {name}
                            </label>
                        </div>
                    );
                })}
            </div>
            <div className="mx_TavernCharacterPicker_actions">
                <button type="button" disabled={saving || !profile || !!profile.error || selected === current}
                    onClick={() => void save()}>{saving ? words("保存中…", "Saving…") : words("保存形象", "Save character")}</button>
                {profile?.error && <button type="button" onClick={() => retryCharacterProfile(client, userId)}>
                    {words("重试读取", "Retry loading")}
                </button>}
                <span role="status">
                    {!profile && words("正在读取形象…", "Loading character…")}
                    {profile?.error && words("暂时无法读取现有形象。", "Could not load your current character.")}
                    {!profile?.error && notice === "success" && words("已保存", "Saved")}
                    {!profile?.error && notice === "failed" && words("未能保存，原形象未更换。", "Could not save. Your character has not changed.")}
                </span>
            </div>
        </fieldset>
    );
}
