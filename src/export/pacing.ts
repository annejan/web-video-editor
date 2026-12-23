/** Lets the page handle input. Unlike a timer this is not slowed down in a background tab. */
export function yieldToPage(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.onmessage = () => {
      port1.close();
      resolve();
    };
    port2.postMessage(null);
  });
}

/** Frames per second over the last few seconds. */
export class SpeedMeter {
  private readonly marks: { at: number; count: number }[] = [];

  add(count: number): number {
    const at = performance.now();
    this.marks.push({ at, count });
    while (this.marks.length > 2 && at - this.marks[0]!.at > 3000) this.marks.shift();
    const first = this.marks[0]!;
    return at > first.at ? ((count - first.count) * 1000) / (at - first.at) : 0;
  }
}
