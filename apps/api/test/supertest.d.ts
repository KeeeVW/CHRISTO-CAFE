// Minimal typings for the parts of supertest used by the integration tests
// (@types/supertest is not installed in this offline workspace).
declare module 'supertest' {
  import type { Server } from 'node:http';

  interface Response {
    status: number;
    body: any; // eslint-disable-line @typescript-eslint/no-explicit-any
    headers: Record<string, string | string[] | undefined>;
  }

  interface Test extends PromiseLike<Response> {
    set(field: string, value: string): this;
    send(body?: unknown): this;
    expect(status: number): this;
    buffer(value?: boolean): this;
    parse(parser: (res: NodeJS.ReadableStream, callback: (error: Error | null, body: unknown) => void) => void): this;
  }

  interface Agent {
    get(url: string): Test;
    post(url: string): Test;
    put(url: string): Test;
    patch(url: string): Test;
    delete(url: string): Test;
  }

  export type { Response, Test };
  export default function request(app: Server | unknown): Agent;
}
