import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { Buffer } from 'node:buffer';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type HeadersMap = Record<string, string | undefined>;

export interface ApiGatewayRequestContext {
  readonly requestId?: string;
}

export interface ApiGatewayEvent {
  readonly body: string | null;
  readonly isBase64Encoded?: boolean;
  readonly headers?: HeadersMap;
  readonly requestContext?: ApiGatewayRequestContext;
}

export interface ApiGatewayResponse {
  readonly statusCode: number;
  readonly headers?: Record<string, string>;
  readonly body: string;
  readonly isBase64Encoded?: boolean;
}

type ErrorWithStatus = Error & { statusCode?: number };

function createError(message: string, statusCode: number, cause?: unknown): ErrorWithStatus {
  const error = new Error(message, cause ? { cause } : undefined) as ErrorWithStatus;
  error.statusCode = statusCode;
  return error;
}

const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';
const MODULE_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_MARP_BIN = resolve(
  MODULE_DIR,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'marp.cmd' : 'marp'
);
const MARP_BIN = process.env.MARP_BIN ?? DEFAULT_MARP_BIN;

function normaliseHeader(headers: HeadersMap | undefined, key: string): string | undefined {
  if (!headers) return undefined;
  const lowerKey = key.toLowerCase();
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() === lowerKey) {
      return value;
    }
  }
  return undefined;
}

function decodeBody(body: string | null, isBase64Encoded: boolean | undefined): string {
  if (!body) return '';
  return isBase64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body;
}

function extractMarkdown(event?: ApiGatewayEvent): string {
  const body = event?.body;
  if (!body) {
    throw createError('Request body is required', 400);
  }

  const raw = decodeBody(body, Boolean(event?.isBase64Encoded));
  const contentType = normaliseHeader(event?.headers, 'content-type') ?? 'text/markdown';

  if (contentType.includes('application/json')) {
    let payload: unknown;
    try {
      payload = JSON.parse(raw);
    } catch (error) {
      throw createError('Body is not valid JSON', 400, error);
    }

    const markdown = (payload as { markdown?: unknown })?.markdown;
    if (typeof markdown !== 'string') {
      throw createError('JSON payload must contain a "markdown" field', 400);
    }
    return markdown;
  }

  return raw;
}

function runMarp(inputPath: string, outputPath: string): Promise<void> {
  return new Promise((resolvePromise, rejectPromise) => {
    const args = ['--pptx', '--pptx-editable', inputPath, '-o', outputPath];
    const child = spawn(MARP_BIN, args, { stdio: ['ignore', 'inherit', 'pipe'] });
    let stderr = '';

    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });

    child.once('error', (error: Error) => rejectPromise(error));
    child.once('close', (code: number | null) => {
      if (code === 0) {
        resolvePromise();
      } else {
        const message = `Marp CLI exited with code ${code}. ${stderr.trim()}`.trim();
        rejectPromise(new Error(message));
      }
    });
  });
}

export async function handler(event?: ApiGatewayEvent, _context?: unknown): Promise<ApiGatewayResponse> {
  const requestId = event?.requestContext?.requestId ?? randomUUID();
  const inputPath = join(tmpdir(), `marp-${requestId}.md`);
  const outputPath = join(tmpdir(), `marp-${requestId}.pptx`);

  try {
    const markdown = extractMarkdown(event);
    await fs.writeFile(inputPath, markdown, 'utf8');
    await runMarp(inputPath, outputPath);
    const pptx = await fs.readFile(outputPath);

    return {
      statusCode: 200,
      headers: {
        'content-type': PPTX_MIME,
        'content-disposition': 'attachment; filename="slides.pptx"',
      },
      body: pptx.toString('base64'),
      isBase64Encoded: true,
    };
  } catch (error) {
    console.error('Conversion failed', error);
    const fallback = error as ErrorWithStatus;
    const statusCode = fallback?.statusCode ?? 500;
    return {
      statusCode,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        message: 'Failed to convert Markdown to PPTX',
        error: fallback?.message ?? 'Unknown error',
      }),
    };
  } finally {
    await Promise.allSettled([
      fs.rm(inputPath, { force: true }),
      fs.rm(outputPath, { force: true }),
    ]);
  }
}

if (import.meta.main) {
  const markdown = `# Hello\n\nThis deck was rendered by Marp.\n`;
  const response = await handler({
    body: markdown,
    isBase64Encoded: false,
    headers: { 'content-type': 'text/markdown' },
    requestContext: { requestId: randomUUID() },
  });
  console.info(JSON.stringify(response, null, 2));
}
