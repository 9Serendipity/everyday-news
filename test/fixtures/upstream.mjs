// Preloaded only in child processes started by the integration tests.
import { readFile } from "node:fs/promises";
import { beijingDay } from "../../scripts/sources.mjs";

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const url = new URL(input);
  if (url.hostname === "127.0.0.1") return realFetch(input, options);
  if (url.hostname === "raw.githubusercontent.com") return Response.json({ items: [] });
  const title = await readFile(process.env.TEST_SOURCE_TITLE, "utf8");
  if (!title) throw new Error("fixture source offline");
  if (url.pathname.endsWith("/ZUIXINZHENGCE.json")) {
    return Response.json([{ URL: "/zhengce/test.htm", TITLE: title, DOCRELPUBTIME: beijingDay() }]);
  }
  if (url.href === "https://www.gov.cn/zhengce/test.htm") {
    return new Response('<article id="UCAP-CONTENT"><p>这是一段仅用于测试更正公告和版本缓存的政策正文。</p></article>');
  }
  if (url.hostname === "api.deepseek.com") {
    const { messages } = JSON.parse(options.body);
    const article = JSON.parse(messages.at(-1).content);
    const content = JSON.stringify({ direction: "neutral", summary: article.title, impact: "测试解读" });
    return Response.json({ choices: [{ finish_reason: "stop", message: { content } }] });
  }
  throw new Error("fixture source offline");
};
