import { handler } from './app.js';

const runtimeApi = process.env.AWS_LAMBDA_RUNTIME_API;
if (!runtimeApi) {
  console.error('Missing AWS_LAMBDA_RUNTIME_API environment variable.');
  process.exit(1);
}

const RUNTIME_BASE = `http://${runtimeApi}/2018-06-01/runtime`;

function parseHeaderJson(value) {
  if (!value) return undefined;
  try {
    return JSON.parse(value);
  } catch (error) {
    console.warn('Failed to parse header JSON', value, error);
    return undefined;
  }
}

function buildContext(headers) {
  const awsRequestId = headers.get('lambda-runtime-aws-request-id');
  const deadline = Number(headers.get('lambda-runtime-deadline-ms'));
  const invokedFunctionArn = headers.get('lambda-runtime-invoked-function-arn') || process.env.AWS_LAMBDA_FUNCTION_INVOKED_ARN;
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
      if (!deadline) return 0;
      return Math.max(0, deadline - Date.now());
    }
  };
}

async function getNextInvocation() {
  const response = await fetch(`${RUNTIME_BASE}/invocation/next`);
  if (!response.ok) {
    throw new Error(`Failed to fetch next invocation: ${response.status} ${response.statusText}`);
  }

  const requestId = response.headers.get('lambda-runtime-aws-request-id');
  const contentType = response.headers.get('content-type') || 'application/json';
  const payloadText = await response.text();
  let event = payloadText;

  if (contentType.includes('application/json')) {
    try {
      event = JSON.parse(payloadText);
    } catch (error) {
      console.warn('Unable to parse event payload as JSON, passing raw string to handler.', error);
    }
  }

  return {
    requestId,
    context: buildContext(response.headers),
    event
  };
}

async function serialiseResult(result) {
  if (result === undefined || result === null) {
    return { body: '', headers: {} };
  }

  if (typeof result === 'string') {
    return { body: result, headers: { 'content-type': 'text/plain' } };
  }

  if (result instanceof ArrayBuffer || ArrayBuffer.isView(result)) {
    return { body: result, headers: { 'content-type': 'application/octet-stream' } };
  }

  if (typeof Response !== 'undefined' && result instanceof Response) {
    const headers = {};
    result.headers?.forEach?.((value, key) => {
      headers[key] = value;
    });
    return { body: await result.arrayBuffer(), headers };
  }

  return { body: JSON.stringify(result), headers: { 'content-type': 'application/json' } };
}

async function postInvocationResponse(requestId, payload) {
  const { body, headers } = await serialiseResult(payload);
  const response = await fetch(`${RUNTIME_BASE}/invocation/${requestId}/response`, {
    method: 'POST',
    headers,
    body
  });

  if (!response.ok) {
    throw new Error(`Failed to deliver invocation response: ${response.status} ${response.statusText}`);
  }
}

function stackToArray(stack) {
  if (!stack) return undefined;
  return stack
    .split('\n')
    .map(line => line.trim())
    .filter(Boolean);
}

async function postInvocationError(requestId, error) {
  const payload = {
    errorMessage: error?.message || 'Unhandled error',
    errorType: error?.name || 'Error',
    stackTrace: stackToArray(error?.stack)
  };

  const response = await fetch(`${RUNTIME_BASE}/invocation/${requestId}/error`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    throw new Error(`Failed to deliver error response: ${response.status} ${response.statusText}`);
  }
}

async function postInitError(error) {
  const payload = {
    errorMessage: error?.message || 'Initialization error',
    errorType: error?.name || 'Error',
    stackTrace: stackToArray(error?.stack)
  };

  await fetch(`${RUNTIME_BASE}/init/error`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload)
  });
}

async function mainLoop() {
  while (true) {
    const { requestId, event, context } = await getNextInvocation();
    try {
      const result = await handler(event, context);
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
