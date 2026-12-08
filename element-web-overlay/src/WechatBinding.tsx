import React, { type JSX, useEffect, useId, useState } from "react";
import { type MatrixClient, Method } from "matrix-js-sdk/src/matrix";
import Modal from "../../Modal";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import { isTavernClient } from "./RoomInvites";

const API = "/_pingx/wechat/v1";
type ReceiveMode = "all" | "mentions" | "selected";
interface ReceiveFilters { senderIds: string[]; skipOtherMentions: boolean }
interface SenderOption { id: string; name: string; ai: boolean }
interface PairState { room: string; boundAt: number; receiveMode: ReceiveMode; syncOwn: boolean; filters?: ReceiveFilters; alias?: string }
const DEFAULT_FILTERS: ReceiveFilters = { senderIds: [], skipOtherMentions: false };
const MAX_SENDERS = 24;
interface Scan { id: string; qr: string; expires: number }
interface Eligibility { allowed: boolean; binding: PairState | null; canConfigure?: boolean; enabled?: boolean; wide?: boolean; canReuseWechat?: boolean; needsUnification?: boolean; roomCode?: string; needsWechatMessage?: boolean; wechatDeliveryRejected?: boolean; encrypted?: boolean; waitingForKeys?: boolean }
interface Progress { status: "wait" | "scanned" | "verify" | "confirmed"; binding?: PairState }

function call<T>(client: MatrixClient, method: Method, path: string, body: Record<string, unknown> | undefined, signal?: AbortSignal, query?: Record<string, string>): Promise<T> {
    return client.http.authedRequest<T>(method, API + path, query, body, {
        prefix: "",
        localTimeoutMs: 40_000,
        abortSignal: signal,
    });
}

/** 只在打开选人模式时读取本房候选；实际可选范围由微信桥验证。 */
function WechatSenderChoices({ client, roomId, selected, wide, onChange }: {
    client: MatrixClient; roomId: string; selected: string[]; wide: boolean; onChange: (ids: string[]) => void;
}): JSX.Element {
    const [options, setOptions] = useState<SenderOption[]>();
    const [failed, setFailed] = useState(false);
    const [retry, setRetry] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        void call<{ senders: SenderOption[] }>(client, Method.Get, "/sender-options", undefined, controller.signal, { room: roomId })
            .then(result => { if (!controller.signal.aborted) setOptions(result.senders); },
                  () => { if (!controller.signal.aborted) setFailed(true); });
        return () => controller.abort();
    }, [client, roomId, wide, retry]);
    if (failed) return <p>无法读取发送者。 <button type="button" onClick={() => {
        setFailed(false); setRetry(n => n + 1);
    }}>重试</button></p>;
    if (!options) return <p role="status">正在读取发送者…</p>;
    const missing = selected.filter(id => !options.some(option => option.id === id));
    const group = (ai: boolean, label: string): JSX.Element | null => {
        const items = options.filter(option => option.ai === ai);
        if (!items.length) return null;
        return <div role="group" aria-label={label}>
            <strong>{label}</strong>
            {items.map(option => {
                const checked = selected.includes(option.id);
                return <label key={option.id}>
                    <input type="checkbox" checked={checked} disabled={!checked && selected.length >= MAX_SENDERS}
                        onChange={() => onChange(checked ? selected.filter(id => id !== option.id) : [...selected, option.id])} />
                    {option.name}
                </label>;
            })}
        </div>;
    };
    return <>
        <div className="mx_TavernWechatBinding_senders">
            {group(false, wide ? "房间成员" : "已绑定成员") ?? <p>{wide ? "暂无其他可选成员。" : "暂无其他已绑定成员。"}</p>}
            {group(true, "房间 AI")}
        </div>
        {selected.length >= MAX_SENDERS && <p>最多选 {MAX_SENDERS} 个发送者。</p>}
        {!!missing.length && <p>{missing.length} 项已不可用。 <button type="button"
            onClick={() => onChange(selected.filter(id => !missing.includes(id)))}>移除不可用项</button></p>}
    </>;
}

export function TavernWechatBinding(props: { client: MatrixClient; roomId: string }): JSX.Element | null {
    if (!isTavernClient(props.client)) return null;
    return <WechatBinding key={props.client.getUserId() + ":" + props.roomId} {...props} />;
}

/** 从房间菜单打开独立流程，绑定目标始终是点击的房间，不依赖当前聊天视图。 */
export function openTavernWechatBinding(client: MatrixClient, roomId: string): void {
    Modal.createDialog(WechatBindingDialog, { client, roomId });
}

function WechatBindingDialog({ client, roomId, onFinished }: {
    client: MatrixClient; roomId: string; onFinished: () => void;
}): JSX.Element {
    return <BaseDialog title="绑定微信" onFinished={onFinished}>
        <div className="mx_Dialog_content"><WechatBinding client={client} roomId={roomId} inDialog /></div>
    </BaseDialog>;
}

function WechatBinding({ client, roomId, inDialog = false }: {
    client: MatrixClient; roomId: string; inDialog?: boolean;
}): JSX.Element | null {
    const scopeName = useId();
    const [eligibility, setEligibility] = useState<Eligibility>();
    const [open, setOpen] = useState(false);
    const [eligibilityFailed, setEligibilityFailed] = useState(false);
    const [busy, setBusy] = useState(false);
    const [scan, setScan] = useState<Scan>();
    const [verify, setVerify] = useState(false);
    const [pin, setPin] = useState("");
    const [submittedPin, setSubmittedPin] = useState<string>();
    const [notice, setNotice] = useState("");

    useEffect(() => {
        const abort = new AbortController();
        void call<Eligibility>(client, Method.Post, "/eligibility", { room: roomId }, abort.signal)
            .then(result => { if (!abort.signal.aborted) setEligibility(result); },
                  () => { if (!abort.signal.aborted) setEligibilityFailed(true); });
        return () => abort.abort();
    }, [client, roomId, open]);

    useEffect(() => {
        if (!scan || (verify && !submittedPin)) return;
        const abort = new AbortController();
        let timer: ReturnType<typeof setTimeout>;
        const poll = async (): Promise<void> => {
            if (Date.now() >= scan.expires) {
                setScan(undefined);
                setNotice("二维码已过期，可以重新生成。");
                return;
            }
            try {
                const p = await call<Progress>(client, Method.Post, "/confirm", { id: scan.id, code: submittedPin }, abort.signal);
                if (abort.signal.aborted) return;
                if (p.status === "confirmed" && p.binding) {
                    setEligibility(current => current && { ...current, binding: p.binding ?? null, needsWechatMessage: true });
                    setScan(undefined);
                    setPin("");
                    setNotice("扫码已完成。请先从微信助手发一条消息。");
                } else if (p.status === "verify") {
                    setVerify(true);
                    setSubmittedPin(undefined);
                    setPin("");
                    setNotice("请输入微信授权页面显示的验证码。");
                } else {
                    setNotice(p.status === "scanned" ? "已扫码，请在微信确认授权。" : "等待微信扫码。");
                    timer = setTimeout(() => void poll(), 1300);
                }
            } catch (error) {
                if (!abort.signal.aborted) {
                    setScan(undefined);
                    const detail = error as { data?: { code?: string } };
                    setNotice(detail?.data?.code === "WECHAT_BOT_REUSED"
                        ? "微信没有给这个房间分配新机器人。Tavern 没有替换原来的绑定。"
                        : "没有完成绑定。请稍后重试。");
                }
            }
        };
        void poll();
        return () => { abort.abort(); clearTimeout(timer); };
    }, [client, scan, verify, submittedPin]);

    if (!eligibility) return inDialog ? <p role="status">{eligibilityFailed ? "无法读取房间状态，请关闭后重试。" : "正在检查房间…"}</p> : null;

    if (!inDialog && !eligibility.allowed && eligibility.binding?.room !== roomId) return null;

    // 房主只操作房间开关；个人是否转发仍由本人确认扫码。
    const configure = async (enabled: boolean): Promise<void> => {
        if (busy) return;
        setBusy(true);
        setNotice("");
        try {
            const result = await call<Eligibility>(client, Method.Post, "/room-config", { room: roomId, enabled });
            setScan(undefined);
            setEligibility(result);
            setNotice(enabled ? "已开启微信绑定。" : "已关闭微信转发，原绑定保留。");
        } catch {
            setNotice(enabled ? "开启失败，请稍后重试。" : "关闭失败，请稍后重试。");
        } finally { setBusy(false); }
    };

    // 扩大到全房间由房主单独开启；普通成员只决定是否在自己的微信接收。
    const toggleRoomForward = async (enabled: boolean): Promise<void> => {
        if (busy) return;
        setBusy(true);
        try {
            const result = await call<Eligibility>(client, Method.Post, "/room-forward", { room: roomId, enabled });
            setEligibility(result);
            setNotice(enabled ? "已开启房间新消息转发。每个人的接收设置不变。" : "已恢复仅转发已绑定成员的消息。");
        } catch { setNotice("未能更新房间转发范围，请稍后重试。"); }
        finally { setBusy(false); }
    };

    const begin = async (): Promise<void> => {
        if (busy) return;
        setBusy(true);
        setVerify(false);
        setPin("");
        setSubmittedPin(undefined);
        try {
            if (eligibility.canReuseWechat) {
                const result = await call<Eligibility>(client, Method.Post, "/attach", { room: roomId, consent: true });
                setEligibility(result);
                setNotice("此房间已连接微信。");
                return;
            }
            const s = await call<Scan>(client, Method.Post, "/scan", { room: roomId, consent: true });
            if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s.qr)) throw new Error("unexpected_qr");
            setScan(s);
            setNotice("打开手机微信扫一扫。");
        } catch {
            setNotice(eligibility.canReuseWechat ? "未能绑定本房间，请刷新后重试。" : "暂时无法生成二维码，请稍后重试。");
        } finally { setBusy(false); }
    };
    const unify = async (): Promise<void> => {
        if (busy) return;
        setBusy(true);
        try {
            const result = await call<Eligibility>(client, Method.Post, "/unify", { room: roomId, consent: true });
            setEligibility(result);
            setNotice("已改用本房间的微信助手，各房间的接收偏好不变。");
        } catch { setNotice("未能切换微信助手，原绑定保留。"); }
        finally { setBusy(false); }
    };
    const cancel = async (): Promise<void> => {
        if (!scan) return;
        const id = scan.id;
        setScan(undefined);
        setPin("");
        setSubmittedPin(undefined);
        setBusy(true);
        try {
            await call(client, Method.Post, "/cancel", { id });
            const updated = await call<Eligibility>(client, Method.Post, "/eligibility", { room: roomId });
            setEligibility(updated);
            setNotice(updated.binding ? "已完成绑定，可在这里解除。" : "已取消扫码。");
        } catch { setNotice("未能确认取消。二维码过期后自动失效。"); }
        finally { setBusy(false); }
    };
    const unlink = async (): Promise<void> => {
        setBusy(true);
        try {
            const result = await call<Pick<Eligibility, "canReuseWechat" | "needsUnification">>(client, Method.Delete, "", undefined, undefined, { room: roomId });
            setEligibility({ ...eligibility, binding: null, roomCode: undefined, needsWechatMessage: undefined,
                canReuseWechat: result.canReuseWechat, needsUnification: result.needsUnification });
            setNotice("已解除本房间的绑定。");
        } catch { setNotice("没有解除成功，请重试。"); }
        finally { setBusy(false); }
    };
    const saveAlias = async (alias: string): Promise<void> => {
        if (busy) return;
        setBusy(true);
        try {
            const result = await call<{ binding: PairState }>(client, Method.Post, "/alias", { room: roomId, alias });
            setEligibility({ ...eligibility, binding: result.binding });
            setNotice(result.binding.alias ? "微信发送别名已保存。" : "已清除别名，可以用房间名发送。");
        } catch (error) {
            const detail = error as { data?: { code?: string } };
            setNotice(detail?.data?.code === "ALIAS_TAKEN" ? "你的其他房间已经用了这个别名。"
                : detail?.data?.code === "BAD_ALIAS" ? "别名最多 16 个字，不含空格。可用文字、数字、下划线和短横线。"
                    : "保存别名失败，请重试。");
        } finally { setBusy(false); }
    };
    const filters = eligibility.binding?.filters ?? DEFAULT_FILTERS;
    const update = async (mode: ReceiveMode, own: boolean, nextFilters = filters): Promise<void> => {
        if (!eligibility.binding) return;
        setBusy(true);
        try {
            const result = await call<{ binding: PairState }>(client, Method.Post, "/preferences", { room: roomId, receiveMode: mode, syncOwn: own, filters: nextFilters });
            setEligibility({ ...eligibility, binding: result.binding });
            setNotice("接收偏好已保存。");
        } catch { setNotice("保存失败，请重试。"); }
        finally { setBusy(false); }
    };
    const mode = eligibility.binding?.receiveMode ?? "mentions";
    const own = eligibility.binding?.syncOwn ?? false;
    const ranges: ReadonlyArray<{ value: ReceiveMode; label: string; detail: string }> = [
        { value: "mentions", label: "只收 @ 我", detail: "只有可转发消息明确 @ 你才会发到微信。" },
        { value: "selected", label: "只收我选的人和 AI", detail: "没选中的发送者，即使 @ 你也不发。" },
        { value: "all", label: "接收全部可转发消息", detail: eligibility.wide ? "接收房间成员的新文字，不自动接收 AI。" : "接收已绑定成员的新文字，不自动接收 AI。" },
    ];
    const summary = mode === "selected"
        ? filters.senderIds.length ? `只收选中的 ${filters.senderIds.length} 位发送者` : "还没有选择发送者"
        : ranges.find(range => range.value === mode)?.label;
    // 主选项只回答「接收谁」；过滤和同步本人是独立偏好，不随范围变化而重置。
    const preferences = <section className="mx_TavernWechatBinding_preferences" aria-label="微信接收偏好">
        <p className="mx_TavernWechatBinding_summary">
            当前：{summary}{filters.skipOtherMentions ? " · 跳过发给别人的消息" : ""}{own ? " · 同步本人消息" : ""}
        </p>
        <fieldset disabled={busy}>
            <legend>接收谁</legend>
            <div className="mx_TavernWechatBinding_ranges">
                {ranges.map(range => <label key={range.value}>
                    <input type="radio" name={scopeName} checked={mode === range.value}
                        onChange={() => void update(range.value, own)} />
                    {range.label}
                </label>)}
            </div>
            <p className="mx_TavernWechatBinding_note">{ranges.find(range => range.value === mode)?.detail}</p>
            {mode === "selected" && (open || inDialog) && <WechatSenderChoices client={client} roomId={roomId} wide={!!eligibility.wide} selected={filters.senderIds}
                onChange={senderIds => void update(mode, own, { ...filters, senderIds })} />}
        </fieldset>
        <fieldset disabled={busy}>
            <legend>过滤消息</legend>
            <label><input type="checkbox" checked={filters.skipOtherMentions}
                onChange={e => void update(mode, own, { ...filters, skipOtherMentions: e.target.checked })} />
                跳过发给别人的消息
            </label>
            <p className="mx_TavernWechatBinding_note">包括 @ 别人、回复别人和 @ 全体。</p>
        </fieldset>
        <details>
            <summary>更多设置</summary>
            <label><input type="checkbox" checked={own} disabled={busy} onChange={e => void update(mode, e.target.checked)} />
                同步我自己发的消息
            </label>
        </details>
    </section>;
    return <div className="mx_TavernWechatBinding">
        {!inDialog && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>绑定微信</button>}
        {(open || inDialog) && <section className={inDialog ? "mx_TavernWechatBinding_inline" : undefined} aria-label="微信转发">
            {inDialog && eligibility.canConfigure && (!eligibility.encrypted || eligibility.enabled) && (
                <button type="button" disabled={busy} onClick={() => void configure(!eligibility.enabled)}>
                    {eligibility.enabled ? "关闭微信转发" : "开启微信绑定"}
                </button>
            )}
            {inDialog && eligibility.canConfigure && eligibility.enabled && (
                <div className="mx_TavernWechatBinding_route">
                    <strong>房间消息转发</strong>
                    <p>{eligibility.wide ? "已允许转发房间成员的新文字。" : "当前只转发已绑定成员的消息。开启后，其他成员不用扫码；接收人仍各自设置。"}</p>
                    <button type="button" disabled={busy} onClick={() => void toggleRoomForward(!eligibility.wide)}>
                        {eligibility.wide ? "恢复仅转发已绑定成员" : "转发房间新消息"}
                    </button>
                </div>
            )}
            {eligibility.encrypted && <p>此房间暂无法启用加密转发。</p>}
            {eligibility.waitingForKeys && <p>部分加密消息暂时无法转发。</p>}
            {!eligibility.allowed && !eligibility.encrypted && (
                <p>{eligibility.enabled ? "微信暂不可用。" : "本房间尚未开启微信绑定。"}</p>
            )}
            {eligibility.binding?.room === roomId ? <>
                <p>{eligibility.allowed ? "已绑定本房间。" : "已绑定，转发已暂停。"}</p>
                {eligibility.allowed && eligibility.needsWechatMessage && <p>{eligibility.roomCode
                    ? "请先按下方格式从微信发一条消息，让助手能给你回消息。"
                    : "请先在微信助手里发一条消息，让它能给你回消息。"}</p>}
                {eligibility.allowed && eligibility.wechatDeliveryRejected && <p>
                    微信未接受推送。请先在微信助手发一条新消息，再试收件。
                </p>}
                <div className="mx_TavernWechatBinding_route">
                    <strong>从微信发到本房间</strong>
                    <p>例如：<code>{eligibility.binding.alias || client.getRoom(roomId)?.name || "房间名"} 今晚见</code></p>
                    <form key={eligibility.binding.alias ?? ""} onSubmit={event => {
                        event.preventDefault();
                        void saveAlias(String(new FormData(event.currentTarget).get("alias") ?? ""));
                    }}>
                        <label>微信发送别名 <input name="alias" maxLength={32} defaultValue={eligibility.binding.alias}
                            placeholder="留空用房间名" disabled={busy} /></label>
                        <button type="submit" disabled={busy}>保存</button>
                    </form>
                    {eligibility.roomCode && <p>也可用 <code>#{eligibility.roomCode}</code> 加正文。 <button type="button" onClick={() => {
                        if (!navigator.clipboard) {
                            setNotice("请手动选取房间号。");
                            return;
                        }
                        void navigator.clipboard.writeText("#" + eligibility.roomCode + " ")
                            .then(() => setNotice("已复制房间号。"), () => setNotice("复制失败，请手动选取房间号。"));
                    }}>复制房间号</button></p>}
                </div>
                {eligibility.allowed && eligibility.needsUnification && <div className="mx_TavernWechatBinding_route">
                    <strong>统一微信助手</strong>
                    <p>如本房间的微信助手能正常使用，可以让其他已绑定房间也用它。各房间的接收偏好不变。</p>
                    <button type="button" disabled={busy} onClick={() => void unify()}>统一使用这个助手</button>
                </div>}
                {preferences}
                <button type="button" disabled={busy} onClick={() => void unlink()}>解除绑定</button>
            </> : !eligibility.allowed ? null : eligibility.needsUnification ? <>
                <p>你有多个旧的微信助手。请先到助手能用的已绑定房间，点「统一使用这个助手」。</p>
            </> : scan ? <>
                <img src={scan.qr} alt="微信 ClawBot 授权二维码" width={240} height={240} />
                {verify && <form onSubmit={event => { event.preventDefault(); setSubmittedPin(pin); }}>
                    <label>微信验证码 <input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{4,8}"
                        value={pin} onChange={e => setPin(e.target.value)} required /></label>
                    <button type="submit" disabled={!!submittedPin}>验证</button>
                </form>}
                <button type="button" disabled={busy} onClick={() => void cancel()}>取消</button>
            </> : <>
                {eligibility.canReuseWechat && <p>使用已授权的微信助手，不用再扫码。</p>}
                <p>点击「确认绑定」，即同意你在本房间发的新文字消息转发到其他已绑定成员的微信。不转发历史消息。</p>
                <button type="button" disabled={busy} onClick={() => void begin()}>确认绑定</button>
            </>}
            <p aria-live="polite">{notice}</p>
        </section>}
    </div>;
}