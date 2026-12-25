import { onBeforeUnmount, ref } from "vue";
import type { ClientMessage, ServerMessage } from "@meeting-minutes/shared";

type MessageHandler = (message: ServerMessage) => void;

/**
 * 單一 WebSocket 連線，走同源 /ws（由 Vite proxy 轉給後端）。
 * 斷線後指數退避重連；每次連上都會呼叫 onOpen，由呼叫端決定要不要接回會議。
 */
export function useMeetingSocket(onMessage: MessageHandler, onOpen: () => void) {
  const connected = ref(false);
  let socket: WebSocket | null = null;
  let retryDelay = 1000;
  let closedByUser = false;

  function url(): string {
    const scheme = window.location.protocol === "https:" ? "wss" : "ws";
    return `${scheme}://${window.location.host}/ws`;
  }

  function connect(): void {
    closedByUser = false;
    socket = new WebSocket(url());
    socket.onopen = () => {
      connected.value = true;
      retryDelay = 1000;
      onOpen();
    };
    socket.onmessage = (event) => {
      try {
        onMessage(JSON.parse(String(event.data)) as ServerMessage);
      } catch (error) {
        console.error("[socket] 無法解析伺服器訊息", error);
      }
    };
    socket.onclose = () => {
      connected.value = false;
      if (closedByUser) return;
      setTimeout(connect, retryDelay);
      retryDelay = Math.min(retryDelay * 2, 10_000);
    };
  }

  function send(message: ClientMessage): boolean {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  function close(): void {
    closedByUser = true;
    socket?.close();
  }

  onBeforeUnmount(close);

  return { connected, connect, send, close };
}
