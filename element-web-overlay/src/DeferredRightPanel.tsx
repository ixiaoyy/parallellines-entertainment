import React, { lazy, Suspense, type ComponentProps, type JSX } from "react";

import type RightPanel from "../../components/structures/RightPanel";
import ErrorBoundary from "../../components/views/elements/ErrorBoundary";

const Panel = lazy(() => import("../../components/structures/RightPanel"));

/** 右侧详情首次展开才加载，网络失败也只影响面板，不中断原生聊天正文。 */
export default function DeferredRightPanel(props: ComponentProps<typeof RightPanel>): JSX.Element {
    return (
        <ErrorBoundary>
            <Suspense fallback={null}>
                <Panel {...props} />
            </Suspense>
        </ErrorBoundary>
    );
}
