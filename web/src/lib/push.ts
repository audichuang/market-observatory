// 推播的內容與偏好（純函式，不碰資料庫與網路）：收盤摘要、名單個股大漲大跌、當天的財報／總經事件。
import { easternMinutes } from "./calendar.ts";
import type { CheckStatus, Snapshot } from "./snapshot.ts";

export interface PushPrefs {
  /** 每日收盤摘要 */
  daily: boolean;
  /** 名單個股單日漲跌超過門檻 */
  moves: boolean;
  /** 門檻（%，絕對值） */
  moveThresholdPct: number;
  /** 名單個股財報、FOMC 等事件當天提醒 */
  events: boolean;
}

export const DEFAULT_PUSH_PREFS: PushPrefs = { daily: true, moves: true, moveThresholdPct: 5, events: true };
export const PUSH_PREFS_PREFIX = "push:";

export function sanitizePrefs(raw: unknown): PushPrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Record<keyof PushPrefs, unknown>>;
  const bool = (v: unknown, d: boolean) => (typeof v === "boolean" ? v : d);
  const t = typeof r.moveThresholdPct === "number" && Number.isFinite(r.moveThresholdPct) ? r.moveThresholdPct : DEFAULT_PUSH_PREFS.moveThresholdPct;
  return {
    daily: bool(r.daily, DEFAULT_PUSH_PREFS.daily),
    moves: bool(r.moves, DEFAULT_PUSH_PREFS.moves),
    moveThresholdPct: Math.min(50, Math.max(1, Math.round(t * 10) / 10)),
    events: bool(r.events, DEFAULT_PUSH_PREFS.events),
  };
}

export interface PushMessage {
  kind: "daily" | "moves" | "events";
  title: string;
  body: string;
  /** App 收到後要打開的畫面與參數 */
  data: Record<string, string>;
}

const signed = (v: number, digits = 2) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;

/**
 * 收盤摘要，一天一則：標題是指數漲跌幅與點位，內文是名單裡漲跌最大的公司（有超過門檻的就列全部並標大漲大跌）與名單跟大盤的關係。
 * 鎖定畫面只顯示約兩行，所以只放漲跌幅、不放貢獻點數。快照算不出當日漲跌（缺前一日）就不發。
 */
export function dailySummary(s: Snapshot, moveThresholdPct: number | null = null): PushMessage | null {
  const { index } = s;
  if (index.changePts === null || index.returnPct === null) return null;
  const indexLabel = unverified(index.check.status);
  const rows = s.mag7.filter((r) => r.returnPct !== null).sort((a, b) => Math.abs(b.returnPct!) - Math.abs(a.returnPct!));
  const hits = moveThresholdPct === null ? [] : rows.filter((r) => Math.abs(r.returnPct!) >= moveThresholdPct);
  const movers = (hits.length ? hits : rows.slice(0, 2)).map((r) => `${r.key} ${signed(r.returnPct!, 1)}%`).join("、");
  const role = listRole(s);
  const label = s.mag7.map((r) => unverified(r.check)).find(Boolean);
  const body = [movers && `${movers}${hits.length ? ` ${moveVerb(hits)}` : ""}`, role && `${role}${label ? `（${label}）` : ""}`].filter(Boolean).join("；");
  return {
    kind: "daily",
    title: `S&P 500 ${signed(index.returnPct)}% · ${Math.round(index.close).toLocaleString("en-US")}${indexLabel ? `（${indexLabel}）` : ""}`,
    body: body || `${signed(index.changePts)} 點`,
    data: { screen: "overview", date: s.tradeDate },
  };
}

/** 名單跟大盤的關係：同向給占比；反向直說逆勢；指數幾乎沒動（占比算不出）只說名單方向。 */
function listRole(s: Snapshot): string | null {
  const pts = s.mag7.length ? s.mag7Total.contributionPts : null;
  if (pts === null || pts === 0) return null;
  const share = s.mag7Total.shareOfMovePct;
  if (share === null) return `名單${pts > 0 ? "走高" : "走低"}`;
  if (share < 0) return `名單逆勢${pts > 0 ? "上漲" : "下跌"}`;
  const word = s.index.changePts! > 0 ? "漲" : "跌";
  return share > 100 ? `名單貢獻超過全部${word}幅` : `名單占${word}幅 ${Math.round(share)}%`;
}

const moveVerb = (rows: { returnPct: number | null }[]) => {
  const up = rows.filter((r) => r.returnPct! > 0).length;
  return up && up < rows.length ? "大漲大跌" : up ? "大漲" : "大跌";
};

/** 名單上單日漲跌超過門檻的公司，依漲跌幅絕對值排序；沒有就不發。 */
export function bigMoves(s: Snapshot, thresholdPct: number): PushMessage | null {
  const hits = s.mag7
    .filter((r) => r.returnPct !== null && Math.abs(r.returnPct) >= thresholdPct)
    .sort((a, b) => Math.abs(b.returnPct!) - Math.abs(a.returnPct!));
  if (!hits.length) return null;
  const list = hits.map((r) => {
    const label = unverified(r.check);
    return `${r.company}（${r.key}）${signed(r.returnPct!, 1)}%${label ? `（${label}）` : ""}`;
  });
  const firstLabel = unverified(hits[0].check);
  const verb = moveVerb(hits);
  return {
    kind: "moves",
    title: hits.length === 1 ? `${hits[0].key} ${md(s.tradeDate)} ${verb} ${signed(hits[0].returnPct!, 1)}%${firstLabel ? `（${firstLabel}）` : ""}` : `名單 ${hits.length} 家${verb}超過 ${thresholdPct}%`,
    body: list.join("、"),
    data: { screen: "overview", date: s.tradeDate },
  };
}

export interface EventRow {
  date: string;
  kind: string;
  symbol: string | null;
  title: string;
  detail: string | null;
  status: string;
}

/** Events for the NY date: tracked earnings and macro events, labeled 推估, 預期 or 暫定 by status. */
export function eventReminder(date: string, events: EventRow[], keys: string[]): PushMessage | null {
  const mine = events.filter((e) => e.date === date && (e.kind !== "earnings" || (e.symbol !== null && keys.includes(e.symbol))));
  if (!mine.length) return null;
  const text = mine.map((e) => {
    const when = taipeiWhen(date, e.detail);
    return `${when ? `${when} ` : ""}${e.title}${e.status === "estimated" ? "（推估）" : e.status === "expected" ? "（預期）" : e.status === "tentative" ? "（暫定）" : ""}`;
  });
  return {
    kind: "events",
    title: "今晚美股事件",
    body: text.join("、"),
    data: { screen: "news", date },
  };
}

/**
 * 事件推播在台灣晚上送出：「美東 HH:MM」換成台灣時間，台灣中午前的算隔天清晨（FOMC 14:00 是明晨 03:00）。
 * 財報只有盤前／盤後：盤前是今晚，盤後是明晨。
 */
function taipeiWhen(date: string, detail: string | null): string {
  if (!detail) return "";
  if (detail.includes("盤前")) return "今晚盤前";
  if (detail.includes("盤後")) return "明晨盤後";
  const m = detail.match(/美東 (\d{2}):(\d{2})/);
  if (!m) return "";
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  const [y, mo, d] = date.split("-").map(Number);
  // 美東是 UTC−4 或 −5：取讓紐約時鐘對得上的那個。
  const at = [4, 5].map((off) => new Date(Date.UTC(y, mo - 1, d, 0, minutes + off * 60))).find((t) => easternMinutes(t) === minutes);
  if (!at) return "";
  const tw = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  return `${Number(tw.slice(0, 2)) < 12 ? "明晨" : "今晚"} ${tw}`;
}

function unverified(status: CheckStatus): string {
  return status === "mismatch" ? "未核對" : "";
}
