export interface PlaybackOperation {
  generation: number;
  signal: AbortSignal;
}

export class PlaybackSession {
  private generation = 0;
  private abort: AbortController | null = null;
  private closed = false;

  get currentGeneration(): number {
    return this.generation;
  }

  get isClosed(): boolean {
    return this.closed;
  }

  begin(): PlaybackOperation {
    this.abort?.abort();
    this.abort = new AbortController();
    this.closed = false;
    this.generation += 1;
    return { generation: this.generation, signal: this.abort.signal };
  }

  isCurrent(generation: number): boolean {
    return !this.closed && generation === this.generation && !(this.abort?.signal.aborted ?? false);
  }

  cancelInFlight(): void {
    this.generation += 1;
    this.abort?.abort();
    this.abort = null;
  }

  close(): AbortSignal {
    this.closed = true;
    this.generation += 1;
    this.abort?.abort();
    const signal = this.abort?.signal ?? AbortSignal.abort();
    this.abort = null;
    return signal;
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === "AbortError") ||
    (error instanceof Error && (error.name === "AbortError" || /abort/i.test(error.message)))
  );
}
