"""Startup, login and initial rendering patches."""
import base64
import os
import re

from .common import REVISION, WEB, git, replace_once, source_file

def startup(source):
    relative = WEB + "vector/index.ts"
    data = source_file(source, relative)
    if os.getenv("VITE_UMAMI_ANALYTICS_ENABLED") == "true":
        # 授权、房间和邀请地址在任何 URL 改写之前就排除，不加载统计域脚本。
        data = replace_once(
            data, 'require("./localstorage-fix");',
            '''if (location.href === "https://tavern.pingxingxian.space/" ||
    location.href === "https://tavern.pingxingxian.space/#/home") {
    const script = document.createElement("script");
    script.src = "https://stats.pingxingxian.space/pingx.js";
    script.async = true;
    script.referrerPolicy = "no-referrer";
    document.head.append(script);
}
require("./localstorage-fix");''', relative,
        )
    data = replace_once(
        data,
        'import { parseAppUrl } from "./url_utils";',
        'import { parseAppUrl } from "./url_utils";\n'
        'import { getPendingTavernInvite, setupTavernInviteCapture } from "../utils/tavern-invite/pending";\n'
        'import { tryFreshTavernSso } from "../utils/tavern-invite/FreshTavernSso";',
        relative,
    )
    data = replace_once(
        data,
        'require("./localstorage-fix");',
        'require("./localstorage-fix");\n\n'
        "// 先处理双跳邀请，再由 Element 读取 URL，原生 SSO 查询参数不变。\n"
        "const tavernInviteStartup = setupTavernInviteCapture();",
        relative,
    )
    data = replace_once(
        data,
        "        const preventRedirect = !!parsedUrl.params.threepid || parsedUrl.location.length > 0;",
        "        const preventRedirect =\n"
        "            !!getPendingTavernInvite() || !!parsedUrl.params.threepid || parsedUrl.location.length > 0;",
        relative,
    )
    data = replace_once(
        data,
        "async function start(): Promise<void> {\n",
        '''async function start(): Promise<void> {
    if (tavernInviteStartup !== "ready") {
        if (tavernInviteStartup === "blocked") {
            // 禁止存储或回跳无效时不触发 Element 的自动登录；普通入口仍由用户主动打开。
            const message = document.createElement("main");
            message.textContent = "邀请未继续。请在允许会话存储的窗口中重新打开有效邀请。 / Invite not continued. Reopen a valid invite with session storage enabled. ";
            const back = document.createElement("a");
            back.href = "/";
            back.textContent = "返回多人聊天 / Back to Group Chat";
            message.append(back);
            document.getElementById("matrixchat")?.replaceChildren(message);
        }
        return;
    }
''',
        relative,
    )
    data = replace_once(
        data,
        "    if (shouldPolyFillIntlSegmenter()) {",
        """    // 无会话首页先并行探测原生登录入口，不加载 init、房间界面或语言包。
    if (supportedBrowser && (await tryFreshTavernSso())) return;

    if (shouldPolyFillIntlSegmenter()) {""",
        relative,
    )
    data = replace_once(
        data,
        "        preparePlatform,\n        loadConfig,",
        "        preparePlatform,\n        canStartTavernSsoWithoutUi,\n        loadConfig,",
        relative,
    )
    data = replace_once(
        data,
        "        extractErrorMessageFromError,",
        "        extractErrorMessageFromError,\n        getEarlyTavernErrorMessage,",
        relative,
    )
    data = replace_once(
        data,
        "    // Now perform the next stage of initialisation.",
        "    let earlyTavernErrorMessage: string | undefined;\n"
        "    // Now perform the next stage of initialisation.",
        relative,
    )
    data = replace_once(
        data,
        "        // now that the config is ready, try to persist logs",
        """        // 正常访客首页直接沿用原生登录判断；确实要渲染时才初始化语言和主题。
        if (
            supportedBrowser &&
            !getPendingTavernInvite() &&
            (await loadConfigPromise.then(() => true, () => false)) &&
            canStartTavernSsoWithoutUi()
        ) {
            let uiReady: Promise<void> | undefined;
            const prepareUi = (): Promise<void> =>
                (uiReady ??= (async () => {
                    const logs = setupLogStorage();
                    const theme = loadTheme();
                    const language = loadLanguage();
                    await settled(theme, language);
                    await loadPlugins();
                    await theme;
                    await language;
                    await settled(logs);
                })());
            try {
                await loadApp(parsedUrl.params, prepareUi);
            } catch (error) {
                // 配置发现等原生启动异常仍走原错误页，并先补齐其语言与主题。
                await settled(prepareUi());
                earlyTavernErrorMessage = getEarlyTavernErrorMessage(error);
                throw error;
            }
            return;
        }

        // now that the config is ready, try to persist logs""",
        relative,
    )
    data = replace_once(
        data,
        '            extractErrorMessageFromError(err, _t("error|app_launch_unexpected_error")),',
        '            earlyTavernErrorMessage || extractErrorMessageFromError(err, _t("error|app_launch_unexpected_error")),',
        relative,
    )
    return relative, data


def startup_ui(source):
    """首访延后语言和房间界面；沿用原生会话检查、配置发现与登录回跳。"""
    init = WEB + "vector/init.tsx"
    data = replace_once(
        source_file(source, init),
        'import { type URLParams } from "./url_utils.ts";',
        'import { type URLParams } from "./url_utils.ts";\n'
        'import { UserFriendlyError } from "../i18n/UserFriendlyError";\n'
        'import { TAVERN_ORIGIN } from "../utils/tavern-invite/pending";',
        init,
    )
    data = replace_once(
        data,
        "export async function loadLanguage(): Promise<void> {",
        """/** 只允许普通 Tavern 网页首页提前走登录；登录回跳、PWA 和插件配置保留原启动顺序。 */
export function canStartTavernSsoWithoutUi(): boolean {
    const config = SdkConfig.get();
    return (
        window.location.href === TAVERN_ORIGIN + "/" &&
        !window.electron &&
        !window.matchMedia("(display-mode: standalone)").matches &&
        config.sso_redirect_options?.immediate === true &&
        !config.modules?.length &&
        !config.bug_report_endpoint_url
    );
}

/** 提前登录的错误可能早于语言包，显示时重取该错误的当前语种。 */
export function getEarlyTavernErrorMessage(error: unknown): string | undefined {
    return error instanceof UserFriendlyError ? error.translateForCurrentLocale() : undefined;
}

/** 浏览器地区码匹配上游实际发布的中文包，不覆盖用户手选语言。 */
function normalizeTavernLanguage(language: string): string[] {
    const keys = getNormalizedLanguageKeys(language);
    if (!/^zh(?:-|$)/i.test(language)) return keys;
    const traditional = /-(?:hant|tw|hk|mo)(?:-|$)/i.test(language);
    return [...new Set([traditional ? "zh-hant" : "zh-hans", ...keys])];
}

export async function loadLanguage(): Promise<void> {""",
        init,
    )
    data = replace_once(
        data,
        "        langs = getLanguagesFromBrowser().flatMap(getNormalizedLanguageKeys);",
        "        langs = getLanguagesFromBrowser().flatMap(\n"
        "            window.location.origin === TAVERN_ORIGIN ? normalizeTavernLanguage : getNormalizedLanguageKeys,\n"
        "        );",
        init,
    )
    data = replace_once(
        data,
        """export async function loadTheme(): Promise<void> {
    return setTheme();
}""",
        """/** 渲染原生界面前启用同一构建的基础样式；直接登录路径不会调用这里。 */
export async function loadTheme(): Promise<void> {
    const styles = document.querySelectorAll<HTMLLinkElement>("link[data-tavern-style]");
    await Promise.all(
        Array.from(styles, (link) => new Promise<void>((resolve, reject) => {
            const clear = (): void => {
                window.clearTimeout(deadline);
                link.removeEventListener("load", onLoad);
                link.removeEventListener("error", onError);
            };
            const onLoad = (): void => {
                clear();
                resolve();
            };
            const onError = (): void => {
                clear();
                reject(new Error("Tavern base stylesheet could not be loaded"));
            };
            const deadline = window.setTimeout(onError, 12_000);
            link.addEventListener("load", onLoad);
            link.addEventListener("error", onError);
            link.href = link.dataset.tavernStyle!;
        })),
    );
    return setTheme();
}""",
        init,
    )
    data = replace_once(
        data,
        "export async function loadApp(urlParams: URLParams): Promise<void> {",
        "export async function loadApp(urlParams: URLParams, prepareUi?: () => Promise<void>): Promise<void> {",
        init,
    )
    data = replace_once(
        data,
        "    const app = await module.loadApp(urlParams, setWindowMatrixChat);",
        "    const app = await module.loadApp(urlParams, setWindowMatrixChat, prepareUi);",
        init,
    )
    data = replace_once(
        data,
        "    getRoot().render(app);",
        "    // 正在跳转时保留公开首帧，直到浏览器真正离开此页。\n"
        "    if (app) getRoot().render(app);",
        init,
    )

    app = WEB + "vector/app.tsx"
    app_data = source_file(source, app)
    app_data = replace_once(app_data, 'import MatrixChat from "../components/structures/MatrixChat";',
                            'import type MatrixChat from "../components/structures/MatrixChat";', app)
    for dependency in (
        'import { ModuleApi } from "../modules/Api";\n',
        'import { RoomView } from "../components/structures/RoomView";\n',
        'import RoomAvatar from "../components/views/avatars/RoomAvatar";\n',
        'import { ModuleNotificationDecoration } from "../modules/components/ModuleNotificationDecoration";\n',
    ):
        app_data = replace_once(app_data, dependency, "", app)
    app_data = replace_once(
        app_data,
        """export async function loadApp(urlParams: URLParams, matrixChatRef: React.Ref<MatrixChat>): Promise<ReactElement> {
    // XXX: This lives here because certain components import so many things that importing it in a sensible place (eg.
    // the builtins module or init.tsx) causes a circular dependency.
    ModuleApi.instance.builtins.setComponents({
        roomView: RoomView,
        roomAvatar: RoomAvatar,
        notificationDecoration: ModuleNotificationDecoration,
    });
""",
        """/** prepareUi 仅由普通 Tavern 首页传入；回跳和其它入口保持完整启动。 */
export async function loadApp(
    urlParams: URLParams,
    matrixChatRef: React.Ref<MatrixChat>,
    prepareUi?: () => Promise<void>,
): Promise<ReactElement | null> {
    // 普通路径保留原生组件注册顺序；首访跳登录时不引入房间界面。
    const chatUi = prepareUi ? undefined : await import("../utils/tavern-invite/ChatUi");
    chatUi?.registerChatUi();
    if (prepareUi) {
        const [storedOwner] = await Lifecycle.getStoredSessionOwner();
        if (storedOwner) await prepareUi();
    }
""",
        app,
    )
    app_data = replace_once(
        app_data,
        "        if (redirecting) {\n            return <React.Fragment />;\n        }",
        "        if (redirecting) {\n            return prepareUi ? null : <React.Fragment />;\n        }",
        app,
    )
    app_data = replace_once(
        app_data,
        "    const defaultDeviceName =\n",
        """    await prepareUi?.();
    const ui = chatUi ?? (await import("../utils/tavern-invite/ChatUi"));
    if (!chatUi) ui.registerChatUi();
    const ChatView = ui.MatrixChat;

    const defaultDeviceName =
""",
        app,
    )
    app_data = replace_once(app_data, "            <MatrixChat\n", "            <ChatView\n", app)

    friendly = WEB + "i18n/UserFriendlyError.ts"
    friendly_data = replace_once(
        source_file(source, friendly),
        "    public readonly translatedMessage: string;",
        """    public readonly translatedMessage: string;
    private readonly translateMessage: () => string;

    /** 现有调用仍读构造时的文案；只有延迟初始化语言的启动错误会在显示时重译。 */
    public translateForCurrentLocale(): string {
        return this.translateMessage();
    }""",
        friendly,
    )
    friendly_data = replace_once(
        friendly_data,
        "        this.translatedMessage = _t(message, substitutionVariables);",
        "        this.translateMessage = () => _t(message, substitutionVariables);\n"
        "        this.translatedMessage = this.translateForCurrentLocale();",
        friendly,
    )
    return (init, data), (app, app_data), (friendly, friendly_data)


def opening_frame(source):
    """首个 HTML 只显示公开品牌框架，不等待全站 CSS 或创建假的房间入口。"""
    target = WEB + "vector/index.html"
    data = source_file(source, target)
    if os.getenv("VITE_UMAMI_ANALYTICS_ENABLED") == "true":
        # 仅放行入口适配器和官方脚本；沿用 Element 的连接策略和原有脚本限制。
        data = replace_once(
            data,
            "script-src 'self' 'wasm-unsafe-eval'",
            "script-src 'self' 'wasm-unsafe-eval' https://stats.pingxingxian.space/pingx.js "
            "https://stats.pingxingxian.space/script.js",
            target,
        )
    # 复用锁定版本原生站点图标，首帧不另外发起图标请求。
    icon = git(source, "show", f"{REVISION}:apps/web/res/vector-icons/24.png")
    if not icon.startswith(b"\x89PNG\r\n\x1a\n") or len(icon) > 4096:
        raise ValueError("unexpected Element opening frame icon")
    icon_url = "data:image/png;base64," + base64.b64encode(icon).decode("ascii")
    data = replace_once(
        data,
        '           <link rel="stylesheet" href="<%= file %>">',
        '           <link rel="stylesheet" data-tavern-style="<%= file %>">',
        target,
    )
    data = replace_once(
        data,
        """    <% for (const tag of htmlWebpackPlugin.tags.headTags) {
        let path = tag.attributes && tag.attributes.href;
        if (path && path.includes("/Inter/")) { %>
            <link rel="preload" as="font" href="<%= path %>" crossorigin="anonymous"/>
        <% }
    } %>""",
        # 提前建立固定 Matrix 域的匿名连接；具体探测和登录仍由原启动条件决定。
        """    <link rel="preconnect" href="https://matrix.pingxingxian.space" crossorigin="anonymous">
    <style>
      #tavern-opening-frame {
        color-scheme: light dark;
        min-block-size: 100%;
        background: Canvas;
        color: CanvasText;
        font: 600 16px/1.4 system-ui, sans-serif;
      }
      #tavern-opening-frame header {
        box-sizing: border-box;
        display: flex;
        min-block-size: 56px;
        align-items: center;
        gap: 10px;
        padding-inline: 16px;
        border-block-end: 1px solid color-mix(in srgb, CanvasText 15%, Canvas);
      }
    </style>""",
        target,
    )
    data = replace_once(
        data,
        '    <div id="matrixchat" style="height: 100%;" class="notranslate"></div>',
        f"""    <div id="matrixchat" style="height: 100%;" class="notranslate">
      <div id="tavern-opening-frame">
        <header>
          <img src="{icon_url}" width="24" height="24" alt="">
          <span lang="zh-CN">多人聊天</span>
        </header>
      </div>
    </div>""",
        target,
    )
    data = replace_once(data, '<script src="<%= file %>"></script>', '<script defer src="<%= file %>"></script>', target)
    # 隐藏的编辑器图标没有 DOM 读写入口；保留正常组件自己的图标加载。
    prefetch = re.search(
        r"    <!-- Legacy supporting Prefetch images -->\n(?:    <img [^\n]+\n){6}\n", data,
    )
    if not prefetch:
        raise ValueError(f"upstream context changed: {target}: legacy prefetch")
    return target, replace_once(data, prefetch[0], "", target)


def deferred_right_panel(source):
    """三个原生调用方只在自己的右侧面板出现时加载；左侧和消息区不等待该分块。"""
    for name in ("RoomView.tsx", "SpaceRoomView.tsx", "UserView.tsx"):
        target = WEB + "components/structures/" + name
        yield target, replace_once(
            source_file(source, target),
            'import RightPanel from "./RightPanel";',
            'import RightPanel from "../../utils/tavern-invite/DeferredRightPanel";',
            target,
        )


def ready_view(source):
    relative = WEB + "components/structures/MatrixChat.tsx"
    data = source_file(source, relative)
    data = replace_once(
        data,
        'import { MatrixClientPeg } from "../../MatrixClientPeg";',
        'import { MatrixClientPeg } from "../../MatrixClientPeg";\n'
        'import { TavernInviteGate } from "../../utils/tavern-invite/RoomInvites";\n'
        'import { TavernSimpleModeShell } from "../../utils/tavern-invite/SimpleMode";',
        relative,
    )
    data = replace_once(
        data,
        '''                    return (
                        <LoggedInView
                            {...this.props}
                            {...this.state}
                            ref={this.loggedInView}
                            matrixClient={MatrixClientPeg.safeGet()}
                            onRegistered={this.onRegistered}
                            currentRoomId={this.state.currentRoomId}
                        />
                    );''',
        '''                    const client = MatrixClientPeg.safeGet();
                    return (
                        <>
                            <LoggedInView
                                {...this.props}
                                {...this.state}
                                ref={this.loggedInView}
                                matrixClient={client}
                                onRegistered={this.onRegistered}
                                currentRoomId={this.state.currentRoomId}
                            />
                            <TavernInviteGate client={client} />
                            <TavernSimpleModeShell client={client} />
                        </>
                    );''',
        relative,
    )
    return relative, data
