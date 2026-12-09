import { ClientPrefix, MatrixError, Method, type MatrixClient } from "matrix-js-sdk/src/matrix";
import { logger } from "matrix-js-sdk/src/logger";

import { MatrixClientPeg } from "../../MatrixClientPeg";
import { isTavernClient } from "./RoomInvites";

export const tavernCharacters = [
    { id: "01-keyboard", zh: "敲键盘的阿青", en: "Keyboard tinkerer", auto: true },
    { id: "02-runner", zh: "红发带跑者", en: "Red headband runner", auto: true },
    { id: "03-lifter", zh: "举铁达人", en: "Dumbbell lifter", auto: false },
    { id: "04-reader", zh: "眼镜小书虫", en: "Little bookworm", auto: false },
    { id: "05-wave", zh: "挥手伙伴", en: "Waving friend", auto: false },
    { id: "06-guitar", zh: "吉他奶奶", en: "Guitar grandma", auto: true },
    { id: "07-gardener", zh: "园艺爷爷", en: "Gardening grandpa", auto: false },
    { id: "08-photo", zh: "摄影师阿岚", en: "Photographer", auto: false },
    { id: "09-painter", zh: "小小画家", en: "Little painter", auto: false },
    { id: "10-chef", zh: "平底锅大厨", en: "Skillet chef", auto: false },
] as const;

export type TavernCharacter = (typeof tavernCharacters)[number];
const PROFILE_KEY = "space.pingxingxian.tavern.character";
const REQUEST_OPTIONS = { prefix: ClientPrefix.V3, localTimeoutMs: 8_000 };
const PROFILE_TTL = 60_000;
const ERROR_TTL = 15_000;
const MAX_CACHED = 256;
const MAX_REQUESTS = 4;

/** 只给本站普通账号展示小人；机器人保留自己的识别图。 */
export function hasTavernCharacter(client: MatrixClient, userId: string): boolean {
    return isTavernClient(client) && userId.endsWith(":matrix.pingxingxian.space") && !userId.startsWith("@bot_");
}

/** 尚未选款时用账号稳定分配；三个位置和不同设备得到同一个形象，不写入默认资料。 */
export function defaultTavernCharacter(userId: string): TavernCharacter {
    let hash = 2166136261;
    for (let i = 0; i < userId.length; i++) hash = Math.imul(hash ^ userId.charCodeAt(i), 16777619);
    return tavernCharacters[(hash >>> 0) % tavernCharacters.length];
}

type Profile = { character?: TavernCharacter; until: number; error?: true };
type State = {
    cache: Map<string, Profile>;
    listeners: Map<string, Set<() => void>>;
    queued: Set<string>;
    running: Set<string>;
};
const states = new WeakMap<MatrixClient, State>();

function stateFor(client: MatrixClient): State {
    let state = states.get(client);
    if (!state) {
        state = { cache: new Map(), listeners: new Map(), queued: new Set(), running: new Set() };
        states.set(client, state);
    }
    return state;
}

function storeProfile(state: State, userId: string, profile: Profile): void {
    state.cache.delete(userId);
    state.cache.set(userId, profile);
    if (state.cache.size > MAX_CACHED) {
        // 只淘汰无人展示的资料，避免把屏幕上已选好的小人切回默认。
        for (const id of state.cache.keys()) {
            if (state.listeners.has(id) || id === userId) continue;
            state.cache.delete(id);
            break;
        }
    }
    state.listeners.get(userId)?.forEach((notify) => notify());
}

function profilePath(userId: string): string {
    return `/profile/${encodeURIComponent(userId)}/${PROFILE_KEY}`;
}

async function readProfile(client: MatrixClient, state: State, userId: string): Promise<void> {
    const previous = state.cache.get(userId);
    let profile: Profile;
    try {
        // 单读自定义字段；不读整份资料，也不依赖可能未启用的资料增量同步。
        const response = await client.http.authedRequest<Record<string, unknown>>(
            Method.Get, profilePath(userId), undefined, undefined, REQUEST_OPTIONS,
        );
        profile = {
            character: tavernCharacters.find(({ id }) => id === response[PROFILE_KEY]),
            until: Date.now() + PROFILE_TTL,
        };
    } catch (error) {
        if (error instanceof MatrixError && error.httpStatus === 404 && error.errcode === "M_NOT_FOUND") {
            // 同一原生接口用 M_NOT_FOUND 表示没有设置该字段。
            profile = { until: Date.now() + PROFILE_TTL };
        } else {
            logger.warn("Tavern character profile read failed", error instanceof MatrixError ? error.errcode : undefined);
            profile = { character: previous?.character, until: Date.now() + ERROR_TTL, error: true };
        }
    }
    // 一个较慢的读取不能覆盖刚保存的新选择。
    if (MatrixClientPeg.get() === client && state.cache.get(userId) === previous) storeProfile(state, userId, profile);
}

function drain(client: MatrixClient, state: State): void {
    if (MatrixClientPeg.get() !== client) {
        state.queued.clear();
        return;
    }
    for (const userId of state.queued) {
        if (state.running.size >= MAX_REQUESTS) break;
        state.queued.delete(userId);
        if (!state.listeners.has(userId) || (state.cache.get(userId)?.until ?? 0) > Date.now()) continue;
        state.running.add(userId);
        void readProfile(client, state, userId).finally(() => {
            state.running.delete(userId);
            drain(client, state);
        });
    }
}

/** 共用资料缓存；只由屏幕可见的调用方触发，按用户去重，离开视口时移除未开始的请求。 */
export function watchCharacterProfile(client: MatrixClient, userId: string, notify: () => void): () => void {
    const state = stateFor(client);
    const listeners = state.listeners.get(userId) ?? new Set();
    listeners.add(notify);
    state.listeners.set(userId, listeners);
    refreshCharacterProfile(client, userId);
    return () => {
        listeners.delete(notify);
        if (listeners.size) return;
        state.listeners.delete(userId);
        state.queued.delete(userId);
    };
}

export function refreshCharacterProfile(client: MatrixClient, userId: string): void {
    const state = stateFor(client);
    if (!state.listeners.has(userId) || state.running.has(userId) ||
        (state.cache.get(userId)?.until ?? 0) > Date.now()) return;
    if (state.queued.size >= MAX_CACHED) return;
    state.queued.add(userId);
    drain(client, state);
}

/** 未读取与读取失败分开，设置页可提示重试；展示仍用已知值或稳定默认。 */
export function getCharacterProfile(client: MatrixClient, userId: string): Profile | undefined {
    return stateFor(client).cache.get(userId);
}

export function retryCharacterProfile(client: MatrixClient, userId: string): void {
    const profile = getCharacterProfile(client, userId);
    if (profile?.error) profile.until = 0;
    refreshCharacterProfile(client, userId);
}

/** 保存登录用户自己的角色编号，不覆盖原昵称、头像或房间资料。 */
export async function saveCharacterProfile(client: MatrixClient, userId: string, character: TavernCharacter): Promise<void> {
    if (MatrixClientPeg.get() !== client || client.getUserId() !== userId || !hasTavernCharacter(client, userId)) {
        throw new Error("tavern_character_account_changed");
    }
    await client.http.authedRequest(Method.Put, profilePath(userId), undefined, { [PROFILE_KEY]: character.id }, REQUEST_OPTIONS);
    if (MatrixClientPeg.get() === client) {
        storeProfile(stateFor(client), userId, { character, until: Date.now() + PROFILE_TTL });
    }
}
