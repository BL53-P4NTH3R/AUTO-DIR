const TOKEN_KEY = "auto-dir.operator-token";

export class OperatorApi {
  constructor(onTelemetry, onCamera, onConnection, onCommandError) {
    this.onTelemetry = onTelemetry;
    this.onCamera = onCamera;
    this.onConnection = onConnection;
    this.onCommandError = onCommandError;
    this.socket = null;
    this.reconnectTimer = null;
    this.closedByUser = false;
    this.authenticated = false;
    this.cameraMime = "image/jpeg";
  }

  get token() {
    return sessionStorage.getItem(TOKEN_KEY);
  }

  async connect(token) {
    const response = await fetch("/api/v1/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token }),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(body.detail || "Operator authentication failed");
    }

    sessionStorage.setItem(TOKEN_KEY, token);
    this.closedByUser = false;
    this.openSocket();
  }

  openSocket() {
    const protocol = location.protocol === "https:" ? "wss:" : "ws:";
    this.socket = new WebSocket(`${protocol}//${location.host}/api/v1/ws`);
    this.socket.binaryType = "blob";
    this.socket.addEventListener("open", () => {
      this.socket.send(JSON.stringify({ token: this.token }));
    });
    this.socket.addEventListener("message", (event) => {
      if (event.data instanceof Blob) {
        this.onCamera(event.data, this.cameraMime);
        return;
      }

      const message = JSON.parse(event.data);
      if (message.type === "authenticated") {
        this.authenticated = true;
        this.onConnection(true);
      } else if (message.type === "telemetry") {
        this.onTelemetry(message.data);
      } else if (message.type === "camera") {
        this.cameraMime = message.mime || "image/jpeg";
      } else if (message.type === "command_error") {
        this.onCommandError(message.detail || "Drive command was rejected");
      }
    });
    this.socket.addEventListener("close", () => {
      this.authenticated = false;
      this.onConnection(false);
      if (!this.closedByUser && this.token) {
        this.reconnectTimer = window.setTimeout(() => this.openSocket(), 1500);
      }
    });
    this.socket.addEventListener("error", () => this.socket.close());
  }

  command(linearX, angularZ) {
    if (!this.token || !this.authenticated || this.socket?.readyState !== WebSocket.OPEN) {
      throw new Error("Connect to the rover before driving");
    }
    this.socket.send(JSON.stringify({ type: "drive", linear_x: linearX, angular_z: angularZ }));
  }

  async stop() {
    if (!this.token) return;
    if (this.authenticated && this.socket?.readyState === WebSocket.OPEN) {
      this.socket.send(JSON.stringify({ type: "stop" }));
      return;
    }
    const response = await fetch("/api/v1/stop", {
      method: "POST",
      headers: { Authorization: `Bearer ${this.token}` },
    });
    if (!response.ok) throw new Error("Stop request was rejected");
  }

  async disconnect() {
    this.closedByUser = true;
    window.clearTimeout(this.reconnectTimer);
    let stopError;
    try {
      await this.stop();
    } catch (error) {
      stopError = error;
    }
    sessionStorage.removeItem(TOKEN_KEY);
    this.socket?.close();
    this.socket = null;
    this.authenticated = false;
    this.onConnection(false);
    if (stopError) throw stopError;
  }

  static isOnline() {
    return navigator.onLine;
  }
}

export function isOperatorConnected(api) {
  return Boolean(api.token && api.authenticated && api.socket?.readyState === WebSocket.OPEN);
}
