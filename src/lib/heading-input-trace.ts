/** In-memory diagnostics for the `# ` heading shortcut. Recording is limited
 * to the moments around that shortcut and never leaves this window unless the
 * user copies it. */
const MAX_SESSIONS = 3;
const MAX_LINES = 400;
export const HEADING_TRACE_WINDOW_MS = 60_000;

interface TraceSession { startedAt: number; header: string; lines: string[]; dropped: number }
let sessions: TraceSession[] = [];

export function quoteTraceText(value: string | null | undefined, limit = 60): string {
  if (value == null) return "-";
  return JSON.stringify(value.length > limit ? `${value.slice(0, limit)}…` : value);
}

export function startHeadingTrace(context: string, now = Date.now()) {
  const session: TraceSession = { startedAt: now, header: `== ${new Date(now).toISOString()} ${context}`, lines: [], dropped: 0 };
  sessions = [...sessions, session].slice(-MAX_SESSIONS);
  return {
    active: (at = Date.now()) => at - session.startedAt <= HEADING_TRACE_WINDOW_MS && sessions.includes(session),
    record(line: string, at = Date.now()) {
      if (session.lines.length >= MAX_LINES) { session.dropped++; return; }
      session.lines.push(`+${at - session.startedAt}ms ${line}`);
    },
  };
}
export type HeadingTrace = ReturnType<typeof startHeadingTrace>;

export function headingTraceCount(): number { return sessions.length; }
export function clearHeadingTrace(): void { sessions = []; }
export function headingTraceReport(environment = typeof navigator === "undefined" ? "" : navigator.userAgent): string {
  if (!sessions.length) return "";
  return [`heading-input-trace v1 ${environment}`.trim(), ...sessions.map(session => [
    session.header, ...session.lines, ...(session.dropped ? [`[${session.dropped} more events dropped]`] : []),
  ].join("\n"))].join("\n\n");
}
