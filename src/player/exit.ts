export interface PageExitTarget {
  addEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject): void;
}

export interface ActivePlaybackExit {
  demo: boolean;
  itemId: string;
  mediaSourceId: string;
  playSessionId: string;
  positionTicks: number;
}

export interface PageExitClient {
  reportStoppedKeepalive(payload: Record<string, unknown>): void;
  stopEncodingKeepalive(playSessionId: string): void;
}

export interface PageExitTeardownOptions {
  getSession: () => ActivePlaybackExit | null;
  client: PageExitClient;
  target?: PageExitTarget;
}

const EXIT_EVENTS = ["pagehide"] as const;

export class PageExitTeardown {
  private stopped = false;
  private attached = false;
  private readonly getSession: () => ActivePlaybackExit | null;
  private readonly client: PageExitClient;
  private readonly target: PageExitTarget;
  private readonly onExit: EventListener;

  constructor(options: PageExitTeardownOptions) {
    this.getSession = options.getSession;
    this.client = options.client;
    this.target = options.target ?? window;
    this.onExit = () => {
      this.notify();
    };
  }

  get isStopped(): boolean {
    return this.stopped;
  }

  get isAttached(): boolean {
    return this.attached;
  }

  attach(): void {
    if (this.attached || this.stopped) return;
    this.attached = true;
    for (const event of EXIT_EVENTS) {
      this.target.addEventListener(event, this.onExit);
    }
  }

  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    for (const event of EXIT_EVENTS) {
      this.target.removeEventListener(event, this.onExit);
    }
  }

  markStopped(): void {
    this.stopped = true;
    this.detach();
  }

  notify(): boolean {
    if (this.stopped) return false;
    const session = this.getSession();
    if (!session || session.demo || !session.playSessionId) return false;
    this.stopped = true;
    this.detach();
    this.client.reportStoppedKeepalive({
      ItemId: session.itemId,
      PlaySessionId: session.playSessionId,
      MediaSourceId: session.mediaSourceId,
      PositionTicks: session.positionTicks,
      IsPaused: true,
      PlayMethod: "Transcode",
      CanSeek: true,
    });
    this.client.stopEncodingKeepalive(session.playSessionId);
    return true;
  }
}
