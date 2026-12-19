import { defineMiddleware } from "void";
import { setNasdaqRelay } from "../src/lib/sources/nasdaq.ts";

// 手動跑排程（/api/admin/*）與加入名單時的 Nasdaq 核對都在 HTTP 請求裡打 Nasdaq。
export default defineMiddleware(async (c, next) => {
  setNasdaqRelay(c.env);
  await next();
});
