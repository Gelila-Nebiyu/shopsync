/**
 * Hybrid logical clock (HLC).
 *
 * Phones and cheap tablets often have wrong wall clocks, so plain timestamps are
 * a poor way to decide "who edited last". An HLC combines the wall clock with a
 * counter and moves forward whenever it sees a newer version from another device,
 * so versions are always monotonic per device and causally ordered across
 * devices. Versions are fixed-width strings, which means plain string comparison
 * (`a > b`) gives the right order, in JavaScript and in SQL alike.
 *
 *   <wall ms, base36, 9 chars>-<counter, base36, 4 chars>-<deviceId>
 */

const WALL_WIDTH = 9;
const COUNTER_WIDTH = 4;

export interface ParsedVersion {
  wall: number;
  counter: number;
  deviceId: string;
}

export function formatVersion(wall: number, counter: number, deviceId: string): string {
  return `${wall.toString(36).padStart(WALL_WIDTH, "0")}-${counter.toString(36).padStart(COUNTER_WIDTH, "0")}-${deviceId}`;
}

export function parseVersion(version: string): ParsedVersion | null {
  const first = version.indexOf("-");
  const second = version.indexOf("-", first + 1);
  if (first !== WALL_WIDTH || second !== WALL_WIDTH + 1 + COUNTER_WIDTH) return null;
  const wall = parseInt(version.slice(0, first), 36);
  const counter = parseInt(version.slice(first + 1, second), 36);
  const deviceId = version.slice(second + 1);
  if (Number.isNaN(wall) || Number.isNaN(counter) || !deviceId) return null;
  return { wall, counter, deviceId };
}

/** True when `a` is strictly newer than `b`. */
export function isNewer(a: string, b: string): boolean {
  return a > b;
}

export class HybridClock {
  private wall = 0;
  private counter = 0;

  constructor(
    private readonly deviceId: string,
    private readonly now: () => number = Date.now,
    /** Last version this device issued, restored from storage so the clock never goes backwards across restarts. */
    restoreFrom?: string,
  ) {
    if (restoreFrom) this.observe(restoreFrom);
  }

  /** Issue a new version for a local write. */
  tick(): string {
    const physical = this.now();
    if (physical > this.wall) {
      this.wall = physical;
      this.counter = 0;
    } else {
      this.counter += 1;
    }
    return formatVersion(this.wall, this.counter, this.deviceId);
  }

  /** Fold in a version seen from elsewhere so our next tick is newer than it. */
  observe(version: string): void {
    const parsed = parseVersion(version);
    if (!parsed) return;
    if (parsed.wall > this.wall) {
      this.wall = parsed.wall;
      this.counter = parsed.counter;
    } else if (parsed.wall === this.wall && parsed.counter > this.counter) {
      this.counter = parsed.counter;
    }
  }

  /** The latest version this clock has produced or observed (for persistence). */
  current(): string {
    return formatVersion(this.wall, this.counter, this.deviceId);
  }
}
