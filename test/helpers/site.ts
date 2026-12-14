import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface StaticRoute {
  status?: number;
  headers?: Record<string, string>;
  body?: string | Buffer;
}
export type RouteHandler = (req: IncomingMessage, res: ServerResponse) => void;
export type Route = StaticRoute | RouteHandler;

export interface SeenRequest {
  method: string;
  path: string;
  headers: IncomingMessage['headers'];
  body: string;
}

export interface Site {
  origin: string;
  url(path: string): string;
  requests: SeenRequest[];
  close(): Promise<void>;
}

/** A local HTTP server for tests. A route key is a path, with the query string when the test needs it. */
export async function startSite(routes: Record<string, Route>): Promise<Site> {
  const requests: SeenRequest[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const full = req.url ?? '/';
      const path = full.split('?')[0] ?? '/';
      requests.push({
        method: req.method ?? 'GET',
        path: full,
        headers: req.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      });
      const route = Object.prototype.hasOwnProperty.call(routes, full)
        ? routes[full]
        : Object.prototype.hasOwnProperty.call(routes, path)
          ? routes[path]
          : undefined;
      if (!route) {
        res.writeHead(404, { 'content-type': 'text/plain' });
        res.end('not found');
        return;
      }
      if (typeof route === 'function') {
        route(req, res);
        return;
      }
      res.writeHead(route.status ?? 200, { 'content-type': 'text/html; charset=utf-8', ...route.headers });
      res.end(route.body ?? '');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  const origin = `http://127.0.0.1:${port}`;
  return {
    origin,
    url: (path: string) => `${origin}${path}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export function json(value: unknown, status = 200): StaticRoute {
  return { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(value) };
}
