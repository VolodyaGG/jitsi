const hosts = new Set(["gowo.io", "www.gowo.io", "gowo.tv", "www.gowo.tv"]);
const protocol = "watch-together/1";
const maximumClockSkew = 5 * 60 * 1000;

export type WatchState = { url: string; clock: number; revision: string };
export type WatchMessage = { type: "request" } | { type: "state"; state: WatchState };

export function validateGowoUrl(input: string): string | null {
  if (input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (url.protocol !== "https:" || !hosts.has(url.hostname) || url.port
      || url.username || url.password || url.pathname === "/") {
      return null;
    }
    return url.href.length <= 2048 ? url.href : null;
  } catch {
    return null;
  }
}

export function encodeWatchMessage(message: WatchMessage): string {
  return JSON.stringify({ protocol, ...message });
}

export function decodeWatchMessage(text: string, now = Date.now()): WatchMessage | null {
  if (text.length > 2500) return null;
  try {
    const data = JSON.parse(text);
    if (data?.protocol !== protocol) return null;
    if (data.type === "request") return { type: "request" };
    if (data.type !== "state" || !data.state) return null;
    const { url, clock, revision } = data.state;
    const validated = typeof url === "string" && validateGowoUrl(url);
    if (!validated || !Number.isSafeInteger(clock) || clock < 0 || clock > now + maximumClockSkew
      || typeof revision !== "string" || !/^[a-f0-9-]{36}$/.test(revision)) {
      return null;
    }
    return { type: "state", state: { url: validated, clock, revision } };
  } catch {
    return null;
  }
}

export function isNewer(candidate: WatchState, current: WatchState | undefined): boolean {
  return !current || candidate.clock > current.clock
    || (candidate.clock === current.clock && candidate.revision > current.revision);
}
