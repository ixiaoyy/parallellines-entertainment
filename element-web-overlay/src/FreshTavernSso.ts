import { hasTavernInviteInProgress, TAVERN_ORIGIN } from "./pending";

const HOMESERVER = "https://matrix.pingxingxian.space";
const HOMESERVER_NAME = "matrix.pingxingxian.space";
const OIDC_PROVIDER = "oidc-parallellines";
const LEGACY_SSO_HOMESERVER_KEY = "mx_sso_hs_url";
const PROBE_TIMEOUT_MS = 2_000;

// 只处理没有任何已知 Matrix 会话痕迹的浏览器；IndexedDB 会话仍由 Element 原生流程恢复。
const SESSION_KEYS = [
    "mx_hs_url", "mx_is_url", "mx_user_id", "mx_device_id", "mx_is_guest", "matrix-is-guest",
    "mx_has_access_token", "mx_has_refresh_token", "mx_access_token", "mx_refresh_token",
    "mx_access_token_fallback", "mx_refresh_token_fallback", "mx_soft_logout", "mx_has_pickle_key",
    LEGACY_SSO_HOMESERVER_KEY, "mx_sso_is_url", "mx_sso_idp_id",
];
const CONFIG_KEYS = new Set([
    "default_server_config", "disable_custom_urls", "force_verification", "sso_redirect_options", "branding",
]);

function record(value: unknown): Record<string, unknown> | undefined {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined;
}

/** 只加速当前单一 homeserver 的原生 SSO 配置；出现其它配置键时由 Element 自己决定。 */
function usesExpectedConfig(input: unknown): boolean {
    const config = record(input);
    if (!config || config.disable_custom_urls !== true ||
        Object.keys(config).some((key) => !CONFIG_KEYS.has(key))) return false;
    const serverConfig = record(config.default_server_config);
    if (!serverConfig || Object.keys(serverConfig).length !== 1) return false;
    const hs = record(serverConfig["m.homeserver"]);
    return !!hs && hs.base_url === HOMESERVER && hs.server_name === HOMESERVER_NAME &&
        record(config.sso_redirect_options)?.immediate === true;
}

/** 当前站固定用单个主站身份提供方；新增密码、CAS 或其他提供方时退回原生流程。 */
function supportsExpectedLogin(input: unknown): boolean {
    const flows = record(input)?.flows;
    if (!Array.isArray(flows) || flows.some((flow) =>
        !["m.login.sso", "m.login.token", "m.login.application_service"].includes(String(record(flow)?.type))
    )) return false;
    const sso = flows.filter((flow) => record(flow)?.type === "m.login.sso");
    const providers = record(sso[0])?.identity_providers;
    return sso.length === 1 && Array.isArray(providers) && providers.length === 1 &&
        record(providers[0])?.id === OIDC_PROVIDER;
}

/** URL 与存储只判断是否适合提早跳转，不尝试读取或恢复凭据。 */
function isFreshDesktopHome(): boolean {
    return window.location.href === TAVERN_ORIGIN + "/" &&
        !window.electron &&
        !window.matchMedia("(display-mode: standalone)").matches &&
        !/iPad|iPhone|iPod|Android/i.test(navigator.userAgent) &&
        !hasTavernInviteInProgress() &&
        !SESSION_KEYS.some((key) => localStorage.getItem(key) !== null) &&
        sessionStorage.getItem("mx_fresh_login") === null &&
        sessionStorage.getItem("mx_screen_after_login") === null;
}

/**
 * 兼容浏览器的普通空会话首页可并行确认四项公开信息。
 * 返回 true 只表示已经发起原生 Synapse 跳转；任何不匹配、拒绝或超时都交回 Element。
 */
export async function tryFreshTavernSso(): Promise<boolean> {
    if (typeof AbortController === "undefined") return false;
    const controller = new AbortController();
    let deadline: number | undefined;
    try {
        if (!isFreshDesktopHome()) return false;
        deadline = window.setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
        const request = (url: string, config = false): Promise<Response> =>
            fetch(url, {
                signal: controller.signal,
                credentials: "same-origin", // 跨域 Matrix 探测不携带用户 Cookie。
                redirect: "error",
                ...(config ? { cache: "no-cache" } : {}),
            });
        const validate = async (
            response: Promise<Response>,
            status: number,
            matches: (value: unknown) => boolean,
        ): Promise<void> => {
            const received = await response;
            if (received.status !== status || !matches(await received.json())) {
                throw new Error("Tavern login discovery differs from expected legacy SSO");
            }
        };

        await Promise.all([
            validate(request(TAVERN_ORIGIN + "/config.tavern.pingxingxian.space.json", true), 200, usesExpectedConfig),
            validate(request(HOMESERVER + "/_matrix/client/versions"), 200, (value) => {
                const versions = record(value)?.versions;
                return Array.isArray(versions) && versions.some((id) => typeof id === "string" && /^v1\.[0-9]+$/.test(id));
            }),
            // Matrix 明确不支持 delegated OAuth2 时，才走与当前 Element 相同的 legacy SSO。
            validate(request(HOMESERVER + "/_matrix/client/v1/auth_metadata"), 404,
                (value) => record(value)?.errcode === "M_UNRECOGNIZED"),
            validate(request(HOMESERVER + "/_matrix/client/v3/login"), 200, supportsExpectedLogin),
        ]);

        if (!isFreshDesktopHome()) return false; // 并行期间另一个标签可能已写入会话。
        const callback = new URL(TAVERN_ORIGIN + "/");
        callback.hash = "/";
        const login = new URL("/_matrix/client/v3/login/sso/redirect", HOMESERVER);
        login.searchParams.set("redirectUrl", callback.href);
        // 与 BasePlatform.startSingleSignOn 一样，为原生回跳保存 homeserver，不签发会话或令牌。
        localStorage.setItem(LEGACY_SSO_HOMESERVER_KEY, HOMESERVER);
        if (localStorage.getItem(LEGACY_SSO_HOMESERVER_KEY) !== HOMESERVER) return false;
        window.location.assign(login.href);
        return true;
    } catch {
        // 预探测不是鉴权结论；失败时由原生流程复核并处理回跳或错误。
        return false;
    } finally {
        window.clearTimeout(deadline);
        controller.abort();
    }
}
