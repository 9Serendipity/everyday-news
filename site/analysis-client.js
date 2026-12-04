const batchSize = 4;
const maxAttempts = 4;

async function read(url, options = {}) {
  const response = await fetch(url, {
    ...options, credentials: "omit", redirect: "manual", signal: AbortSignal.timeout(45_000)
  });
  if (!response.ok) throw new Error("解读服务 HTTP " + response.status);
  return response.json();
}

async function analyzeTicket(url, { id, title, day, ticket }, headers) {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const result = await read(url, {
      method: "POST", headers: { ...headers, "X-Analysis-Ticket": ticket }
    });
    if (!["running", "waiting"].includes(result.state)) return { id, title, day, ...result };
    if (attempt + 1 < maxAttempts) await new Promise(resolve => setTimeout(resolve, 2_000));
  }
  return { id, state: "deferred" };
}

export async function requestAnalyses(service, articles, onReady, headers) {
  if (!articles.length) return 0;
  const expected = new Map(articles.map(item => [typeof item === "string" ? item : item.id, item]));
  function matchesVersion(row) {
    const item = expected.get(row.id);
    return typeof item === "string" || (item && item.title === row.title && item.day === row.day);
  }
  const ticketsUrl = new URL("/analysis-tickets", service);
  ticketsUrl.searchParams.set("ids", [...expected.keys()].join(","));
  const response = await read(ticketsUrl, { method: "POST", headers });
  const ready = response.ready.filter(matchesVersion);
  const tickets = response.tickets.filter(matchesVersion);
  let completed = ready.length;
  if (ready.length) onReady(ready);
  const analysisUrl = new URL("/analyse", service);
  for (let start = 0; start < tickets.length; start += batchSize) {
    const batch = tickets.slice(start, start + batchSize);
    const settled = await Promise.allSettled(batch.map(ticket => analyzeTicket(analysisUrl, ticket, headers)));
    const results = settled.flatMap(result => result.status === "fulfilled" ? [result.value] : []);
    const analyzed = results.filter(result => result.state === "done");
    completed += analyzed.length;
    if (analyzed.length) onReady(analyzed);
    if (results.some(result => result.state === "limited")) break;
  }
  return completed;
}
