import { Client } from '@modelcontextprotocol/client';
import { InMemoryTransport } from '@modelcontextprotocol/server';
import { type Config, DEFAULT_ENDPOINTS } from '../../src/config.js';
import { createGoogleApi } from '../../src/google/api.js';
import { createLighthouseRunner } from '../../src/lighthouse/run.js';
import { createHttpClient } from '../../src/net/fetch.js';
import { createServer, type ServerDeps } from '../../src/server.js';

export interface ToolCallResult {
  isError: boolean;
  /** The structured content of the result. */
  data: Record<string, unknown>;
  text: string;
}

export interface TestClient {
  client: Client;
  call(name: string, args?: Record<string, unknown>): Promise<ToolCallResult>;
  close(): Promise<void>;
}

export function testConfig(overrides: Partial<Config> = {}): Config {
  return {
    googleApiKey: undefined,
    allowPrivate: false,
    chromePath: undefined,
    chromeFlags: [],
    fetchTimeoutMs: 5000,
    maxBodyBytes: 5_000_000,
    endpoints: { ...DEFAULT_ENDPOINTS },
    ...overrides,
  };
}

/** Connects an MCP client to a server in the same process. A test can replace each dependency. */
export async function connect(config: Config, overrides: Partial<ServerDeps> = {}): Promise<TestClient> {
  const deps: ServerDeps = {
    config,
    http: createHttpClient(config),
    google: createGoogleApi(config),
    lighthouse: createLighthouseRunner(config),
    ...overrides,
  };
  const server = createServer(deps);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(clientTransport);
  return {
    client,
    async call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      const content = result.content as Array<{ type: string; text?: string }>;
      return {
        isError: result.isError === true,
        data: (result.structuredContent ?? {}) as Record<string, unknown>,
        text: content.map((part) => part.text ?? '').join('\n'),
      };
    },
    close: () => client.close(),
  };
}
