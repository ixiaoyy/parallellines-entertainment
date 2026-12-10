#!/usr/bin/env python3
"""Check/apply the narrowly scoped group chat overlay to a disposable official Element checkout."""

import argparse
import base64
from pathlib import Path
import re
import subprocess


REVISION = "7001d81efc9ff634e29494d714a986cd514aff74"
OVERLAY = Path(__file__).resolve().parent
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


def startup(source):
    relative = WEB + "vector/index.ts"
    data = source_file(source, relative)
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
        """    <style>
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
        'import { TavernInviteGate } from "../../utils/tavern-invite/RoomInvites";',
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
                        </>
                    );''',
        relative,
    )
    return relative, data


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
        'import { isTavernClient, TavernInviteControls, tavernInviteHelp } from "../../../utils/tavern-invite/RoomInvites";\n'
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
        '                <p className="mx_InviteDialog_helpText">{helpText}</p>\n',
        '                <p className="mx_InviteDialog_helpText">{helpText}</p>\n'
        "                {tavernInviteRoom && <TavernInviteControls client={cli} roomId={tavernInviteRoom} />}\n",
        relative,
    )
    data = replace_once(
        data,
        '                <div className="mx_InviteDialog_content">{this.renderMainTab()}</div>',
        '''                {/* 原生内容区会截断；只在并列付费表单时允许纵向滚动。 */}
                <div className="mx_InviteDialog_content" style={this.selectedPaidRoles.length > 1 ? { overflowY: "auto" } : undefined}>
                    {this.renderMainTab()}
                </div>''',
        relative,
    )
    return relative, data


def room_header(source):
    """保留房间标题原有按钮与微信绑定入口，角色设置移至资料。"""
    relative = WEB + "components/views/rooms/RoomHeader/RoomHeader.tsx"
    data = source_file(source, relative)
    data = replace_once(
        data,
        'import { SDKContext } from "../../../../contexts/SDKContext.ts";',
        'import { SDKContext } from "../../../../contexts/SDKContext.ts";\n'
        'import { TavernWechatBinding } from "../../../../utils/tavern-invite/WechatBinding";',
        relative,
    )
    data = replace_once(
        data,
        '            {extraButtons}\n',
        '            {extraButtons}\n'
        '            {sdkContext.client && <TavernWechatBinding client={sdkContext.client} roomId={room.roomId} />}\n',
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
        '    public onCopyRoomLink = (): void => {',
        vm,
    )
    view_data = replace_once(source_file(source, view), '    onCopyRoomLink: () => void;',
                             '    onCopyRoomLink: () => void;\n    onWechatBinding?: () => void;', view)
    menu_data = replace_once(
        source_file(source, menu),
        '            {snapshot.canCopyRoomLink && (',
        '            {vm.onWechatBinding && (\n'
        '                <MenuItem Icon={LinkIcon} label="绑定微信" onSelect={vm.onWechatBinding}\n'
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
    """在主页后挂载许愿树，底部保留跨站导航，两者均不改变原有空间选择。"""
    relative = WEB + "components/views/spaces/SpacePanel.tsx"
    data = source_file(source, relative)
    data = replace_once(
        data,
        'import QuickSettingsButton from "./QuickSettingsButton";',
        'import QuickSettingsButton from "./QuickSettingsButton";\n'
        'import { TavernSiteLinks, TavernWishTree } from "../../../utils/tavern-invite/SiteLinks";',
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
    return relative, data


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
                         ready_view(source), invite_dialog(source), room_header(source),
                         role_profile_header(source), space_panel(source), *room_list_wechat(source),
                         *timeline_characters(source), character_settings(source)])
    room_list_characters(source, replacements)
    additions = {directory.relative_to(source) / name: (OVERLAY / "src" / name).read_bytes()
                 for name in ("pending.ts", "FreshTavernSso.ts", "ChatUi.ts", "DeferredRightPanel.tsx",
                              "RoomInvites.tsx", "FluxFunding.tsx", "PaidRoles.ts", "SiteLinks.tsx",
                              "SakanaRoomContext.tsx", "WechatBinding.tsx", "TavernCharacters.tsx",
                              "TavernCharacterProfile.ts")}
    # 原生构建会重新索引 _*.pcss，不能手改生成的 _components.pcss。
    for filename, name in (("tavern-room.pcss", "_TavernRoom.pcss"),
                           ("tavern-characters.pcss", "_TavernCharacters.pcss")):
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
