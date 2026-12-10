import MatrixChat from "../../components/structures/MatrixChat";
import { RoomView } from "../../components/structures/RoomView";
import RoomAvatar from "../../components/views/avatars/RoomAvatar";
import { ModuleApi } from "../../modules/Api";
import { ModuleNotificationDecoration } from "../../modules/components/ModuleNotificationDecoration";

export { MatrixChat };

/** 只在准备渲染聊天界面时注册原生组件，避免自动登录先下载房间 UI。 */
export function registerChatUi(): void {
    ModuleApi.instance.builtins.setComponents({
        roomView: RoomView,
        roomAvatar: RoomAvatar,
        notificationDecoration: ModuleNotificationDecoration,
    });
}
