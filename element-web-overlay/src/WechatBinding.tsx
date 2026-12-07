import React, { type JSX, useEffect, useState } from "react";
import { type MatrixClient, Method } from "matrix-js-sdk/src/matrix";
import Modal from "../../Modal";
import BaseDialog from "../../components/views/dialogs/BaseDialog";
import { isTavernClient } from "./RoomInvites";

const API = "/_pingx/wechat/v1";
type ReceiveMode = "all" | "mentions";
interface PairState { room: string; boundAt: number; receiveMode: ReceiveMode; syncOwn: boolean }
interface Scan { id: string; qr: string; expires: number }
interface Eligibility { allowed: boolean; binding: PairState | null; canConfigure?: boolean; enabled?: boolean; encrypted?: boolean; waitingForKeys?: boolean }
interface Progress { status: "wait" | "scanned" | "verify" | "confirmed"; binding?: PairState }

function call<T>(client: MatrixClient, method: Method, path: string, body: Record<string, unknown> | undefined, signal?: AbortSignal): Promise<T> {
    return client.http.authedRequest<T>(method, API + path, undefined, body, {
        prefix: "",
        localTimeoutMs: 40_000,
        abortSignal: signal,
    });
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
    }, [client, roomId]);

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
                    setEligibility(current => current && { ...current, binding: p.binding ?? null });
                    setScan(undefined);
                    setPin("");
                    setNotice("已绑定。现在可以在微信 ClawBot 私聊和这里直接发文字。");
                } else if (p.status === "verify") {
                    setVerify(true);
                    setSubmittedPin(undefined);
                    setPin("");
                    setNotice("请输入微信授权页面显示的验证码。");
                } else {
                    setNotice(p.status === "scanned" ? "已扫码，请在微信确认授权。" : "等待微信扫码。");
                    timer = setTimeout(() => void poll(), 1300);
                }
            } catch {
                if (!abort.signal.aborted) {
                    setScan(undefined);
                    setNotice("没有完成绑定。请取消后重试，或等当前二维码过期。");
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

    const begin = async (): Promise<void> => {
        if (busy) return;
        setBusy(true);
        setVerify(false);
        setPin("");
        setSubmittedPin(undefined);
        try {
            const s = await call<Scan>(client, Method.Post, "/scan", { room: roomId, consent: true });
            if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(s.qr)) throw new Error("unexpected_qr");
            setScan(s);
            setNotice("打开手机微信扫一扫。");
        } catch { setNotice("暂时无法生成二维码，请稍后重试。"); }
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
            await call(client, Method.Delete, "", undefined);
            setEligibility({ ...eligibility, binding: null });
            setNotice("已解除，以后的消息不会再转发。");
        } catch { setNotice("没有解除成功，请重试。"); }
        finally { setBusy(false); }
    };
    const update = async (mode: ReceiveMode, own: boolean): Promise<void> => {
        if (!eligibility.binding) return;
        setBusy(true);
        try {
            const result = await call<{ binding: PairState }>(client, Method.Post, "/preferences", { receiveMode: mode, syncOwn: own });
            setEligibility({ ...eligibility, binding: result.binding });
            setNotice("接收偏好已保存。");
        } catch { setNotice("保存失败，请重试。"); }
        finally { setBusy(false); }
    };
    const mode = eligibility.binding?.receiveMode ?? "mentions";
    const own = eligibility.binding?.syncOwn ?? false;
    const preferences = <fieldset disabled={busy}>
        <legend>微信接收偏好</legend>
        <label>接收范围 <select value={mode} onChange={e => void update(e.target.value as ReceiveMode, own)}>
            <option value="mentions">只接收 @ 我</option><option value="all">接收全部新消息</option>
        </select></label>
        <label><input type="checkbox" checked={own} onChange={e => void update(mode, e.target.checked)} />
            同步我在房间发的消息到微信</label>
    </fieldset>;
    return <div className="mx_TavernWechatBinding">
        {!inDialog && <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>绑定微信</button>}
        {(open || inDialog) && <section className={inDialog ? "mx_TavernWechatBinding_inline" : undefined} aria-label="微信转发">
            {inDialog && eligibility.canConfigure && (!eligibility.encrypted || eligibility.enabled) && (
                <button type="button" disabled={busy} onClick={() => void configure(!eligibility.enabled)}>
                    {eligibility.enabled ? "关闭微信转发" : "开启微信绑定"}
                </button>
            )}
            {eligibility.encrypted && <p>此房间暂无法启用加密转发。</p>}
            {eligibility.waitingForKeys && <p>部分加密消息暂时无法转发。</p>}
            {!eligibility.allowed && !eligibility.encrypted && (
                <p>{eligibility.enabled ? "微信暂不可用。" : "本房间尚未开启微信绑定。"}</p>
            )}
            {eligibility.binding?.room === roomId ? <>
                <p>{eligibility.allowed ? "已绑定。" : "已绑定，转发已暂停。"}</p>
                {preferences}
                <button type="button" disabled={busy} onClick={() => void unlink()}>解除绑定</button>
            </> : !eligibility.allowed ? null : eligibility.binding ? <p>你的微信已绑定另一个房间。请先到原房间解除绑定。</p> : scan ? <>
                <img src={scan.qr} alt="微信 ClawBot 授权二维码" width={240} height={240} />
                {verify && <form onSubmit={event => { event.preventDefault(); setSubmittedPin(pin); }}>
                    <label>微信验证码 <input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{4,8}"
                        value={pin} onChange={e => setPin(e.target.value)} required /></label>
                    <button type="submit" disabled={!!submittedPin}>验证</button>
                </form>}
                <button type="button" disabled={busy} onClick={() => void cancel()}>取消</button>
            </> : <>
                <p>点击「确认绑定」，即同意你在本房间发的新文字消息转发到其他已绑定成员的微信。不转发历史消息。</p>
                <button type="button" disabled={busy} onClick={() => void begin()}>确认绑定</button>
            </>}
            <p aria-live="polite">{notice}</p>
        </section>}
    </div>;
}