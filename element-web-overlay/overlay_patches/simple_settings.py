"""Limit Tavern's everyday settings without removing legacy account and recovery flows."""
from .common import WEB, replace_once, source_file

SETTINGS = WEB + "components/views/settings/"
USER = SETTINGS + "tabs/user/"


def user_settings_dialog(source):
    """四个常用页签对本站生效；原生弹窗指定的恢复等页签仍可打开。"""
    target = WEB + "components/views/dialogs/UserSettingsDialog.tsx"
    data = source_file(source, target)
    for old, new in (
        ('import { useSettingValue } from "../../../hooks/useSettings";',
         'import { useSettingValue } from "../../../hooks/useSettings";\n'
         'import { isTavernClient } from "../../../utils/tavern-invite/RoomInvites";'),
        ('    const voipEnabled = useSettingValue(UIFeature.Voip);',
         '    const client = props.sdkContext.client;\n'
         '    const tavernCompact = !!client && isTavernClient(client);\n'
         '    const voipEnabled = useSettingValue(UIFeature.Voip);'),
        ('                _td("settings|account|title"),',
         '                tavernCompact ? _td("common|profile") : _td("settings|account|title"),'),
        ('                <AccountUserSettingsTab closeSettingsFn={props.onFinished} startCustomStatus={startCustomStatus} />,',
         '''                <AccountUserSettingsTab
                    closeSettingsFn={props.onFinished}
                    startCustomStatus={startCustomStatus}
                    tavernCompact={tavernCompact}
                />,'''),
        ('                <AppearanceUserSettingsTab />,', '                <AppearanceUserSettingsTab tavernCompact={tavernCompact} />,'),
        ('                <SecurityUserSettingsTab />,',
         '''                <SecurityUserSettingsTab
                    tavernActions={tavernCompact ? {
                        openSessions: () => setActiveTabId(UserTab.SessionManager),
                        openRecovery: () => setActiveTabId(UserTab.Encryption),
                        openAbout: () => setActiveTabId(UserTab.Help),
                    } : undefined}
                />,'''),
        ('    const [activeTabId, _setActiveTabId] = useActiveTabWithDefault(getTabs(), UserTab.Account, props.initialTabId);',
         '''    const tabs = getTabs();
    const [activeTabId, _setActiveTabId] = useActiveTabWithDefault(tabs, UserTab.Account, props.initialTabId);
    // 恢复旧记录等深链接在原页签工作，但用户返回常用设置后不再把高级页签常驻展示。
    const everyday = [UserTab.Account, UserTab.Appearance, UserTab.Notifications, UserTab.Security];
    const visibleTabs = tavernCompact
        ? tabs.filter((tab) => everyday.includes(tab.id) || tab.id === activeTabId) as NonEmptyArray<Tab<UserTab>>
        : tabs;'''),
        ('                            tabs={getTabs()}', '                            tabs={visibleTabs}'),
    ):
        data = replace_once(data, old, new, target)
    return target, data


def account_settings(source, replacements):
    """资料只保留用户能辨认和修改的内容；主站账号管理和退出沿用原入口。"""
    target = USER + "AccountUserSettingsTab.tsx"
    data = source_file(source, target)
    for old, new in (
        ('    closeSettingsFn: () => void;', '    closeSettingsFn: () => void;\n    tavernCompact?: boolean;'),
        ('= ({ closeSettingsFn, startCustomStatus }) => {', '= ({ closeSettingsFn, startCustomStatus, tavernCompact }) => {'),
        ('                startCustomStatus={startCustomStatus}',
         '                startCustomStatus={startCustomStatus}\n                hideAccountAddress={tavernCompact}'),
        ('''            {(!isAccountManagedExternally || canMake3pidChanges) && (
                <UserPersonalInfoSettings canMake3pidChanges={canMake3pidChanges} />
            )}
            <AccountSection
                canChangePassword={canChangePassword}
                onPasswordChanged={onPasswordChanged}
                onPasswordChangeError={onPasswordChangeError}
            />
            {accountManagementSection}''',
         '''            {/* 本站从主站登录，不在聊天资料里重复邮箱、密码和停用账号表单。 */}
            {!tavernCompact && (
                <>
                    {(!isAccountManagedExternally || canMake3pidChanges) && (
                        <UserPersonalInfoSettings canMake3pidChanges={canMake3pidChanges} />
                    )}
                    <AccountSection
                        canChangePassword={canChangePassword}
                        onPasswordChanged={onPasswordChanged}
                        onPasswordChangeError={onPasswordChangeError}
                    />
                    {accountManagementSection}
                </>
            )}'''),
    ):
        data = replace_once(data, old, new, target)
    replacements[target] = data

    target = SETTINGS + "UserProfileSettings.tsx"
    data = replacements[target]
    for old, new in (
        ('    startCustomStatus?: boolean;', '    startCustomStatus?: boolean;\n    hideAccountAddress?: boolean;'),
        ('    startCustomStatus,\n}) => {',
         '    startCustomStatus,\n    hideAccountAddress,\n}) => {'),
        ('                <UsernameBox username={client.getSafeUserId()} />',
         '                {!hideAccountAddress && <UsernameBox username={client.getSafeUserId()} />}'),
    ):
        data = replace_once(data, old, new, target)
    replacements[target] = data


def appearance_settings(source):
    """语言移入外观；保留主题、布局与字号，不改用户保存过的其他显示偏好。"""
    target = USER + "PreferencesUserSettingsTab.tsx"
    yield target, replace_once(source_file(source, target), 'const LanguageSection: React.FC = () => {',
                               'export const LanguageSection: React.FC = () => {', target)

    target = USER + "AppearanceUserSettingsTab.tsx"
    data = source_file(source, target)
    for old, new in (
        ('import { type EmptyObject } from "matrix-js-sdk/src/matrix";\n', ''),
        ('import ImageSizePanel from "../../ImageSizePanel";',
         'import ImageSizePanel from "../../ImageSizePanel";\n'
         'import { LanguageSection } from "./PreferencesUserSettingsTab";'),
        ('export default class AppearanceUserSettingsTab extends React.Component<EmptyObject, IState> {\n'
         '    public constructor(props: EmptyObject) {',
         'interface AppearanceProps {\n    tavernCompact?: boolean;\n}\n\n'
         'export default class AppearanceUserSettingsTab extends React.Component<AppearanceProps, IState> {\n'
         '    public constructor(props: AppearanceProps) {'),
        ('''                    {this.renderAdvancedSection()}
                    <ImageSizePanel />''',
         '''                    {this.props.tavernCompact ? (
                        <SettingsSubsection heading={_t("settings|general|language_section")} formWrap>
                            <LanguageSection />
                        </SettingsSubsection>
                    ) : (
                        <>
                            {this.renderAdvancedSection()}
                            <ImageSizePanel />
                        </>
                    )}'''),
    ):
        data = replace_once(data, old, new, target)
    yield target, data


def security_settings(source):
    """普通设置不提示验证或配置备份，仍可主动找回旧记录和管理陌生登录。"""
    target = USER + "SecurityUserSettingsTab.tsx"
    data = source_file(source, target)
    for old, new in (
        ('import { _t } from "../../../../../languageHandler";',
         'import { _t, getCurrentLanguage } from "../../../../../languageHandler";'),
        ('export default class SecurityUserSettingsTab extends React.Component<EmptyObject, IState> {',
         '''interface SecurityProps {
    tavernActions?: {
        openSessions: () => void;
        openRecovery: () => void;
        openAbout: () => void;
    };
}

export default class SecurityUserSettingsTab extends React.Component<SecurityProps, IState> {'''),
        ('    public constructor(props: EmptyObject) {', '    public constructor(props: SecurityProps) {'),
        ('''        return (
            <SettingsTab>
                {warning}''',
         '''        const { tavernActions } = this.props;
        if (tavernActions) {
            const zh = /^zh(?:[-_]|$)/i.test(getCurrentLanguage());
            return (
                <SettingsTab>
                    <SettingsSection>{this.renderIgnoredUsers()}</SettingsSection>
                    {privacySection}
                    {/* 仅用户主动展开时才出现旧记录恢复和异常登录管理，不增加日常认证步骤。 */}
                    <SettingsSection>
                        <details>
                            <summary>{zh ? "更多账号操作" : "More account options"}</summary>
                            <SettingsSubsection>
                                <AccessibleButton kind="link" onClick={tavernActions.openRecovery}>
                                    {zh ? "找回以前的加密聊天" : "Recover older encrypted chats"}
                                </AccessibleButton>
                                <AccessibleButton kind="link" onClick={tavernActions.openSessions}>
                                    {zh ? "管理已登录的设备" : "Manage signed-in devices"}
                                </AccessibleButton>
                                <AccessibleButton kind="link" onClick={tavernActions.openAbout}>
                                    {zh ? "关于与开源许可" : "About and open-source licenses"}
                                </AccessibleButton>
                            </SettingsSubsection>
                        </details>
                    </SettingsSection>
                </SettingsTab>
            );
        }

        return (
            <SettingsTab>
                {warning}'''),
    ):
        data = replace_once(data, old, new, target)
    # EmptyObject 只用于原先无参数的页签，保留同一 SDK import 里的其他类型。
    data = replace_once(data, 'import { type Room, RoomEvent, type EmptyObject }',
                        'import { type Room, RoomEvent }', target)
    return target, data
