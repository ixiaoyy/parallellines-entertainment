import React, { type JSX, useEffect, useState } from "react";
import { type MatrixClient, Method } from "matrix-js-sdk/src/matrix";
import { isTavernClient } from "./RoomInvites";

const API = "/_pingx/wechat/v1";
type ReceiveMode = "all" | "mentions";
interface PairState { room: string; boundAt: number; receiveMode: ReceiveMode; syncOwn: boolean }
interface Scan { id: string; qr: string; expires: number }
interface Eligibility { allowed: boolean; binding: PairState | null }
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

function WechatBinding({ client, roomId }: { client: MatrixClient; roomId: string }): JSX.Element | null {
    const [eligibility, setEligibility] = useState<Eligibility>();
    const [open, setOpen] = useState(false);
    const [consent, setConsent] = useState(false);
    const [receiveMode, setReceiveMode] = useState<ReceiveMode>('mentions');
    const [syncOwn, setSyncOwn] = useState(false);
    const [busy, setBusy] = useState(false);
    const [scan, setScan] = useState<Scan>();
    const [verify, setVerify] = useState(false);
    const [pin, setPin] = useState("");
    const [submittedPin, setSubmittedPin] = useState<string>();
    const [notice, setNotice] = useState("");

    useEffect(() => {
        const abort = new AbortController();
        void call<Eligibility>(client, Method.Post, "/eligibility", { room: roomId }, abort.signal)
            .then(setEligibility, () => undefined);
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
                    setEligibility({ allowed: true, binding: p.binding });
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

    if (!eligibility?.allowed && eligibility?.binding?.room !== roomId) return null;

    const begin = async (): Promise<void> => {
        if (!consent || busy) return;
        setBusy(true);
        setVerify(false);
        setPin("");
        setSubmittedPin(undefined);
        try {
            const s = await call<Scan>(client, Method.Post, "/scan", { room: roomId, consent: true, receiveMode, syncOwn });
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
            setEligibility({ allowed: eligibility.allowed, binding: null });
            setConsent(false);
            setNotice("已解除，以后的消息不会再转发。");
        } catch { setNotice("没有解除成功，请重试。"); }
        finally { setBusy(false); }
    };
    const update = async (mode: ReceiveMode, own: boolean): Promise<void> => {
        if (!eligibility.binding) { setReceiveMode(mode); setSyncOwn(own); return; }
        setBusy(true);
        try {
            const result = await call<{ binding: PairState }>(client, Method.Post, "/preferences", { receiveMode: mode, syncOwn: own });
            setEligibility({ ...eligibility, binding: result.binding });
            setNotice("接收偏好已保存。");
        } catch { setNotice("保存失败，请重试。"); }
        finally { setBusy(false); }
    };
    const mode = eligibility.binding?.receiveMode ?? receiveMode;
    const own = eligibility.binding?.syncOwn ?? syncOwn;
    const preferences = <fieldset disabled={busy}>
        <legend>微信接收偏好</legend>
        <label>接收范围 <select value={mode} onChange={e => void update(e.target.value as ReceiveMode, own)}>
            <option value="mentions">只接收 @ 我</option><option value="all">接收全部新消息</option>
        </select></label>
        <label><input type="checkbox" checked={own} onChange={e => void update(mode, e.target.checked)} />
            同步我在房间发的消息到微信</label>
    </fieldset>;
    return <div className="mx_TavernWechatBinding">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>绑定微信</button>
        {open && <section aria-label="微信转发">
            {eligibility.binding?.room === roomId ? <>
                <p>已绑定当前房间，只转发主动绑定成员的新文字。</p>
                {preferences}
                <button type="button" disabled={busy} onClick={() => void unlink()}>解除绑定</button>
            </> : eligibility.binding ? <p>你的微信已绑定另一个房间。请先到原房间解除绑定。</p> : scan ? <>
                <img src={scan.qr} alt="微信 ClawBot 授权二维码" width={240} height={240} />
                {verify && <form onSubmit={event => { event.preventDefault(); setSubmittedPin(pin); }}>
                    <label>微信验证码 <input autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{4,8}"
                        value={pin} onChange={e => setPin(e.target.value)} required /></label>
                    <button type="submit" disabled={!!submittedPin}>验证</button>
                </form>}
                <button type="button" disabled={busy} onClick={() => void cancel()}>取消</button>
            </> : <>
                <p>用自己的微信授权。只转发本房间主动绑定成员的新文字，不同步历史或其它微信聊天。</p>
                <label><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
                    我同意把自己的新文字转发给同房间已绑定的成员。</label>
                {preferences}
                <button type="button" disabled={busy || !consent} onClick={() => void begin()}>获取授权二维码</button>
            </>}
            <p aria-live="polite">{notice}</p>
        </section>}
    </div>;
}