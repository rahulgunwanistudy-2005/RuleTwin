function serializeError(error) {
  return {
    name: error?.name,
    message: error?.message,
    stack: process.env.NODE_ENV === 'production' ? undefined : error?.stack,
  };
}

export function log(level, event, fields = {}) {
  const record = {
    timestamp: new Date().toISOString(),
    level,
    event,
    ...fields,
  };
  if (record.error instanceof Error) record.error = serializeError(record.error);
  const line = JSON.stringify(record);
  const stream = level === 'error' || level === 'warn' ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}
