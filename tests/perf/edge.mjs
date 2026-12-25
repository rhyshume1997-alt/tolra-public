/**
 * BOUNDARY (tests only): two loopback HTTP/2 + TLS front doors for the benchmark, so the browser opens one multiplexed connection to the app and
 * one to the database API, as it does on the live site. Without it Chromium's six-connections-per-host HTTP/1.1 limit would queue requests and
 * exaggerate every request burst. Inputs: listen:target[:delayMs[:plain]] (delayMs stands for the hosted
 * database's own answering time, about 18 ms on the live site; plain = HTTP/1.1 without TLS, for the app server's own reads). JSON is compressed, as the live API does. Forwards to 127.0.0.1 only; never to another machine.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import path from "node:path";
import zlib from "node:zlib";

const dir = path.join(import.meta.dirname, ".state");
mkdirSync(dir, { recursive: true });
const key = path.join(dir, "edge.key"), cert = path.join(dir, "edge.crt");
if (!existsSync(cert)) execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "30", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "ignore" });

const agent = new http.Agent({ keepAlive: true, maxSockets: 256 });
export function startEdge(listen, target, delay = 0, plain = false) {
  const handler = (req, res) => {
    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) if (!name.startsWith(":")) headers[name] = value;
    headers.host = target === 54321 ? `127.0.0.1:${target}` : `localhost:${listen}`;
    headers["x-forwarded-proto"] = "https";
    headers["x-forwarded-host"] = headers.host;
    delete headers.connection;
    const up = http.request({ host: "127.0.0.1", port: target, method: req.method, path: req.url, headers, agent }, (answer) => {
      const out = { ...answer.headers };
      for (const hop of ["connection", "keep-alive", "transfer-encoding", "upgrade", "proxy-connection"]) delete out[hop];
      const squeeze = !plain && /json/.test(String(out["content-type"])) && !out["content-encoding"] && /gzip/.test(String(req.headers["accept-encoding"])) && req.method !== "HEAD";
      if (squeeze) { delete out["content-length"]; out["content-encoding"] = "gzip"; }
      setTimeout(() => {
        res.writeHead(answer.statusCode ?? 502, out);
        if (squeeze) answer.pipe(zlib.createGzip({ level: 4 })).pipe(res); else answer.pipe(res);
      }, req.method === "OPTIONS" ? 0 : delay);
    });
    up.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    res.on("close", () => up.destroy());
    req.pipe(up);
  };
  const server = plain ? http.createServer(handler) : http2.createSecureServer({ key: readFileSync(key), cert: readFileSync(cert), allowHTTP1: true }, handler);
  server.on("sessionError", () => undefined);
  return new Promise((resolve) => server.listen(listen, "127.0.0.1", () => resolve(server)));
}
if (process.argv[1] === import.meta.filename) {
  for (const pair of process.argv.slice(2)) { const [listen, target, delay, plain] = pair.split(":"); await startEdge(Number(listen), Number(target), Number(delay ?? 0), plain === "plain"); }
  console.log("edge ready");
}
