import { NextResponse } from 'next/server';

const MICRODRAMA_BASE = process.env.MICRODRAMA_API_BASE || 'http://localhost:8000';
const OFFLINE_DETAIL = 'Start the MicroDrama Python server on port 8000 and try again.';

function getTargetUrl(request, params) {
  const pathSegments = params?.path || [];
  const path = pathSegments.join('/');
  const { search } = new URL(request.url);
  return `${MICRODRAMA_BASE}/api/${path}${search}`;
}

function getProxyHeaders(request) {
  const headers = new Headers();
  const contentType = request.headers.get('content-type');
  const accept = request.headers.get('accept');
  const falKey = request.headers.get('x-fal-key') || request.headers.get('x-api-key');
  const anthropicKey = request.headers.get('x-anthropic-key');

  if (contentType) headers.set('content-type', contentType);
  if (accept) headers.set('accept', accept);
  if (falKey) headers.set('x-fal-key', falKey);
  if (anthropicKey) headers.set('x-anthropic-key', anthropicKey);

  return headers;
}

function offlineResponse(error) {
  const cause = error?.cause?.code || error?.message || 'fetch failed';
  return NextResponse.json(
    {
      error: 'Python backend is offline',
      detail: OFFLINE_DETAIL,
      cause,
    },
    { status: 502 }
  );
}

async function normalizeUpstreamResponse(response) {
  const contentType = response.headers.get('content-type') || '';

  if (contentType.includes('text/event-stream')) {
    return new Response(response.body, {
      status: response.status,
      headers: {
        'content-type': 'text/event-stream',
        'cache-control': response.headers.get('cache-control') || 'no-cache',
        connection: response.headers.get('connection') || 'keep-alive',
        'x-accel-buffering': response.headers.get('x-accel-buffering') || 'no',
      },
    });
  }

  if (contentType.includes('application/json')) {
    try {
      const data = await response.json();
      return NextResponse.json(data, { status: response.status });
    } catch (error) {
      return NextResponse.json(
        {
          error: 'MicroDrama backend returned invalid JSON',
          detail: error.message,
        },
        { status: 502 }
      );
    }
  }

  const text = await response.text();
  return NextResponse.json(
    {
      error: response.ok
        ? 'MicroDrama backend returned a non-JSON response'
        : 'MicroDrama backend request failed',
      detail: text.slice(0, 1200),
      content_type: contentType || 'unknown',
    },
    { status: response.ok ? 502 : response.status }
  );
}

async function proxyRequest(request, params, method) {
  const targetUrl = getTargetUrl(request, params);
  const headers = getProxyHeaders(request);

  try {
    const init = { method, headers };
    if (method !== 'GET' && method !== 'HEAD') {
      init.body = await request.arrayBuffer();
    }

    const response = await fetch(targetUrl, init);
    return normalizeUpstreamResponse(response);
  } catch (error) {
    return offlineResponse(error);
  }
}

export async function GET(request, { params }) {
  return proxyRequest(request, await params, 'GET');
}

export async function POST(request, { params }) {
  return proxyRequest(request, await params, 'POST');
}
