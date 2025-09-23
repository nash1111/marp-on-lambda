import type { ApiGatewayEvent } from './app.ts';
import { handler } from './app.ts';

const globalResponse = typeof globalThis.Response === 'undefined' ? undefined : globalThis.Response;

const runtimeApi = process.env.AWS_LAMBDA_RUNTIME_API;
if (!runtimeApi) {
  console.error('Missing AWS_LAMBDA_RUNTIME_API environment variable.');
  process.exit(1);
}

const RUNTIME_BASE = `http://${runtimeApi}/2018-06-01/runtime`;

type JsonValue = unknown;

interface LambdaContext {
  readonly awsRequestId: string | null;
  readonly invokedFunctionArn: string | null;
  readonly functionName?: string;
  readonly functionVersion?: string;
  readonly memoryLimitInMB?: string;
  readonly logGroupName?: string;
  readonly logStreamName?: string;
  readonly clientContext?: JsonValue;
  readonly identity?: JsonValue;
  readonly getRemainingTimeInMillis: () => number;
}

interface InvocationPayload {
  readonly requestId: string;
  readonly event: ApiGatewayEvent | JsonValue;
  readonly context: LambdaContext;
}

interface SerialisedResult {
  readonly body: unknown;
  readonly headers: Record<string, string>;
}

type HandlerResult = Awaited<ReturnType<typeof handler>>;

function parseHeaderJson(value: string | null): JsonValue | undefined {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch (error) {
    console.warn('Failed to parse header JSON', value, error);
    return undefined;
  }
}

interface RuntimeHeaders {
  get(name: string): string | null;
}

function buildContext(headers: RuntimeHeaders): LambdaContext {
  const awsRequestId = headers.get('lambda-runtime-aws-request-id');
  const deadline = Number(headers.get('lambda-runtime-deadline-ms'));
  const invokedFunctionArn = headers.get('lambda-runtime-invoked-function-arn') ?? process.env.AWS_LAMBDA_FUNCTION_INVOKED_ARN ?? null;
  const traceId = headers.get('lambda-runtime-trace-id');
  if (traceId) {
    process.env._X_AMZN_TRACE_ID = traceId;
  }

  return {
    awsRequestId,
    invokedFunctionArn,
    functionName: process.env.AWS_LAMBDA_FUNCTION_NAME,
    functionVersion: process.env.AWS_LAMBDA_FUNCTION_VERSION,
    memoryLimitInMB: process.env.AWS_LAMBDA_FUNCTION_MEMORY_SIZE,
    logGroupName: process.env.AWS_LAMBDA_LOG_GROUP_NAME,
    logStreamName: process.env.AWS_LAMBDA_LOG_STREAM_NAME,
    clientContext: parseHeaderJson(headers.get('lambda-runtime-client-context')),
    identity: parseHeaderJson(headers.get('lambda-runtime-cognito-identity')),
    getRemainingTimeInMillis: () => {
      if (!Number.isFinite(deadline)) return 0;
      return Math.max(0, deadline - Date.now());
    },
  };
}

async function getNextInvocation(): Promise<InvocationPayload> {
  const response = await fetch(`${RUNTIME_BASE}/invocation/next`);
  if (!response.ok) {
    throw new Error(`Failed to fetch next invocation: ${response.status} ${response.statusText}`);
  }

  const requestId = response.headers.get('lambda-runtime-aws-request-id');
  if (!requestId) {
    throw new Error('Runtime API response did not include aws request id');
  }

  const contentType = response.headers.get('content-type') ?? 'application/json';
  const payloadText = await response.text();
  let event: ApiGatewayEvent | JsonValue = payloadText;

  if (contentType.includes('application/json')) {
    try {
      event = JSON.parse(payloadText) as JsonValue;
    } catch (error) {
      console.warn('Unable to parse event payload as JSON, passing raw string to handler.', error);
    }
  }

  return {
    requestId,
    context: buildContext(response.headers as RuntimeHeaders),
    event,
  };
}

async function serialiseResult(result: HandlerResult): Promise<SerialisedResult> {
  if (result === undefined || result === null) {
    return { body: '', headers: {} };
  }

  if (typeof result === 'string') {
    return { body: result, headers: { 'content-type': 'text/plain' } };
  }

  if (result instanceof ArrayBuffer || ArrayBuffer.isView(result)) {
    return { body: result, headers: { 'content-type': 'application/octet-stream' } };
  }

  if (globalResponse && result instanceof globalResponse) {
    const headers: Record<string, string> = {};
    result.headers?.forEach?.((value, key) => {
      headers[key] = value;
    });
    return { body: await result.arrayBuffer(), headers };
  }

  return { body: JSON.stringify(result), headers: { 'content-type': 'application/json' } };
}

async function postInvocationResponse(requestId: string, payload: HandlerResult): Promise<void> {
  const { body, headers } = await serialiseResult(payload);
  const response = await fetch(`${RUNTIME_BASE}/invocation/${requestId}/response`, {
    method: 'POST',
    headers,
    body: body as any,
  });

  if (!response.ok) {
    throw new Error(`Failed to deliver invocation response: ${response.status} ${response.statusText}`);
  }
}

function stackToArray(stack: string | undefined): string[] | undefined {
  if (!stack) return undefined;
  return stack
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

async function postInvocationError(requestId: string, error: unknown): Promise<void> {
  const err = error as Error;
  const payload = {
    errorMessage: err?.message ?? 'Unhandled error',
    errorType: err?.name ?? 'Error',
    stackTrace: stackToArray(err?.stack),
  };

  const response = await fetch(`${RUNTIME_BASE}/invocation/${requestId}/error`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    throw new Error(`Failed to deliver error response: ${response.status} ${response.statusText}`);
  }
}

async function postInitError(error: unknown): Promise<void> {
  const err = error as Error;
  const payload = {
    errorMessage: err?.message ?? 'Initialization error',
    errorType: err?.name ?? 'Error',
    stackTrace: stackToArray(err?.stack),
  };

  await fetch(`${RUNTIME_BASE}/init/error`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function mainLoop(): Promise<void> {
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const { requestId, event, context } = await getNextInvocation();
    try {
      const result = await handler(event as ApiGatewayEvent, context);
      await postInvocationResponse(requestId, result);
    } catch (error) {
      console.error('Handler failed', error);
      try {
        await postInvocationError(requestId, error);
      } catch (reportError) {
        console.error('Failed to report handler error', reportError);
      }
    }
  }
}

try {
  await mainLoop();
} catch (error) {
  console.error('Runtime encountered a fatal error', error);
  try {
    await postInitError(error);
  } catch (reportError) {
    console.error('Failed to report init error', reportError);
  }
  process.exit(1);
}
