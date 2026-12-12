import crypto from 'node:crypto';
import { trace, SpanStatusCode, Tracer } from '@opentelemetry/api';

export interface TraceCarrier {
  traceId: string;
  spanId: string;
  traceparent: string;
}

/**
 * Generates a W3C traceparent header value and traceId so spans remain
 * correlated across scheduler -> Redis queue -> worker boundaries.
 */
export function createTraceCarrier(existingTraceId?: string): TraceCarrier {
  const traceId =
    existingTraceId && /^[0-9a-f]{32}$/.test(existingTraceId)
      ? existingTraceId
      : crypto.randomBytes(16).toString('hex');
  const spanId = crypto.randomBytes(8).toString('hex');
  return {
    traceId,
    spanId,
    traceparent: `00-${traceId}-${spanId}-01`,
  };
}

/**
 * Extracts traceId from a W3C traceparent string ("00-<traceId>-<spanId>-<flags>").
 */
export function extractTraceId(traceparent?: string): string {
  if (!traceparent) return createTraceCarrier().traceId;
  const parts = traceparent.split('-');
  if (parts.length === 4 && /^[0-9a-f]{32}$/.test(parts[1])) {
    return parts[1];
  }
  return createTraceCarrier().traceId;
}

export function getTracer(serviceName: string): Tracer {
  return trace.getTracer(serviceName);
}

/**
 * Wraps an async operation in an OpenTelemetry span with consistent error recording.
 */
export async function withSpan<T>(
  serviceName: string,
  spanName: string,
  attributes: Record<string, string | number | boolean>,
  fn: () => Promise<T>,
): Promise<T> {
  const tracer = getTracer(serviceName);
  return tracer.startActiveSpan(spanName, { attributes }, async (span) => {
    try {
      const result = await fn();
      span.setStatus({ code: SpanStatusCode.OK });
      return result;
    } catch (err) {
      span.recordException(err instanceof Error ? err : new Error(String(err)));
      span.setStatus({
        code: SpanStatusCode.ERROR,
        message: err instanceof Error ? err.message : String(err),
      });
      throw err;
    } finally {
      span.end();
    }
  });
}
