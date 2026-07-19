import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export const HUGE_CONTENT_LENGTH = 50 * 1024 * 1024;

export interface HostileSiteFixture {
  origin: string;
  alternateOrigin: string;
  close: () => Promise<void>;
}

function closeServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
}

function listen(server: Server): Promise<string> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const address = server.address() as AddressInfo;
      resolve(`http://127.0.0.1:${address.port}`);
    });
  });
}

export async function startHostileSiteFixture(): Promise<HostileSiteFixture> {
  let origin = "";
  let alternateOrigin = "";

  const handler = (request: IncomingMessage, response: ServerResponse) => {
    const url = new URL(request.url ?? "/", origin);
    const sendHtml = (html: string) => {
      response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      response.end(html);
    };

    switch (url.pathname) {
      case "/normal":
        sendHtml("<main>fixture page</main>");
        return;
      case "/redirect-public":
        response.writeHead(302, { location: `${alternateOrigin}/normal` });
        response.end();
        return;
      case "/redirect-private":
        response.writeHead(302, { location: `${origin}/normal` });
        response.end();
        return;
      case "/redirect-loop":
        response.writeHead(302, { location: `${origin}/redirect-loop` });
        response.end();
        return;
      case "/redirect-chain": {
        const remaining = Number(url.searchParams.get("remaining") ?? "0");
        if (remaining > 0) {
          response.writeHead(302, { location: `${origin}/redirect-chain?remaining=${remaining - 1}` });
          response.end();
          return;
        }
        sendHtml("<main>redirect chain complete</main>");
        return;
      }
      case "/huge-content-length":
        response.writeHead(200, { "content-type": "text/plain", "content-length": String(HUGE_CONTENT_LENGTH) });
        response.write("small body with a hostile header");
        return;
      case "/huge-chunked":
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("x".repeat(2 * 1024 * 1024));
        return;
      case "/misleading-extension.exe":
        response.writeHead(200, { "content-type": "image/png" });
        response.end("not a PNG");
        return;
      case "/executable.png":
        response.writeHead(200, { "content-type": "application/x-msdownload" });
        response.end("MZ");
        return;
      case "/cookie":
        response.writeHead(200, { "set-cookie": "fixture_auth=approved; Path=/; HttpOnly" });
        response.end("cookie set");
        return;
      case "/protected-asset":
        if (request.headers.cookie?.includes("fixture_auth=approved")) {
          response.writeHead(200, { "content-type": "image/png" });
          response.end("protected fixture asset");
        } else {
          response.writeHead(401, { "content-type": "text/plain" });
          response.end("cookie required");
        }
        return;
      case "/hanging":
        response.writeHead(200, { "content-type": "text/plain" });
        response.write("waiting");
        request.once("close", () => response.end());
        return;
      case "/robots.txt":
        response.writeHead(200, { "content-type": "text/plain" });
        response.end("User-agent: *\nDisallow: /blocked\n");
        return;
      case "/many-links":
        sendHtml(Array.from({ length: 2_000 }, (_, index) => `<a href=\"/page-${index}\">page</a>`).join(""));
        return;
      case "/huge-text":
        sendHtml(`<main>${"x".repeat(1_000_000)}</main>`);
        return;
      case "/duplicate":
        sendHtml('<link rel="canonical" href="/canonical" /><a href="/canonical#fragment">canonical</a>');
        return;
      case "/form-controls":
        sendHtml('<form><button type="submit">Continue</button><button type="submit">More</button></form>');
        return;
      default:
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("not found");
    }
  };

  const primary = createServer(handler);
  const alternate = createServer(handler);
  origin = await listen(primary);
  alternateOrigin = await listen(alternate);

  return {
    origin,
    alternateOrigin,
    close: async () => {
      await Promise.all([closeServer(primary), closeServer(alternate)]);
    }
  };
}
